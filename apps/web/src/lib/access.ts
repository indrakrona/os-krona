import type { Grant, GrantLevel, Level, Member, MemberAccess, Team } from '../types';

export type LocType = 'space' | 'folder' | 'list';
export const GRANT_ORDER: GrantLevel[] = ['none', 'view', 'comment', 'edit', 'full'];
export const GRANT_LABEL: Record<GrantLevel, string> = { none: 'No access', view: 'View', comment: 'Comment', edit: 'Edit', full: 'Full' };
export const GRANT_HINT: Record<GrantLevel, string> = {
  none: 'Cannot see it',
  view: 'Open and read',
  comment: 'Also comment, upload, track time',
  edit: 'Also create and change tasks',
  full: 'Also settings, delete, sharing',
};
export const MEMBER_ACCESS_LABEL: Record<MemberAccess, string> = {
  closed: 'Only what they are given',
  'open-edit': 'Everything not private, at Edit',
  'open-full': 'Everything not private, at Full',
};

interface Tree {
  spaces: { id: string; name: string; isPrivate?: boolean }[];
  folders: { id: string; name: string; spaceId: string; isPrivate?: boolean }[];
  lists: { id: string; name: string; spaceId: string; folderId?: string | null; isPrivate?: boolean }[];
}
export interface Step {
  type: LocType;
  id: string;
  name: string;
  isPrivate: boolean;
}

/** The space, folder and list above (and including) a place. */
export function chainOf(t: Tree, type: LocType, id: string): Step[] | null {
  if (type === 'space') {
    const s = t.spaces.find((x) => x.id === id);
    return s ? [{ type, id, name: s.name, isPrivate: !!s.isPrivate }] : null;
  }
  if (type === 'folder') {
    const f = t.folders.find((x) => x.id === id);
    const up = f && chainOf(t, 'space', f.spaceId);
    return f && up ? [...up, { type, id, name: f.name, isPrivate: !!f.isPrivate }] : null;
  }
  const l = t.lists.find((x) => x.id === id);
  if (!l) return null;
  const up = l.folderId ? chainOf(t, 'folder', l.folderId) : chainOf(t, 'space', l.spaceId);
  return up ? [...up, { type, id, name: l.name, isPrivate: !!l.isPrivate }] : null;
}

export interface Who {
  kind: 'member' | 'team';
  id: string;
}
export interface Effective {
  level: Level | null;
  /** Plain-words reason, for the tooltip and the person's map. */
  why: string;
  /** The setting made on this exact place, if any. */
  here: GrantLevel | null;
}

/**
 * Same rule as the server (AccessService.effectiveLevel), with the reason kept.
 * A team column shows only what was given to that team.
 */
export function effective(
  t: Tree & { grants: Grant[]; teams: Team[]; members: Member[] },
  memberAccess: MemberAccess,
  who: Who,
  type: LocType,
  id: string,
): Effective {
  const chain = chainOf(t, type, id);
  const here = t.grants.find((g) => g.locationType === type && g.locationId === id && (g.principal ?? 'member') === who.kind && g.memberId === who.id)?.level ?? null;
  if (!chain) return { level: null, why: 'Not found', here };
  const m = who.kind === 'member' ? t.members.find((x) => x.id === who.id) : undefined;
  if (m && (m.role === 'owner' || m.role === 'admin')) return { level: 'full', why: `${m.role === 'owner' ? 'Owners' : 'Admins'} have Full access everywhere`, here };
  const myTeams = who.kind === 'member' ? t.teams.filter((x) => x.memberIds.includes(who.id)) : [];
  const open = who.kind === 'member' && m?.role === 'member' && memberAccess !== 'closed';
  let level: Level | null = open ? (memberAccess === 'open-edit' ? 'edit' : 'full') : null;
  let why = !open ? (who.kind === 'team' ? 'Nothing given to this team' : m?.role === 'guest' ? 'Not shared with this guest' : 'Not shared with them') : 'Member default';
  const lv = (g: GrantLevel): Level | null => (g === 'none' ? null : g);
  for (const step of chain) {
    const at = (g: Grant) => g.locationType === step.type && g.locationId === step.id;
    const atHere = step.id === id;
    const own = t.grants.find((g) => at(g) && (g.principal ?? 'member') === who.kind && g.memberId === who.id);
    const viaTeam = who.kind === 'member'
      ? t.grants
          .filter((g) => at(g) && g.principal === 'team' && myTeams.some((x) => x.id === g.memberId))
          .sort((a, b) => GRANT_ORDER.indexOf(b.level) - GRANT_ORDER.indexOf(a.level))[0]
      : undefined;
    if (own) {
      level = lv(own.level);
      why = atHere ? 'Set here' : `Set on ${step.name}`;
    } else if (viaTeam) {
      level = lv(viaTeam.level);
      const tn = t.teams.find((x) => x.id === viaTeam.memberId)?.name ?? 'a team';
      why = atHere ? `Through ${tn}, set here` : `Through ${tn}, on ${step.name}`;
    } else if (step.isPrivate) {
      level = null;
      why = `${step.name} is private`;
    } else if (!atHere && why === 'Member default' && level) {
      why = 'Member default';
    }
  }
  if (level && !why.startsWith('Set') && !why.startsWith('Through') && why !== 'Member default') why = 'Passed down';
  return { level, why, here };
}

export const levelRank = (l: GrantLevel | Level | null) => (l ? GRANT_ORDER.indexOf(l) : -1);
