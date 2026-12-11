import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { schema, type DB } from '../db';
import { DB_TOKEN, config, forbidden, type MemberRow } from './base';
import { localNow } from './digest.service';
import { isClientWaitStatus, statusesForList } from '../domain/logic';
import type { Status } from '../domain/types';

const DAY = 864e5;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : null);
/** Hours a full-time person is available per week (for utilisation). */
const WEEK_HOURS = 40;

type TaskRow = typeof schema.tasks.$inferSelect;

/**
 * Numbers for the two dashboards. The personal one only ever reads the signed-in person's own work.
 * The company one is for owners: delivery, clients (folders and lists in the "Clients" space), team, time, adoption.
 */
@Injectable()
export class DashboardService {
  constructor(@Inject(DB_TOKEN) private db: DB) {}

  private async load(ws: string) {
    const [spaces, folders, lists, tasks, members] = await Promise.all([
      this.db.select().from(schema.spaces).where(eq(schema.spaces.workspaceId, ws)),
      this.db.select().from(schema.folders).where(eq(schema.folders.workspaceId, ws)),
      this.db.select().from(schema.lists).where(eq(schema.lists.workspaceId, ws)),
      this.db.select().from(schema.tasks).where(and(eq(schema.tasks.workspaceId, ws), isNull(schema.tasks.deletedAt))),
      this.db.select().from(schema.members).where(eq(schema.members.workspaceId, ws)),
    ]);
    const src = { spaces, folders, lists };
    const stCache = new Map<string, Status[]>();
    const statusOf = (t: TaskRow) => {
      if (!stCache.has(t.listId)) stCache.set(t.listId, statusesForList(src, t.listId));
      const sts = stCache.get(t.listId)!;
      return sts.find((s) => s.id === t.statusId) ?? sts[0];
    };
    const today = localNow(config().tz).date;
    const isDone = (t: TaskRow) => ['done', 'closed'].includes(statusOf(t)?.group ?? '');
    /** Day it was closed. Work finished before K-OS kept this has no date and is left out of the counts. */
    const closedDay = (t: TaskRow) => (t.closedAt ?? '').slice(0, 10);
    const listById = new Map(lists.map((l) => [l.id, l]));
    return { spaces, folders, lists, tasks, members, statusOf, isDone, closedDay, today, listById };
  }

  // ---------------------------------------------------------------- personal

