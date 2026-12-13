import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { config, type MemberRow } from '../core/base';
import type { DataService } from '../core/data.service';
import type { TasksService } from '../core/tasks.service';
import type { TimeService } from '../core/time.service';
import type { DashboardService } from '../core/dashboard.service';
import { statusesForList } from '../domain/logic';
import type { Status, Task } from '../domain/types';

export interface Services {
  data: DataService;
  tasks: TasksService;
  time: TimeService;
  dash: DashboardService;
}

type Boot = Awaited<ReturnType<DataService['bootstrap']>>;

const DONE = ['done', 'closed'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const today = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10); // Jakarta

class UserError extends Error {}

/** Everything the tools need about what this person can see, loaded once per call. */
class View {
  constructor(public b: Boot) {}
  statuses(listId: string): Status[] {
    return statusesForList({ spaces: this.b.spaces.map((s) => ({ id: s.id, statuses: s.statuses })), folders: this.b.folders.map((f) => ({ id: f.id, statuses: f.statuses ?? null })), lists: this.b.lists.map((l) => ({ id: l.id, spaceId: l.spaceId, folderId: l.folderId, statuses: l.statuses ?? null })) }, listId);
  }
  status(t: Task) {
    return this.statuses(t.listId).find((s) => s.id === t.statusId);
  }
  done(t: Task) {
    return DONE.includes(this.status(t)?.group ?? '');
  }
  person(id: string) {
    return this.b.members.find((m) => m.id === id)?.name ?? 'Someone';
  }
  path(listId: string) {
    const l = this.b.lists.find((x) => x.id === listId);
    if (!l) return '';
    const s = this.b.spaces.find((x) => x.id === l.spaceId)?.name;
    const f = l.folderId ? this.b.folders.find((x) => x.id === l.folderId)?.name : null;
    return [s, f, l.name].filter(Boolean).join(' / ');
  }
  link(t: Task) {
    return `${config().appUrl}/#task-${t.id}`;
  }
  /** "KR-123", "123" or an internal id. */
  task(ref: string): Task {
    const r = ref.trim();
    const m = r.match(/^(?:KR-)?(\d+)$/i);
    const t = m ? this.b.tasks.find((x) => x.key === Number(m[1])) : this.b.tasks.find((x) => x.id === r);
    if (!t) throw new UserError(`No task "${ref}" that you can open. Use search_tasks to find it.`);
    return t;
  }
  /** A person by name, email or "me". */
  member(ref: string): string {
    const r = ref.trim().toLowerCase();
    if (r === 'me' || r === 'myself') return this.b.me.id;
    const active = this.b.members.filter((m) => m.status !== 'removed');
    const exact = active.filter((m) => m.email?.toLowerCase() === r || m.name.toLowerCase() === r);
    if (exact.length === 1) return exact[0].id;
    const part = active.filter((m) => m.name.toLowerCase().includes(r) || m.email?.toLowerCase().startsWith(r));
    if (part.length === 1) return part[0].id;
    if (!part.length) throw new UserError(`Nobody in K-OS matches "${ref}". Use list_people.`);
    throw new UserError(`"${ref}" matches ${part.map((m) => m.name).join(', ')}. Say which one.`);
  }
  list(ref: string) {
    const r = ref.trim().toLowerCase();
    const byId = this.b.lists.find((l) => l.id === ref.trim());
    if (byId) return byId;
    const hits = this.b.lists.filter((l) => l.name.toLowerCase() === r || this.path(l.id).toLowerCase() === r);
    const loose = hits.length ? hits : this.b.lists.filter((l) => this.path(l.id).toLowerCase().includes(r));
    if (loose.length === 1) return loose[0];
    if (!loose.length) throw new UserError(`No list "${ref}" that you can open. Use list_spaces.`);
    throw new UserError(`"${ref}" matches several lists: ${loose.slice(0, 8).map((l) => `${this.path(l.id)} (id ${l.id})`).join('; ')}. Give the full path or the id.`);
  }
  statusIn(listId: string, name: string) {
    const sts = this.statuses(listId);
    const n = name.trim().toLowerCase();
    const s = sts.find((x) => x.name.toLowerCase() === n) ?? sts.find((x) => x.name.toLowerCase().includes(n)) ?? (n === 'done' || n === 'complete' || n === 'closed' ? sts.find((x) => DONE.includes(x.group)) : undefined);
    if (!s) throw new UserError(`This list has no status "${name}". Its statuses: ${sts.map((x) => x.name).join(', ')}.`);
    return s.id;
  }
  /** A one-line summary for lists of tasks. */
  row(t: Task) {
    return {
      ref: `KR-${t.key}`,
      name: t.name,
      status: this.status(t)?.name ?? '',
      done: this.done(t),
      priority: t.priority,
      due: t.dueDate,
      assignees: t.assignees.map((a) => this.person(a)),
      list: this.path(t.listId),
      url: this.link(t),
    };
  }
  full(t: Task) {
    const subs = this.b.tasks.filter((x) => x.parentId === t.id);
    const parent = t.parentId ? this.b.tasks.find((x) => x.id === t.parentId) : null;
    return {
      ...this.row(t),
      description: t.description,
      start: t.startDate,
      tags: t.tags,
      parent: parent ? `KR-${parent.key} ${parent.name}` : null,
      subtasks: subs.map((s) => this.row(s)),
      checklist: t.checklist.map((c) => `${c.done ? '[x]' : '[ ]'} ${c.text}`),
      waitingOn: (t.waitingOn ?? []).map((id) => this.b.tasks.find((x) => x.id === id)).filter(Boolean).map((x) => `KR-${x!.key} ${x!.name}`),
      timeSpentMinutes: t.timeSpent ?? 0,
      attachments: (t.attachments ?? []).map((a) => a.name),
      comments: t.comments.slice(-30).map((c) => ({ by: this.person(c.authorId), at: c.createdAt, text: c.body })),
      createdBy: this.person(t.createdBy),
      createdAt: t.createdAt,
      statusesAvailable: this.statuses(t.listId).map((s) => s.name),
    };
  }
}

