import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, ilike, inArray, isNull, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { schema, type DB } from '../db';
import { DB_TOKEN, bad, notFound, str, type MemberRow } from '../core/base';
import { AccessService, type Ctx } from '../core/access.service';
import { DataService } from '../core/data.service';
import { TasksService } from '../core/tasks.service';
import { TimeService } from '../core/time.service';
import { statusesForList } from '../domain/logic';
import { Presenter } from './present';

const DONE = ['done', 'closed'];

/**
 * The public API (/api/v1). It acts as the person behind the API key and goes through the same checks,
 * history and notifications as the app, so nothing done here is hidden from the team.
 */
@Injectable()
export class ApiV1Service {
  constructor(
    @Inject(DB_TOKEN) private db: DB,
    private access: AccessService,
    private data: DataService,
    private tasks: TasksService,
    private time: TimeService,
  ) {}

  private async view(me: MemberRow) {
    const ctx = await this.access.load(me);
    const members = await this.db.select().from(schema.members).where(eq(schema.members.workspaceId, me.workspaceId));
    return { ctx, members, p: new Presenter(ctx, members) };
  }

  private visibleLists(ctx: Ctx) {
    return ctx.lists.filter((l) => this.access.level(ctx, 'list', l.id));
  }

  async me(me: MemberRow) {
    const [ws] = await this.db.select().from(schema.workspaces).where(eq(schema.workspaces.id, me.workspaceId));
    return { id: me.id, name: me.name, email: me.email, role: me.role, workspace: { id: ws.id, name: ws.name } };
  }

  async people(me: MemberRow) {
    const rows = await this.db.select().from(schema.members).where(and(eq(schema.members.workspaceId, me.workspaceId), isNull(schema.members.mergedInto)));
    return { people: rows.filter((m) => m.status !== 'removed').map((m) => ({ id: m.id, name: m.name, email: m.email, role: m.role, title: m.title, status: m.status })) };
  }

  /** Every space, folder and list this person can open, nested. */
  async spaces(me: MemberRow, includeArchived: boolean) {
    const { ctx, p } = await this.view(me);
    const lists = this.visibleLists(ctx).filter((l) => includeArchived || !l.archived);
    const listOut = (l: (typeof lists)[number]) => ({ id: l.id, name: l.name, isPrivate: l.isPrivate, archived: !!l.archived, statuses: p.statuses(l.id) });
    return {
      spaces: ctx.spaces
        .filter((s) => this.access.visible(ctx, 'space', s.id) && (includeArchived || !s.archived))
        .sort((a, b) => a.position - b.position)
        .map((s) => ({
          id: s.id,
          name: s.name,
          isPrivate: s.isPrivate,
          archived: !!s.archived,
          folders: ctx.folders
            .filter((f) => f.spaceId === s.id && this.access.visible(ctx, 'folder', f.id) && (includeArchived || !f.archived))
            .sort((a, b) => a.position - b.position)
            .map((f) => ({ id: f.id, name: f.name, isPrivate: f.isPrivate, archived: !!f.archived, lists: lists.filter((l) => l.folderId === f.id).sort((a, b) => a.position - b.position).map(listOut) })),
          lists: lists.filter((l) => l.spaceId === s.id && !l.folderId).sort((a, b) => a.position - b.position).map(listOut),
        })),
    };
  }

  async list(me: MemberRow, id: string) {
    const { ctx, p } = await this.view(me);
    const l = this.visibleLists(ctx).find((x) => x.id === id);
    if (!l) throw notFound('No list with that id that you can open');
    return { id: l.id, name: l.name, ...p.location(l.id), isPrivate: l.isPrivate, archived: !!l.archived, statuses: p.statuses(l.id), fields: l.fields };
  }

