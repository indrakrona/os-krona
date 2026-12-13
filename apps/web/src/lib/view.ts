import type { Filters, GroupBy, Member, Priority, Route, Status, StatusGroup, Task } from '../types';
import { statusesForList, type Store } from '../store';
import { daysBetween, today } from './util';

export type SortBy = 'manual' | 'due' | 'priority' | 'name';

export const PRIORITIES: { id: Exclude<Priority, null>; name: string; color: string }[] = [
  { id: 'urgent', name: 'Urgent', color: '#c93c3d' },
  { id: 'high', name: 'High', color: '#d8912b' },
  { id: 'normal', name: 'Normal', color: '#3b6fd8' },
  { id: 'low', name: 'Low', color: '#8a8d90' },
];

export const GROUP_ORDER: StatusGroup[] = ['notstarted', 'active', 'done', 'closed'];
export const GROUP_LABEL: Record<StatusGroup, string> = { notstarted: 'Not started', active: 'Active', done: 'Done', closed: 'Closed' };

export function scopeKey(r: Route): string {
  return 'id' in r ? `${r.kind}:${r.id}` : r.kind;
}

/** Lists that sit under a route. */
export function listIdsInScope(s: Store, r: Route): string[] {
  switch (r.kind) {
    case 'list':
      return [r.id];
    case 'folder':
      return s.lists.filter((l) => l.folderId === r.id).map((l) => l.id);
    case 'space':
      return s.lists.filter((l) => l.spaceId === r.id).map((l) => l.id);
    default:
      return s.lists.map((l) => l.id);
  }
}

export function statusOf(s: Store, t: Task): Status {
  const sts = statusesForList(s, t.listId);
  return sts.find((x) => x.id === t.statusId) ?? sts[0];
}

export function isClosedish(s: Store, t: Task) {
  const g = statusOf(s, t).group;
  return g === 'done' || g === 'closed';
}

export function isOverdue(s: Store, t: Task) {
  return !!t.dueDate && daysBetween(today(), t.dueDate) < 0 && !isClosedish(s, t);
}

export function matchesFilters(s: Store, t: Task, f: Filters, showClosed: boolean): boolean {
  const st = statusOf(s, t);
  if (!showClosed && st.group === 'closed') return false;
  // Archived in ClickUp: shown only with closed tasks.
  if (!showClosed && t.archived) return false;
  if (f.statusGroups.length && !f.statusGroups.includes(st.group)) return false;
  if (f.assignees.length) {
    const wantUnassigned = f.assignees.includes('__none');
    const hit = t.assignees.some((a) => f.assignees.includes(a)) || (wantUnassigned && t.assignees.length === 0);
    if (!hit) return false;
  }
  if (f.priorities.length && (!t.priority || !f.priorities.includes(t.priority))) return false;
  if (f.text.trim()) {
    const q = f.text.trim().toLowerCase();
    if (!t.name.toLowerCase().includes(q) && !String(t.key).includes(q) && !t.tags.some((x) => x.toLowerCase().includes(q))) return false;
  }
  return true;
}

const PRI_RANK: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

export function sortTasks(list: Task[], by: SortBy): Task[] {
  const arr = [...list];
  if (by === 'manual') arr.sort((a, b) => a.position - b.position);
  if (by === 'name') arr.sort((a, b) => a.name.localeCompare(b.name));
  if (by === 'due') arr.sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || a.position - b.position);
  if (by === 'priority') arr.sort((a, b) => (PRI_RANK[a.priority ?? ''] ?? 9) - (PRI_RANK[b.priority ?? ''] ?? 9) || a.position - b.position);
  return arr;
}

export interface Group {
  key: string;
  label: string;
  color: string;
  tasks: Task[];
  /** what dropping or adding into this group sets */
  kind: GroupBy;
  value: string | null;
  statusGroup?: StatusGroup;
}

export function groupTasks(s: Store, tasks: Task[], by: GroupBy, listIds: string[], members: Member[]): Group[] {
  if (by === 'none') return [{ key: 'all', label: 'All tasks', color: '#16171D', tasks, kind: 'none', value: null }];

  if (by === 'status') {
    // Merge statuses by name across the lists in scope, ordered by group then first appearance.
    const seen = new Map<string, Group & { order: number }>();
    let i = 0;
    for (const id of listIds) {
      for (const st of statusesForList(s, id)) {
        const k = st.name.toLowerCase();
        if (!seen.has(k)) seen.set(k, { key: k, label: st.name, color: st.color, tasks: [], kind: 'status', value: st.name, statusGroup: st.group, order: GROUP_ORDER.indexOf(st.group) * 100 + i++ });
      }
    }
    for (const t of tasks) {
      const st = statusOf(s, t);
      seen.get(st.name.toLowerCase())?.tasks.push(t);
    }
    return [...seen.values()].sort((a, b) => a.order - b.order);
  }

  if (by === 'priority') {
    const gs: Group[] = PRIORITIES.map((p) => ({ key: p.id, label: p.name, color: p.color, tasks: [], kind: 'priority', value: p.id }));
    gs.push({ key: 'none', label: 'No priority', color: '#c4c6c9', tasks: [], kind: 'priority', value: null });
    for (const t of tasks) gs.find((g) => g.value === (t.priority ?? null))!.tasks.push(t);
    return gs;
  }

  // assignee
  const gs: Group[] = members.map((m) => ({ key: m.id, label: m.name, color: m.color, tasks: [], kind: 'assignee', value: m.id }));
  gs.push({ key: 'none', label: 'Unassigned', color: '#c4c6c9', tasks: [], kind: 'assignee', value: null });
  for (const t of tasks) {
    if (!t.assignees.length) gs[gs.length - 1].tasks.push(t);
    for (const a of t.assignees) gs.find((g) => g.value === a)?.tasks.push(t);
  }
  return gs.filter((g) => g.tasks.length || g.value === null);
}

/** What a task needs to change to land in a group (status by name, priority, or assignee swap). */
export function patchForGroup(s: Store, t: Task, g: Group, fromValue?: string | null): Partial<Task> | null {
  if (g.kind === 'status') {
    const st = statusesForList(s, t.listId).find((x) => x.name.toLowerCase() === g.key);
    if (!st) return null;
    return st.id === t.statusId ? null : { statusId: st.id };
  }
  if (g.kind === 'priority') return (t.priority ?? null) === g.value ? null : { priority: g.value as Priority };
  if (g.kind === 'assignee') {
    let a = t.assignees.filter((x) => x !== fromValue);
    if (g.value && !a.includes(g.value)) a = [...a, g.value];
    if (!g.value) a = [];
    return { assignees: a };
  }
  return null;
}

