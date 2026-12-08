import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { DB_TOKEN, forbidden, type FolderRow, type GrantRow, type ListRow, type MemberRow, type SpaceRow } from './base';
import { schema, type DB } from '../db';
import { LEVELS, atLeast, type Level } from '../domain/logic';

export interface Ctx {
  me: MemberRow;
  spaces: SpaceRow[];
  folders: FolderRow[];
  lists: ListRow[];
  /** Grants for this person and for every team they are in. */
  grants: GrantRow[];
}

export type LocType = 'space' | 'folder' | 'list';

/**
 * The one permission check. Every read and write goes through level().
 *
 * Walk from the space down to the location. Members start with full access, guests with none.
 * At each step a grant for this person sets the level. Without one, the highest grant to one of their
 * teams sets it. A private step with neither removes access.
 * Owners and admins always have full access.
 */
@Injectable()
export class AccessService {
  constructor(@Inject(DB_TOKEN) private db: DB) {}

  async load(me: MemberRow): Promise<Ctx> {
    const ws = me.workspaceId;
    const myTeams = (await this.db.select({ id: schema.teamMembers.teamId }).from(schema.teamMembers).where(eq(schema.teamMembers.memberId, me.id))).map((t) => t.id);
    const [spaces, folders, lists, grants] = await Promise.all([
      this.db.select().from(schema.spaces).where(eq(schema.spaces.workspaceId, ws)),
      this.db.select().from(schema.folders).where(eq(schema.folders.workspaceId, ws)),
      this.db.select().from(schema.lists).where(eq(schema.lists.workspaceId, ws)),
      this.db.select().from(schema.grants).where(and(eq(schema.grants.workspaceId, ws), inArray(schema.grants.memberId, [me.id, ...myTeams]))),
    ]);
    const teamSet = new Set(myTeams);
    const mine = grants.filter((g) => (g.principal === 'team' ? teamSet.has(g.memberId) : g.memberId === me.id));
    return { me, spaces, folders, lists, grants: mine };
  }

  chain(ctx: Ctx, type: LocType, id: string): { type: LocType; id: string; isPrivate: boolean }[] | null {
    if (type === 'space') {
      const sp = ctx.spaces.find((s) => s.id === id);
      return sp ? [{ type: 'space', id, isPrivate: sp.isPrivate }] : null;
    }
    if (type === 'folder') {
      const f = ctx.folders.find((x) => x.id === id);
      if (!f) return null;
      const up = this.chain(ctx, 'space', f.spaceId);
      return up ? [...up, { type: 'folder', id, isPrivate: f.isPrivate }] : null;
    }
    const l = ctx.lists.find((x) => x.id === id);
    if (!l) return null;
    const up = l.folderId ? this.chain(ctx, 'folder', l.folderId) : this.chain(ctx, 'space', l.spaceId);
    return up ? [...up, { type: 'list', id, isPrivate: l.isPrivate }] : null;
  }

  level(ctx: Ctx, type: LocType, id: string): Level | null {
    const chain = this.chain(ctx, type, id);
    if (!chain) return null;
    if (ctx.me.role === 'owner' || ctx.me.role === 'admin') return 'full';
    let level: Level | null = ctx.me.role === 'guest' ? null : 'full';
    for (const step of chain) {
      const here = ctx.grants.filter((x) => x.locationType === step.type && x.locationId === step.id);
      const own = here.find((x) => x.principal !== 'team');
      const viaTeam = here.filter((x) => x.principal === 'team').map((x) => x.level).sort((a, b) => LEVELS.indexOf(b) - LEVELS.indexOf(a))[0];
      if (own) level = own.level;
      else if (viaTeam) level = viaTeam;
      else if (step.isPrivate) level = null;
    }
    return level;
  }

  /** Visible if the person can see it, or can see something inside it (so the path to it shows). */
  visible(ctx: Ctx, type: LocType, id: string): boolean {
    if (this.level(ctx, type, id)) return true;
    if (type === 'space') return ctx.lists.some((l) => l.spaceId === id && !!this.level(ctx, 'list', l.id));
    if (type === 'folder') return ctx.lists.some((l) => l.folderId === id && !!this.level(ctx, 'list', l.id));
    return false;
  }

  require(ctx: Ctx, type: LocType, id: string, need: Level) {
    if (!atLeast(this.level(ctx, type, id), need)) throw forbidden(need === 'view' ? 'You do not have access to this' : `You need ${need} access for this`);
  }

  requireAdmin(me: MemberRow) {
    if (me.role !== 'owner' && me.role !== 'admin') throw forbidden('Only owners and admins can do this');
  }
}