  async personal(me: MemberRow) {
    const d = await this.load(me.workspaceId);
    const { today, statusOf, isDone, closedDay } = d;
    const mine = d.tasks.filter((t) => t.assignees.includes(me.id));
    const open = mine.filter((t) => !isDone(t));
    const closed = mine.filter((t) => isDone(t) && t.closedAt);
    const weekEnd = addDays(today, 6);
    const onTime = (from: string, to: string) => {
      const set = closed.filter((t) => t.dueDate && closedDay(t) >= from && closedDay(t) <= to);
      return { rate: pct(set.filter((t) => closedDay(t) <= t.dueDate!).length, set.length), count: set.length };
    };
    const weekly = Array.from({ length: 8 }, (_, i) => {
      const end = addDays(today, -7 * (7 - i));
      const start = addDays(end, -6);
      return { start, end, closed: closed.filter((t) => closedDay(t) >= start && closedDay(t) <= end).length };
    });

    const since = new Date(Date.parse(`${addDays(today, -13)}T00:00:00+07:00`)).toISOString();
    const entries = await this.db.select().from(schema.timeEntries).where(and(eq(schema.timeEntries.memberId, me.id), gt(schema.timeEntries.startedAt, since)));
    const dayOf = (iso: string) => localNow(config().tz, new Date(iso)).date;
    const daily = Array.from({ length: 7 }, (_, i) => {
      const day = addDays(today, i - 6);
      return { day, minutes: entries.filter((e) => e.endedAt && dayOf(e.startedAt) === day).reduce((n, e) => n + e.minutes, 0) };
    });
    const lastWeekMinutes = entries.filter((e) => e.endedAt && dayOf(e.startedAt) <= addDays(today, -7) && dayOf(e.startedAt) >= addDays(today, -13)).reduce((n, e) => n + e.minutes, 0);
    const byTask = new Map<string, number>();
    for (const e of entries) if (e.endedAt && dayOf(e.startedAt) >= addDays(today, -6)) byTask.set(e.taskId, (byTask.get(e.taskId) ?? 0) + e.minutes);

    const openById = new Map(d.tasks.filter((t) => !isDone(t)).map((t) => [t.id, t]));
    const blockedByOthers = open.filter((t) => (t.waitingOn ?? []).some((x) => openById.has(x) && !openById.get(x)!.assignees.includes(me.id))).map((t) => t.id);
    const blockingOthers = d.tasks.filter((t) => !isDone(t) && !t.assignees.includes(me.id) && (t.waitingOn ?? []).some((x) => open.some((o) => o.id === x))).map((t) => t.id);
    const [unread] = await Promise.all([
      this.db.select({ id: schema.notices.id, kind: schema.notices.kind }).from(schema.notices).where(and(eq(schema.notices.memberId, me.id), eq(schema.notices.read, false))),
    ]);

    // Where my open work sits: per client (Clients space) or per space.
    const clients = this.clientsOf(d);
    const where = new Map<string, number>();
    for (const t of open) {
      const c = clients.find((c) => c.listIds.includes(t.listId));
      const label = c ? c.name : d.spaces.find((s) => s.id === d.listById.get(t.listId)?.spaceId)?.name ?? 'Other';
      where.set(label, (where.get(label) ?? 0) + 1);
    }

    return {
      today,
      counts: {
        open: open.length,
        overdue: open.filter((t) => t.dueDate && t.dueDate < today).length,
        dueToday: open.filter((t) => t.dueDate === today).length,
        dueThisWeek: open.filter((t) => t.dueDate && t.dueDate >= today && t.dueDate <= weekEnd).length,
        inProgress: open.filter((t) => statusOf(t)?.group === 'active').length,
        noDueDate: open.filter((t) => !t.dueDate).length,
        waitingOnClient: open.filter((t) => isClientWaitStatus(statusOf(t))).length,
      },
      onTime: { current: onTime(addDays(today, -29), today), previous: onTime(addDays(today, -59), addDays(today, -30)) },
      weekly,
      time: { daily, weekMinutes: daily.reduce((n, x) => n + x.minutes, 0), lastWeekMinutes, topTasks: [...byTask.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([taskId, minutes]) => ({ taskId, minutes })) },
      blockedByOthers,
      blockingOthers,
      unread: { all: unread.length, mentions: unread.filter((n) => n.kind === 'mention').length },
      workBy: [...where.entries()].sort((a, b) => b[1] - a[1]).map(([label, open]) => ({ label, open })),
    };
  }

  // ----------------------------------------------------------------- company

  /** Clients = folders in the "Clients" space, plus lists sitting directly in it. */
  private clientsOf(d: Awaited<ReturnType<DashboardService['load']>>) {
    const space = d.spaces.find((s) => /^clients?$/i.test(s.name.trim()));
    if (!space) return [];
    const out: { id: string; kind: 'folder' | 'list'; name: string; listIds: string[] }[] = d.folders.filter((f) => f.spaceId === space.id).map((f) => ({ id: f.id, kind: 'folder' as const, name: f.name, listIds: d.lists.filter((l) => l.folderId === f.id).map((l) => l.id) }));
    for (const l of d.lists.filter((l) => l.spaceId === space.id && !l.folderId)) out.push({ id: l.id, kind: 'list' as const, name: l.name, listIds: [l.id] });
    return out;
  }

