import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import { schema, type DB } from '../db';
import { DB_TOKEN, bad, forbidden, notFound, str, type MemberRow } from './base';
import { AccessService, effectiveLevel, type LocType } from './access.service';
import { RealtimeGateway } from './realtime.gateway';
import { GRANT_LEVELS, uid, type GrantLevel } from '../domain/logic';
import type { MemberAccess } from '../domain/types';

export interface Change {
  locationType: LocType;
  locationId: string;
  principal: 'member' | 'team';
  memberId: string;
  /** null = remove the setting, so the level comes from above again. */
  level: GrantLevel | null;
}

const LOC_TYPES: LocType[] = ['space', 'folder', 'list'];
const rank = (l: string | null) => (l ? GRANT_LEVELS.indexOf(l as GrantLevel) : -1);
const LABEL: Record<string, string> = { none: 'No access', view: 'View', comment: 'Comment', edit: 'Edit', full: 'Full' };

/**
 * Changing who can open what: single cells, bulk, copying from a colleague, the member starting point,
 * and the history of every change. All writes go through apply(), which checks the rules:
 * you need Full on a place to change it, you cannot give more than you have, guests get at most Comment.
 */
@Injectable()
export class AccessAdminService {
  constructor(
    @Inject(DB_TOKEN) private db: DB,
    private access: AccessService,
    private rt: RealtimeGateway,
  ) {}

  cleanChanges(raw: unknown): Change[] {
    if (!Array.isArray(raw)) throw bad('Send a list of changes');
    if (raw.length > 2000) throw bad('Too many changes at once (2,000 at most)');
    return raw.map((c) => {
      const x = c as Record<string, unknown>;
      const locationType = x.locationType as LocType;
      if (!LOC_TYPES.includes(locationType)) throw bad('Unknown location type');
      const level = x.level === null || x.level === undefined ? null : (x.level as GrantLevel);
      if (level !== null && !GRANT_LEVELS.includes(level)) throw bad('Unknown access level');
      return { locationType, locationId: str(x.locationId, 64), principal: x.principal === 'team' ? 'team' : 'member', memberId: str(x.memberId, 64), level };
    });
  }

  async apply(me: MemberRow, changes: Change[]) {
    if (!changes.length) return { changed: 0 };
    const ws = me.workspaceId;
    const ctx = await this.access.load(me);
    const isAdmin = me.role === 'owner' || me.role === 'admin';
    const memberIds = [...new Set(changes.filter((c) => c.principal === 'member').map((c) => c.memberId))];
    const teamIds = [...new Set(changes.filter((c) => c.principal === 'team').map((c) => c.memberId))];
    const people = memberIds.length ? await this.db.select().from(schema.members).where(and(eq(schema.members.workspaceId, ws), inArray(schema.members.id, memberIds))) : [];
    const teams = teamIds.length ? await this.db.select().from(schema.teams).where(and(eq(schema.teams.workspaceId, ws), inArray(schema.teams.id, teamIds))) : [];
    if (people.length !== memberIds.length) throw bad('One of those people is not in this workspace');
    if (teams.length !== teamIds.length) throw bad('One of those teams is not in this workspace');

    // Group by place; each place is checked and rewritten once.
    const byLoc = new Map<string, Change[]>();
    for (const c of changes) {
      const k = `${c.locationType}:${c.locationId}`;
      byLoc.set(k, [...(byLoc.get(k) ?? []).filter((x) => !(x.principal === c.principal && x.memberId === c.memberId)), c]);
    }
    const events: (typeof schema.accessEvents.$inferInsert)[] = [];
    const writes: { type: LocType; id: string; rows: (typeof schema.grants.$inferInsert)[] }[] = [];
    for (const [k, list] of byLoc) {
      const [type, id] = k.split(':') as [LocType, string];
      const mine = this.access.level(ctx, type, id);
      if (mine === null) throw notFound('That place was not found');
      if (mine !== 'full') throw forbidden('You need Full access to change who can open this');
      const existing = await this.db.select().from(schema.grants).where(and(eq(schema.grants.workspaceId, ws), eq(schema.grants.locationType, type), eq(schema.grants.locationId, id)));
      const next = existing.map((g) => ({ ...g }));
      for (const c of list) {
        const who = c.principal === 'member' ? people.find((p) => p.id === c.memberId)! : null;
        if (who?.role === 'guest' && (c.level === 'edit' || c.level === 'full')) throw bad(`Guests can have at most Comment access (${who.name})`);
        if (!isAdmin && c.level && rank(c.level) > rank(mine)) throw forbidden(`You can give at most ${LABEL[mine]} access`);
        const i = next.findIndex((g) => g.principal === c.principal && g.memberId === c.memberId);
        const from = i >= 0 ? next[i].level : null;
        if (from === c.level) continue;
        if (i >= 0) next.splice(i, 1);
        if (c.level) next.push({ id: uid('g-'), workspaceId: ws, locationType: type, locationId: id, memberId: c.memberId, principal: c.principal, level: c.level });
        events.push({ id: uid('ae-'), workspaceId: ws, actorId: me.id, locationType: type, locationId: id, principal: c.principal, memberId: c.memberId, fromLevel: from, toLevel: c.level });
      }
      writes.push({ type, id, rows: next });
    }
    if (!events.length) return { changed: 0 };
    await this.db.transaction(async (tx) => {
      for (const w of writes) {
        await tx.delete(schema.grants).where(and(eq(schema.grants.workspaceId, ws), eq(schema.grants.locationType, w.type), eq(schema.grants.locationId, w.id)));
        if (w.rows.length) await tx.insert(schema.grants).values(w.rows.map((r) => ({ ...r, id: r.id ?? uid('g-') })));
      }
      await tx.insert(schema.accessEvents).values(events);
    });
    this.rt.emitStructure(ws);
    return { changed: events.length };
  }

