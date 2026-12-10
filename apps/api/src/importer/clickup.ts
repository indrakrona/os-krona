import { and, eq, isNull } from 'drizzle-orm';
import { schema, type DB } from '../db';
import { MEMBER_COLORS, initialsOf, uid } from '../domain/logic';
import { localNow } from '../core/digest.service';
import type { FieldDef, FieldValue, Status, StatusGroup } from '../domain/types';

/** Minimal shapes of the ClickUp API v2 responses the importer reads. */
interface CuUser { id: number; username?: string; email: string; color?: string; initials?: string; role?: number }
interface CuStatus { status: string; type: string; color?: string; orderindex?: number }
interface CuList { id: string; name: string; orderindex?: number; override_statuses?: boolean; statuses?: CuStatus[]; archived?: boolean }
interface CuFolder { id: string; name: string; orderindex?: number; override_statuses?: boolean; statuses?: CuStatus[]; lists?: CuList[]; archived?: boolean }
interface CuSpace { id: string; name: string; private?: boolean; color?: string | null; statuses?: CuStatus[]; archived?: boolean }
interface CuField { id: string; name: string; type: string; type_config?: { options?: { id: string; name?: string; label?: string; color?: string | null; orderindex?: number }[] } }
interface CuTask {
  id: string;
  custom_id?: string | null;
  name: string;
  text_content?: string | null;
  description?: string | null;
  status: CuStatus;
  orderindex?: string | number;
  date_created?: string;
  creator?: { id: number; email?: string };
  assignees?: CuUser[];
  watchers?: CuUser[];
  checklists?: { name: string; items: { name: string; resolved: boolean }[] }[];
  tags?: { name: string }[];
  parent?: string | null;
  priority?: { priority: string } | null;
  due_date?: string | null;
  start_date?: string | null;
  date_closed?: string | null;
  date_done?: string | null;
  date_updated?: string | null;
  custom_fields?: { id: string; value?: unknown }[];
  /** task_id waits on depends_on (depends_on must finish first). */
  dependencies?: { task_id: string; depends_on: string; type?: number }[];
}
interface CuComment { id: string; comment_text: string; user?: { id: number; email?: string }; date?: string }

export type Fetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; headers: { get(name: string): string | null }; json(): Promise<unknown> }>;

export interface ImportOptions {
  teamId: string;
  spaceIds: string[];
  includeClosed?: boolean;
  includeComments?: boolean;
  /** Only tasks changed after this time (ms since 1970): used by Sync. */
  updatedSince?: number;
}

export interface Progress {
  listsDone: number;
  listsTotal: number;
  tasks: number;
  step: string;
}

const API = 'https://api.clickup.com/api/v2';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const GROUP_OF: Record<string, StatusGroup> = { open: 'notstarted', unstarted: 'notstarted', custom: 'active', active: 'active', done: 'done', closed: 'closed' };
const COLOR = /^#[0-9a-fA-F]{6}$/;
const ext = (id: string | number) => `cu:${id}`;

/**
 * Imports ClickUp spaces, folders, lists, statuses, custom fields, tasks, subtasks and comments.
 * Safe to run again: everything is matched by its ClickUp id and updated in place.
 */
export class ClickUpImporter {
  counts: Record<string, number> = { spaces: 0, folders: 0, lists: 0, tasks: 0, comments: 0, dependencies: 0, members: 0, requests: 0 };
  /** ClickUp dependencies seen while importing, linked once every task exists. */
  private deps: { task: string; dependsOn: string }[] = [];
  private memberByCu = new Map<number, string>();
  private memberByEmail = new Map<string, string>();

  /** Live progress for the status indicator. */
  progress: Progress = { listsDone: 0, listsTotal: 0, tasks: 0, step: 'Connecting to ClickUp' };
  onProgress: (p: Progress) => void = () => {};
  private step(step: string) {
    this.progress.step = step;
    this.onProgress(this.progress);
  }