  async company(me: MemberRow) {
    if (me.role !== 'owner') throw forbidden('This dashboard is for owners');
    const d = await this.load(me.workspaceId);
    const { today, statusOf, isDone, closedDay, tasks } = d;
    const ws = me.workspaceId;
    const weekEnd = addDays(today, 6);
    const open = tasks.filter((t) => !isDone(t));
    const closed = tasks.filter((t) => isDone(t) && t.closedAt);
    const team = d.members.filter((m) => m.status === 'active' && m.role !== 'guest' && !m.mergedInto);
    const guests = new Set(d.members.filter((m) => m.role === 'guest').map((m) => m.id));
    const name = (id: string) => d.members.find((m) => m.id === id)?.name ?? 'Someone';

    const onTime = (set: TaskRow[]) => pct(set.filter((t) => t.dueDate && closedDay(t) <= t.dueDate).length, set.filter((t) => t.dueDate).length);
    const closedIn = (from: string, to: string) => closed.filter((t) => closedDay(t) >= from && closedDay(t) <= to);
    const cur30 = closedIn(addDays(today, -29), today);
    const prev30 = closedIn(addDays(today, -59), addDays(today, -30));
    const cycle = (set: TaskRow[]) => median(set.filter((t) => t.startedAt && t.closedAt).map((t) => Math.max(0, (Date.parse(t.closedAt!) - Date.parse(t.startedAt!)) / DAY)));

    // Time
    const since = new Date(Date.parse(`${addDays(today, -55)}T00:00:00+07:00`)).toISOString();
    const entries = await this.db.select().from(schema.timeEntries).where(and(eq(schema.timeEntries.workspaceId, ws), gt(schema.timeEntries.startedAt, since)));
    const dayOf = (iso: string) => localNow(config().tz, new Date(iso)).date;
    const taskById = new Map(tasks.map((t) => [t.id, t]));
    const minutesIn = (from: string, to: string, f: (e: (typeof entries)[number]) => boolean = () => true) =>
      entries.filter((e) => e.endedAt && dayOf(e.startedAt) >= from && dayOf(e.startedAt) <= to && f(e)).reduce((n, e) => n + e.minutes, 0);

    // Comments for client experience (last 30 days)
    const since30 = new Date(Date.parse(`${addDays(today, -29)}T00:00:00+07:00`)).toISOString();
    const comments = await this.db.select().from(schema.comments).where(and(eq(schema.comments.workspaceId, ws), gt(schema.comments.createdAt, since30)));
    const byTaskComments = new Map<string, typeof comments>();
    for (const c of comments) byTaskComments.set(c.taskId, [...(byTaskComments.get(c.taskId) ?? []), c]);
    for (const v of byTaskComments.values()) v.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const responseHours: number[] = [];
    const unanswered: { taskId: string; at: string; author: string }[] = [];
    for (const [taskId, list] of byTaskComments) {
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (!guests.has(c.authorId)) continue;
        if (i > 0 && guests.has(list[i - 1].authorId)) continue; // count a client's run of comments once
        const reply = list.slice(i + 1).find((x) => !guests.has(x.authorId));
        if (reply) responseHours.push((Date.parse(reply.createdAt) - Date.parse(c.createdAt)) / 36e5);
        else if (Date.now() - Date.parse(c.createdAt) > DAY) unanswered.push({ taskId, at: c.createdAt, author: name(c.authorId) });
      }
    }

