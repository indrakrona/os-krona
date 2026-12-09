import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { schema, type DB } from '../db';
import { DB_TOKEN, bad, forbidden, notFound, str, type MemberRow } from './base';
import { AccessService } from './access.service';
import { DataService } from './data.service';
import { TasksService } from './tasks.service';
import { uid } from '../domain/logic';

const minutesBetween = (a: string, b: string) => Math.max(1, Math.round((Date.parse(b) - Date.parse(a)) / 60000));

/**
 * Time tracking: one running timer per person (starting another stops it), plus entries added by hand.
 * Team members track time; guests (clients, freelancers on view access) do not.
 */
@Injectable()
export class TimeService {
  constructor(
    @Inject(DB_TOKEN) private db: DB,
    private access: AccessService,
    private data: DataService,
    private tasks: TasksService,
  ) {}

  private async taskFor(me: MemberRow, taskId: string) {
    if (me.role === 'guest') throw forbidden('Guests do not track time');
    const row = await this.data.taskRow(taskId);
    if (!row || row.workspaceId !== me.workspaceId) throw notFound('Task not found');
    this.access.require(await this.access.load(me), 'list', row.listId, 'view');
    return row;
  }

  async running(me: MemberRow) {
    const [r] = await this.db.select().from(schema.timeEntries).where(and(eq(schema.timeEntries.memberId, me.id), isNull(schema.timeEntries.endedAt)));
    return r ? { id: r.id, taskId: r.taskId, startedAt: r.startedAt } : null;
  }

  private async stopRunning(me: MemberRow) {
    const r = await this.running(me);
    if (!r) return null;
    const now = new Date().toISOString();
    await this.db.update(schema.timeEntries).set({ endedAt: now, minutes: minutesBetween(r.startedAt, now) }).where(eq(schema.timeEntries.id, r.id));
    await this.tasks.broadcast(r.taskId);
    return r.taskId;
  }

  async start(me: MemberRow, taskId: string) {
    await this.taskFor(me, taskId);
    await this.stopRunning(me);
    const id = uid('te-');
    const startedAt = new Date().toISOString();
    await this.db.insert(schema.timeEntries).values({ id, workspaceId: me.workspaceId, taskId, memberId: me.id, startedAt });
    return { id, taskId, startedAt };
  }

  async stop(me: MemberRow) {
    const taskId = await this.stopRunning(me);
    return { ok: true, taskId };
  }

  /** Add time by hand, for example "2h 30m on Monday". */
  async add(me: MemberRow, taskId: string, raw: Record<string, unknown>) {
    await this.taskFor(me, taskId);
    const minutes = Math.round(Number(raw.minutes));
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 24 * 60) throw bad('Enter between 1 minute and 24 hours');
    const date = str(raw.date, 10);
    const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : new Date().toISOString().slice(0, 10);
    const startedAt = new Date(`${day}T09:00:00+07:00`).toISOString();
    await this.db.insert(schema.timeEntries).values({ id: uid('te-'), workspaceId: me.workspaceId, taskId, memberId: me.id, startedAt, endedAt: startedAt, minutes, note: str(raw.note, 200).trim() });
    await this.tasks.broadcast(taskId);
    return { ok: true };
  }

  async list(me: MemberRow, taskId: string) {
    await this.taskFor(me, taskId);
    const rows = await this.db.select().from(schema.timeEntries).where(eq(schema.timeEntries.taskId, taskId)).orderBy(desc(schema.timeEntries.startedAt)).limit(200);
    return rows.map((r) => ({ id: r.id, memberId: r.memberId, startedAt: r.startedAt, minutes: r.endedAt ? r.minutes : null, note: r.note, running: !r.endedAt }));
  }

  async remove(me: MemberRow, id: string) {
    const [r] = await this.db.select().from(schema.timeEntries).where(and(eq(schema.timeEntries.id, id), eq(schema.timeEntries.workspaceId, me.workspaceId)));
    if (!r) throw notFound('Time entry not found');
    if (r.memberId !== me.id && me.role !== 'owner' && me.role !== 'admin') throw forbidden('You can remove your own time');
    await this.db.delete(schema.timeEntries).where(eq(schema.timeEntries.id, id));
    await this.tasks.broadcast(r.taskId);
    return { ok: true };
  }

  /** Total finished minutes per task, for task details. */
  async totals(taskIds: string[]) {
    if (!taskIds.length) return new Map<string, number>();
    const rows = await this.db.select({ taskId: schema.timeEntries.taskId, minutes: schema.timeEntries.minutes }).from(schema.timeEntries).where(inArray(schema.timeEntries.taskId, taskIds));
    const m = new Map<string, number>();
    for (const r of rows) m.set(r.taskId, (m.get(r.taskId) ?? 0) + r.minutes);
    return m;
  }
}
