import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, getTableColumns, gt, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { schema, type DB } from '../db';
import { DB_TOKEN, config, type FolderRow, type ListRow, type MemberRow, type SpaceRow, type TaskRow } from './base';
import { AccessService, type Ctx } from './access.service';
import type { Task } from '../domain/types';
import { statusesForList, type Level } from '../domain/logic';

/** Finished tasks older than this are left out of the start-up load; they load per list, by search or by link. */
export const RECENT_DAYS = 90;

/** What bootstrap sends: the light start-up set, only what changed since a time, or every visible task (for Claude). */
export type BootMode = { kind: 'start' } | { kind: 'since'; since: string } | { kind: 'all' };

/** A task row without its description: the light form used for lists and boards. */
type LightRow = Omit<TaskRow, 'description'> & { description?: string };
const { description: _d, ...lightCols } = getTableColumns(schema.tasks);
void _d;
const chunks = <T,>(a: T[], n = 5000) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

export const toMember = (m: MemberRow) => ({ id: m.id, name: m.name, initials: m.initials, color: m.color, role: m.role, email: m.email, status: m.status, title: m.title, invitedAt: m.invitedAt, lastActiveAt: m.lastActiveAt });
export const toSpace = (s: SpaceRow) => ({ id: s.id, name: s.name, color: s.color, statuses: s.statuses, isPrivate: s.isPrivate, position: s.position, ...(s.archived ? { archived: true } : {}) });
export const toFolder = (f: FolderRow) => ({ id: f.id, spaceId: f.spaceId, name: f.name, statuses: f.statuses ?? undefined, isPrivate: f.isPrivate, position: f.position, ...(f.archived ? { archived: true } : {}) });
export const toList = (l: ListRow) => ({ id: l.id, spaceId: l.spaceId, folderId: l.folderId, name: l.name, statuses: l.statuses ?? undefined, fields: l.fields, isPrivate: l.isPrivate, position: l.position, ...(l.archived ? { archived: true } : {}) });

@Injectable()
export class DataService {
  constructor(
    @Inject(DB_TOKEN) private db: DB,
    private access: AccessService,
  ) {}

