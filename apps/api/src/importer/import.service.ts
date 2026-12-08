import { Inject, Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { schema, type DB } from '../db';
import { DB_TOKEN, bad, config, notFound, str, type MemberRow } from '../core/base';
import { AccessService } from '../core/access.service';
import { RealtimeGateway } from '../core/realtime.gateway';
import { ClickUpImporter, type Fetch } from './clickup';
import { DriveService } from '../drive/drive.service';
import { uid } from '../domain/logic';

@Injectable()
export class ImportService {
  private log = new Logger('Import');
  /** Tests swap in a fake ClickUp. */
  fetchImpl: Fetch | undefined;
  delayMs = 650;

  constructor(
    @Inject(DB_TOKEN) private db: DB,
    private access: AccessService,
    private rt: RealtimeGateway,
    private drive: DriveService,
  ) {}

  private importer(me: MemberRow, token: string, onLog?: (l: string) => void) {
    if (!/^pk_[A-Za-z0-9_]+$/.test(token)) throw bad('Paste a ClickUp personal API token. It starts with pk_');
    return new ClickUpImporter(this.db, me.workspaceId, me.id, token, onLog, this.fetchImpl, this.delayMs, config().tz);
  }

  async preview(me: MemberRow, token: unknown) {
    this.access.requireAdmin(me);
    try {
      return await this.importer(me, str(token, 200)).preview();
    } catch (e) {
      throw bad((e as Error).message);
    }
  }

  async start(me: MemberRow, raw: Record<string, unknown>) {
    this.access.requireAdmin(me);
    const token = str(raw.token, 200);
    const teamId = str(raw.teamId, 40);
    const spaceIds = Array.isArray(raw.spaceIds) ? raw.spaceIds.map((x) => String(x)).slice(0, 200) : [];
    if (!teamId || !spaceIds.length) throw bad('Choose a ClickUp workspace and at least one space');
    const id = uid('job-');
    await this.db.insert(schema.importJobs).values({ id, workspaceId: me.workspaceId, status: 'running' });
    const lines: string[] = [];
    let last = 0;
    const flush = async (force = false) => {
      if (!force && Date.now() - last < 1500) return;
      last = Date.now();
      await this.db.update(schema.importJobs).set({ log: lines.slice(-400) }).where(eq(schema.importJobs.id, id));
    };
    const imp = this.importer(me, token, (l) => {
      lines.push(l);
      void flush();
    });
    const job = (async () => {
      try {
        const counts = await imp.run({ teamId, spaceIds, includeClosed: raw.includeClosed !== false, includeComments: raw.includeComments !== false });
        lines.push(`Finished: ${counts.spaces} spaces, ${counts.folders} folders, ${counts.lists} lists, ${counts.tasks} tasks, ${counts.comments} comments, ${counts.members} new people.`);
        await this.db.update(schema.importJobs).set({ status: 'done', counts, log: lines.slice(-400), finishedAt: new Date().toISOString() }).where(eq(schema.importJobs.id, id));
      } catch (e) {
        this.log.error((e as Error).message);
        await this.db.update(schema.importJobs).set({ status: 'failed', error: (e as Error).message, counts: imp.counts, log: lines.slice(-400), finishedAt: new Date().toISOString() }).where(eq(schema.importJobs.id, id));
      }
      this.rt.emitStructure(me.workspaceId);
      this.drive.kick(me.workspaceId);
    })();
    this.running.set(id, job);
    return { id };
  }

  readonly running = new Map<string, Promise<void>>();

  async job(me: MemberRow, id: string) {
    this.access.requireAdmin(me);
    const [j] = await this.db.select().from(schema.importJobs).where(eq(schema.importJobs.id, id));
    if (!j || j.workspaceId !== me.workspaceId) throw notFound('Import not found');
    return j;
  }
}
