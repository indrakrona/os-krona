import { WebhooksService } from '../api/webhooks.service';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { schema, type DB } from '../db';
import { DB_TOKEN, bad, notFound, str, type MemberRow, type TaskRow } from './base';
import { AccessService, type Ctx } from './access.service';
import { DataService } from './data.service';
import { NotifyService } from './notify.service';
import { RealtimeGateway } from './realtime.gateway';
import { DriveService } from '../drive/drive.service';
import { REPEAT_LABEL, cleanId, describeChange, historyChange, mapStatus, nextRepeatDates, statusesForList, uid } from '../domain/logic';
import { localNow } from './digest.service';
import { config } from './base';
import type { ChecklistItem, FieldValue, Priority, Repeat, Task } from '../domain/types';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const dayMs = 864e5;
const toDay = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const addDays = (d: string, n: number) => new Date(toDay(d) + n * dayMs).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((toDay(b) - toDay(a)) / dayMs);
const PRIORITIES = ['urgent', 'high', 'normal', 'low'];

type Patch = Partial<Pick<Task, 'name' | 'description' | 'statusId' | 'assignees' | 'priority' | 'startDate' | 'dueDate' | 'tags' | 'fields' | 'checklist' | 'position' | 'waitingOn' | 'repeat'>>;

@Injectable()
export class TasksService {
  constructor(
    @Inject(DB_TOKEN) private db: DB,
    private access: AccessService,
    private data: DataService,
    private notify: NotifyService,
    private rt: RealtimeGateway,
    private drive: DriveService,
    private hooks: WebhooksService,
  ) {}

  private statusSource(ctx: Ctx) {
    return { spaces: ctx.spaces, folders: ctx.folders, lists: ctx.lists };
  }

  /** Validate and normalise an incoming patch against the task's list and the workspace. */
  private async clean(ctx: Ctx, listId: string, raw: Record<string, unknown>): Promise<Patch> {
    const p: Patch = {};
    if ('name' in raw) p.name = str(raw.name, 500).replace(/\s+/g, ' ').trim();
    if ('description' in raw) p.description = str(raw.description, 50_000);
    if ('statusId' in raw) {
      const sts = statusesForList(this.statusSource(ctx), listId);
      if (!sts.some((s) => s.id === raw.statusId)) throw bad('That status does not exist in this list');
      p.statusId = raw.statusId as string;
    }
    if ('assignees' in raw) {
      const ids = Array.isArray(raw.assignees) ? [...new Set(raw.assignees.filter((x): x is string => typeof x === 'string'))] : [];
      if (ids.length) {
        const found = await this.db.select({ id: schema.members.id }).from(schema.members).where(and(eq(schema.members.workspaceId, ctx.me.workspaceId), inArray(schema.members.id, ids)));
        if (found.length !== ids.length) throw bad('One of those people is not in this workspace');
      }
      p.assignees = ids;
    }
    if ('priority' in raw) {
      if (raw.priority !== null && !PRIORITIES.includes(raw.priority as string)) throw bad('Unknown priority');
      p.priority = raw.priority as Priority;
    }
    for (const k of ['startDate', 'dueDate'] as const) {
      if (k in raw) {
        if (raw[k] !== null && !(typeof raw[k] === 'string' && DATE.test(raw[k] as string))) throw bad('Dates use the form YYYY-MM-DD');
        p[k] = raw[k] as string | null;
      }
    }
    if ('tags' in raw) p.tags = Array.isArray(raw.tags) ? [...new Set(raw.tags.map((t) => str(t, 60).trim()).filter(Boolean))].slice(0, 30) : [];
    if ('fields' in raw && raw.fields && typeof raw.fields === 'object') {
      const out: Record<string, FieldValue> = {};
      for (const [k, v] of Object.entries(raw.fields as Record<string, unknown>)) {
        if (v === null || typeof v === 'boolean' || typeof v === 'number') out[k.slice(0, 64)] = v as FieldValue;
        else if (typeof v === 'string') out[k.slice(0, 64)] = v.slice(0, 2000);
      }
      p.fields = out;
    }
    if ('checklist' in raw) {
      p.checklist = (Array.isArray(raw.checklist) ? raw.checklist : [])
        .filter((c): c is ChecklistItem => !!c && typeof c === 'object')
        .slice(0, 200)
        .map((c) => ({ id: cleanId(c.id, 'c-'), text: str(c.text, 500), done: !!c.done }));
    }
    if ('position' in raw && typeof raw.position === 'number' && Number.isFinite(raw.position)) p.position = raw.position;
    if ('repeat' in raw) {
      const r = raw.repeat as Record<string, unknown> | null;
      if (r === null) p.repeat = null;
      else if (r && typeof r === 'object' && typeof r.every === 'string' && r.every in REPEAT_LABEL) p.repeat = { every: r.every as Repeat['every'], on: r.on === 'schedule' ? 'schedule' : 'done' };
      else throw bad('Repeat every day, week, 2 weeks, month or year');
    }
    if ('waitingOn' in raw) {
      const ids = Array.isArray(raw.waitingOn) ? [...new Set(raw.waitingOn.filter((x): x is string => typeof x === 'string'))].slice(0, 50) : [];
      if (ids.length) {
        const found = await this.db.select({ id: schema.tasks.id }).from(schema.tasks).where(and(eq(schema.tasks.workspaceId, ctx.me.workspaceId), inArray(schema.tasks.id, ids), isNull(schema.tasks.deletedAt)));
        if (found.length !== ids.length) throw bad('One of those tasks no longer exists');
      }
      p.waitingOn = ids;
    }
    return p;
  }