  /** Tasks, newest first; or, with updatedSince, in the order they changed, for keeping another system in step. */
  async findTasks(me: MemberRow, q: Record<string, string | undefined>) {
    const { ctx, members, p } = await this.view(me);
    let lists = this.visibleLists(ctx);
    if (q.list) lists = lists.filter((l) => l.id === q.list);
    if (q.folder) lists = lists.filter((l) => l.folderId === q.folder);
    if (q.space) lists = lists.filter((l) => l.spaceId === q.space);
    const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 200);
    const offset = Math.max(Number(q.cursor) || 0, 0);
    if (!lists.length) return { tasks: [], nextCursor: null };
    const where: (SQL | undefined)[] = [inArray(schema.tasks.listId, lists.map((l) => l.id)), isNull(schema.tasks.deletedAt)];
    const status = q.status ?? 'all';
    if (!['open', 'done', 'all'].includes(status)) throw bad('status is open, done or all');
    if (status !== 'all') {
      const done = [...new Set(lists.flatMap((l) => statusesForList(ctx, l.id).filter((s) => DONE.includes(s.group)).map((s) => s.id)))];
      where.push(status === 'done' ? (done.length ? inArray(schema.tasks.statusId, done) : sql`false`) : done.length ? notInArray(schema.tasks.statusId, done) : undefined);
    }
    if (q.includeArchived !== 'true') where.push(eq(schema.tasks.archived, false));
    if (q.assignee) where.push(sql`${schema.tasks.assignees} @> ${JSON.stringify([this.personId(me, members, q.assignee)])}::jsonb`);
    if (q.updatedSince) {
      if (Number.isNaN(Date.parse(q.updatedSince))) throw bad('updatedSince is a date and time, such as 2026-12-01T00:00:00Z');
      where.push(gt(schema.tasks.changedAt, new Date(q.updatedSince).toISOString()));
    }
    if (q.dueBefore) where.push(sql`${schema.tasks.dueDate} < ${q.dueBefore}`);
    if (q.q?.trim()) {
      const like = `%${q.q.trim().slice(0, 100).replace(/[\\%_]/g, (c) => '\\' + c)}%`;
      where.push(or(ilike(schema.tasks.name, like), ilike(schema.tasks.description, like)));
    }
    const rows = await this.db
      .select()
      .from(schema.tasks)
      .where(and(...where))
      .orderBy(...(q.updatedSince ? [asc(schema.tasks.changedAt), asc(schema.tasks.id)] : [desc(schema.tasks.key)]))
      .limit(limit + 1)
      .offset(offset);
    const more = rows.length > limit;
    const tasks = await this.data.tasksWithDetail(rows.slice(0, limit), { light: true });
    return { tasks: tasks.map((t) => p.task(t)), nextCursor: more ? String(offset + limit) : null };
  }

  async getTask(me: MemberRow, ref: string) {
    const id = await this.taskId(me, ref);
    const t = await this.data.taskFor(me, id);
    if (!t) throw notFound(`No task ${ref} that you can open`);
    const { p } = await this.view(me);
    return p.task(t, true);
  }

  async createTask(me: MemberRow, body: Record<string, unknown>) {
    const listId = str(body.list ?? body.listId, 64);
    if (!listId) throw bad('Say which list: "list" is the list id (see GET /api/v1/spaces)');
    if (!str(body.name, 500).trim()) throw bad('A task needs a name');
    const raw = await this.toRaw(me, listId, body);
    if (body.parent) raw.parentId = await this.taskId(me, str(body.parent, 64));
    const t = await this.tasks.create(me, { ...raw, listId });
    return this.getTask(me, t!.id);
  }

  async updateTask(me: MemberRow, ref: string, body: Record<string, unknown>) {
    const id = await this.taskId(me, ref);
    let row = await this.data.taskRow(id);
    if (!row) throw notFound();
    const to = str(body.list ?? body.listId, 64);
    if (to && to !== row.listId) {
      await this.tasks.move(me, id, to);
      row = (await this.data.taskRow(id))!;
    }
    const raw = await this.toRaw(me, row.listId, body);
    if (Object.keys(raw).length) await this.tasks.update(me, id, raw);
    return this.getTask(me, id);
  }

  async deleteTask(me: MemberRow, ref: string) {
    await this.tasks.remove(me, await this.taskId(me, ref));
    return { ok: true };
  }

  async comment(me: MemberRow, ref: string, body: Record<string, unknown>) {
    const id = await this.taskId(me, ref);
    const before = new Set((await this.data.task(id))?.comments.map((c) => c.id));
    const t = await this.tasks.comment(me, id, body.body);
    const c = t!.comments.find((x) => !before.has(x.id));
    const { p } = await this.view(me);
    return c ? p.comment(c) : { ok: true };
  }

  async timeEntries(me: MemberRow, ref: string) {
    const id = await this.taskId(me, ref);
    const { p } = await this.view(me);
    return { entries: (await this.time.list(me, id)).map((e) => ({ id: e.id, person: p.person(e.memberId), startedAt: e.startedAt, minutes: e.minutes, note: e.note, running: e.running })) };
  }

  async addTime(me: MemberRow, ref: string, body: Record<string, unknown>) {
    const id = await this.taskId(me, ref);
    await this.time.add(me, id, body);
    return this.timeEntries(me, id);
  }

  // ---- Turning API words into K-OS values ----

  /** "KR-123", "123" or a task id → the task id, if this person can open it. */
  private async taskId(me: MemberRow, ref: string) {
    const r = ref.trim();
    const m = r.match(/^(?:KR-?)?(\d+)$/i);
    const [row] = await this.db
      .select({ id: schema.tasks.id })
      .from(schema.tasks)
      .where(and(eq(schema.tasks.workspaceId, me.workspaceId), isNull(schema.tasks.deletedAt), m ? eq(schema.tasks.key, Number(m[1])) : eq(schema.tasks.id, r.slice(0, 64))));
    if (!row || !(await this.data.taskFor(me, row.id))) throw notFound(`No task ${ref} that you can open`);
    return row.id;
  }

  private personId(me: MemberRow, members: MemberRow[], ref: string) {
    const r = ref.trim().toLowerCase();
    if (r === 'me') return me.id;
    const m = members.find((x) => x.id === ref.trim() || x.email?.toLowerCase() === r);
    if (!m || m.status === 'removed') throw bad(`Nobody in K-OS with the id or email "${ref}"`);
    return m.id;
  }

  private async toRaw(me: MemberRow, listId: string, body: Record<string, unknown>) {
    const raw: Record<string, unknown> = {};
    for (const k of ['name', 'description', 'priority', 'startDate', 'dueDate', 'tags', 'fields'] as const) if (k in body) raw[k] = body[k];
    if ('assignees' in body) {
      if (!Array.isArray(body.assignees)) throw bad('assignees is a list of people ids or emails');
      const members = await this.db.select().from(schema.members).where(eq(schema.members.workspaceId, me.workspaceId));
      raw.assignees = body.assignees.map((a) => this.personId(me, members, String(a)));
    }
    if ('status' in body) {
      const ctx = await this.access.load(me);
      const sts = statusesForList(ctx, listId);
      const want = String(body.status).trim().toLowerCase();
      const s = sts.find((x) => x.id === body.status) ?? sts.find((x) => x.name.toLowerCase() === want) ?? (want === 'done' ? sts.find((x) => DONE.includes(x.group)) : undefined);
      if (!s) throw bad(`This list has no status "${body.status}". Its statuses: ${sts.map((x) => x.name).join(', ')}`);
      raw.statusId = s.id;
    }
    return raw;
  }
}
