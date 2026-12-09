import type { Task } from '../types';
import { addDays, daysBetween } from './util';

/**
 * Same rule as the server: when a task's dates change, tasks waiting on it that would start on or before its
 * due date move later (keeping their length) to start the day after, down the chain. Never earlier.
 */
export function cascadeShift(tasks: Task[], rootId: string, rootDates: { startDate: string | null; dueDate: string | null }, canEdit: (t: Task) => boolean) {
  const dates = new Map<string, { startDate: string | null; dueDate: string | null }>([[rootId, rootDates]]);
  const moved = new Map<string, { startDate: string | null; dueDate: string | null; days: number; because: string }>();
  const queue = [rootId];
  for (let guard = 0; queue.length && guard < 2000; guard++) {
    const curId = queue.shift()!;
    const cur = tasks.find((t) => t.id === curId);
    const d = dates.get(curId) ?? cur;
    const end = d && (d.dueDate ?? d.startDate);
    if (!cur || !end) continue;
    for (const dep of tasks) {
      if (!(dep.waitingOn ?? []).includes(curId) || !canEdit(dep)) continue;
      const own = dates.get(dep.id) ?? dep;
      const start = own.startDate ?? own.dueDate;
      if (!start || start > end) continue;
      const days = daysBetween(start, end) + 1;
      const next = { startDate: own.startDate ? addDays(own.startDate, days) : null, dueDate: own.dueDate ? addDays(own.dueDate, days) : null };
      dates.set(dep.id, next);
      moved.set(dep.id, { ...next, days: (moved.get(dep.id)?.days ?? 0) + days, because: `KR-${cur.key}` });
      queue.push(dep.id);
    }
  }
  return moved;
}