const ok = (v: unknown) => ({ content: [{ type: 'text' as const, text: typeof v === 'string' ? v : JSON.stringify(v, null, 1) }] });
const fail = (msg: string) => ({ content: [{ type: 'text' as const, text: msg }], isError: true });

/** Build the MCP server for one request, acting as `me`. */
export function buildServer(me: MemberRow, s: Services) {
  const server = new McpServer(
    { name: 'K-OS', version: '1.0.0' },
    {
      instructions:
        'K-OS is Krona\'s work management app (spaces > folders > lists > tasks). Tasks are referred to as KR-<number>. ' +
        'Every tool acts as the signed-in person and sees only what they can open in K-OS. Dates are YYYY-MM-DD in Jakarta time. ' +
        'When you mention a task, link it with its url.',
    },
  );
  const view = async () => new View(await s.data.bootstrap(me, { kind: 'all' }));
  const run =
    <A>(fn: (a: A) => Promise<unknown>) =>
    async (a: A) => {
      try {
        return ok(await fn(a));
      } catch (e) {
        const msg = (e as { response?: { message?: string }; message?: string }).response?.message ?? (e as Error).message ?? 'Something went wrong';
        return fail(String(msg));
      }
    };
  const RO = { readOnlyHint: true, openWorldHint: false };

  server.registerTool(
    'whoami',
    { title: 'Who am I', description: 'The K-OS person Claude is acting as, and today\'s date in Jakarta.', inputSchema: {}, annotations: RO },
    run(async () => {
      const v = await view();
      return { name: v.b.me.name, email: v.b.me.email, role: v.b.me.role, workspace: v.b.workspace.name, today: today() };
    }),
  );

  server.registerTool(
    'list_spaces',
    { title: 'List spaces, folders and lists', description: 'The spaces, folders and lists this person can open, with open-task counts. Use it to find where to create a task.', inputSchema: {}, annotations: RO },
    run(async () => {
      const v = await view();
      return v.b.spaces.map((sp) => {
        const listOut = (l: (typeof v.b.lists)[number]) => ({ id: l.id, name: l.name, openTasks: v.b.tasks.filter((t) => t.listId === l.id && !t.parentId && !v.done(t)).length });
        return {
          space: sp.name,
          lists: v.b.lists.filter((l) => l.spaceId === sp.id && !l.folderId).map(listOut),
          folders: v.b.folders.filter((f) => f.spaceId === sp.id).map((f) => ({ folder: f.name, lists: v.b.lists.filter((l) => l.folderId === f.id).map(listOut) })),
        };
      });
    }),
  );

  server.registerTool(
    'list_people',
    { title: 'List people', description: 'People in the K-OS workspace, with their role and title.', inputSchema: {}, annotations: RO },
    run(async () => {
      const v = await view();
      return v.b.members.filter((m) => m.status !== 'removed').map((m) => ({ name: m.name, email: m.email, role: m.role, title: m.title ?? '' }));
    }),
  );

  server.registerTool(
    'search_tasks',
    {
      title: 'Search tasks',
      description: 'Find tasks by words in the name or description and/or filters. Returns up to `limit` tasks (default 30), most urgent first.',
      inputSchema: {
        query: z.string().optional().describe('Words to look for in the task name or description'),
        assignee: z.string().optional().describe('A person name, email or "me"'),
        list: z.string().optional().describe('A list name, "Space / Folder / List" path, or list id'),
        status: z.string().optional().describe('A status name, e.g. "in progress"'),
        state: z.enum(['open', 'done', 'any']).optional().describe('Default open'),
        dueBefore: z.string().optional().describe('YYYY-MM-DD, inclusive'),
        dueAfter: z.string().optional().describe('YYYY-MM-DD, inclusive'),
        overdue: z.boolean().optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
      annotations: RO,
    },
    run(async (a: { query?: string; assignee?: string; list?: string; status?: string; state?: 'open' | 'done' | 'any'; dueBefore?: string; dueAfter?: string; overdue?: boolean; limit?: number }) => {
      const v = await view();
      let ts = v.b.tasks;
      const state = a.state ?? 'open';
      if (state === 'open') ts = ts.filter((t) => !v.done(t));
      if (state === 'done') ts = ts.filter((t) => v.done(t));
      if (a.assignee) {
        const id = v.member(a.assignee);
        ts = ts.filter((t) => t.assignees.includes(id));
      }
      if (a.list) {
        const l = v.list(a.list);
        ts = ts.filter((t) => t.listId === l.id);
      }
      if (a.status) {
        const n = a.status.toLowerCase();
        ts = ts.filter((t) => (v.status(t)?.name ?? '').toLowerCase().includes(n));
      }
      if (a.dueBefore) ts = ts.filter((t) => t.dueDate && t.dueDate <= a.dueBefore!);
      if (a.dueAfter) ts = ts.filter((t) => t.dueDate && t.dueDate >= a.dueAfter!);
      if (a.overdue) ts = ts.filter((t) => t.dueDate && t.dueDate < today() && !v.done(t));
      if (a.query?.trim()) {
        const words = a.query.toLowerCase().split(/\s+/).filter(Boolean);
        const keyHit = a.query.match(/KR-?(\d+)/i);
        ts = ts.filter((t) => (keyHit && t.key === Number(keyHit[1])) || words.every((w) => `${t.name} ${t.description}`.toLowerCase().includes(w)));
      }
      const pr = { urgent: 0, high: 1, normal: 2, low: 3 } as Record<string, number>;
      ts = [...ts].sort((x, y) => (x.dueDate ?? '9999').localeCompare(y.dueDate ?? '9999') || (pr[x.priority ?? ''] ?? 4) - (pr[y.priority ?? ''] ?? 4));
      const limit = a.limit ?? 30;
      return { total: ts.length, shown: Math.min(limit, ts.length), tasks: ts.slice(0, limit).map((t) => v.row(t)) };
    }),
  );

  server.registerTool(
    'my_work',
    { title: 'My work', description: 'The signed-in person\'s open tasks, grouped into overdue, today, this week, later and no date.', inputSchema: {}, annotations: RO },
    run(async () => {
      const v = await view();
      const d = today();
      const week = new Date(Date.parse(d) + 6 * 864e5).toISOString().slice(0, 10);
      const mine = v.b.tasks.filter((t) => t.assignees.includes(v.b.me.id) && !v.done(t)).sort((x, y) => (x.dueDate ?? '9999').localeCompare(y.dueDate ?? '9999'));
      const g = (f: (t: Task) => boolean) => mine.filter(f).map((t) => v.row(t));
      return {
        today: d,
        overdue: g((t) => !!t.dueDate && t.dueDate < d),
        dueToday: g((t) => t.dueDate === d),
        thisWeek: g((t) => !!t.dueDate && t.dueDate > d && t.dueDate <= week),
        later: g((t) => !!t.dueDate && t.dueDate > week),
        noDate: g((t) => !t.dueDate),
      };
    }),
  );

  server.registerTool(
    'get_task',
    { title: 'Get a task', description: 'Everything about one task: description, status, people, dates, subtasks, checklist, comments, time spent and its link.', inputSchema: { task: z.string().describe('KR-123 or the task id') }, annotations: RO },
    run(async (a: { task: string }) => {
      const v = await view();
      const light = v.task(a.task);
      const full = await s.data.taskFor(me, light.id);
      return v.full(full ?? light);
    }),
  );

  const editFields = {
    description: z.string().optional().describe('Plain text or markdown'),
    status: z.string().optional().describe('A status name in the task\'s list'),
    assignees: z.array(z.string()).optional().describe('People by name, email or "me". Replaces the current assignees.'),
    priority: z.enum(['urgent', 'high', 'normal', 'low', 'none']).optional(),
    startDate: z.string().optional().describe('YYYY-MM-DD, or "none" to clear'),
    dueDate: z.string().optional().describe('YYYY-MM-DD, or "none" to clear'),
    tags: z.array(z.string()).optional(),
  };
  type Edit = { description?: string; status?: string; assignees?: string[]; priority?: string; startDate?: string; dueDate?: string; tags?: string[] };
  const toPatch = (v: View, listId: string, a: Edit) => {
    const p: Record<string, unknown> = {};
    if (a.description !== undefined) p.description = a.description;
    if (a.status) p.statusId = v.statusIn(listId, a.status);
    if (a.assignees) p.assignees = a.assignees.map((x) => v.member(x));
    if (a.priority) p.priority = a.priority === 'none' ? null : a.priority;
    for (const k of ['startDate', 'dueDate'] as const) {
      const val = a[k];
      if (val === undefined) continue;
      if (val === 'none' || val === '') p[k] = null;
      else if (DATE.test(val)) p[k] = val;
      else throw new UserError(`${k} must be YYYY-MM-DD`);
    }
    if (a.tags) p.tags = a.tags;
    return p;
  };

  server.registerTool(
    'create_task',
    {
      title: 'Create a task',
      description: 'Create a task (or a subtask) in a list, as the signed-in person. Needs edit access to the list.',
      inputSchema: { name: z.string().min(1).max(300), list: z.string().optional().describe('List name, path or id. Not needed for a subtask.'), parent: z.string().optional().describe('KR-123 of the parent, to make a subtask'), ...editFields },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    run(async (a: Edit & { name: string; list?: string; parent?: string }) => {
      const v = await view();
      const parent = a.parent ? v.task(a.parent) : null;
      if (!parent && !a.list) throw new UserError('Say which list to put the task in (use list_spaces), or give a parent task.');
      const listId = parent ? parent.listId : v.list(a.list!).id;
      const t = await s.tasks.create(me, { listId, parentId: parent?.id ?? null, name: a.name, ...toPatch(v, listId, a) });
      const v2 = await view();
      return { created: v2.row(v2.task(t!.id)) };
    }),
  );

  server.registerTool(
    'update_task',
    {
      title: 'Update a task',
      description: 'Change a task: rename, status, assignees, priority, dates, description or tags. Only the fields given change.',
      inputSchema: { task: z.string().describe('KR-123 or the task id'), name: z.string().max(300).optional(), ...editFields },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    run(async (a: Edit & { task: string; name?: string }) => {
      const v = await view();
      const t = v.task(a.task);
      const patch = toPatch(v, t.listId, a);
      if (a.name) patch.name = a.name;
      if (!Object.keys(patch).length) throw new UserError('Nothing to change.');
      await s.tasks.update(me, t.id, patch);
      const v2 = await view();
      return { updated: v2.row(v2.task(t.id)) };
    }),
  );

  server.registerTool(
    'add_comment',
    { title: 'Comment on a task', description: 'Post a comment on a task as the signed-in person. Assignees and watchers are notified.', inputSchema: { task: z.string(), text: z.string().min(1).max(10000) }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
    run(async (a: { task: string; text: string }) => {
      const v = await view();
      const t = v.task(a.task);
      await s.tasks.comment(me, t.id, a.text);
      return { commented: `KR-${t.key}`, url: v.link(t) };
    }),
  );

  server.registerTool(
    'log_time',
    {
      title: 'Log time',
      description: 'Record time the signed-in person spent on a task.',
      inputSchema: { task: z.string(), minutes: z.number().int().min(1).max(1440), date: z.string().optional().describe('YYYY-MM-DD, default today'), note: z.string().max(200).optional() },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    run(async (a: { task: string; minutes: number; date?: string; note?: string }) => {
      const v = await view();
      const t = v.task(a.task);
      await s.time.add(me, t.id, { minutes: a.minutes, date: a.date ?? today(), note: a.note ?? '' });
      return { logged: `${a.minutes} min on KR-${t.key}`, url: v.link(t) };
    }),
  );

  server.registerTool(
    'my_dashboard',
    { title: 'My dashboard', description: 'The signed-in person\'s own numbers: open, overdue, finished, on-time rate and time tracked.', inputSchema: {}, annotations: RO },
    run(async () => s.dash.personal(me)),
  );

  if (me.role === 'owner') {
    server.registerTool(
      'company_overview',
      { title: 'Company overview', description: 'The owner\'s company dashboard: delivery, workload by person, clients and time. Owner only.', inputSchema: {}, annotations: RO },
      run(async () => s.dash.company(me)),
    );
  }

  return server;
}
