import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { schema, type DB } from '../db';
import { DB_TOKEN, bad, config, notFound, str, type MemberRow } from '../core/base';
import { AccessService } from '../core/access.service';
import { RealtimeGateway } from '../core/realtime.gateway';
import { ClickUpImporter, type Fetch, type ImportOptions } from './clickup';
import { DriveService } from '../drive/drive.service';
import { hasSecretKey, open, seal } from '../core/secrets';
import { uid } from '../domain/logic';

type Kind = 'import' | 'sync' | 'full' | 'audit';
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
    return new ClickUpImporter(this.db, ws, actorId, token, onLog, this.fetchImpl, this.delayMs, config().tz);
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