  constructor(
    private db: DB,
    private workspaceId: string,
    private actorId: string,
    private token: string,
    private log: (line: string) => void = () => {},
    private fetchImpl: Fetch = fetch as unknown as Fetch,
    private delayMs = 650,
    private tz = 'Asia/Jakarta',
  ) {}

  private async get<T>(path: string): Promise<T> {
    for (let attempt = 0; attempt < 6; attempt++) {
      this.counts.requests++;
      let res;
      try {
        res = await this.fetchImpl(API + path, { headers: { Authorization: this.token, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30_000) });
      } catch {
        throw new Error('K-OS could not reach ClickUp. Check that this server can open api.clickup.com.');
      }
      if (res.status === 429) {
        const reset = Number(res.headers.get('x-ratelimit-reset'));
        const wait = reset ? Math.max(1000, reset * 1000 - Date.now()) : 60_000;
        this.log(`ClickUp rate limit reached, waiting ${Math.round(wait / 1000)} s`);
        await sleep(Math.min(wait, 70_000));
        continue;
      }
      if (res.status === 401) throw new Error('ClickUp refused the token. Check it is a valid personal API token (starts with pk_).');
      if (!res.ok) throw new Error(`ClickUp answered ${res.status} for ${path}`);
      if (this.delayMs) await sleep(this.delayMs);
      return (await res.json()) as T;
    }
    throw new Error(`ClickUp kept rate-limiting ${path}`);
  }

  /** Workspaces (teams) and their spaces, for the admin to choose what to import. */
  async preview() {
    const { teams } = await this.get<{ teams: { id: string; name: string; members: { user: CuUser }[] }[] }>('/team');
    const out = [];
    for (const t of teams) {
      const { spaces } = await this.get<{ spaces: CuSpace[] }>(`/team/${t.id}/space?archived=false`);
      out.push({ id: t.id, name: t.name, members: t.members.length, spaces: spaces.map((s) => ({ id: s.id, name: s.name, private: !!s.private })) });
    }
    return out;
  }

  private statuses(list: CuStatus[] | undefined): Status[] | null {
    if (!list?.length) return null;
    return [...list]
      .sort((a, b) => (a.orderindex ?? 0) - (b.orderindex ?? 0))
      .map((s) => ({ id: uid('st-'), name: s.status.replace(/^./, (c) => c.toUpperCase()), color: COLOR.test(s.color ?? '') ? s.color! : '#8a8d90', group: GROUP_OF[s.type] ?? 'active' }));
  }

  /** Keep existing status ids when re-importing, so tasks keep their status. */
  private keepIds(next: Status[] | null, prev: Status[] | null | undefined): Status[] | null {
    if (!next) return null;
    return next.map((s) => ({ ...s, id: prev?.find((p) => p.name.toLowerCase() === s.name.toLowerCase())?.id ?? s.id }));
  }

  private async members(team: { members: { user: CuUser; role?: number }[] }) {
    const existing = await this.db.select().from(schema.members).where(eq(schema.members.workspaceId, this.workspaceId));
    for (const m of existing) this.memberByEmail.set(m.email.toLowerCase(), m.mergedInto ?? m.id);
    const byExternal = new Map(existing.filter((m) => m.externalId).map((m) => [m.externalId!, m.id]));
    let n = existing.length;
    for (const { user } of team.members) {
      if (!user?.email) continue;
      const email = user.email.toLowerCase();
      let id = byExternal.get(ext(user.id)) ?? this.memberByEmail.get(email);
      if (!id) {
        id = uid('m-');
        const role = user.role === 4 ? 'guest' : user.role === 1 || user.role === 2 ? 'admin' : 'member';
        const name = user.username || email.split('@')[0];
        await this.db.insert(schema.members).values({ id, workspaceId: this.workspaceId, email, name, initials: initialsOf(name), color: MEMBER_COLORS[n++ % MEMBER_COLORS.length], role, status: 'invited', externalId: ext(user.id) });
        this.memberByEmail.set(email, id);
        this.counts.members++;
      }
      this.memberByCu.set(user.id, id);
    }
  }