  private async members(ws: string) {
    return this.db.select({ id: schema.members.id, name: schema.members.name }).from(schema.members).where(eq(schema.members.workspaceId, ws));
  }

  private async log(ws: string, taskId: string, actorId: string, lines: string[]) {
    if (!lines.length) return;
    const now = new Date().toISOString();
    await this.db.insert(schema.activity).values(lines.map((text) => ({ id: uid('a-'), workspaceId: ws, taskId, actorId, text, at: now })));
  }

  /** Send a changed task to everyone looking at it, and to webhooks (as task.updated unless told otherwise). */
  async broadcast(taskId: string, event: 'task.created' | 'task.updated' | 'comment.created' | null = 'task.updated', extra: { commentId?: string } = {}) {
    // Comments, files and time change the task without touching its row: mark it changed for "since" loads.
    await this.db.update(schema.tasks).set({ changedAt: sql`now()` }).where(eq(schema.tasks.id, taskId));
    const t = await this.data.task(taskId);
    if (t) await this.rt.emitForList((await this.data.taskRow(taskId))!.workspaceId, t.listId, 'task:upsert', t);
    if (t && event) void this.hooks.emit(event, taskId, extra);
    return t;
  }

  async create(me: MemberRow, raw: Record<string, unknown>) {
    const ctx = await this.access.load(me);
    const listId = str(raw.listId, 64);
    this.access.require(ctx, 'list', listId, 'edit');
    let parentId: string | null = null;
    if (raw.parentId) {
      const parent = await this.data.taskRow(str(raw.parentId, 64));
      if (!parent || parent.listId !== listId) throw bad('The parent task is not in this list');
      parentId = parent.id;
    }
    const p = await this.clean(ctx, listId, raw);
    const sts = statusesForList(this.statusSource(ctx), listId);
    const [{ key }] = await this.db
      .update(schema.workspaces)
      .set({ nextKey: sql`${schema.workspaces.nextKey} + 1` })
      .where(eq(schema.workspaces.id, me.workspaceId))
      .returning({ key: sql<number>`${schema.workspaces.nextKey} - 1` });
    const siblings = await this.db
      .select({ max: sql<number>`coalesce(max(${schema.tasks.position}), 0)` })
      .from(schema.tasks)
      .where(and(eq(schema.tasks.listId, listId), parentId ? eq(schema.tasks.parentId, parentId) : isNull(schema.tasks.parentId)));
    const id = cleanId(raw.id, 't-');
    if (await this.data.taskRow(id, true)) throw bad('A task with this id already exists');
    const assignees = p.assignees ?? [];
    const row: typeof schema.tasks.$inferInsert = {
      id,
      workspaceId: me.workspaceId,
      key: Number(key),
      listId,
      parentId,
      name: p.name || 'Untitled task',
      description: p.description ?? '',
      statusId: p.statusId ?? sts[0].id,
      assignees,
      watchers: [...new Set([me.id, ...assignees])],
      priority: p.priority ?? null,
      startDate: p.startDate ?? null,
      dueDate: p.dueDate ?? null,
      tags: p.tags ?? [],
      fields: p.fields ?? {},
      checklist: p.checklist ?? [],
      position: p.position ?? Number(siblings[0]?.max ?? 0) + 1024,
      createdBy: me.id,
      statusChangedAt: new Date().toISOString(),
      ...(['done', 'closed'].includes(sts.find((x) => x.id === (p.statusId ?? sts[0].id))?.group ?? '') ? { closedAt: new Date().toISOString(), startedAt: new Date().toISOString() } : {}),
      ...(sts.find((x) => x.id === (p.statusId ?? sts[0].id))?.group === 'active' ? { startedAt: new Date().toISOString() } : {}),
    };
    await this.db.insert(schema.tasks).values(row);
    await this.log(me.workspaceId, id, me.id, ['created this task']);
    if (parentId) {
      await this.log(me.workspaceId, parentId, me.id, [`added subtask "${row.name}"`]);
      await this.broadcast(parentId);
    }
    if (assignees.length) await this.notify.notify({ workspaceId: me.workspaceId, taskId: id, taskName: row.name, actorId: me.id, recipients: assignees, kind: 'assigned', text: 'assigned you' });
    return this.broadcast(id, 'task.created');
  }

