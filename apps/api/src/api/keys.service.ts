import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { createHash, randomBytes } from 'crypto';
import { schema, type DB } from '../db';
import { DB_TOKEN, bad, fail, forbidden, notFound, str, type MemberRow } from '../core/base';
import { uid } from '../domain/logic';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const isAdmin = (m: MemberRow) => m.role === 'owner' || m.role === 'admin';

/** Requests per minute for one key. */
export const KEY_RATE = 120;

export type KeyScope = 'read' | 'write';
export interface KeyAuth {
  member: MemberRow;
  keyId: string;
  scope: KeyScope;
}

/**
 * Personal API keys. A key acts as the person who made it, sees only what they can open, and stops working
 * when it is revoked, expires, or the person is removed. Read keys can only look; write keys can change work.
 */
@Injectable()
export class ApiKeysService {
  private hits = new Map<string, { minute: number; n: number }>();

  constructor(@Inject(DB_TOKEN) private db: DB) {}

  async create(me: MemberRow, raw: Record<string, unknown>) {
    if (me.role === 'guest') throw forbidden('Guests cannot make API keys');
    const name = str(raw.name, 80).trim();
    if (!name) throw bad('Give the key a name, such as the platform it is for');
    const scope: KeyScope = raw.scope === 'write' ? 'write' : 'read';
    const days = raw.expiresInDays == null || raw.expiresInDays === '' ? null : Number(raw.expiresInDays);
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650)) throw bad('Expiry is between 1 and 3650 days, or none');
    const mine = await this.db.select({ id: schema.apiKeys.id }).from(schema.apiKeys).where(and(eq(schema.apiKeys.memberId, me.id), isNull(schema.apiKeys.revokedAt)));
    if (mine.length >= 20) throw bad('You have 20 keys. Revoke one you no longer use first.');
    const token = `kos_${randomBytes(24).toString('base64url')}`;
    const row = {
      id: uid('ak-'),
      workspaceId: me.workspaceId,
      memberId: me.id,
      name,
      tokenHash: sha(token),
      prefix: token.slice(0, 10),
      scope,
      expiresAt: days ? new Date(Date.now() + days * 864e5).toISOString() : null,
    };
    await this.db.insert(schema.apiKeys).values(row);
    // The key itself is shown once, now, and never again.
    return { ...this.view(row as never), key: token };
  }

  /** Your own keys; owners and admins also see everyone's, to revoke ones that should not be there. */
  async list(me: MemberRow) {
    const rows = await this.db
      .select({ k: schema.apiKeys, owner: schema.members.name })
      .from(schema.apiKeys)
      .innerJoin(schema.members, eq(schema.members.id, schema.apiKeys.memberId))
      .where(and(eq(schema.apiKeys.workspaceId, me.workspaceId), isNull(schema.apiKeys.revokedAt), isAdmin(me) ? undefined : eq(schema.apiKeys.memberId, me.id)))
      .orderBy(desc(schema.apiKeys.createdAt));
    return rows.map((r) => ({ ...this.view(r.k), owner: r.owner, mine: r.k.memberId === me.id }));
  }

  async revoke(me: MemberRow, id: string) {
    const [k] = await this.db.select().from(schema.apiKeys).where(and(eq(schema.apiKeys.id, id), eq(schema.apiKeys.workspaceId, me.workspaceId)));
    if (!k || k.revokedAt) throw notFound('Key not found');
    if (k.memberId !== me.id && !isAdmin(me)) throw forbidden();
    await this.db.update(schema.apiKeys).set({ revokedAt: new Date().toISOString() }).where(eq(schema.apiKeys.id, id));
    return { ok: true };
  }

  /** The person behind "Authorization: Bearer kos_…", or null when the header holds no key. Throws for a bad key. */
  async authenticate(header: string | undefined): Promise<KeyAuth | null> {
    const t = header?.match(/^Bearer\s+(kos_\S+)$/i)?.[1];
    if (!t) return null;
    const [row] = await this.db
      .select({ k: schema.apiKeys, m: schema.members })
      .from(schema.apiKeys)
      .innerJoin(schema.members, eq(schema.members.id, schema.apiKeys.memberId))
      .where(eq(schema.apiKeys.tokenHash, sha(t)));
    if (!row || row.k.revokedAt || row.m.status !== 'active' || (row.k.expiresAt && row.k.expiresAt < new Date().toISOString())) throw fail(401, 'This API key is not valid. It may have been revoked or expired.');
    const minute = Math.floor(Date.now() / 60_000);
    const h = this.hits.get(row.k.id);
    if (h && h.minute === minute && h.n >= KEY_RATE) throw fail(429, `Too many requests: up to ${KEY_RATE} a minute per key`);
    this.hits.set(row.k.id, h && h.minute === minute ? { minute, n: h.n + 1 } : { minute, n: 1 });
    if (!row.k.lastUsedAt || Date.now() - Date.parse(row.k.lastUsedAt) > 5 * 60_000) void this.db.update(schema.apiKeys).set({ lastUsedAt: new Date().toISOString() }).where(eq(schema.apiKeys.id, row.k.id)).catch(() => undefined);
    return { member: row.m, keyId: row.k.id, scope: row.k.scope };
  }

  private view(k: typeof schema.apiKeys.$inferSelect) {
    return { id: k.id, name: k.name, prefix: k.prefix, scope: k.scope, createdAt: k.createdAt ?? new Date().toISOString(), lastUsedAt: k.lastUsedAt ?? null, expiresAt: k.expiresAt ?? null };
  }
}