  private who(u: CuUser | { id: number; email?: string } | undefined) {
    if (!u) return undefined;
    return this.memberByCu.get(u.id) ?? (u.email ? this.memberByEmail.get(u.email.toLowerCase()) : undefined);
  }

  private fieldDefs(fields: CuField[]): FieldDef[] {
    const map: Record<string, FieldDef['type']> = { drop_down: 'dropdown', text: 'text', short_text: 'text', number: 'number', currency: 'money', date: 'date', checkbox: 'checkbox', url: 'url', email: 'text', phone: 'text', labels: 'text', emoji: 'number' };
    return fields
      .filter((f) => map[f.type])
      .map((f) => ({
        id: ext(f.id),
        name: f.name,
        type: map[f.type],
        ...(f.type === 'drop_down'
          ? { options: (f.type_config?.options ?? []).map((o, i) => ({ id: ext(o.id), name: o.name ?? o.label ?? `Option ${i + 1}`, color: COLOR.test(o.color ?? '') ? o.color! : MEMBER_COLORS[i % MEMBER_COLORS.length] })) }
          : {}),
      }));
  }

  private fieldValue(def: CuField | undefined, v: unknown): FieldValue | undefined {
    if (!def || v === undefined || v === null || v === '') return undefined;
    switch (def.type) {
      case 'drop_down': {
        const opts = def.type_config?.options ?? [];
        const o = opts.find((x) => x.id === v) ?? opts.find((x) => x.orderindex === Number(v));
        return o ? ext(o.id) : undefined;
      }
      case 'labels': {
        const opts = def.type_config?.options ?? [];
        return (Array.isArray(v) ? v : []).map((id) => opts.find((o) => o.id === id)?.label ?? '').filter(Boolean).join(', ') || undefined;
      }
      case 'number':
      case 'currency':
      case 'emoji':
        return Number.isFinite(Number(v)) ? Number(v) : undefined;
      case 'checkbox':
        return v === true || v === 'true';
      case 'date':
        return localNow(this.tz, new Date(Number(v))).date;
      default:
        return typeof v === 'string' ? v.slice(0, 2000) : undefined;
    }
  }

  private date(ms: string | null | undefined) {
    return ms ? localNow(this.tz, new Date(Number(ms))).date : null;
  }

  private async upsert<T extends { id: string; externalId: string | null }>(table: typeof schema.spaces | typeof schema.folders | typeof schema.lists | typeof schema.tasks | typeof schema.comments, externalId: string, values: Record<string, unknown>): Promise<{ id: string; existed: T | undefined }> {
    const t = table as typeof schema.spaces;
    const [found] = (await this.db.select().from(t).where(and(eq(t.workspaceId, this.workspaceId), eq(t.externalId, externalId)))) as unknown as T[];
    if (found) {
      const { id: _drop, ...rest } = values;
      void _drop;
      await this.db.update(t).set(rest as never).where(eq(t.id, found.id));
      return { id: found.id, existed: found };
    }
    const id = (values.id as string) ?? uid('x-');
    await this.db.insert(t).values({ ...values, id, workspaceId: this.workspaceId, externalId } as never);
    return { id, existed: undefined };
  }

  /** A task brought over earlier, by its ClickUp id (for subtasks whose parent did not change). */
  private async idOf(cuId: string) {
    const [r] = await this.db.select({ id: schema.tasks.id }).from(schema.tasks).where(and(eq(schema.tasks.workspaceId, this.workspaceId), eq(schema.tasks.externalId, ext(cuId))));
    return r?.id ?? null;
  }