  /** Replace a place's settings with exactly these (the share dialog's Save). */
  async replace(me: MemberRow, type: LocType, id: string, raw: unknown) {
    if (!LOC_TYPES.includes(type)) throw bad('Unknown location type');
    const wanted = (Array.isArray(raw) ? raw : []).slice(0, 500).map((g) => {
      const x = g as { memberId?: string; level?: string; principal?: string };
      if (!GRANT_LEVELS.includes(x.level as GrantLevel)) throw bad('Unknown access level');
      return { principal: (x.principal === 'team' ? 'team' : 'member') as 'member' | 'team', memberId: str(x.memberId, 64), level: x.level as GrantLevel };
    });
    const existing = await this.db.select().from(schema.grants).where(and(eq(schema.grants.workspaceId, me.workspaceId), eq(schema.grants.locationType, type), eq(schema.grants.locationId, id)));
    const changes: Change[] = [
      ...existing.filter((g) => !wanted.some((w) => w.principal === g.principal && w.memberId === g.memberId)).map((g) => ({ locationType: type, locationId: id, principal: g.principal, memberId: g.memberId, level: null })),
      ...wanted.map((w) => ({ locationType: type, locationId: id, ...w })),
    ];
    if (!changes.length) {
      // Still check access so a stranger cannot probe places.
      this.access.require(await this.access.load(me), type, id, 'full');
      return { changed: 0 };
    }
    return this.apply(me, changes);
  }

  async history(me: MemberRow, q: { memberId?: string; locationId?: string }) {
    this.access.requireAdmin(me);
    const where = [eq(schema.accessEvents.workspaceId, me.workspaceId)];
    if (q.memberId) where.push(eq(schema.accessEvents.memberId, str(q.memberId, 64)));
    if (q.locationId) where.push(eq(schema.accessEvents.locationId, str(q.locationId, 64)));
    const rows = await this.db.select().from(schema.accessEvents).where(and(...where)).orderBy(desc(schema.accessEvents.at)).limit(300);
    return rows.map((r) => ({ id: r.id, actorId: r.actorId, locationType: r.locationType, locationId: r.locationId, principal: r.principal, memberId: r.memberId, from: r.fromLevel, to: r.toLevel, at: r.at }));
  }

