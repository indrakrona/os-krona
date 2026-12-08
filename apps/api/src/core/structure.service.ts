import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { schema, type DB } from '../db';
import { DB_TOKEN, bad, notFound, str, type MemberRow } from './base';
import { AccessService, type Ctx, type LocType } from './access.service';
import { RealtimeGateway } from './realtime.gateway';
import { DriveService } from '../drive/drive.service';
import { cleanId, defaultStatuses, LEVELS, mapStatus, statusesForList, uid, type Level } from '../domain/logic';
import type { FieldDef, Status, StatusGroup } from '../domain/types';

const GROUPS: StatusGroup[] = ['notstarted', 'active', 'done', 'closed'];
const COLOR = /^#[0-9a-fA-F]{6}$/;
const FIELD_TYPES = ['text', 'number', 'money', 'dropdown', 'date', 'checkbox', 'url'];

function cleanStatuses(raw: unknown): Status[] {
  if (!Array.isArray(raw) || !raw.length) throw bad('A workflow needs at least one status');
  const out = raw.slice(0, 30).map((s) => {
    const x = s as Partial<Status>;
    if (!GROUPS.includes(x.group as StatusGroup)) throw bad('Unknown status group');
    const name = str(x.name, 60).trim();
    if (!name) throw bad('Every status needs a name');
    return { id: cleanId(x.id, 'st-'), name, color: COLOR.test(String(x.color)) ? String(x.color) : '#8a8d90', group: x.group as StatusGroup };
  });
  if (!out.some((s) => s.group === 'done' || s.group === 'closed')) throw bad('At least one status must be in the Done or Closed group');
  return out.sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group));
}

function cleanFields(raw: unknown): FieldDef[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 40).map((f) => {
    const x = f as Partial<FieldDef>;
    if (!FIELD_TYPES.includes(String(x.type))) throw bad('Unknown field type');
    return {
      id: cleanId(x.id, 'fd-'),
      name: str(x.name, 60).trim() || 'Field',
      type: x.type as FieldDef['type'],
      ...(x.type === 'dropdown'
        ? { options: (Array.isArray(x.options) ? x.options : []).slice(0, 50).map((o) => ({ id: cleanId(o.id, 'o-'), name: str(o.name, 60), color: COLOR.test(String(o.color)) ? String(o.color) : '#8a8d90' })) }
        : {}),
    };
  });
}

@Injectable()
export class StructureService {
  constructor(
    @Inject(DB_TOKEN) private db: DB,
    private access: AccessService,
    private rt: RealtimeGateway,
    private drive: DriveService,
  ) {}

  private done(ws: string) {
    this.rt.emitStructure(ws);
    this.drive.kick(ws);
    return { ok: true };
  }

  /** After a workflow change, move tasks whose status no longer exists to the closest one. */
  private async remap(before: Ctx, after: Ctx, listIds: string[]) {
    if (!listIds.length) return;
    const tasks = await this.db.select().from(schema.tasks).where(inArray(schema.tasks.listId, listIds));
    for (const t of tasks) {
      const now = statusesForList(after, t.listId);
      if (now.some((s) => s.id === t.statusId)) continue;
      const was = statusesForList(before, t.listId).find((s) => s.id === t.statusId);
      await this.db.update(schema.tasks).set({ statusId: mapStatus(was, now) }).where(eq(schema.tasks.id, t.id));
    }
  }

  async createSpace(me: MemberRow, raw: Record<string, unknown>) {
    this.access.requireAdmin(me);
    const name = str(raw.name, 80).trim();
    if (!name) throw bad('Give the space a name');
    const count = (await this.db.select({ id: schema.spaces.id }).from(schema.spaces).where(eq(schema.spaces.workspaceId, me.workspaceId))).length;
    const id = cleanId(raw.id, 'sp-');
    await this.db.insert(schema.spaces).values({
      id,
      workspaceId: me.workspaceId,
      name,
      color: COLOR.test(String(raw.color)) ? String(raw.color) : '#3b6fd8',
      statuses: raw.statuses ? cleanStatuses(raw.statuses) : defaultStatuses(),
      isPrivate: !!raw.isPrivate,
      position: count + 1,
    });
    this.done(me.workspaceId);
    return { id };
  }

