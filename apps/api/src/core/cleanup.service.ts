import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { schema, type DB } from '../db';
import { DB_TOKEN, bad, notFound, type MemberRow } from './base';
import { AccessService, type LocType } from './access.service';
import { RealtimeGateway } from './realtime.gateway';
import { statusesForList, uid } from '../domain/logic';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Close old open tasks in a space, folder or list in one go: quietly (no notifications), each dated to its
 * own due date (or creation date) so this week's numbers are not affected, and recorded so it can be undone.
 */
@Injectable()
export class CleanupService {
  constructor(
    @Inject(DB_TOKEN) private db: DB,
    private access: AccessService,
    private rt: RealtimeGateway,
  ) {}

  /**
   * Which open tasks a clean-up covers. Rules:
   * - date (default): due date, or created date if none, before `before`
   * - overdue: has a due date before `before`
   * - empty: no assignee, no due date, no description, no custom field values, no checklist, no comments, files,
   *   time or subtasks, and no history beyond being created or imported; created before `before`
   * - notes: like empty, but it has a description (for review, never closed in bulk)
   */
  private async plan(me: MemberRow, raw: Record<string, unknown>) {
    this.access.requireAdmin(me);
    const kind = String(raw.kind) as LocType | 'workspace';
    const id = String(raw.id ?? '');
    const before = String(raw.before ?? '');
    const rule = String(raw.rule ?? 'date') as 'date' | 'overdue' | 'empty' | 'notes';
    if (!['space', 'folder', 'list', 'workspace'].includes(kind)) throw bad('Choose a space, folder or list');
    if (!['date', 'overdue', 'empty', 'notes'].includes(rule)) throw bad('Unknown clean-up rule');
    if (!DATE.test(before)) throw bad('Give a date in the form YYYY-MM-DD');
    const ctx = await this.access.load(me);
    if (kind === 'workspace') {
      if (me.role !== 'owner') throw bad('Only the owner can clean up the whole workspace');
    } else this.access.require(ctx, kind, id, 'full');
    const lists = ctx.lists.filter((l) => (kind === 'workspace' ? true : kind === 'list' ? l.id === id : kind === 'folder' ? l.folderId === id : l.spaceId === id));
    type Row = { id: string; listId: string; statusId: string; closedAt: string | null; statusChangedAt: string | null; when: string; to: string; parentId: string | null; assigned: boolean; name: string; description: string; createdAt: string; createdBy: string; key: number };
    const name = kind === 'workspace' ? 'the whole workspace' : kind === 'list' ? lists[0]?.name ?? '' : kind === 'folder' ? ctx.folders.find((f) => f.id === id)?.name ?? '' : ctx.spaces.find((s) => s.id === id)?.name ?? '';
    if (!lists.length) return { kind, id, before, rule, name, tasks: [] as Row[] };
    const target = new Map<string, string>();
    const open = new Map<string, Set<string>>();
    for (const l of lists) {
      const sts = statusesForList(ctx, l.id);
      const to = sts.find((s) => s.group === 'done') ?? sts.find((s) => s.group === 'closed');
      if (!to) continue;
      target.set(l.id, to.id);
      open.set(l.id, new Set(sts.filter((s) => s.group !== 'done' && s.group !== 'closed').map((s) => s.id)));
    }
    const listIds = [...target.keys()];
    const rows = (
      await Promise.all(
        Array.from({ length: Math.ceil(listIds.length / 500) }, (_, i) =>
          this.db
            .select({ id: schema.tasks.id, key: schema.tasks.key, name: schema.tasks.name, description: schema.tasks.description, listId: schema.tasks.listId, statusId: schema.tasks.statusId, closedAt: schema.tasks.closedAt, statusChangedAt: schema.tasks.statusChangedAt, dueDate: schema.tasks.dueDate, startDate: schema.tasks.startDate, createdAt: schema.tasks.createdAt, createdBy: schema.tasks.createdBy, parentId: schema.tasks.parentId, assignees: schema.tasks.assignees, fields: schema.tasks.fields, checklist: schema.tasks.checklist })
            .from(schema.tasks)
            .where(and(inArray(schema.tasks.listId, listIds.slice(i * 500, i * 500 + 500)), isNull(schema.tasks.deletedAt))),
        ),
      )
    ).flat();
    let openRows = rows.filter((r) => !!open.get(r.listId)?.has(r.statusId));
    if (rule === 'empty' || rule === 'notes') {
      const blank = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);
      openRows = openRows.filter((r) => !r.assignees.length && !r.dueDate && !r.checklist.length && Object.values(r.fields ?? {}).every(blank) && r.createdAt.slice(0, 10) < before);
      openRows = openRows.filter((r) => (rule === 'empty' ? !r.description.trim() : !!r.description.trim()));
      // Anything that happened on the task rules it out: comments, files, time, subtasks, or history beyond its creation.
      const ids = openRows.map((r) => r.id);
      const busy = new Set<string>();
      for (let i = 0; i < ids.length; i += 5000) {
        const part = ids.slice(i, i + 5000);
        const [c, a, t, k, h] = await Promise.all([
          this.db.selectDistinct({ id: schema.comments.taskId }).from(schema.comments).where(inArray(schema.comments.taskId, part)),
          this.db.selectDistinct({ id: schema.attachments.taskId }).from(schema.attachments).where(and(inArray(schema.attachments.taskId, part), isNull(schema.attachments.deletedAt))),
          this.db.selectDistinct({ id: schema.timeEntries.taskId }).from(schema.timeEntries).where(inArray(schema.timeEntries.taskId, part)),
          this.db.selectDistinct({ id: schema.tasks.parentId }).from(schema.tasks).where(and(inArray(schema.tasks.parentId, part), isNull(schema.tasks.deletedAt))),
          this.db
            .selectDistinct({ id: schema.activity.taskId })
            .from(schema.activity)
            .where(and(inArray(schema.activity.taskId, part), sql`${schema.activity.text} not like 'created this task%' and ${schema.activity.text} not like 'imported this task%'`)),
        ]);
        for (const x of [...c, ...a, ...t, ...k, ...h]) if (x.id) busy.add(x.id);
      }
      openRows = openRows.filter((r) => !busy.has(r.id));
    }
    const tasks: Row[] = openRows
      .map((r) => ({ ...r, when: rule === 'empty' || rule === 'notes' ? r.createdAt.slice(0, 10) : r.dueDate ?? r.createdAt.slice(0, 10), to: target.get(r.listId)!, assigned: r.assignees.length > 0 }))
      .filter((r) => (rule === 'overdue' ? !!r.dueDate && r.dueDate < before : r.when < before));
    return { kind, id, before, rule, name, tasks };
  }

  /** Note-only tasks (rule "notes"), with their text, to review before deciding. */
  async notes(me: MemberRow, raw: Record<string, unknown>) {
    const p = await this.plan(me, { ...raw, rule: 'notes' });
    const ctx = await this.access.load(me);
    const where = (listId: string) => {
      const l = ctx.lists.find((x) => x.id === listId);
      const f = l?.folderId ? ctx.folders.find((x) => x.id === l.folderId)?.name : null;
      return [ctx.spaces.find((x) => x.id === l?.spaceId)?.name, f, l?.name].filter(Boolean).join(' / ');
    };
    return p.tasks.map((t) => ({ id: t.id, key: t.key, name: t.name, description: t.description, where: where(t.listId), createdAt: t.createdAt.slice(0, 10), createdBy: t.createdBy, parent: !!t.parentId }));
  }

  /** How many tasks a clean-up would close, before doing it. */
  async preview(me: MemberRow, raw: Record<string, unknown>) {
    const p = await this.plan(me, raw);
    const whens = p.tasks.map((t) => t.when).sort();
    return { count: p.tasks.length, subtasks: p.tasks.filter((t) => t.parentId).length, assigned: p.tasks.filter((t) => t.assigned).length, oldest: whens[0] ?? null, newest: whens.at(-1) ?? null };
  }

  async run(me: MemberRow, raw: Record<string, unknown>) {
    // Note-only tasks close only list by list, after someone has looked at that list and said so.
    if (raw.rule === 'notes' && !(raw.kind === 'list' && raw.reviewed === true)) throw bad('Note-only tasks are closed one list at a time, after the list has been reviewed');
    const p = await this.plan(me, raw);
    if (!p.tasks.length) return { id: null, count: 0 };
    const batchId = uid('bc-');
    const label =
      p.rule === 'overdue' ? `marked done in a clean-up: overdue since before ${p.before}` : p.rule === 'empty' ? 'marked done in a clean-up: an empty task (no assignee, date, notes or activity)' : p.rule === 'notes' ? 'marked done after a review of note-only tasks in this list' : `marked done in a clean-up of old open tasks in ${p.name}`;
    await this.db.transaction(async (tx) => {
      await tx.insert(schema.bulkChanges).values({
        id: batchId,
        workspaceId: me.workspaceId,
        actorId: me.id,
        label: p.rule === 'overdue' ? `${p.tasks.length} tasks overdue since before ${p.before} in ${p.name}` : p.rule === 'empty' ? `${p.tasks.length} empty tasks created before ${p.before} in ${p.name}` : p.rule === 'notes' ? `${p.tasks.length} reviewed note-only tasks in ${p.name}` : `${p.tasks.length} open tasks in ${p.name} from before ${p.before}`,
        changes: p.tasks.map((t) => ({ taskId: t.id, statusId: t.statusId, closedAt: t.closedAt, statusChangedAt: t.statusChangedAt, to: t.to })),
      });
      // Group by the status it moves to and the day it is dated to, so it is a few statements, not thousands.
      const groups = new Map<string, string[]>();
      for (const t of p.tasks) {
        const k = `${t.to}|${t.when}`;
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k)!.push(t.id);
      }
      for (const [k, ids] of groups) {
        const [to, when] = k.split('|');
        const at = `${when}T12:00:00+07:00`;
        for (let i = 0; i < ids.length; i += 2000) {
          await tx.update(schema.tasks).set({ statusId: to, closedAt: at, statusChangedAt: at }).where(inArray(schema.tasks.id, ids.slice(i, i + 2000)));
        }
      }
      const now = new Date().toISOString();
      for (let i = 0; i < p.tasks.length; i += 2000) {
        await tx.insert(schema.activity).values(p.tasks.slice(i, i + 2000).map((t) => ({ id: uid('a-'), workspaceId: me.workspaceId, taskId: t.id, actorId: me.id, text: label, at: now })));
      }
    });
    // Open apps pick up the changes (only what changed).
    this.rt.emitStructure(me.workspaceId);
    return { id: batchId, count: p.tasks.length };
  }

  async undo(me: MemberRow, id: string) {
    this.access.requireAdmin(me);
    const [b] = await this.db.select().from(schema.bulkChanges).where(and(eq(schema.bulkChanges.id, id), eq(schema.bulkChanges.workspaceId, me.workspaceId)));
    if (!b) throw notFound('Clean-up not found');
    if (b.undoneAt) throw bad('This clean-up was already undone');
    let restored = 0;
    await this.db.transaction(async (tx) => {
      const now = new Date().toISOString();
      for (const c of b.changes) {
        // Only tasks nobody has touched since: still in the status the clean-up gave them.
        const r = await tx
          .update(schema.tasks)
          .set({ statusId: c.statusId, closedAt: c.closedAt, statusChangedAt: c.statusChangedAt })
          .where(and(eq(schema.tasks.id, c.taskId), eq(schema.tasks.statusId, c.to)))
          .returning({ id: schema.tasks.id });
        if (r.length) {
          restored++;
          await tx.insert(schema.activity).values({ id: uid('a-'), workspaceId: me.workspaceId, taskId: c.taskId, actorId: me.id, text: 'undid the clean-up: reopened this task', at: now });
        }
      }
      await tx.update(schema.bulkChanges).set({ undoneAt: sql`now()` }).where(eq(schema.bulkChanges.id, id));
    });
    this.rt.emitStructure(me.workspaceId);
    return { restored, of: b.changes.length };
  }

  async list(me: MemberRow) {
    this.access.requireAdmin(me);
    const rows = await this.db.select().from(schema.bulkChanges).where(eq(schema.bulkChanges.workspaceId, me.workspaceId));
    return rows.map((r) => ({ id: r.id, label: r.label, count: r.changes.length, at: r.at, undoneAt: r.undoneAt, actorId: r.actorId })).sort((a, b) => b.at.localeCompare(a.at));
  }
}