  async run(opts: ImportOptions) {
    const { teams } = await this.get<{ teams: { id: string; name: string; members: { user: CuUser }[] }[] }>('/team');
    const team = teams.find((t) => t.id === opts.teamId);
    if (!team) throw new Error('That ClickUp workspace was not found for this token');
    await this.members(team);
    this.log(`Matched ${this.memberByCu.size} ClickUp people (${this.counts.members} new, added as invited).`);

    const { spaces } = await this.get<{ spaces: CuSpace[] }>(`/team/${team.id}/space?archived=false`);
    const chosen = spaces.filter((s) => opts.spaceIds.includes(s.id));
    const all: { list: CuList; listId: string; statuses: Status[]; fields: CuField[]; label: string }[] = [];
    let spacePos = (await this.db.select({ id: schema.spaces.id }).from(schema.spaces).where(eq(schema.spaces.workspaceId, this.workspaceId))).length;

    for (const sp of chosen) {
      this.step(`Reading ${sp.name}`);
      const [prevSpace] = await this.db.select().from(schema.spaces).where(and(eq(schema.spaces.workspaceId, this.workspaceId), eq(schema.spaces.externalId, ext(sp.id))));
      const spaceStatuses = this.keepIds(this.statuses(sp.statuses), prevSpace?.statuses) ?? [
        { id: uid('st-'), name: 'To do', color: '#8a8d90', group: 'notstarted' as const },
        { id: uid('st-'), name: 'Complete', color: '#2f9e6b', group: 'closed' as const },
      ];
      const { id: spaceId } = await this.upsert(schema.spaces, ext(sp.id), {
        id: uid('sp-'),
        name: sp.name,
        color: COLOR.test(sp.color ?? '') ? sp.color : '#3b6fd8',
        statuses: spaceStatuses,
        isPrivate: !!sp.private,
        ...(prevSpace ? {} : { position: ++spacePos }),
      });
      if (!prevSpace) this.counts.spaces++;
      if (sp.private) this.log(`  ${sp.name} is private in ClickUp: it is private here too. Grant access to the right people in K-OS.`);

      const { folders } = await this.get<{ folders: CuFolder[] }>(`/space/${sp.id}/folder?archived=false`);
      const { lists: loose } = await this.get<{ lists: CuList[] }>(`/space/${sp.id}/list?archived=false`);
      const work: { list: CuList; folderId: string | null; folderStatuses: Status[] | null }[] = [];

      for (const f of folders) {
        const [prevF] = await this.db.select().from(schema.folders).where(and(eq(schema.folders.workspaceId, this.workspaceId), eq(schema.folders.externalId, ext(f.id))));
        const fStatuses = f.override_statuses ? this.keepIds(this.statuses(f.statuses), prevF?.statuses) : null;
        const { id: folderId } = await this.upsert(schema.folders, ext(f.id), { id: uid('f-'), spaceId, name: f.name, statuses: fStatuses, position: Number(f.orderindex ?? 0) });
        if (!prevF) this.counts.folders++;
        for (const l of f.lists ?? []) work.push({ list: l, folderId, folderStatuses: fStatuses });
      }
      for (const l of loose) work.push({ list: l, folderId: null, folderStatuses: null });

      for (const { list, folderId, folderStatuses } of work) {
        const full = await this.get<CuList>(`/list/${list.id}`);
        const { fields } = await this.get<{ fields: CuField[] }>(`/list/${list.id}/field`);
        const [prevL] = await this.db.select().from(schema.lists).where(and(eq(schema.lists.workspaceId, this.workspaceId), eq(schema.lists.externalId, ext(list.id))));
        const lStatuses = full.override_statuses ? this.keepIds(this.statuses(full.statuses), prevL?.statuses) : null;
        const { id: listId } = await this.upsert(schema.lists, ext(list.id), { id: uid('l-'), spaceId, folderId, name: list.name, statuses: lStatuses, fields: this.fieldDefs(fields), position: Number(list.orderindex ?? 0) });
        if (!prevL) this.counts.lists++;
        all.push({ list, listId, statuses: lStatuses ?? folderStatuses ?? spaceStatuses, fields, label: `${sp.name} / ${list.name}` });
      }
    }
    this.progress.listsTotal = all.length;
    this.log(`${all.length} lists in ${chosen.length} spaces${opts.updatedSince ? `; looking for tasks changed since ${new Date(opts.updatedSince).toISOString().slice(0, 16).replace('T', ' ')} UTC` : ''}.`);
    for (const w of all) {
      this.step(w.label);
      const n = await this.tasks(w.list.id, w.listId, w.statuses, w.fields, opts);
      if (n || !opts.updatedSince) this.log(`${w.label}: ${n} ${opts.updatedSince ? 'changed ' : ''}tasks`);
      this.progress.listsDone++;
      this.onProgress(this.progress);
    }
    this.step('Linking dependencies');
    await this.linkDependencies();
    return this.counts;
  }