  async updateSpace(me: MemberRow, id: string, raw: Record<string, unknown>) {
    const ctx = await this.access.load(me);
    this.access.require(ctx, 'space', id, 'full');
    const set: Partial<typeof schema.spaces.$inferInsert> = {};
    if ('name' in raw) set.name = str(raw.name, 80).trim() || undefined;
    if ('color' in raw && COLOR.test(String(raw.color))) set.color = String(raw.color);
    if ('isPrivate' in raw) set.isPrivate = !!raw.isPrivate;
    if ('statuses' in raw) set.statuses = cleanStatuses(raw.statuses);
    await this.db.update(schema.spaces).set(set).where(eq(schema.spaces.id, id));
    if (set.statuses) await this.remap(ctx, await this.access.load(me), ctx.lists.filter((l) => l.spaceId === id).map((l) => l.id));
    return this.done(me.workspaceId);
  }

  async deleteSpace(me: MemberRow, id: string) {
    this.access.requireAdmin(me);
    const ctx = await this.access.load(me);
    if (!ctx.spaces.some((s) => s.id === id)) throw notFound();
    const listIds = ctx.lists.filter((l) => l.spaceId === id).map((l) => l.id);
    await this.dropLists(listIds);
    await this.db.delete(schema.folders).where(eq(schema.folders.spaceId, id));
    await this.db.delete(schema.grants).where(eq(schema.grants.locationId, id));
    await this.db.delete(schema.spaces).where(eq(schema.spaces.id, id));
    return this.done(me.workspaceId);
  }

  private async dropLists(listIds: string[]) {
    if (!listIds.length) return;
    const ids = (await this.db.select({ id: schema.tasks.id }).from(schema.tasks).where(inArray(schema.tasks.listId, listIds))).map((t) => t.id);
    if (ids.length) {
      await this.db.delete(schema.comments).where(inArray(schema.comments.taskId, ids));
      await this.db.delete(schema.activity).where(inArray(schema.activity.taskId, ids));
      await this.db.delete(schema.notices).where(inArray(schema.notices.taskId, ids));
      await this.db.delete(schema.tasks).where(inArray(schema.tasks.id, ids));
    }
    await this.db.delete(schema.grants).where(inArray(schema.grants.locationId, listIds));
    await this.db.delete(schema.lists).where(inArray(schema.lists.id, listIds));
  }

  async createFolder(me: MemberRow, raw: Record<string, unknown>) {
    const f = (raw.folder ?? {}) as Record<string, unknown>;
    const spaceId = str(f.spaceId, 64);
    const ctx = await this.access.load(me);
    this.access.require(ctx, 'space', spaceId, 'full');
    const name = str(f.name, 80).trim();
    if (!name) throw bad('Give the folder a name');
    const id = cleanId(f.id, 'f-');
    await this.db.insert(schema.folders).values({ id, workspaceId: me.workspaceId, spaceId, name, position: ctx.folders.filter((x) => x.spaceId === spaceId).length + 1 });
    const lists = Array.isArray(raw.lists) ? (raw.lists as Record<string, unknown>[]).slice(0, 20) : [];
    for (const [i, l] of lists.entries()) {
      await this.db.insert(schema.lists).values({ id: cleanId(l.id, 'l-'), workspaceId: me.workspaceId, spaceId, folderId: id, name: str(l.name, 80) || 'List', fields: cleanFields(l.fields), position: i + 1 });
    }
    this.done(me.workspaceId);
    return { id };
  }

  async updateFolder(me: MemberRow, id: string, raw: Record<string, unknown>) {
    const ctx = await this.access.load(me);
    this.access.require(ctx, 'folder', id, 'full');
    const set: Partial<typeof schema.folders.$inferInsert> = {};
    if ('name' in raw) set.name = str(raw.name, 80).trim() || undefined;
    if ('isPrivate' in raw) set.isPrivate = !!raw.isPrivate;
    if ('statuses' in raw) set.statuses = raw.statuses === null ? null : cleanStatuses(raw.statuses);
    await this.db.update(schema.folders).set(set).where(eq(schema.folders.id, id));
    if ('statuses' in raw) await this.remap(ctx, await this.access.load(me), ctx.lists.filter((l) => l.folderId === id).map((l) => l.id));
    return this.done(me.workspaceId);
  }

