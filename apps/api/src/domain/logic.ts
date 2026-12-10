import { randomBytes } from 'crypto';
import type { Member, RepeatEvery, Status, Task } from './types';

const ALPHA = 'abcdefghijkmnpqrstuvwxyz23456789';

export function uid(prefix = ''): string {
  const bytes = randomBytes(12);
  let s = '';
  for (const b of bytes) s += ALPHA[b % ALPHA.length];
  return prefix + s;
}

/** Accept an id the client generated for optimistic updates, or make one. */
export function cleanId(id: unknown, prefix: string): string {
  return typeof id === 'string' && /^[a-z0-9-]{4,48}$/.test(id) ? id : uid(prefix);
}

export function defaultStatuses(): Status[] {
  return [
    { id: uid('st-'), name: 'To do', color: '#8a8d90', group: 'notstarted' },
    { id: uid('st-'), name: 'In progress', color: '#3b6fd8', group: 'active' },
    { id: uid('st-'), name: 'Review', color: '#d8912b', group: 'active' },
    { id: uid('st-'), name: 'Done', color: '#2f9e6b', group: 'done' },
    { id: uid('st-'), name: 'Closed', color: '#4b4e55', group: 'closed' },
  ];
}

export interface StatusSource {
  spaces: { id: string; statuses: Status[] }[];
  folders: { id: string; statuses: Status[] | null }[];
  lists: { id: string; spaceId: string; folderId: string | null; statuses: Status[] | null }[];
}

/** A list uses its own statuses, else its folder's, else its space's. */
export function statusesForList(s: StatusSource, listId: string): Status[] {
  const l = s.lists.find((x) => x.id === listId);
  if (!l) return defaultStatuses();
  if (l.statuses) return l.statuses;
  const f = l.folderId ? s.folders.find((x) => x.id === l.folderId) : undefined;
  if (f?.statuses) return f.statuses;
  return s.spaces.find((x) => x.id === l.spaceId)?.statuses ?? defaultStatuses();
}

/** Map a status into another workflow: by name, then by group, then the first status. */
export function mapStatus(from: Status | undefined, to: Status[]): string {
  if (!from) return to[0].id;
  const byName = to.find((s) => s.name.toLowerCase() === from.name.toLowerCase());
  if (byName) return byName.id;
  return (to.find((s) => s.group === from.group) ?? to[0]).id;
}