  /** Turn ClickUp "waiting on" links into K-OS dependencies. Links to tasks outside the import, or that would loop, are skipped. */
  private async linkDependencies() {
    if (!this.deps.length) return;
    const rows = await this.db
      .select({ id: schema.tasks.id, externalId: schema.tasks.externalId, waitingOn: schema.tasks.waitingOn })
      .from(schema.tasks)
      .where(and(eq(schema.tasks.workspaceId, this.workspaceId), isNull(schema.tasks.deletedAt)));
    const byExt = new Map(rows.filter((r) => r.externalId).map((r) => [r.externalId!, r]));
    const waits = new Map(rows.map((r) => [r.id, [...(r.waitingOn ?? [])]]));
    const reaches = (from: string, target: string) => {
      const seen = new Set<string>();
      const stack = [from];
      while (stack.length) {
        const cur = stack.pop()!;
        if (cur === target) return true;
        if (seen.has(cur)) continue;
        seen.add(cur);
        stack.push(...(waits.get(cur) ?? []));
      }
      return false;
    };
    const changed = new Set<string>();
    let skipped = 0;
    for (const d of this.deps) {
      const task = byExt.get(ext(d.task));
      const first = byExt.get(ext(d.dependsOn));
      if (!task || !first || task.id === first.id) {
        skipped++;
        continue;
      }
      const list = waits.get(task.id)!;
      if (list.includes(first.id)) continue;
      if (reaches(first.id, task.id)) {
        skipped++;
        continue;
      }
      list.push(first.id);
      changed.add(task.id);
      this.counts.dependencies++;
    }
    for (const id of changed) await this.db.update(schema.tasks).set({ waitingOn: waits.get(id)! }).where(eq(schema.tasks.id, id));
    this.log(`Dependencies: ${this.counts.dependencies} linked${skipped ? `, ${skipped} skipped (the other task was not imported)` : ''}`);
  }