  async deleteFolder(me: MemberRow, id: string) {
    const ctx = await this.access.load(me);
    this.access.require(ctx, 'folder', id, 'full');
    await this.dropLists(ctx.lists.filter((l) => l.folderId === id).map((l) => l.id));
    await this.db.delete(schema.grants).where(eq(schema.grants.locationId, id));
    await this.db.delete(schema.folders).where(eq(schema.folders.id, id));
    return this.done(me.workspaceId);
  }

  async createList(me: MemberRow, raw: Record<string, unknown>) {
    const ctx = await this.access.load(me);
    const spaceId = str(raw.spaceId, 64);
    const folderId = raw.folderId ? str(raw.folderId, 64) : null;
    if (folderId) {
      this.access.require(ctx, 'folder', folderId, 'full');
      if (ctx.folders.find((f) => f.id === folderId)?.spaceId !== spaceId) throw bad('That folder is in another space');
    } else this.access.require(ctx, 'space', spaceId, 'full');
    const name = str(raw.name, 80).trim();
    if (!name) throw bad('Give the list a name');
    const id = cleanId(raw.id, 'l-');
    await this.db.insert(schema.lists).values({
      id,
      workspaceId: me.workspaceId,
      spaceId,
      folderId,
      name,
      fields: cleanFields(raw.fields),
      position: ctx.lists.filter((l) => l.spaceId === spaceId && l.folderId === folderId).length + 1,
    });
    this.done(me.workspaceId);
    return { id };
  }

  async updateList(me: MemberRow, id: string, raw: Record<string, unknown>) {
    const ctx = await this.access.load(me);
    this.access.require(ctx, 'list', id, 'full');
    const set: Partial<typeof schema.lists.$inferInsert> = {};
    if ('name' in raw) set.name = str(raw.name, 80).trim() || undefined;
    if ('isPrivate' in raw) set.isPrivate = !!raw.isPrivate;
    if ('fields' in raw) set.fields = cleanFields(raw.fields);
    if ('statuses' in raw) set.statuses = raw.statuses === null ? null : cleanStatuses(raw.statuses);
    await this.db.update(schema.lists).set(set).where(eq(schema.lists.id, id));
    if ('statuses' in raw) await this.remap(ctx, await this.access.load(me), [id]);
    return this.done(me.workspaceId);
  }

  async deleteList(me: MemberRow, id: string) {
    const ctx = await this.access.load(me);
    this.access.require(ctx, 'list', id, 'full');
    await this.dropLists([id]);
    return this.done(me.workspaceId);
  }

  /** Replace who has explicit access to one space, folder or list. */
  async setGrants(me: MemberRow, type: LocType, id: string, raw: unknown) {
    if (!['space', 'folder', 'list'].includes(type)) throw bad('Unknown location type');
    const ctx = await this.access.load(me);
    this.access.require(ctx, type, id, 'full');
    const rows = (Array.isArray(raw) ? raw : []).slice(0, 200).map((g) => {
      const x = g as { memberId?: string; level?: string; principal?: string };
      if (!LEVELS.includes(x.level as Level)) throw bad('Unknown access level');
      const principal: 'member' | 'team' = x.principal === 'team' ? 'team' : 'member';
      return { id: uid('g-'), workspaceId: me.workspaceId, locationType: type, locationId: id, memberId: str(x.memberId, 64), principal, level: x.level as Level };
    });
    const people = rows.filter((r) => r.principal === 'member').map((r) => r.memberId);
    const teamIds = rows.filter((r) => r.principal === 'team').map((r) => r.memberId);
    if (people.length) {
      const found = await this.db.select({ id: schema.members.id }).from(schema.members).where(and(eq(schema.members.workspaceId, me.workspaceId), inArray(schema.members.id, people)));
      if (found.length !== new Set(people).size) throw bad('One of those people is not in this workspace');
    }
    if (teamIds.length) {
      const found = await this.db.select({ id: schema.teams.id }).from(schema.teams).where(and(eq(schema.teams.workspaceId, me.workspaceId), inArray(schema.teams.id, teamIds)));
      if (found.length !== new Set(teamIds).size) throw bad('One of those teams is not in this workspace');
    }
    await this.db.delete(schema.grants).where(and(eq(schema.grants.locationType, type), eq(schema.grants.locationId, id)));
    if (rows.length) await this.db.insert(schema.grants).values(rows);
    return this.done(me.workspaceId);
  }
}