  /**
   * Tasks in the shape the web app uses. Light tasks leave out comments, history and (unless the row has it)
   * the description, carry a comment count, and are marked partial: the app loads the rest when a task is opened.
   */
  async tasksWithDetail(rows: LightRow[], opts: { light?: boolean } = {}): Promise<Task[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const light = !!opts.light;
    const each = async <T,>(q: (part: string[]) => Promise<T[]>) => (await Promise.all(chunks(ids).map(q))).flat();
    const [cs, as, counts, files, times] = await Promise.all([
      light ? [] : each((part) => this.db.select().from(schema.comments).where(inArray(schema.comments.taskId, part)).orderBy(asc(schema.comments.createdAt))),
      light ? [] : each((part) => this.db.select().from(schema.activity).where(inArray(schema.activity.taskId, part)).orderBy(asc(schema.activity.at))),
      light ? each((part) => this.db.select({ taskId: schema.comments.taskId, n: sql<number>`count(*)::int` }).from(schema.comments).where(inArray(schema.comments.taskId, part)).groupBy(schema.comments.taskId)) : [],
      each((part) => this.db.select().from(schema.attachments).where(and(inArray(schema.attachments.taskId, part), isNull(schema.attachments.deletedAt), eq(schema.attachments.draft, false))).orderBy(asc(schema.attachments.createdAt))),
      each((part) => this.db.select({ taskId: schema.timeEntries.taskId, minutes: schema.timeEntries.minutes }).from(schema.timeEntries).where(inArray(schema.timeEntries.taskId, part))),
    ]);
    const commentCount = new Map(counts.map((c) => [c.taskId, Number(c.n)]));
    const spent = new Map<string, number>();
    for (const r of times) spent.set(r.taskId, (spent.get(r.taskId) ?? 0) + r.minutes);
    const inDrive = files.length
      ? new Set((await this.db.select({ id: schema.driveLinks.entityId }).from(schema.driveLinks).where(and(eq(schema.driveLinks.entityType, 'file'), inArray(schema.driveLinks.entityId, files.map((f) => f.id))))).map((x) => x.id))
      : new Set<string>();
    const fBy = new Map<string, NonNullable<Task['attachments']>>();
    for (const f of files) {
      if (!fBy.has(f.taskId)) fBy.set(f.taskId, []);
      fBy.get(f.taskId)!.push({ id: f.id, name: f.name, mime: f.mime, size: f.size, uploadedBy: f.uploadedBy, createdAt: f.createdAt, inDrive: inDrive.has(f.id), commentId: f.commentId });
    }
    const cBy = new Map<string, Task['comments']>();
    const aBy = new Map<string, Task['activity']>();
    for (const c of cs) {
      if (!cBy.has(c.taskId)) cBy.set(c.taskId, []);
      cBy.get(c.taskId)!.push({ id: c.id, authorId: c.authorId, body: c.body, createdAt: c.createdAt });
    }
    for (const a of as) {
      if (!aBy.has(a.taskId)) aBy.set(a.taskId, []);
      aBy.get(a.taskId)!.push({ id: a.id, actorId: a.actorId, text: a.text, at: a.at });
    }
    return rows.map((r) => ({
      id: r.id,
      key: r.key,
      listId: r.listId,
      parentId: r.parentId,
      name: r.name,
      description: r.description ?? '',
      statusId: r.statusId,
      assignees: r.assignees,
      watchers: r.watchers,
      priority: r.priority,
      waitingOn: r.waitingOn ?? [],
      repeat: r.repeat ?? null,
      startDate: r.startDate,
      dueDate: r.dueDate,
      tags: r.tags,
      fields: r.fields,
      checklist: r.checklist,
      comments: cBy.get(r.id) ?? [],
      activity: aBy.get(r.id) ?? [],
      attachments: fBy.get(r.id) ?? [],
      timeSpent: spent.get(r.id) ?? 0,
      position: r.position,
      createdAt: r.createdAt,
      createdBy: r.createdBy,
      ...(r.archived ? { archived: true } : {}),
      ...(light ? { partial: true, commentCount: commentCount.get(r.id) ?? 0 } : {}),
    }));
  }

  async task(id: string): Promise<Task | null> {
    const rows = await this.db.select().from(schema.tasks).where(and(eq(schema.tasks.id, id), isNull(schema.tasks.deletedAt)));
    return (await this.tasksWithDetail(rows))[0] ?? null;
  }

  async memberRow(workspaceId: string, id: string) {
    const [r] = await this.db.select().from(schema.members).where(and(eq(schema.members.workspaceId, workspaceId), eq(schema.members.id, id)));
    return r ?? null;
  }

  async runningTimer(memberId: string) {
    const [r] = await this.db.select().from(schema.timeEntries).where(and(eq(schema.timeEntries.memberId, memberId), isNull(schema.timeEntries.endedAt)));
    return r ? { id: r.id, taskId: r.taskId, startedAt: r.startedAt } : null;
  }

  async taskRow(id: string, includeDeleted = false) {
    const rows = await this.db.select().from(schema.tasks).where(includeDeleted ? eq(schema.tasks.id, id) : and(eq(schema.tasks.id, id), isNull(schema.tasks.deletedAt)));
    return rows[0] ?? null;
  }

  levels(ctx: Ctx) {
    const out: Record<string, Level | null> = {};
    for (const s of ctx.spaces) out[s.id] = this.access.level(ctx, 'space', s.id);
    for (const f of ctx.folders) out[f.id] = this.access.level(ctx, 'folder', f.id);
    for (const l of ctx.lists) out[l.id] = this.access.level(ctx, 'list', l.id);
    return out;
  }