  /** Give a person the same settings and teams as a colleague. dryRun shows what would change. */
  async copy(me: MemberRow, targetId: string, fromId: string, dryRun: boolean) {
    this.access.requireAdmin(me);
    const ws = me.workspaceId;
    const [target] = await this.db.select().from(schema.members).where(and(eq(schema.members.workspaceId, ws), eq(schema.members.id, targetId)));
    const [from] = await this.db.select().from(schema.members).where(and(eq(schema.members.workspaceId, ws), eq(schema.members.id, str(fromId, 64))));
    if (!target || !from) throw notFound('Person not found');
    if (target.id === from.id) throw bad('Pick someone else to copy from');
    const grants = await this.db.select().from(schema.grants).where(and(eq(schema.grants.workspaceId, ws), eq(schema.grants.principal, 'member'), inArray(schema.grants.memberId, [target.id, from.id])));
    const theirs = grants.filter((g) => g.memberId === from.id);
    const mineNow = grants.filter((g) => g.memberId === target.id);
    const cap = (l: GrantLevel): GrantLevel => (target.role === 'guest' && (l === 'edit' || l === 'full') ? 'comment' : l);
    const changes: Change[] = [
      ...mineNow.filter((g) => !theirs.some((t) => t.locationType === g.locationType && t.locationId === g.locationId)).map((g) => ({ locationType: g.locationType, locationId: g.locationId, principal: 'member' as const, memberId: target.id, level: null })),
      ...theirs.map((t) => ({ locationType: t.locationType, locationId: t.locationId, principal: 'member' as const, memberId: target.id, level: cap(t.level) })),
    ].filter((c) => (mineNow.find((g) => g.locationType === c.locationType && g.locationId === c.locationId)?.level ?? null) !== c.level);
    const links = await this.db.select().from(schema.teamMembers).where(inArray(schema.teamMembers.memberId, [target.id, from.id]));
    const addTeams = links.filter((l) => l.memberId === from.id && !links.some((x) => x.memberId === target.id && x.teamId === l.teamId)).map((l) => l.teamId);
    const teamNames = addTeams.length ? (await this.db.select({ id: schema.teams.id, name: schema.teams.name }).from(schema.teams).where(inArray(schema.teams.id, addTeams))).map((t) => t.name) : [];
    const summary = {
      add: changes.filter((c) => c.level && !mineNow.some((g) => g.locationType === c.locationType && g.locationId === c.locationId)).length,
      change: changes.filter((c) => c.level && mineNow.some((g) => g.locationType === c.locationType && g.locationId === c.locationId)).length,
      remove: changes.filter((c) => !c.level).length,
      teams: teamNames,
    };
    if (dryRun) return summary;
    if (target.role === 'owner' || target.role === 'admin') throw bad(`${target.name} is an ${target.role} and already has Full access everywhere`);
    await this.apply(me, changes);
    if (addTeams.length) {
      await this.db.insert(schema.teamMembers).values(addTeams.map((teamId) => ({ teamId, memberId: target.id })));
      this.rt.emitStructure(ws);
    }
    return summary;
  }

  /**
   * Change where members start. Going to closed can keep each member's Edit access to the lists where
   * they have work (tasks assigned to them or made by them), so nobody loses what they are working on.
   */
  async setMemberAccess(me: MemberRow, raw: Record<string, unknown>) {
    if (me.role !== 'owner') throw forbidden('Only owners can change this');
    const mode = raw.memberAccess as MemberAccess;
    if (!['closed', 'open-edit', 'open-full'].includes(mode)) throw bad('Choose closed, open-edit or open-full');
    const keepWork = raw.keepWork !== false;
    const dryRun = raw.dryRun === true;
    const ws = me.workspaceId;
    const members = await this.db.select().from(schema.members).where(and(eq(schema.members.workspaceId, ws), eq(schema.members.role, 'member'), isNull(schema.members.mergedInto), or(eq(schema.members.status, 'active'), eq(schema.members.status, 'invited'))));
    const changes: Change[] = [];
    const nothing: string[] = [];
    if (mode === 'closed') {
      const lists = await this.db.select().from(schema.lists).where(eq(schema.lists.workspaceId, ws));
      const tasks = await this.db.select({ listId: schema.tasks.listId, assignees: schema.tasks.assignees, createdBy: schema.tasks.createdBy }).from(schema.tasks).where(and(eq(schema.tasks.workspaceId, ws), isNull(schema.tasks.deletedAt)));
      for (const m of members) {
        const ctx = await this.access.load(m);
        const closed = { ...ctx, memberAccess: 'closed' as const };
        const withWork = new Set(tasks.filter((t) => t.assignees.includes(m.id) || t.createdBy === m.id).map((t) => t.listId));
        let any = false;
        for (const l of lists) {
          const chain = this.access.chain(ctx, 'list', l.id);
          if (!chain) continue;
          const after = effectiveLevel(m.role, 'closed', chain, closed.grants);
          if (after) { any = true; continue; }
          if (!keepWork || !withWork.has(l.id)) continue;
          const before = effectiveLevel(m.role, ctx.memberAccess, chain, ctx.grants);
          if (!before) continue;
          changes.push({ locationType: 'list', locationId: l.id, principal: 'member', memberId: m.id, level: before === 'full' ? 'edit' : before });
          any = true;
        }
        if (!any) nothing.push(m.name);
      }
    }
    const summary = { kept: changes.length, people: new Set(changes.map((c) => c.memberId)).size, seeNothing: nothing };
    if (dryRun) return summary;
    if (changes.length) await this.apply(me, changes);
    await this.db.update(schema.workspaces).set({ memberAccess: mode }).where(eq(schema.workspaces.id, ws));
    this.rt.emitStructure(ws);
    return summary;
  }
}