  async update(me: MemberRow, id: string, raw: Record<string, unknown>) {
    const row = await this.data.taskRow(id);
    if (!row || row.workspaceId !== me.workspaceId) throw notFound('Task not found');
    const ctx = await this.access.load(me);
    this.access.require(ctx, 'list', row.listId, 'edit');
    const p = await this.clean(ctx, row.listId, raw);
    const before = (await this.data.task(id))!;
    let depLines: string[] = [];
    if (p.waitingOn) {
      if (p.waitingOn.includes(id)) throw bad('A task cannot wait on itself');
      // Refuse loops: nothing this task would wait on may (indirectly) wait on this task.
      const all = await this.db.select({ id: schema.tasks.id, key: schema.tasks.key, name: schema.tasks.name, waitingOn: schema.tasks.waitingOn }).from(schema.tasks).where(and(eq(schema.tasks.workspaceId, me.workspaceId), isNull(schema.tasks.deletedAt)));
      const next = new Map(all.map((t) => [t.id, t.waitingOn ?? []]));
      const seen = new Set<string>();
      const stack = [...p.waitingOn];
      while (stack.length) {
        const cur = stack.pop()!;
        if (cur === id) throw bad('That would make a loop: those tasks already wait on this one');
        if (seen.has(cur)) continue;
        seen.add(cur);
        stack.push(...(next.get(cur) ?? []));
      }
      const label = (tid: string) => {
        const t = all.find((x) => x.id === tid);
        return t ? `KR-${t.key} ${t.name}` : 'a task';
      };
      const old = before.waitingOn ?? [];
      depLines = [...p.waitingOn.filter((x) => !old.includes(x)).map((x) => `now waits on ${label(x)}`), ...old.filter((x) => !p.waitingOn!.includes(x)).map((x) => `no longer waits on ${label(x)}`)];
    }
    const sts = statusesForList(this.statusSource(ctx), row.listId);
    const lines = [...describeChange(before, p, sts, await this.members(me.workspaceId)), ...depLines];
    if ('repeat' in p && JSON.stringify(p.repeat ?? null) !== JSON.stringify(row.repeat ?? null)) {
      lines.push(p.repeat ? `set it to repeat ${REPEAT_LABEL[p.repeat.every]}, ${p.repeat.on === 'schedule' ? 'on schedule' : 'when done'}` : 'stopped it repeating');
    }
    const watchers = p.assignees ? [...new Set([...row.watchers, ...p.assignees])] : row.watchers;
    if (p.name === '') delete p.name;
    const now = new Date().toISOString();
    const hist = historyChange(row, p, sts, now);
    await this.db.update(schema.tasks).set({ ...p, ...hist, watchers, updatedAt: now }).where(eq(schema.tasks.id, id));
    await this.log(me.workspaceId, id, me.id, lines);
    await this.fanOut(me, row, before, p, sts);
    const out = await this.broadcast(id);
    if (hist.closedAt) void this.hooks.emit('task.completed', id);
    if ('startDate' in p || 'dueDate' in p) await this.shiftDependents(me, ctx, id);
    // Repeating: finishing the task makes the next copy (for both "when done" and "on schedule").
    const repeat = 'repeat' in p ? p.repeat : row.repeat;
    if (repeat && hist.closedAt && !row.parentId) await this.spawnRepeat(id, me.id);
    return out;
  }