export function dueWords(d: string): string {
  const [y, m, day] = d.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${day} ${months[m - 1]} ${y}`;
}

/** Human-readable activity lines for a change to a task. */
export function describeChange(t: Task, patch: Partial<Task>, statuses: Status[], members: Pick<Member, 'id' | 'name'>[]): string[] {
  const out: string[] = [];
  const name = (id: string) => members.find((m) => m.id === id)?.name ?? 'someone';
  if (patch.statusId && patch.statusId !== t.statusId) {
    const a = statuses.find((x) => x.id === t.statusId)?.name ?? '';
    const b = statuses.find((x) => x.id === patch.statusId)?.name ?? '';
    out.push(`changed status from ${a} to ${b}`);
  }
  if (patch.name !== undefined && patch.name !== t.name && t.name) out.push(`renamed the task to "${patch.name}"`);
  if (patch.priority !== undefined && patch.priority !== t.priority) out.push(patch.priority ? `set priority to ${patch.priority}` : 'cleared the priority');
  if (patch.dueDate !== undefined && patch.dueDate !== t.dueDate) out.push(patch.dueDate ? `set the due date to ${dueWords(patch.dueDate)}` : 'removed the due date');
  if (patch.startDate !== undefined && patch.startDate !== t.startDate) out.push(patch.startDate ? `set the start date to ${dueWords(patch.startDate)}` : 'removed the start date');
  if (patch.assignees) {
    patch.assignees.filter((a) => !t.assignees.includes(a)).forEach((a) => out.push(`assigned ${name(a)}`));
    t.assignees.filter((a) => !patch.assignees!.includes(a)).forEach((a) => out.push(`unassigned ${name(a)}`));
  }
  if (patch.description !== undefined && patch.description !== t.description) out.push('updated the description');
  if (patch.tags) {
    patch.tags.filter((x) => !t.tags.includes(x)).forEach((x) => out.push(`added tag ${x}`));
    t.tags.filter((x) => !patch.tags!.includes(x)).forEach((x) => out.push(`removed tag ${x}`));
  }
  if (patch.checklist) {
    const before = new Map(t.checklist.map((c) => [c.id, c]));
    for (const c of patch.checklist) {
      const b = before.get(c.id);
      if (!b) out.push(`added checklist item "${c.text}"`);
      else if (b.done !== c.done) out.push(`${c.done ? 'completed' : 'reopened'} checklist item "${c.text}"`);
      else if (b.text !== c.text) out.push(`renamed checklist item to "${c.text}"`);
    }
    const after = new Set(patch.checklist.map((c) => c.id));
    t.checklist.filter((c) => !after.has(c.id)).forEach((c) => out.push(`removed checklist item "${c.text}"`));
  }
  if (patch.fields) {
    for (const k of Object.keys(patch.fields)) if (patch.fields[k] !== t.fields[k]) out.push('updated a custom field');
  }
  return [...new Set(out)];
}

export function initialsOf(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]!.toUpperCase())
      .join('') || '?'
  );
}

export const MEMBER_COLORS = ['#3b6fd8', '#1f9aa3', '#7b5cd6', '#d8912b', '#2f9e6b', '#4b4e55', '#c93c3d', '#8a8d90'];

export const LEVELS = ['view', 'comment', 'edit', 'full'] as const;
export type Level = (typeof LEVELS)[number];
/** What a grant can say: a level, or 'none' to shut someone out of a place they would otherwise see. */
export const GRANT_LEVELS = ['none', ...LEVELS] as const;
export type GrantLevel = (typeof GRANT_LEVELS)[number];
export const atLeast = (have: Level | null, need: Level) => !!have && LEVELS.indexOf(have) >= LEVELS.indexOf(need);

const DONE_GROUPS = ['done', 'closed'];
export const isReviewStatus = (s?: Status) => !!s && /review|approv/i.test(s.name);
/** "Waiting for client", "Client review", "Waiting on client approval"… */
export const isClientWaitStatus = (s?: Status) => !!s && /client|klien/i.test(s.name);

/** How a status or due-date change updates a task's delivery history. */
export function historyChange(
  before: { statusId: string; dueDate: string | null; startedAt: string | null; reopenCount: number; revisionCount: number; slipCount: number; slipDays: number },
  next: { statusId?: string; dueDate?: string | null },
  sts: Status[],
  now: string,
) {
  const out: Partial<{ startedAt: string; closedAt: string | null; statusChangedAt: string; reopenCount: number; revisionCount: number; slipCount: number; slipDays: number }> = {};
  if (next.statusId && next.statusId !== before.statusId) {
    const was = sts.find((s) => s.id === before.statusId);
    const to = sts.find((s) => s.id === next.statusId);
    const wasDone = !!was && DONE_GROUPS.includes(was.group);
    const isDone = !!to && DONE_GROUPS.includes(to.group);
    out.statusChangedAt = now;
    if (isDone && !wasDone) out.closedAt = now;
    if (!isDone && wasDone) {
      out.closedAt = null;
      out.reopenCount = before.reopenCount + 1;
    }
    if (to?.group === 'active' && !before.startedAt) out.startedAt = now;
    if (isDone && !before.startedAt) out.startedAt = now;
    if (isReviewStatus(was) && !isReviewStatus(to) && !isDone) out.revisionCount = before.revisionCount + 1;
  }
  if (next.dueDate && before.dueDate && next.dueDate > before.dueDate) {
    out.slipCount = before.slipCount + 1;
    out.slipDays = before.slipDays + Math.round((Date.parse(next.dueDate) - Date.parse(before.dueDate)) / 864e5);
  }
  return out;
}

export const REPEAT_LABEL: Record<RepeatEvery, string> = { day: 'every day', week: 'every week', '2weeks': 'every 2 weeks', month: 'every month', year: 'every year' };

/** One step of a repeat. Months and years keep the day of the month, or use the last day when it is shorter (31 Jan -> 28 Feb). */
export function stepDate(d: string, every: RepeatEvery, n = 1): string {
  const [y, m, day] = d.split('-').map(Number);
  if (every === 'day' || every === 'week' || every === '2weeks') {
    const days = (every === 'day' ? 1 : every === 'week' ? 7 : 14) * n;
    return new Date(Date.UTC(y, m - 1, day + days)).toISOString().slice(0, 10);
  }
  const months = (every === 'month' ? 1 : 12) * n;
  const ty = y + Math.floor((m - 1 + months) / 12);
  const tm = ((m - 1 + months) % 12 + 12) % 12;
  const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ty, tm, Math.min(day, last))).toISOString().slice(0, 10);
}

/**
 * Dates for the next copy: the due date (or start date) moves on by one step, and more if needed so the copy
 * is never already past (like ClickUp, no copies in the past). The start keeps its distance to the due date.
 * A task with no dates gets a due date one step from today.
 */
export function nextRepeatDates(startDate: string | null, dueDate: string | null, every: RepeatEvery, today: string): { startDate: string | null; dueDate: string | null } {
  const anchor = dueDate ?? startDate;
  if (!anchor) return { startDate: null, dueDate: stepDate(today, every) };
  let n = 1;
  while (stepDate(anchor, every, n) <= today && n < 5000) n++;
  const gap = startDate && dueDate ? Math.round((Date.parse(dueDate) - Date.parse(startDate)) / 864e5) : 0;
  const next = stepDate(anchor, every, n);
  if (dueDate) return { dueDate: next, startDate: startDate ? new Date(Date.parse(next) - gap * 864e5).toISOString().slice(0, 10) : null };
  return { startDate: next, dueDate: null };
}