  private async tasks(cuListId: string, listId: string, statuses: Status[], fields: CuField[], opts: ImportOptions) {
    const all: CuTask[] = [];
    for (let page = 0; page < 200; page++) {
      const res = await this.get<{ tasks: CuTask[]; last_page?: boolean }>(`/list/${cuListId}/task?archived=false&subtasks=true&include_closed=${opts.includeClosed !== false}&page=${page}${opts.updatedSince ? `&date_updated_gt=${opts.updatedSince}` : ''}`);
      all.push(...res.tasks);
      if (res.last_page !== false && (res.last_page === true || res.tasks.length < 100)) break;
    }
    const idByCu = new Map<string, string>();
    // Parents first, so subtasks can point at them.
    const ordered = [...all.filter((t) => !t.parent), ...all.filter((t) => t.parent)];
    for (const t of ordered) {
      const statusName = t.status?.status?.toLowerCase() ?? '';
      const st = statuses.find((s) => s.name.toLowerCase() === statusName) ?? statuses.find((s) => s.group === (GROUP_OF[t.status?.type] ?? 'active')) ?? statuses[0];
      const fieldVals: Record<string, FieldValue> = {};
      for (const cf of t.custom_fields ?? []) {
        const v = this.fieldValue(fields.find((f) => f.id === cf.id), cf.value);
        if (v !== undefined) fieldVals[ext(cf.id)] = v;
      }
      const assignees = (t.assignees ?? []).map((a) => this.who(a)).filter((x): x is string => !!x);
      const watchers = [...new Set([...assignees, ...(t.watchers ?? []).map((w) => this.who(w)).filter((x): x is string => !!x)])];
      const [prev] = await this.db.select().from(schema.tasks).where(and(eq(schema.tasks.workspaceId, this.workspaceId), eq(schema.tasks.externalId, ext(t.id))));
      let key = prev?.key;
      if (!key) {
        const [ws] = await this.db.select().from(schema.workspaces).where(eq(schema.workspaces.id, this.workspaceId));
        key = ws.nextKey;
        await this.db.update(schema.workspaces).set({ nextKey: key + 1 }).where(eq(schema.workspaces.id, this.workspaceId));
      }
      const pri = t.priority?.priority;
      const { id } = await this.upsert(schema.tasks, ext(t.id), {
        id: uid('t-'),
        key,
        listId,
        parentId: t.parent ? idByCu.get(t.parent) ?? (await this.idOf(t.parent)) : null,
        name: t.name.slice(0, 500),
        description: (t.text_content ?? t.description ?? '').slice(0, 50_000),
        statusId: st.id,
        assignees,
        watchers,
        priority: pri && ['urgent', 'high', 'normal', 'low'].includes(pri) ? pri : null,
        startDate: this.date(t.start_date),
        dueDate: this.date(t.due_date),
        tags: (t.tags ?? []).map((x) => x.name).slice(0, 30),
        fields: fieldVals,
        checklist: (t.checklists ?? []).flatMap((c) => c.items.map((i) => ({ id: uid('c-'), text: (t.checklists!.length > 1 ? `${c.name}: ` : '') + i.name, done: !!i.resolved }))),
        position: Number(t.orderindex ?? 0) || 0,
        createdAt: t.date_created ? new Date(Number(t.date_created)).toISOString() : new Date().toISOString(),
        closedAt: ['done', 'closed'].includes(st.group) ? new Date(Number(t.date_done ?? t.date_closed ?? t.date_updated ?? Date.now())).toISOString() : null,
        statusChangedAt: t.date_updated ? new Date(Number(t.date_updated)).toISOString() : new Date().toISOString(),
        createdBy: this.who(t.creator) ?? this.actorId,
      });
      idByCu.set(t.id, id);
      this.progress.tasks++;
      if (prev) this.counts.updated = (this.counts.updated ?? 0) + 1;
      for (const d of t.dependencies ?? []) if (d.task_id && d.depends_on) this.deps.push({ task: d.task_id, dependsOn: d.depends_on });
      if (!prev) {
        this.counts.tasks++;
        await this.db.insert(schema.activity).values({ id: uid('a-'), workspaceId: this.workspaceId, taskId: id, actorId: this.actorId, text: `imported this task from ClickUp${t.custom_id ? ` (${t.custom_id})` : ''}` });
      }
      if (opts.includeComments !== false) {
        const { comments } = await this.get<{ comments: CuComment[] }>(`/task/${t.id}/comment`);
        for (const c of [...comments].reverse()) {
          const [prevC] = await this.db.select().from(schema.comments).where(and(eq(schema.comments.workspaceId, this.workspaceId), eq(schema.comments.externalId, ext(c.id))));
          if (prevC) continue;
          await this.db.insert(schema.comments).values({
            id: uid('cm-'),
            workspaceId: this.workspaceId,
            taskId: id,
            authorId: this.who(c.user) ?? this.actorId,
            body: c.comment_text.slice(0, 20_000),
            createdAt: c.date ? new Date(Number(c.date)).toISOString() : new Date().toISOString(),
            externalId: ext(c.id),
          });
          this.counts.comments++;
        }
      }
    }
    return all.length;
  }
}
