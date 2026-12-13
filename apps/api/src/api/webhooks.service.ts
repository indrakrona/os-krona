import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { and, desc, eq, lt, lte } from 'drizzle-orm';
import { createHmac, randomBytes } from 'crypto';
import { lookup } from 'dns/promises';
import { isIP } from 'net';
import { schema, type DB } from '../db';
import { DB_TOKEN, bad, notFound, str, type MemberRow } from '../core/base';
import { AccessService } from '../core/access.service';
import { DataService } from '../core/data.service';
import { open, seal } from '../core/secrets';
import { uid } from '../domain/logic';
import { Presenter } from './present';

export const EVENTS = ['task.created', 'task.updated', 'task.completed', 'task.deleted', 'comment.created'] as const;
export type HookEvent = (typeof EVENTS)[number] | 'ping';

/** Minutes to wait before each retry; after the last, the delivery is given up. */
const RETRY_MINUTES = [1, 5, 30, 120, 360];
/** A webhook that fails this many deliveries in a row is switched off. */
const MAX_FAILURES = 50;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Addresses a webhook may never point at: this server, its private network, and cloud metadata. */
export function privateAddress(ip: string) {
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (isIP(ip) === 6) {
    const l = ip.toLowerCase();
    return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80');
  }
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

/**
 * Webhooks: when work changes, K-OS posts the event to another platform's URL, signed with the webhook's secret.
 * A webhook sends only what the person who made it can open. Failed deliveries are retried for about 8 hours.
 */
@Injectable()
export class WebhooksService implements OnModuleInit, OnModuleDestroy {
  private log = new Logger('Webhooks');
  private timer?: NodeJS.Timeout;
  fetchImpl: Fetch = (u, i) => fetch(u, i);
  /** Tests point webhooks at a local server. */
  allowPrivate = false;

  constructor(
    @Inject(DB_TOKEN) private db: DB,
    private access: AccessService,
    private data: DataService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.retryDue().catch((e) => this.log.warn((e as Error).message)), 30_000);
    this.timer.unref?.();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  // ---- Managing webhooks (owners and admins) ----

  async create(me: MemberRow, raw: Record<string, unknown>) {
    this.access.requireAdmin(me);
    const v = await this.clean(me, raw, true);
    const secret = `whsec_${randomBytes(24).toString('base64url')}`;
    const id = uid('wh-');
    await this.db.insert(schema.webhooks).values({ id, workspaceId: me.workspaceId, createdBy: me.id, secretSealed: seal(secret), ...(v as Required<typeof v>) });
    // The secret is shown once, now; the receiving platform uses it to check signatures.
    return { ...(await this.one(me, id)), secret };
  }

  async update(me: MemberRow, id: string, raw: Record<string, unknown>) {
    this.access.requireAdmin(me);
    await this.row(me, id);
    const v = await this.clean(me, raw, false);
    const reactivate = raw.active === true ? { failures: 0, disabledReason: null } : {};
    await this.db.update(schema.webhooks).set({ ...v, ...(typeof raw.active === 'boolean' ? { active: raw.active } : {}), ...reactivate }).where(eq(schema.webhooks.id, id));
    return this.one(me, id);
  }

  async remove(me: MemberRow, id: string) {
    this.access.requireAdmin(me);
    await this.row(me, id);
    await this.db.delete(schema.webhookDeliveries).where(eq(schema.webhookDeliveries.webhookId, id));
    await this.db.delete(schema.webhooks).where(eq(schema.webhooks.id, id));
    return { ok: true };
  }

  async list(me: MemberRow) {
    this.access.requireAdmin(me);
    const rows = await this.db.select().from(schema.webhooks).where(eq(schema.webhooks.workspaceId, me.workspaceId)).orderBy(desc(schema.webhooks.createdAt));
    return Promise.all(rows.map((r) => this.view(r)));
  }

  async one(me: MemberRow, id: string) {
    return this.view(await this.row(me, id));
  }

  /** Send a "ping" now, to check the receiving end. */
  async ping(me: MemberRow, id: string) {
    this.access.requireAdmin(me);
    const w = await this.row(me, id);
    const d = await this.enqueue(w, 'ping', { message: 'Webhook test from K-OS', webhook: { id: w.id, name: w.name } });
    await this.deliver(d.id);
    const [after] = await this.db.select().from(schema.webhookDeliveries).where(eq(schema.webhookDeliveries.id, d.id));
    return { ok: after.status === 'done', responseCode: after.responseCode, error: after.error };
  }

  /** Try a failed or pending delivery again now. */
  async redeliver(me: MemberRow, id: string, deliveryId: string) {
    this.access.requireAdmin(me);
    await this.row(me, id);
    const [d] = await this.db.select().from(schema.webhookDeliveries).where(and(eq(schema.webhookDeliveries.id, deliveryId), eq(schema.webhookDeliveries.webhookId, id)));
    if (!d) throw notFound('Delivery not found');
    await this.db.update(schema.webhookDeliveries).set({ status: 'pending', attempts: 0, nextAttemptAt: null }).where(eq(schema.webhookDeliveries.id, d.id));
    await this.deliver(d.id);
    return { ok: true };
  }

  // ---- Events ----

  /** Called when work changes. Never throws: a broken webhook must not break the change itself. */
  async emit(event: Exclude<HookEvent, 'ping'>, taskId: string, extra: { commentId?: string } = {}) {
    try {
      const row = await this.data.taskRow(taskId, true);
      if (!row) return;
      const hooks = await this.db.select().from(schema.webhooks).where(and(eq(schema.webhooks.workspaceId, row.workspaceId), eq(schema.webhooks.active, true)));
      const wanted = hooks.filter((h) => h.events.includes(event) || h.events.includes('*'));
      if (!wanted.length) return;
      const task = event === 'task.deleted' ? null : await this.data.task(taskId);
      const members = await this.db.select().from(schema.members).where(eq(schema.members.workspaceId, row.workspaceId));
      for (const h of wanted) {
        const owner = members.find((m) => m.id === h.createdBy);
        if (!owner || owner.status !== 'active') continue;
        const ctx = await this.access.load(owner);
        if (!this.access.level(ctx, 'list', row.listId)) continue;
        if (h.locationId && !(this.access.chain(ctx, 'list', row.listId) ?? []).some((c) => c.type === h.locationType && c.id === h.locationId)) continue;
        const p = new Presenter(ctx, members);
        const data =
          event === 'task.deleted'
            ? { task: { id: row.id, ref: `KR-${row.key}`, name: row.name, ...p.location(row.listId) } }
            : { task: p.task(task!, false), ...(extra.commentId ? { comment: task!.comments.find((c) => c.id === extra.commentId) ? p.comment(task!.comments.find((c) => c.id === extra.commentId)!) : null } : {}) };
        const d = await this.enqueue(h, event, data);
        void this.deliver(d.id).catch(() => undefined);
      }
    } catch (e) {
      this.log.warn(`${event} ${taskId}: ${(e as Error).message}`);
    }
  }

  private async enqueue(h: typeof schema.webhooks.$inferSelect, event: HookEvent, data: unknown) {
    const id = uid('whd-');
    const createdAt = new Date().toISOString();
    const payload = { id, event, createdAt, workspaceId: h.workspaceId, data };
    await this.db.insert(schema.webhookDeliveries).values({ id, webhookId: h.id, event, payload, createdAt });
    return { id };
  }

  /** One attempt at a delivery; schedules the next try on failure. */
  async deliver(deliveryId: string) {
    const [d] = await this.db.select().from(schema.webhookDeliveries).where(eq(schema.webhookDeliveries.id, deliveryId));
    if (!d || d.status !== 'pending') return;
    const [h] = await this.db.select().from(schema.webhooks).where(eq(schema.webhooks.id, d.webhookId));
    if (!h) return;
    const body = JSON.stringify(d.payload);
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = createHmac('sha256', open(h.secretSealed)).update(`${timestamp}.${body}`).digest('hex');
    let code: number | null = null;
    let error: string | null = null;
    try {
      await this.checkUrl(h.url);
      const res = await this.fetchImpl(h.url, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
        headers: { 'content-type': 'application/json', 'user-agent': 'K-OS-Webhooks/1.0', 'x-kos-event': d.event, 'x-kos-delivery': d.id, 'x-kos-timestamp': timestamp, 'x-kos-signature': `sha256=${signature}` },
        body,
      });
      code = res.status;
      if (res.status < 200 || res.status >= 300) error = `The receiving end answered ${res.status}`;
    } catch (e) {
      error = (e as Error).name === 'TimeoutError' ? 'No answer within 10 seconds' : (e as Error).message.slice(0, 300);
    }
    const attempts = d.attempts + 1;
    const now = new Date().toISOString();
    if (!error) {
      await this.db.update(schema.webhookDeliveries).set({ status: 'done', attempts, responseCode: code, error: null, deliveredAt: now, nextAttemptAt: null }).where(eq(schema.webhookDeliveries.id, d.id));
      await this.db.update(schema.webhooks).set({ failures: 0, lastDeliveryAt: now }).where(eq(schema.webhooks.id, h.id));
      return;
    }
    const wait = RETRY_MINUTES[attempts - 1];
    await this.db
      .update(schema.webhookDeliveries)
      .set({ status: wait && d.event !== 'ping' ? 'pending' : 'failed', attempts, responseCode: code, error, nextAttemptAt: wait && d.event !== 'ping' ? new Date(Date.now() + wait * 60_000).toISOString() : null })
      .where(eq(schema.webhookDeliveries.id, d.id));
    if (d.event === 'ping') return;
    const failures = h.failures + 1;
    await this.db
      .update(schema.webhooks)
      .set({ failures, ...(failures >= MAX_FAILURES ? { active: false, disabledReason: `Switched off after ${MAX_FAILURES} failed deliveries in a row. Last error: ${error}` } : {}) })
      .where(eq(schema.webhooks.id, h.id));
  }

  /** Retries that are due, and clearing out deliveries older than two weeks. */
  async retryDue() {
    const due = await this.db
      .select({ id: schema.webhookDeliveries.id })
      .from(schema.webhookDeliveries)
      .where(and(eq(schema.webhookDeliveries.status, 'pending'), lte(schema.webhookDeliveries.nextAttemptAt, new Date().toISOString())))
      .limit(100);
    for (const d of due) await this.deliver(d.id);
    await this.db.delete(schema.webhookDeliveries).where(lt(schema.webhookDeliveries.createdAt, new Date(Date.now() - 14 * 864e5).toISOString()));
  }

  // ---- Helpers ----

  private async row(me: MemberRow, id: string) {
    const [w] = await this.db.select().from(schema.webhooks).where(and(eq(schema.webhooks.id, id), eq(schema.webhooks.workspaceId, me.workspaceId)));
    if (!w) throw notFound('Webhook not found');
    return w;
  }

  private async view(w: typeof schema.webhooks.$inferSelect) {
    const recent = await this.db.select().from(schema.webhookDeliveries).where(eq(schema.webhookDeliveries.webhookId, w.id)).orderBy(desc(schema.webhookDeliveries.createdAt)).limit(20);
    return {
      id: w.id,
      name: w.name,
      url: w.url,
      events: w.events,
      locationType: w.locationType ?? null,
      locationId: w.locationId ?? null,
      active: w.active,
      disabledReason: w.disabledReason ?? null,
      failures: w.failures,
      createdAt: w.createdAt,
      lastDeliveryAt: w.lastDeliveryAt ?? null,
      deliveries: recent.map((d) => ({ id: d.id, event: d.event, status: d.status, attempts: d.attempts, responseCode: d.responseCode, error: d.error, createdAt: d.createdAt, deliveredAt: d.deliveredAt })),
    };
  }

  private async clean(me: MemberRow, raw: Record<string, unknown>, creating: boolean) {
    const out: Partial<Pick<typeof schema.webhooks.$inferInsert, 'name' | 'url' | 'events' | 'locationType' | 'locationId'>> = {};
    if (creating || 'name' in raw) {
      out.name = str(raw.name, 80).trim();
      if (!out.name) throw bad('Give the webhook a name, such as the platform it goes to');
    }
    if (creating || 'url' in raw) {
      out.url = str(raw.url, 500).trim();
      await this.checkUrl(out.url);
    }
    if (creating || 'events' in raw) {
      const ev = Array.isArray(raw.events) ? raw.events.filter((e): e is string => typeof e === 'string') : [];
      if (ev.includes('*')) out.events = ['*'];
      else {
        const unknown = ev.filter((e) => !(EVENTS as readonly string[]).includes(e));
        if (unknown.length) throw bad(`Unknown event ${unknown[0]}. Events: ${EVENTS.join(', ')}, or * for all`);
        if (!ev.length) throw bad('Choose at least one event');
        out.events = [...new Set(ev)];
      }
    }
    if ('locationId' in raw) {
      if (!raw.locationId) {
        out.locationType = null;
        out.locationId = null;
      } else {
        const type = raw.locationType as 'space' | 'folder' | 'list';
        if (!['space', 'folder', 'list'].includes(type)) throw bad('locationType is space, folder or list');
        const ctx = await this.access.load(me);
        if (!this.access.visible(ctx, type, str(raw.locationId, 64))) throw notFound(`No ${type} with that id`);
        out.locationType = type;
        out.locationId = str(raw.locationId, 64);
      }
    }
    return out;
  }

  /** Webhooks go to public https addresses only. */
  private async checkUrl(url: string) {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw bad('Enter a full web address, starting with https://');
    }
    if (u.protocol !== 'https:' && !(this.allowPrivate && u.protocol === 'http:')) throw bad('Webhook addresses must start with https://');
    if (u.username || u.password) throw bad('Put no user name or password in the address; check the signature instead');
    if (this.allowPrivate) return;
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const ips = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
    if (!ips.length) throw bad(`Cannot find ${u.hostname}`);
    if (ips.some(privateAddress)) throw bad('Webhooks cannot point at private or internal addresses');
  }
}