  /** Everything this person may see, in the shape the web app's store uses. */
  async bootstrap(me: MemberRow, mode: BootMode = { kind: 'start' }) {
    // Changes that land while this runs are picked up by the next "since" call.
    const serverTime = new Date(Date.now() - 5000).toISOString();
    const ctx = await this.access.load(me);
    const ws = me.workspaceId;
    const visibleLists = ctx.lists.filter((l) => this.access.level(ctx, 'list', l.id));
    const listIds = visibleLists.map((l) => l.id);
    const [workspace] = await this.db.select().from(schema.workspaces).where(eq(schema.workspaces.id, ws));
    const memberRows = await this.db.select().from(schema.members).where(eq(schema.members.workspaceId, ws)).orderBy(asc(schema.members.createdAt));
    let tasks: Task[] = [];
    let removedTaskIds: string[] | undefined;
    if (listIds.length && mode.kind === 'all') {
      const rows = await this.db.select().from(schema.tasks).where(and(inArray(schema.tasks.listId, listIds), isNull(schema.tasks.deletedAt)));
      tasks = await this.tasksWithDetail(rows, { light: true });
    } else if (listIds.length && mode.kind === 'since') {
      const rows = await this.db.select(lightCols).from(schema.tasks).where(and(inArray(schema.tasks.listId, listIds), gt(schema.tasks.changedAt, mode.since)));
      removedTaskIds = rows.filter((r) => r.deletedAt).map((r) => r.id);
      tasks = await this.tasksWithDetail(rows.filter((r) => !r.deletedAt), { light: true });
    } else if (listIds.length) {
      const rows = await this.db.select(lightCols).from(schema.tasks).where(and(inArray(schema.tasks.listId, listIds), isNull(schema.tasks.deletedAt)));
      const keep = new Set([...this.recent(ctx, rows).map((r) => r.id), ...(me.prefs?.tray ?? [])]);
      const timer = await this.runningTimer(me.id);
      if (timer) keep.add(timer.taskId);
      // A subtask brings its parent, so it is never shown without it.
      const byId = new Map(rows.map((r) => [r.id, r]));
      for (const id of [...keep]) {
        let p = byId.get(id)?.parentId;
        while (p && !keep.has(p)) {
          keep.add(p);
          p = byId.get(p)?.parentId;
        }
      }
      tasks = await this.tasksWithDetail(rows.filter((r) => keep.has(r.id)), { light: true });
    }
    const noticeRows = await this.db
      .select({ n: schema.notices })
      .from(schema.notices)
      .innerJoin(schema.tasks, eq(schema.tasks.id, schema.notices.taskId))
      .where(and(eq(schema.notices.memberId, me.id), listIds.length ? inArray(schema.tasks.listId, listIds) : sql`false`, isNull(schema.tasks.deletedAt)))
      .orderBy(desc(schema.notices.at))
      .limit(200)
      .then((r) => r.map((x) => x.n));
    const levels = this.levels(ctx);
    const admin = me.role === 'owner' || me.role === 'admin';
    const allGrants = await this.db.select().from(schema.grants).where(eq(schema.grants.workspaceId, ws));
    const teamRows = await this.db.select().from(schema.teams).where(eq(schema.teams.workspaceId, ws)).orderBy(asc(schema.teams.name));
    const teamLinks = teamRows.length ? await this.db.select().from(schema.teamMembers).where(inArray(schema.teamMembers.teamId, teamRows.map((t) => t.id))) : [];
    return {
      me: { ...toMember(me), notifyEmail: me.notifyEmail, notifyDigest: me.notifyDigest, mustChangePassword: me.mustChangePassword },
      workspace: { id: workspace.id, name: workspace.name, mail: !!config().smtpUrl, memberAccess: workspace.memberAccess },
      members: memberRows.filter((m) => !m.mergedInto).map(toMember),
      prefs: { favorites: me.prefs?.favorites ?? [], spaceOrder: me.prefs?.spaceOrder ?? [], tray: me.prefs?.tray ?? [] },
      timer: await this.runningTimer(me.id),
      teams: teamRows.map((t) => ({ id: t.id, name: t.name, color: t.color, memberIds: teamLinks.filter((l) => l.teamId === t.id).map((l) => l.memberId) })),
      spaces: ctx.spaces.filter((s) => this.access.visible(ctx, 'space', s.id)).map(toSpace),
      folders: ctx.folders.filter((f) => this.access.visible(ctx, 'folder', f.id)).map(toFolder),
      lists: visibleLists.map(toList),
      tasks,
      notices: noticeRows.map((n) => ({ id: n.id, taskId: n.taskId, actorId: n.actorId, text: n.text, at: n.at, read: n.read })),
      levels,
      grants: allGrants.filter((g) => admin || levels[g.locationId] === 'full').map((g) => ({ locationType: g.locationType, locationId: g.locationId, memberId: g.memberId, principal: g.principal, level: g.level })),
      nextKey: workspace.nextKey,
      serverTime,
      scope: mode.kind,
      ...(removedTaskIds ? { removedTaskIds } : {}),
    };
  }

