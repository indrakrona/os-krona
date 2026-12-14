import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { schema, type DB } from '../db';
import { DB_TOKEN, bad, config, notFound, str, type MemberRow } from '../core/base';
import { AccessService } from '../core/access.service';
import { RealtimeGateway } from '../core/realtime.gateway';
import { createHash } from 'crypto';
import { ClickUpImporter, type CuPage, type Fetch, type ImportOptions } from './clickup';
import { DriveService } from '../drive/drive.service';
import { hasSecretKey, open, seal } from '../core/secrets';
import { uid } from '../domain/logic';

type Kind = 'import' | 'sync' | 'full' | 'audit' | 'docs';
const AUTO_MS = { off: 0, hourly: 3600_000, '3h': 3 * 3600_000, daily: 24 * 3600_000 } as const;
/** A running job that has not reported for this long is treated as stuck. */
const STALE_MS = 3 * 60_000;
/** Sync asks for changes since the last sync started, with a margin for clocks. */
const OVERLAP_MS = 10 * 60_000;

/**
 * ClickUp import and sync. The wizard's first import saves the connection (token sealed with SECRET_KEY,
 * the chosen spaces and options). After that, Sync brings over what changed in ClickUp since the last
 * sync, by hand or on a schedule. Only one job runs per workspace at a time. Every job records live
 * progress and a heartbeat, so the app can show running, finished, failed or interrupted.
 */
@Injectable()
export class ImportService implements OnModuleInit, OnModuleDestroy {
  private log = new Logger('Import');
  /** Tests swap in a fake ClickUp. */
  fetchImpl: Fetch | undefined;
  delayMs = 650;
  private timer?: NodeJS.Timeout;
  readonly running = new Map<string, Promise<void>>();

  constructor(
    @Inject(DB_TOKEN) private db: DB,
    private access: AccessService,
    private rt: RealtimeGateway,
    private drive: DriveService,
  ) {}