  /**
   * Make the next copy of a repeating task: same list, name, description, people, priority, tags, fields,
   * checklist (unticked) and subtasks, in the first status, with dates moved on. The repeat setting moves to
   * the copy, so each task repeats once and reopening the old one makes no second copy.
   * Comments, files and tracked time stay with the original (as in ClickUp).
   */
  async spawnRepeat(id: string, actorId: string) {
    const row = await this.data.taskRow(id);
    if (!row || !row.repeat || row.deletedAt) return null;
    const repeat = row.repeat;
    // Claim it first, so two triggers at once cannot make two copies.
    const claimed = await this.db.update(schema.tasks).set({ repeat: null }).where(and(eq(schema.tasks.id, id), sql`${schema.tasks.repeat} is not null`)).returning({ id: schema.tasks.id });
    if (!claimed.length) return null;
    const ctxSrc = { spaces: await this.db.select().from(schema.spaces).where(eq(schema.spaces.workspaceId, row.workspaceId)), folders: await this.db.select().from(schema.folders).where(eq(schema.folders.workspaceId, row.workspaceId)), lists: await this.db.select().from(schema.lists).where(eq(schema.lists.workspaceId, row.workspaceId)) };
    const sts = statusesForList(ctxSrc, row.listId);
    const today = localNow(config().tz).date;
    const dates = nextRepeatDates(row.startDate, row.dueDate, repeat.every, today);
    const copy = async (src: TaskRow, parentId: string | null, d: { startDate: string | null; dueDate: string | null }, rep: Repeat | null) => {
      const [{ key }] = await this.db
        .update(schema.workspaces)
        .set({ nextKey: sql`${schema.workspaces.nextKey} + 1` })
        .where(eq(schema.workspaces.id, src.workspaceId))
        .returning({ key: sql<number>`${schema.workspaces.nextKey} - 1` });
      const nid = uid('t-');
      const now = new Date().toISOString();
      await this.db.insert(schema.tasks).values({
        id: nid, workspaceId: src.workspaceId, key: Number(key), listId: src.listId, parentId,
        name: src.name, description: src.description, statusId: sts[0].id,
        assignees: src.assignees, watchers: src.watchers, priority: src.priority,
        startDate: d.startDate, dueDate: d.dueDate, tags: src.tags, fields: src.fields,
        checklist: src.checklist.map((c) => ({ ...c, id: uid('c-'), done: false })),
        repeat: rep, position: src.position + 0.5, createdBy: actorId, statusChangedAt: now, createdAt: now, updatedAt: now,
      });
      return { id: nid, key: Number(key) };
    };
    const next = await copy(row, null, dates, repeat);
    // Subtasks come along, their dates moved by the same amount.
    const shift = row.dueDate && dates.dueDate ? Math.round((Date.parse(dates.dueDate) - Date.parse(row.dueDate)) / 864e5) : row.startDate && dates.startDate ? Math.round((Date.parse(dates.startDate) - Date.parse(row.startDate)) / 864e5) : 0;
    const subs = await this.db.select().from(schema.tasks).where(and(eq(schema.tasks.parentId, id), isNull(schema.tasks.deletedAt)));
    for (const s of subs) await copy(s, next.id, { startDate: s.startDate && shift ? addDays(s.startDate, shift) : s.startDate, dueDate: s.dueDate && shift ? addDays(s.dueDate, shift) : s.dueDate }, null);
    const when = dates.dueDate ? `due ${dates.dueDate}` : dates.startDate ? `starting ${dates.startDate}` : '';
    await this.log(row.workspaceId, id, actorId, [`made the next one, KR-${next.key}${when ? `, ${when}` : ''}`]);
    await this.log(row.workspaceId, next.id, actorId, [`made this from KR-${row.key}, which repeats ${REPEAT_LABEL[repeat.every]}`]);
    if (row.assignees.length) await this.notify.notify({ workspaceId: row.workspaceId, taskId: next.id, taskName: row.name, actorId, recipients: row.assignees.filter((a) => a !== actorId), kind: 'assigned', text: `repeated a task for you${when ? `, ${when}` : ''}` });
    await this.broadcast(id);
    for (const s of await this.db.select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.parentId, next.id))) await this.broadcast(s.id);
    await this.broadcast(next.id, 'task.created');
    this.drive.kick(row.workspaceId);
    return next.id;
  }

  /** Repeats set "on schedule" whose due date (or start date) has come: make their next copy. */
  async runScheduledRepeats() {
    const today = localNow(config().tz).date;
    const due = await this.db
      .select({ id: schema.tasks.id, createdBy: schema.tasks.createdBy, repeat: schema.tasks.repeat, dueDate: schema.tasks.dueDate, startDate: schema.tasks.startDate })
      .from(schema.tasks)
      .where(and(isNull(schema.tasks.deletedAt), isNull(schema.tasks.parentId), sql`${schema.tasks.repeat} is not null`));
    let made = 0;
    for (const t of due) {
      const when = t.dueDate ?? t.startDate;
      if (t.repeat?.on !== 'schedule' || !when || when > today) continue;
      if (await this.spawnRepeat(t.id, t.createdBy)) made++;
    }
    return made;
  }

  /**
   * Keep dependencies in order: a task waiting on this one that would start on or before this one's due date
   * moves later (start and due together) to start the day after, and so on down the chain. Tasks only move
   * later, never earlier, and only where this person may edit them.
   */
  private async shiftDependents(me: MemberRow, ctx: Ctx, rootId: string) {
    const all = await this.db
      .select({ id: schema.tasks.id, key: schema.tasks.key, listId: schema.tasks.listId, startDate: schema.tasks.startDate, dueDate: schema.tasks.dueDate, waitingOn: schema.tasks.waitingOn })
      .from(schema.tasks)
      .where(and(eq(schema.tasks.workspaceId, me.workspaceId), isNull(schema.tasks.deletedAt)));
    const byId = new Map(all.map((t) => [t.id, t]));
    const moved = new Set<string>();
    const queue = [rootId];
    for (let guard = 0; queue.length && guard < 2000; guard++) {
      const cur = byId.get(queue.shift()!);
      const end = cur && (cur.dueDate ?? cur.startDate);
      if (!cur || !end) continue;
      for (const dep of all) {
        if (!(dep.waitingOn ?? []).includes(cur.id)) continue;
        const start = dep.startDate ?? dep.dueDate;
        if (!start || start > end) continue;
        const lvl = this.access.level(ctx, 'list', dep.listId);
        if (lvl !== 'edit' && lvl !== 'full') continue;
        const days = daysBetween(start, end) + 1;
        const next = { startDate: dep.startDate ? addDays(dep.startDate, days) : null, dueDate: dep.dueDate ? addDays(dep.dueDate, days) : null };
        await this.db.update(schema.tasks).set({ ...next, updatedAt: new Date().toISOString() }).where(eq(schema.tasks.id, dep.id));
        await this.log(me.workspaceId, dep.id, me.id, [`moved it ${days} ${days === 1 ? 'day' : 'days'} later, because KR-${cur.key} it waits on moved`]);
        Object.assign(dep, next);
        moved.add(dep.id);
        queue.push(dep.id);
      }
    }
    for (const id of moved) await this.broadcast(id);
    return moved.size;
  }

  private async fanOut(me: MemberRow, row: TaskRow, before: Task, p: Patch, sts: { id: string; name: string }[]) {
    const base = { workspaceId: me.workspaceId, taskId: row.id, taskName: p.name || row.name, actorId: me.id };
    if (p.assignees) {
      const added = p.assignees.filter((a) => !before.assignees.includes(a));
      if (added.length) await this.notify.notify({ ...base, recipients: added, kind: 'assigned', text: 'assigned you' });
    }
    const watchers = [...new Set([...row.watchers, ...(p.assignees ?? [])])];
    if (p.statusId && p.statusId !== before.statusId) {
      await this.notify.notify({ ...base, recipients: watchers, kind: 'status', text: `changed status to ${sts.find((s) => s.id === p.statusId)?.name ?? ''}` });
    }
    if (p.dueDate !== undefined && p.dueDate !== before.dueDate) {
      await this.notify.notify({ ...base, recipients: watchers, kind: 'due', text: p.dueDate ? `moved the due date to ${p.dueDate}` : 'removed the due date' });
    }
  }

  async move(me: MemberRow, id: string, listId: string) {
    const row = await this.data.taskRow(id);
    if (!row || row.workspaceId !== me.workspaceId) throw notFound('Task not found');
    const ctx = await this.access.load(me);
    this.access.require(ctx, 'list', row.listId, 'edit');
    this.access.require(ctx, 'list', listId, 'edit');
    if (row.parentId) throw bad('Move the parent task; subtasks move with it');
    const src = this.statusSource(ctx);
    const from = statusesForList(src, row.listId);
    const to = statusesForList(src, listId);
    const subs = await this.db.select().from(schema.tasks).where(eq(schema.tasks.parentId, id));
    for (const t of [row, ...subs]) {
      await this.db.update(schema.tasks).set({ listId, statusId: mapStatus(from.find((s) => s.id === t.statusId), to) }).where(eq(schema.tasks.id, t.id));
    }
    const name = ctx.lists.find((l) => l.id === listId)?.name ?? '';
    await this.log(me.workspaceId, id, me.id, [`moved this to ${name}`]);
    await this.rt.emitForList(me.workspaceId, row.listId, 'task:remove', { id, subtaskIds: subs.map((s) => s.id) });
    this.drive.kick(me.workspaceId);
    for (const s of subs) await this.broadcast(s.id);
    return this.broadcast(id);
  }

  async remove(me: MemberRow, id: string) {
    const row = await this.data.taskRow(id);
    if (!row || row.workspaceId !== me.workspaceId) throw notFound('Task not found');
    const ctx = await this.access.load(me);
    this.access.require(ctx, 'list', row.listId, 'full');
    const now = new Date().toISOString();
    await this.db.update(schema.tasks).set({ deletedAt: now }).where(or(eq(schema.tasks.id, id), eq(schema.tasks.parentId, id)));
    await this.rt.emitForList(me.workspaceId, row.listId, 'task:remove', { id });
    void this.hooks.emit('task.deleted', id);
    if (row.parentId) await this.broadcast(row.parentId);
    return { ok: true };
  }

  async restore(me: MemberRow, id: string) {
    const row = await this.data.taskRow(id, true);
    if (!row || row.workspaceId !== me.workspaceId) throw notFound('Task not found');
    const ctx = await this.access.load(me);
    this.access.require(ctx, 'list', row.listId, 'full');
    await this.db.update(schema.tasks).set({ deletedAt: null }).where(or(eq(schema.tasks.id, id), eq(schema.tasks.parentId, id)));
    await this.log(me.workspaceId, id, me.id, ['restored this task']);
    const subs = await this.db.select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.parentId, id));
    for (const s of subs) await this.broadcast(s.id);
    return this.broadcast(id);
  }

  async comment(me: MemberRow, id: string, rawBody: unknown, rawFiles?: unknown) {
    const row = await this.data.taskRow(id);
    if (!row || row.workspaceId !== me.workspaceId) throw notFound('Task not found');
    const ctx = await this.access.load(me);
    this.access.require(ctx, 'list', row.listId, 'comment');
    const body = str(rawBody, 20_000).trim();
    const fileIds = (Array.isArray(rawFiles) ? rawFiles : []).map((x) => str(x, 64)).filter(Boolean).slice(0, 20);
    const files = fileIds.length
      ? await this.db.select().from(schema.attachments).where(and(inArray(schema.attachments.id, fileIds), eq(schema.attachments.taskId, id), eq(schema.attachments.uploadedBy, me.id), eq(schema.attachments.draft, true), isNull(schema.attachments.deletedAt)))
      : [];
    if (files.length !== fileIds.length) throw bad('One of those files is no longer there. Remove it and attach it again.');
    if (!body && !files.length) throw bad('Write something first');
    const commentId = uid('cm-');
    await this.db.insert(schema.comments).values({ id: commentId, workspaceId: me.workspaceId, taskId: id, authorId: me.id, body });
    if (files.length) {
      await this.db.update(schema.attachments).set({ draft: false, commentId }).where(inArray(schema.attachments.id, files.map((f) => f.id)));
      this.drive.kick(me.workspaceId);
    }
    const people = await this.db.select().from(schema.members).where(eq(schema.members.workspaceId, me.workspaceId));
    const mentioned = people.filter((m) => m.status === 'active' && new RegExp(`@${m.name.split(' ')[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(body)).map((m) => m.id);
    // Mentioned people must be able to see the task to be notified.
    const canSee: string[] = [];
    for (const mid of mentioned) {
      const m = people.find((x) => x.id === mid)!;
      if (this.access.level(await this.access.load(m), 'list', row.listId)) canSee.push(mid);
    }
    const watchers = [...new Set([...row.watchers, me.id, ...canSee])];
    await this.db.update(schema.tasks).set({ watchers }).where(eq(schema.tasks.id, id));
    const shared = files.length === 1 ? `shared ${files[0].name}` : `shared ${files.length} files`;
    const snippet = !body ? shared : body.length > 90 ? body.slice(0, 87) + '…' : body;
    const base = { workspaceId: me.workspaceId, taskId: id, taskName: row.name, actorId: me.id };
    if (canSee.length) await this.notify.notify({ ...base, recipients: canSee, kind: 'mention', text: `mentioned you: "${snippet}"` });
    await this.notify.notify({ ...base, recipients: row.watchers.filter((w) => !canSee.includes(w)), kind: 'comment', text: `commented: "${snippet}"` });
    return this.broadcast(id, 'comment.created', { commentId });
  }
}