  /** Open tasks, and finished ones closed in the last RECENT_DAYS days. */
  private recent<R extends LightRow>(ctx: Ctx, rows: R[]) {
    const cutoff = new Date(Date.now() - RECENT_DAYS * 864e5).toISOString();
    const done = this.doneTest(ctx);
    // Finished work is dated by when it closed; failing that, its last status change, due date or creation (never by
    // when it was imported). Archived tasks wait until asked for, like old finished ones.
    return rows.filter((r) => !r.archived && (!done(r) || (r.closedAt ?? r.statusChangedAt ?? r.dueDate ?? r.createdAt) >= cutoff));
  }

  private doneTest(ctx: Ctx) {
    const cache = new Map<string, Set<string>>();
    return (r: { listId: string; statusId: string }) => {
      if (!cache.has(r.listId)) cache.set(r.listId, new Set(statusesForList(ctx, r.listId).filter((s) => s.group === 'done' || s.group === 'closed').map((s) => s.id)));
      return cache.get(r.listId)!.has(r.statusId);
    };
  }

  /** Lists this person can open, out of the ones asked for. */
  private async visibleOf(me: MemberRow, listIds?: string[]) {
    const ctx = await this.access.load(me);
    const visible = ctx.lists.filter((l) => this.access.level(ctx, 'list', l.id)).map((l) => l.id);
    return { ctx, ids: listIds ? visible.filter((id) => listIds.includes(id)) : visible };
  }

  /** Finished tasks older than the start-up window, for the lists being looked at (or every task in them, with `all`). */
  async olderTasks(me: MemberRow, listIds: string[], all = false) {
    const { ctx, ids } = await this.visibleOf(me, listIds.slice(0, 1000));
    if (!ids.length) return [];
    const rows = (await Promise.all(chunks(ids, 500).map((part) => this.db.select(lightCols).from(schema.tasks).where(and(inArray(schema.tasks.listId, part), isNull(schema.tasks.deletedAt)))))).flat();
    const recent = all ? new Set<string>() : new Set(this.recent(ctx, rows).map((r) => r.id));
    return this.tasksWithDetail(rows.filter((r) => !recent.has(r.id)), { light: true });
  }

  /** Find tasks by name, description or KR number, among everything this person can open. */
  async searchTasks(me: MemberRow, q: string) {
    const text = q.trim().slice(0, 100);
    if (text.length < 2) return [];
    const { ids } = await this.visibleOf(me);
    if (!ids.length) return [];
    const key = text.match(/^(?:KR-?)?(\d+)$/i);
    const like = `%${text.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    const rows = await this.db
      .select(lightCols)
      .from(schema.tasks)
      .where(and(inArray(schema.tasks.listId, ids), isNull(schema.tasks.deletedAt), or(ilike(schema.tasks.name, like), ilike(schema.tasks.description, like), key ? eq(schema.tasks.key, Number(key[1])) : sql`false`)))
      .orderBy(desc(schema.tasks.updatedAt))
      .limit(40);
    return this.tasksWithDetail(rows, { light: true });
  }

  /** One task with everything, if this person can open it. */
  async taskFor(me: MemberRow, id: string) {
    const row = await this.taskRow(id);
    if (!row || row.workspaceId !== me.workspaceId) return null;
    const { ids } = await this.visibleOf(me, [row.listId]);
    return ids.length ? this.task(id) : null;
  }
}