  async onModuleInit() {
    // A restart (for example a new version going live) stops any import in progress.
    await this.db
      .update(schema.importJobs)
      .set({ status: 'interrupted', error: 'K-OS restarted while this was running. Press Sync now to carry on: nothing is duplicated.', finishedAt: new Date().toISOString() })
      .where(eq(schema.importJobs.status, 'running'))
      .catch(() => undefined);
    if (process.env.DISABLE_DIGEST === '1') return;
    this.timer = setInterval(() => void this.runAuto().catch((e) => this.log.error(e.message)), 5 * 60_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private importer(ws: string, actorId: string, token: string, onLog?: (l: string) => void) {
    if (!/^pk_[A-Za-z0-9_]+$/.test(token)) throw bad('Paste a ClickUp personal API token. It starts with pk_');
    const imp = new ClickUpImporter(this.db, ws, actorId, token, onLog, this.fetchImpl, this.delayMs, config().tz);
    if (!this.delayMs) imp.retryWaitsMs = [0, 0, 0]; // tests
    return imp;
  }

  async preview(me: MemberRow, token: unknown) {
    this.access.requireAdmin(me);
    try {
      return await this.importer(me.workspaceId, me.id, str(token, 200)).preview();
    } catch (e) {
      throw bad((e as Error).message);
    }
  }

  private async activeJob(ws: string) {
    const [j] = await this.db.select().from(schema.importJobs).where(and(eq(schema.importJobs.workspaceId, ws), eq(schema.importJobs.status, 'running'))).orderBy(desc(schema.importJobs.startedAt)).limit(1);
    if (!j) return null;
    const beat = Date.parse(j.heartbeatAt ?? j.startedAt);
    if (Date.now() - beat > STALE_MS && !this.running.has(j.id)) {
      await this.db.update(schema.importJobs).set({ status: 'interrupted', error: 'This stopped responding. Press Sync now to carry on: nothing is duplicated.', finishedAt: new Date().toISOString() }).where(eq(schema.importJobs.id, j.id));
      return null;
    }
    return j;
  }

  /** The wizard: import the chosen spaces, and remember the connection for Sync. */
  async start(me: MemberRow, raw: Record<string, unknown>) {
    this.access.requireAdmin(me);
    const token = str(raw.token, 200);
    const teamId = str(raw.teamId, 40);
    const spaceIds = Array.isArray(raw.spaceIds) ? raw.spaceIds.map((x) => String(x)).slice(0, 200) : [];
    if (!teamId || !spaceIds.length) throw bad('Choose a ClickUp workspace and at least one space');
    const running = await this.activeJob(me.workspaceId);
    if (running) throw bad('An import or sync is already running. Wait for it to finish.');
    const opts: ImportOptions = { teamId, spaceIds, includeClosed: raw.includeClosed !== false, includeComments: raw.includeComments !== false };
    if (raw.remember !== false && hasSecretKey()) {
      const values = {
        tokenSealed: seal(token),
        teamId,
        teamName: str(raw.teamName, 200),
        spaceIds,
        spaceNames: Array.isArray(raw.spaceNames) ? raw.spaceNames.map((x) => String(x).slice(0, 200)).slice(0, 200) : [],
        includeClosed: opts.includeClosed !== false,
        includeComments: opts.includeComments !== false,
        savedBy: me.id,
        updatedAt: new Date().toISOString(),
      };
      await this.db.insert(schema.clickupSync).values({ workspaceId: me.workspaceId, ...values }).onConflictDoUpdate({ target: schema.clickupSync.workspaceId, set: values });
    }
    return this.runJob(me.workspaceId, me.id, token, opts, 'import', me.id);
  }

  /** Sync now: what changed in ClickUp since the last sync (or everything again, when full). */
  async sync(me: MemberRow, full: boolean) {
    this.access.requireAdmin(me);
    return this.syncWorkspace(me.workspaceId, full, me.id);
  }

  private async syncWorkspace(ws: string, full: boolean, startedBy: string) {
    const [cfg] = await this.db.select().from(schema.clickupSync).where(eq(schema.clickupSync.workspaceId, ws));
    if (!cfg) throw bad('Connect ClickUp first: run an import below, and K-OS remembers the connection for Sync.');
    const running = await this.activeJob(ws);
    if (running) return { id: running.id, alreadyRunning: true };
    let token: string;
    try {
      token = open(cfg.tokenSealed);
    } catch {
      throw bad('The saved ClickUp token cannot be read. Connect ClickUp again below.');
    }
    const since = !full && cfg.lastSyncedAt ? Date.parse(cfg.lastSyncedAt) - OVERLAP_MS : undefined;
    return this.runJob(ws, cfg.savedBy, token, { teamId: cfg.teamId, spaceIds: cfg.spaceIds, allSpaces: cfg.allSpaces, includeClosed: cfg.includeClosed, includeComments: cfg.includeComments, updatedSince: since }, since ? 'sync' : 'full', startedBy);
  }

  private async runJob(ws: string, actorId: string, token: string, opts: ImportOptions, kind: Kind, startedBy: string) {
    const id = uid('job-');
    const startedAt = new Date().toISOString();
    await this.db.insert(schema.importJobs).values({ id, workspaceId: ws, status: 'running', kind, startedBy, startedAt, heartbeatAt: startedAt });
    const lines: string[] = [];
    let last = 0;
    const imp = this.importer(ws, actorId, token, (l) => {
      lines.push(l);
      void flush();
    });
    const flush = async (force = false) => {
      if (!force && Date.now() - last < 1500) return;
      last = Date.now();
      await this.db.update(schema.importJobs).set({ log: lines.slice(-400), progress: { ...imp.progress }, counts: { ...imp.counts }, heartbeatAt: new Date().toISOString() }).where(eq(schema.importJobs.id, id));
    };
    imp.onProgress = () => void flush();
    const job = (async () => {
      try {
        const c = await imp.run(opts);
        const changed = c.updated ?? 0;
        lines.push(kind === 'sync' ? `Done: ${c.tasks} new and ${changed} updated tasks, ${c.comments} new comments.` : `Finished: ${c.spaces} spaces, ${c.folders} folders, ${c.lists} lists, ${c.tasks} new and ${changed} updated tasks, ${c.comments} comments, ${c.members} new people.`);
        imp.progress.step = 'Finished';
        await this.db.update(schema.importJobs).set({ status: 'done', counts: c, progress: { ...imp.progress }, log: lines.slice(-400), finishedAt: new Date().toISOString() }).where(eq(schema.importJobs.id, id));
        await this.db.update(schema.clickupSync).set({ lastSyncedAt: startedAt }).where(and(eq(schema.clickupSync.workspaceId, ws), eq(schema.clickupSync.teamId, opts.teamId)));
      } catch (e) {
        this.log.error((e as Error).message);
        await this.db.update(schema.importJobs).set({ status: 'failed', error: (e as Error).message, counts: imp.counts, progress: { ...imp.progress }, log: lines.slice(-400), finishedAt: new Date().toISOString() }).where(eq(schema.importJobs.id, id));
      }
      this.running.delete(id);
      this.rt.emitStructure(ws);
      this.drive.kick(ws);
    })();
    this.running.set(id, job);
    return { id };
  }

  /** Compare K-OS with ClickUp (read-only). Runs as a job; the report is saved on it. */
  async audit(me: MemberRow) {
    this.access.requireAdmin(me);
    const ws = me.workspaceId;
    const [cfg] = await this.db.select().from(schema.clickupSync).where(eq(schema.clickupSync.workspaceId, ws));
    if (!cfg) throw bad('Connect ClickUp first');
    if (await this.activeJob(ws)) throw bad('A ClickUp job is running. Try again when it finishes.');
    const token = open(cfg.tokenSealed);
    const id = uid('job-');
    const startedAt = new Date().toISOString();
    await this.db.insert(schema.importJobs).values({ id, workspaceId: ws, status: 'running', kind: 'audit', startedBy: me.id, startedAt, heartbeatAt: startedAt });
    const lines: string[] = [];
    const imp = this.importer(ws, cfg.savedBy, token, (l) => {
      lines.push(`${new Date().toISOString().slice(11, 19)} ${l}`);
      save();
    });
    // Report progress every few seconds, also while waiting on ClickUp's rate limit.
    const save = () => void this.db.update(schema.importJobs).set({ progress: { ...imp.progress }, counts: { ...imp.counts }, log: lines.slice(-100), heartbeatAt: new Date().toISOString() }).where(eq(schema.importJobs.id, id)).catch((e: Error) => this.log.error(e.message));
    const beat = setInterval(save, 5000);
    imp.onProgress = () => undefined;
    const job = (async () => {
      try {
        this.log.log(`Audit ${id} started`);
        const report = await imp.audit(cfg.teamId, cfg.allSpaces ? null : cfg.spaceIds);
        report.duplicates = await this.duplicates(ws);
        clearInterval(beat);
        await this.db.update(schema.importJobs).set({ status: 'done', report, counts: { ...imp.counts }, log: lines.slice(-100), progress: { ...imp.progress, step: 'Finished' }, finishedAt: new Date().toISOString() }).where(eq(schema.importJobs.id, id));
        this.log.log(`Audit ${id} finished after ${imp.counts.requests} ClickUp requests`);
      } catch (e) {
        clearInterval(beat);
        this.log.error(`Audit ${id} failed: ${(e as Error).message}`);
        await this.db.update(schema.importJobs).set({ status: 'failed', error: (e as Error).message, log: lines.slice(-100), finishedAt: new Date().toISOString() }).where(eq(schema.importJobs.id, id));
      }
      this.running.delete(id);
    })();
    this.running.set(id, job);
    return { id };
  }

  /**
   * Copy every ClickUp Doc into the connected Google Drive as a Google Doc:
   *   K-OS / ClickUp Docs / <space> / <doc>   (archived docs under "ClickUp Docs / Archived")
   * Run again, it only rewrites docs that changed in ClickUp; each keeps its Drive link.
   */
  async docs(me: MemberRow) {
    this.access.requireAdmin(me);
    const ws = me.workspaceId;
    const [cfg] = await this.db.select().from(schema.clickupSync).where(eq(schema.clickupSync.workspaceId, ws));
    if (!cfg) throw bad('Connect ClickUp first');
    const acct = await this.drive.account(ws);
    if (!acct) throw bad('Connect Google Drive first (Drive in the menu).');
    if (await this.activeJob(ws)) throw bad('A ClickUp job is running. Try again when it finishes.');
    const token = open(cfg.tokenSealed);
    const id = uid('job-');
    const startedAt = new Date().toISOString();
    await this.db.insert(schema.importJobs).values({ id, workspaceId: ws, status: 'running', kind: 'docs', startedBy: me.id, startedAt, heartbeatAt: startedAt });
    const lines: string[] = [];
    const imp = this.importer(ws, cfg.savedBy, token, (l) => lines.push(`${new Date().toISOString().slice(11, 19)} ${l}`));
    const counts = { docs: 0, created: 0, updated: 0, unchanged: 0, failed: 0, pages: 0 };
    const progress = { listsDone: 0, listsTotal: 0, tasks: 0, step: 'Reading ClickUp Docs' };
    const save = () => void this.db.update(schema.importJobs).set({ progress: { ...progress }, counts: { ...counts, requests: imp.counts.requests }, log: lines.slice(-100), heartbeatAt: new Date().toISOString() }).where(eq(schema.importJobs.id, id)).catch(() => undefined);
    const beat = setInterval(save, 5000);
    const job = (async () => {
      try {
        const drive = await this.drive.client(acct);
        const docs = await imp.listDocs(cfg.teamId);
        counts.docs = docs.length;
        progress.listsTotal = docs.length;
        lines.push(`${docs.length} ClickUp Docs found (${docs.filter((d) => d.archived).length} archived).`);
        // Where each doc sits, from the K-OS copies of ClickUp's spaces, folders and lists.
        const [spaces, folders, lists] = await Promise.all([
          this.db.select().from(schema.spaces).where(eq(schema.spaces.workspaceId, ws)),
          this.db.select().from(schema.folders).where(eq(schema.folders.workspaceId, ws)),
          this.db.select().from(schema.lists).where(eq(schema.lists.workspaceId, ws)),
        ]);
        const taskRows = await this.db.select({ externalId: schema.tasks.externalId, name: schema.tasks.name, listId: schema.tasks.listId, key: schema.tasks.key }).from(schema.tasks).where(eq(schema.tasks.workspaceId, ws));
        const taskByExt = new Map(taskRows.filter((t) => t.externalId).map((t) => [t.externalId!, t]));
        const where = (p?: { id: string }) => {
          if (!p) return { space: 'Workspace', path: 'Workspace', task: undefined as (typeof taskRows)[number] | undefined };
          const e = `cu:${p.id}`;
          const task = taskByExt.get(e);
          const l = lists.find((x) => x.externalId === e) ?? (task ? lists.find((x) => x.id === task.listId) : undefined);
          const f = folders.find((x) => x.externalId === e) ?? (l?.folderId ? folders.find((x) => x.id === l.folderId) : undefined);
          const sp = spaces.find((x) => x.externalId === e) ?? spaces.find((x) => x.id === (l?.spaceId ?? f?.spaceId));
          const space = sp?.name ?? 'Workspace';
          return { space, path: [space, f?.name, l?.name, task ? `KR-${task.key} ${task.name}` : undefined].filter(Boolean).join(' / '), task };
        };
        const known = new Map((await this.db.select().from(schema.clickupDocs).where(eq(schema.clickupDocs.workspaceId, ws))).map((r) => [r.externalId, r]));
        const folderFor = async (names: string[]) => {
          let parent = acct.rootFolderId;
          for (let i = 0; i < names.length; i++) {
            const key = `folder:${names.slice(0, i + 1).join('/')}`;
            let row = known.get(key);
            if (!row?.driveId) {
              const driveId = await drive.createFolder(names[i].replace(/\//g, '-').slice(0, 200), parent);
              row = { id: uid('cd-'), workspaceId: ws, externalId: key, name: names[i], driveId, location: '', contentHash: null, archived: false, syncedAt: new Date().toISOString() };
              await this.db.insert(schema.clickupDocs).values(row).onConflictDoUpdate({ target: [schema.clickupDocs.workspaceId, schema.clickupDocs.externalId], set: { driveId } });
              known.set(key, row);
            }
            parent = row.driveId!;
          }
          return parent;
        };
        const { marked } = await import('marked');
        const esc = (x: string) => x.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
        for (const d of docs) {
          progress.step = d.name;
          progress.listsDone++;
          try {
            const pages = await imp.docPages(cfg.teamId, d.id);
            const parts: string[] = [];
            const walk = (ps: CuPage[], depth: number) => {
              for (const p of ps) {
                if (p.deleted) continue;
                counts.pages++;
                const only = pages.length === 1 && depth === 1 && (p.name ?? '') === d.name;
                if (!only && p.name) parts.push(`${'#'.repeat(Math.min(depth, 6))} ${p.name}`);
                if (p.content?.trim()) parts.push(p.content);
                if (p.pages?.length) walk(p.pages, depth + 1);
              }
            };
            walk(pages, 1);
            const loc = where(d.parent);
            // Docs made inside a task are usually just called "Doc": name them after their task.
            const plain = !d.name?.trim() || /^(doc|untitled)$/i.test(d.name.trim());
            const title = (loc.task && plain ? `KR-${loc.task.key} ${loc.task.name} - Doc` : d.name?.trim() || 'Untitled doc').slice(0, 250);
            const md = parts.join('\n\n');
            const hash = createHash('sha256').update(`${title}|${loc.path}|${d.archived}|${md}`).digest('hex');
            const prev = known.get(d.id);
            if (prev?.driveId && prev.contentHash === hash) {
              counts.unchanged++;
              continue;
            }
            const updated = d.date_updated ? new Date(Number(d.date_updated)).toISOString().slice(0, 10) : '';
            const html =
              `<html><head><meta charset="utf-8"></head><body>` +
              `<p><i>Copied from ClickUp Doc "${esc(d.name)}" in ${esc(loc.path)}${d.archived ? ' (archived in ClickUp)' : ''}${updated ? `, last changed in ClickUp on ${updated}` : ''}. K-OS updates this copy when the ClickUp Doc changes.</i></p>` +
              (await marked.parse(md || '_This doc has no content._')) +
              `</body></html>`;
            const folder = await folderFor(['ClickUp Docs', d.archived ? 'Archived' : loc.space]);
            let driveId: string;
            try {
              driveId = await drive.writeDoc(prev?.driveId ?? null, title, html, folder);
            } catch (e) {
              // The copy was removed in Drive: make a new one.
              if (prev?.driveId && (e as { status?: number }).status === 404) driveId = await drive.writeDoc(null, title, html, folder);
              else throw e;
            }
            const row = { name: title, driveId, location: loc.path, contentHash: hash, archived: !!d.archived, syncedAt: new Date().toISOString() };
            await this.db
              .insert(schema.clickupDocs)
              .values({ id: uid('cd-'), workspaceId: ws, externalId: d.id, ...row })
              .onConflictDoUpdate({ target: [schema.clickupDocs.workspaceId, schema.clickupDocs.externalId], set: row });
            if (prev?.driveId) counts.updated++;
            else counts.created++;
          } catch (e) {
            counts.failed++;
            lines.push(`${d.name}: ${(e as Error).message}`);
          }
        }
        clearInterval(beat);
        lines.push(`Done: ${counts.created} new, ${counts.updated} updated, ${counts.unchanged} unchanged${counts.failed ? `, ${counts.failed} failed` : ''}.`);
        progress.step = 'Finished';
        await this.db.update(schema.importJobs).set({ status: 'done', counts: { ...counts, requests: imp.counts.requests }, progress, log: lines.slice(-200), finishedAt: new Date().toISOString() }).where(eq(schema.importJobs.id, id));
      } catch (e) {
        clearInterval(beat);
        await this.db.update(schema.importJobs).set({ status: 'failed', error: (e as Error).message, counts, log: lines.slice(-200), finishedAt: new Date().toISOString() }).where(eq(schema.importJobs.id, id));
      }
      this.running.delete(id);
    })();
    this.running.set(id, job);
    return { id };
  }

  /**
   * Duplicate check. The database already refuses two copies of one ClickUp item; this also looks for
   * look-alikes: open tasks in the same list with the same name created in the same minute.
   */
  async duplicates(ws: string) {
    const rows = await this.db.select({ id: schema.tasks.id, listId: schema.tasks.listId, name: schema.tasks.name, createdAt: schema.tasks.createdAt, externalId: schema.tasks.externalId, deletedAt: schema.tasks.deletedAt }).from(schema.tasks).where(eq(schema.tasks.workspaceId, ws));
    const live = rows.filter((r) => !r.deletedAt);
    const byExt = new Map<string, number>();
    for (const r of live) if (r.externalId) byExt.set(r.externalId, (byExt.get(r.externalId) ?? 0) + 1);
    const sameItem = [...byExt.values()].filter((n) => n > 1).length;
    const look = new Map<string, string[]>();
    for (const r of live) {
      const k = `${r.listId}|${r.name.trim().toLowerCase()}|${r.createdAt.slice(0, 16)}`;
      look.set(k, [...(look.get(k) ?? []), r.id]);
    }
    const lookAlikes = [...look.values()].filter((ids) => ids.length > 1);
    return { tasks: live.length, sameClickUpItem: sameItem, lookAlikeGroups: lookAlikes.length, examples: lookAlikes.slice(0, 20) };
  }

  /** Scheduled syncs: every few minutes, start any that are due. */
  async runAuto() {
    const cfgs = await this.db.select().from(schema.clickupSync);
    for (const c of cfgs) {
      const every = AUTO_MS[c.auto] ?? 0;
      if (!every) continue;
      if (c.lastSyncedAt && Date.now() - Date.parse(c.lastSyncedAt) < every) continue;
      if (await this.activeJob(c.workspaceId)) continue;
      try {
        await this.syncWorkspace(c.workspaceId, false, 'auto');
      } catch (e) {
        this.log.error(`Auto sync: ${(e as Error).message}`);
      }
    }
  }

  async job(me: MemberRow, id: string) {
    this.access.requireAdmin(me);
    const [j] = await this.db.select().from(schema.importJobs).where(eq(schema.importJobs.id, id));
    if (!j || j.workspaceId !== me.workspaceId) throw notFound('Import not found');
    return j;
  }

  /** Everything the status indicator and the Sync panel need. */
  async status(me: MemberRow) {
    this.access.requireAdmin(me);
    const ws = me.workspaceId;
    await this.activeJob(ws); // marks a stuck job as interrupted
    const [cfg] = await this.db.select().from(schema.clickupSync).where(eq(schema.clickupSync.workspaceId, ws));
    const jobs = await this.db.select().from(schema.importJobs).where(eq(schema.importJobs.workspaceId, ws)).orderBy(desc(schema.importJobs.startedAt)).limit(10);
    const [latest, ...rest] = jobs;
    const brief = (j: (typeof jobs)[number]) => ({ id: j.id, status: j.status, kind: j.kind, startedBy: j.startedBy, startedAt: j.startedAt, finishedAt: j.finishedAt, counts: j.counts, error: j.error });
    return {
      canSave: hasSecretKey(),
      connection: cfg
        ? { teamName: cfg.teamName, allSpaces: cfg.allSpaces, spaceNames: cfg.spaceNames, spaceCount: cfg.spaceIds.length, includeClosed: cfg.includeClosed, includeComments: cfg.includeComments, auto: cfg.auto, lastSyncedAt: cfg.lastSyncedAt, savedBy: cfg.savedBy }
        : null,
      latest: latest ? { ...brief(latest), progress: latest.progress, heartbeatAt: latest.heartbeatAt, log: latest.log.slice(-80) } : null,
      recent: rest.map(brief),
    };
  }

  async settings(me: MemberRow, raw: Record<string, unknown>) {
    this.access.requireAdmin(me);
    const auto = String(raw.auto ?? '');
    if (!(auto in AUTO_MS)) throw bad('Choose off, hourly, 3h or daily');
    const r = await this.db.update(schema.clickupSync).set({ auto: auto as keyof typeof AUTO_MS, updatedAt: new Date().toISOString() }).where(eq(schema.clickupSync.workspaceId, me.workspaceId)).returning({ ws: schema.clickupSync.workspaceId });
    if (!r.length) throw bad('Connect ClickUp first');
    return { ok: true };
  }

  /** Forget the saved token and spaces. What was imported stays. */
  async disconnect(me: MemberRow) {
    this.access.requireAdmin(me);
    await this.db.delete(schema.clickupSync).where(eq(schema.clickupSync.workspaceId, me.workspaceId));
    return { ok: true };
  }
}