    // Clients
    const clients = this.clientsOf(d).map((c) => {
      const all = tasks.filter((t) => c.listIds.includes(t.listId));
      const o = all.filter((t) => !isDone(t));
      const overdue = o.filter((t) => t.dueDate && t.dueDate < today);
      const monthStart = today.slice(0, 8) + '01';
      const monthEnd = addDays(addDays(monthStart, 32).slice(0, 8) + '01', -1);
      const thisMonth = all.filter((t) => t.dueDate && t.dueDate >= monthStart && t.dueDate <= monthEnd);
      const overduePct = o.length ? (overdue.length / o.length) * 100 : 0;
      const next = o.filter((t) => t.dueDate && t.dueDate >= today).sort((a, b) => a.dueDate!.localeCompare(b.dueDate!))[0];
      const lastActive = [...all.map((t) => t.updatedAt), ...comments.filter((x) => all.some((t) => t.id === x.taskId)).map((x) => x.createdAt)].sort().pop() ?? null;
      const people = new Map<string, number>();
      for (const t of o) for (const a of t.assignees) if (!guests.has(a)) people.set(a, (people.get(a) ?? 0) + 1);
      const lead = [...people.entries()].sort((a, b) => b[1] - a[1])[0];
      return {
        id: c.id,
        kind: c.kind,
        name: c.name,
        open: o.length,
        overdue: overdue.length,
        overduePct: Math.round(overduePct),
        health: overduePct > 15 ? 'red' : overduePct > 5 ? 'amber' : 'green',
        progress: pct(thisMonth.filter(isDone).length, thisMonth.length),
        dueThisMonth: thisMonth.length,
        waitingOnClient: o.filter((t) => isClientWaitStatus(statusOf(t))).length,
        next: next ? { taskId: next.id, name: next.name, due: next.dueDate } : null,
        minutes30: minutesIn(addDays(today, -29), today, (e) => c.listIds.includes(taskById.get(e.taskId)?.listId ?? '')),
        revisions30: all.filter((t) => t.updatedAt >= since30).reduce((n, t) => n + t.revisionCount, 0),
        lastActive,
        quiet: o.length > 0 && (!lastActive || Date.now() - Date.parse(lastActive) > 14 * DAY),
        lead: lead ? { id: lead[0], name: name(lead[0]), share: pct(lead[1], o.length) } : null,
      };
    });
    clients.sort((a, b) => ({ red: 0, amber: 1, green: 2 })[a.health as 'red'] - ({ red: 0, amber: 1, green: 2 })[b.health as 'red'] || b.overdue - a.overdue || b.open - a.open);

    // Team
    const dueWeekOf = (id: string) => open.filter((t) => t.assignees.includes(id) && t.dueDate && t.dueDate >= today && t.dueDate <= weekEnd).length;
    const medDue = median(team.map((m) => dueWeekOf(m.id))) ?? 0;
    const people = team.map((m) => {
      const mineOpen = open.filter((t) => t.assignees.includes(m.id));
      const mineClosed30 = cur30.filter((t) => t.assignees.includes(m.id));
      const dueWeek = dueWeekOf(m.id);
      const overdue = mineOpen.filter((t) => t.dueDate && t.dueDate < today).length;
      const minutes7 = minutesIn(addDays(today, -6), today, (e) => e.memberId === m.id);
      return {
        id: m.id,
        name: m.name,
        title: m.title,
        open: mineOpen.length,
        dueWeek,
        overdue,
        inProgress: mineOpen.filter((t) => statusOf(t)?.group === 'active').length,
        onTime30: onTime(mineClosed30),
        closed7: closedIn(addDays(today, -6), today).filter((t) => t.assignees.includes(m.id)).length,
        minutes7,
        utilisation: pct(minutes7, WEEK_HOURS * 60),
        lastActiveAt: m.lastActiveAt,
        load: (dueWeek >= 5 && dueWeek > 2 * medDue) || overdue > 5 ? 'over' : mineOpen.length === 0 ? 'free' : 'ok',
      };
    });
    people.sort((a, b) => b.overdue + b.dueWeek - (a.overdue + a.dueWeek));

    // Trends: 8 weeks
    const trends = Array.from({ length: 8 }, (_, i) => {
      const end = addDays(today, -7 * (7 - i));
      const start = addDays(end, -6);
      const c = closedIn(start, end);
      return { start, end, closed: c.length, onTime: onTime(c), created: tasks.filter((t) => t.createdAt.slice(0, 10) >= start && t.createdAt.slice(0, 10) <= end).length, minutes: minutesIn(start, end) };
    });

