import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { schema, type DB } from '../db';
import { DB_TOKEN, config, type FolderRow, type ListRow, type MemberRow, type SpaceRow, type TaskRow } from './base';
import { AccessService, type Ctx } from './access.service';
import type { Task } from '../domain/types';
import type { Level } from '../domain/logic';

export const toMember = (m: MemberRow) => ({ id: m.id, name: m.name, initials: m.initials, color: m.color, role: m.role, email: m.email, status: m.status, title: m.title, invitedAt: m.invitedAt, lastActiveAt: m.lastActiveAt });
export const toSpace = (s: SpaceRow) => ({ id: s.id, name: s.name, color: s.color, statuses: s.statuses, isPrivate: s.isPrivate, position: s.position });
export const toFolder = (f: FolderRow) => ({ id: f.id, spaceId: f.spaceId, name: f.name, statuses: f.statuses ?? undefined, isPrivate: f.isPrivate, position: f.position });
export const toList = (l: ListRow) => ({ id: l.id, spaceId: l.spaceId, folderId: l.folderId, name: l.name, statuses: l.statuses ?? undefined, fields: l.fields, isPrivate: l.isPrivate, position: l.position });

@Injectable()
export class DataService {
  constructor(
    @Inject(DB_TOKEN) private db: DB,
    private access: AccessService,
  ) {}

  async tasksWithDetail(rows: TaskRow[]): Promise<Task[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const [cs, as, files, times] = await Promise.all([
      this.db.select().from(schema.comments).where(inArray(schema.comments.taskId, ids)).orderBy(asc(schema.comments.createdAt)),
      this.db.select().from(schema.activity).where(inArray(schema.activity.taskId, ids)).orderBy(asc(schema.activity.at)),
      this.db.select().from(schema.attachments).where(and(inArray(schema.attachments.taskId, ids), isNull(schema.attachments.deletedAt), eq(schema.attachments.draft, false))).orderBy(asc(schema.attachments.createdAt)),
      this.db.select({ taskId: schema.timeEntries.taskId, minutes: schema.timeEntries.minutes }).from(schema.timeEntries).where(inArray(schema.timeEntries.taskId, ids)),
    ]);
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
      description: r.description,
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
  async bootstrap(me: MemberRow) {
    const ctx = await this.access.load(me);
    const ws = me.workspaceId;
    const visibleLists = ctx.lists.filter((l) => this.access.level(ctx, 'list', l.id));
    const listIds = visibleLists.map((l) => l.id);
    const [workspace] = await this.db.select().from(schema.workspaces).where(eq(schema.workspaces.id, ws));
    const memberRows = await this.db.select().from(schema.members).where(eq(schema.members.workspaceId, ws)).orderBy(asc(schema.members.createdAt));
    const taskRows = listIds.length ? await this.db.select().from(schema.tasks).where(and(inArray(schema.tasks.listId, listIds), isNull(schema.tasks.deletedAt))) : [];
    const noticeRows = await this.db.select().from(schema.notices).where(eq(schema.notices.memberId, me.id)).orderBy(desc(schema.notices.at)).limit(200);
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
      tasks: await this.tasksWithDetail(taskRows),
      notices: noticeRows.filter((n) => taskRows.some((t) => t.id === n.taskId)).map((n) => ({ id: n.id, taskId: n.taskId, actorId: n.actorId, text: n.text, at: n.at, read: n.read })),
      levels,
      grants: allGrants.filter((g) => admin || levels[g.locationId] === 'full').map((g) => ({ locationType: g.locationType, locationId: g.locationId, memberId: g.memberId, principal: g.principal, level: g.level })),
      nextKey: workspace.nextKey,
    };
  }
}