    // Needs attention, worst first
    const attention: { severity: 'high' | 'medium'; kind: string; title: string; detail: string; taskIds: string[]; personId?: string; clientId?: string }[] = [];
    const clientOf = (t: TaskRow) => clients.find((c) => this.clientsOf(d).find((x) => x.id === c.id)!.listIds.includes(t.listId));
    const overdueClient = open.filter((t) => t.dueDate && t.dueDate < today && clientOf(t)).sort((a, b) => a.dueDate!.localeCompare(b.dueDate!));
    if (overdueClient.length) attention.push({ severity: 'high', kind: 'overdue', title: `${overdueClient.length} client ${overdueClient.length === 1 ? 'task is' : 'tasks are'} overdue`, detail: `Oldest: ${overdueClient[0].name} (${clientOf(overdueClient[0])!.name}), ${daysBetween(overdueClient[0].dueDate!, today)} days late`, taskIds: overdueClient.slice(0, 50).map((t) => t.id) });
    for (const c of clients.filter((c) => c.health === 'red').slice(0, 3)) attention.push({ severity: 'high', kind: 'client', title: `${c.name} is red`, detail: `${c.overdue} of ${c.open} open tasks overdue (${c.overduePct}%)`, taskIds: [], clientId: c.id });
    const atRisk = open.filter((t) => t.dueDate && t.dueDate >= today && t.dueDate <= addDays(today, 3) && statusOf(t)?.group === 'notstarted');
    if (atRisk.length) attention.push({ severity: 'medium', kind: 'risk', title: `${atRisk.length} ${atRisk.length === 1 ? 'task is' : 'tasks are'} due within 3 days and not started`, detail: atRisk.slice(0, 3).map((t) => t.name).join(', '), taskIds: atRisk.map((t) => t.id) });
    const overdueIds = new Set(open.filter((t) => t.dueDate && t.dueDate < today).map((t) => t.id));
    const blocked = open.filter((t) => (t.waitingOn ?? []).some((x) => overdueIds.has(x)));
    if (blocked.length) attention.push({ severity: 'medium', kind: 'blocked', title: `${blocked.length} ${blocked.length === 1 ? 'task is' : 'tasks are'} held up by overdue work`, detail: blocked.slice(0, 3).map((t) => t.name).join(', '), taskIds: blocked.map((t) => t.id) });
    for (const p of people.filter((p) => p.load === 'over').slice(0, 3)) attention.push({ severity: 'medium', kind: 'person', title: `${p.name} is overloaded`, detail: `${p.dueWeek} due this week, ${p.overdue} overdue`, taskIds: [], personId: p.id });
    if (unanswered.length) attention.push({ severity: 'high', kind: 'client-waiting', title: `${unanswered.length} client ${unanswered.length === 1 ? 'comment has' : 'comments have'} no reply after a day`, detail: unanswered.slice(0, 2).map((u) => `${u.author} on ${taskById.get(u.taskId)?.name ?? 'a task'}`).join('; '), taskIds: [...new Set(unanswered.map((u) => u.taskId))] });
    const longWait = open.filter((t) => isClientWaitStatus(statusOf(t)) && t.statusChangedAt && Date.now() - Date.parse(t.statusChangedAt) > 5 * DAY);
    if (longWait.length) attention.push({ severity: 'medium', kind: 'waiting', title: `${longWait.length} ${longWait.length === 1 ? 'task has' : 'tasks have'} waited on a client for over 5 days`, detail: longWait.slice(0, 3).map((t) => t.name).join(', '), taskIds: longWait.map((t) => t.id) });
    for (const c of clients.filter((c) => c.quiet).slice(0, 3)) attention.push({ severity: 'medium', kind: 'quiet', title: `${c.name} has been quiet for 2 weeks`, detail: `${c.open} open tasks, no updates since ${c.lastActive ? c.lastActive.slice(0, 10) : 'import'}`, taskIds: [], clientId: c.id });
    attention.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'high' ? -1 : 1));

    const active7 = team.filter((m) => m.lastActiveAt && Date.now() - Date.parse(m.lastActiveAt) < 7 * DAY).length;
    const minutes7 = minutesIn(addDays(today, -6), today);
    const stuck = open.filter((t) => statusOf(t)?.group === 'active' && Date.now() - Date.parse(t.updatedAt) > 14 * DAY);
    const waiting = open.filter((t) => isClientWaitStatus(statusOf(t)));

    return {
      today,
      clientsSpaceFound: d.spaces.some((s) => /^clients?$/i.test(s.name.trim())),
      headline: {
        onTime: { current: onTime(cur30), previous: onTime(prev30), basis: cur30.filter((t) => t.dueDate).length },
        overdue: { current: open.filter((t) => t.dueDate && t.dueDate < today).length },
        dueThisWeek: { current: open.filter((t) => t.dueDate && t.dueDate >= today && t.dueDate <= weekEnd).length },
        throughput: { current: closedIn(addDays(today, -6), today).length, previous: closedIn(addDays(today, -13), addDays(today, -7)).length },
        cycleDays: { current: cycle(cur30), previous: cycle(prev30) },
        activeTeam: { current: active7, of: team.length },
        hours: { current: Math.round(minutes7 / 6) / 10, previous: Math.round(minutesIn(addDays(today, -13), addDays(today, -7)) / 6) / 10, utilisation: pct(minutes7, team.length * WEEK_HOURS * 60) },
      },
      attention,
      clients,
      people,
      trends,
      delivery: {
        overdueAge: {
          d1to3: open.filter((t) => t.dueDate && t.dueDate < today && daysBetween(t.dueDate, today) <= 3).length,
          d4to14: open.filter((t) => t.dueDate && daysBetween(t.dueDate, today) >= 4 && daysBetween(t.dueDate, today) <= 14).length,
          over14: open.filter((t) => t.dueDate && daysBetween(t.dueDate, today) > 14).length,
        },
        stuck: stuck.length,
        stuckIds: stuck.slice(0, 100).map((t) => t.id),
        inProgress: open.filter((t) => statusOf(t)?.group === 'active').length,
        reopened30: tasks.filter((t) => t.reopenCount > 0 && t.updatedAt >= since30).length,
        slipped30: tasks.filter((t) => t.slipCount > 0 && t.updatedAt >= since30).length,
        unplanned30: tasks.filter((t) => { if (t.createdAt < since30 || !t.dueDate) return false; const lead = daysBetween(t.createdAt.slice(0, 10), t.dueDate); return lead >= 0 && lead <= 2; }).length,
      },
      clientExperience: {
        medianResponseHours: (() => {
          const m = median(responseHours);
          return m === null ? null : Math.round(m * 10) / 10;
        })(),
        replies: responseHours.length,
        unanswered: unanswered.length,
        waitingOnClient: waiting.length,
        waitingDays: median(waiting.filter((t) => t.statusChangedAt).map((t) => (Date.now() - Date.parse(t.statusChangedAt!)) / DAY)),
        guestComments30: comments.filter((c) => guests.has(c.authorId)).length,
      },
      adoption: {
        active7,
        team: team.length,
        notJoined: d.members.filter((m) => m.status === 'invited' && !m.mergedInto).length,
        noAssignee: open.filter((t) => !t.assignees.length).length,
        noDueDate: open.filter((t) => !t.dueDate).length,
        trackingTime: new Set(entries.filter((e) => dayOf(e.startedAt) >= addDays(today, -6)).map((e) => e.memberId)).size,
      },
    };
  }
}
