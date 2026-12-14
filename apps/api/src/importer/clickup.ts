import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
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
  markdown_description?: string | null;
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
  archived?: boolean;
  list?: { id: string };
  space?: { id: string };
  attachments?: { id: string; size?: number }[];
  custom_fields?: (CuField & { value?: unknown })[];
  /** task_id waits on depends_on (depends_on must finish first). */
  dependencies?: { task_id: string; depends_on: string; type?: number }[];
}
export interface CuDoc { id: string; name: string; parent?: { id: string; type: number }; date_created?: number | string; date_updated?: number | string; archived?: boolean; deleted?: boolean; creator?: number }
export interface CuPage { id: string; name?: string; content?: string; archived?: boolean; deleted?: boolean; pages?: CuPage[] }
interface CuComment { id: string; comment_text: string; user?: { id: number; email?: string }; date?: string; reply_count?: number | string }
interface CuTimeEntry { id: string; task?: { id: string } | null; user?: { id: number; email?: string }; start?: string; end?: string; duration?: string | number; description?: string }

export type Fetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; headers: { get(name: string): string | null }; json(): Promise<unknown> }>;

export interface ImportOptions {
  teamId: string;
  spaceIds: string[];
  includeClosed?: boolean;
  includeComments?: boolean;
  /** Only tasks changed after this time (ms since 1970): used by Sync. */
  updatedSince?: number;
  /** Mirror every space in the ClickUp workspace (and new ones as they appear), not only spaceIds. */
  allSpaces?: boolean;
}

export interface Progress {
  listsDone: number;
  listsTotal: number;
  tasks: number;
  step: string;
}

const API = 'https://api.clickup.com/api/v2';
const API3 = 'https://api.clickup.com/api/v3';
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

  /** Waits before retrying after a dropped connection or a ClickUp hiccup: about 10 minutes in all. */
  retryWaitsMs = [5_000, 15_000, 30_000, 60_000, 120_000, 180_000, 240_000];

  private async get<T>(path: string, base = API): Promise<T> {
    let limited = 0;
    let trouble = 0;
    const where = path.split('?')[0];
    for (;;) {
      this.counts.requests++;
      let res;
      try {
        res = await this.fetchImpl(base + path, { headers: { Authorization: this.token, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30_000) });
      } catch {
        // A dropped connection or a timeout: wait and try again, so a short outage cannot end a long sync.
        const wait = this.retryWaitsMs[trouble++];
        if (wait === undefined) throw new Error('K-OS could not reach ClickUp for about 10 minutes. Check that this server can open api.clickup.com, then run the sync again: it carries on where it stopped.');
        this.log(`Could not reach ClickUp on ${where}, trying again in ${Math.round(wait / 1000)} s`);
        await sleep(wait);
        continue;
      }
      if (res.status === 429) {
        if (++limited > 6) throw new Error(`ClickUp kept rate-limiting ${where}`);
        const reset = Number(res.headers.get('x-ratelimit-reset'));
        const wait = reset ? Math.max(1000, reset * 1000 - Date.now()) : 60_000;
        this.log(`ClickUp rate limit reached on ${where}, waiting ${Math.round(wait / 1000)} s`);
        await sleep(Math.min(wait, 70_000));
        continue;
      }
      if (res.status >= 500) {
        const wait = this.retryWaitsMs[trouble++];
        if (wait === undefined) throw new Error(`ClickUp kept answering ${res.status} for ${where}`);
        this.log(`ClickUp answered ${res.status} on ${where}, trying again in ${Math.round(wait / 1000)} s`);
        await sleep(wait);
        continue;
      }
      if (res.status === 401) throw new Error('ClickUp refused the token. Check it is a valid personal API token (starts with pk_).');
      if (!res.ok) throw new Error(`ClickUp answered ${res.status} for ${path}`);
      if (this.delayMs) await sleep(this.delayMs);
      return (await res.json()) as T;
    }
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

  private async members(team: { members: { user: CuUser; role?: number }[] }, readOnly = false) {
    const existing = await this.db.select().from(schema.members).where(eq(schema.members.workspaceId, this.workspaceId));
    for (const m of existing) this.memberByEmail.set(m.email.toLowerCase(), m.mergedInto ?? m.id);
    const byExternal = new Map(existing.filter((m) => m.externalId).map((m) => [m.externalId!, m.id]));
    let n = existing.length;
    for (const { user } of team.members) {
      if (!user?.email) continue;
      const email = user.email.toLowerCase();
      let id = byExternal.get(ext(user.id)) ?? this.memberByEmail.get(email);
      if (!id && readOnly) {
        this.counts.peopleNotInKos = (this.counts.peopleNotInKos ?? 0) + 1;
        continue;
      }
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

  /** ClickUp task ids seen in this run, and the K-OS lists read in full (for spotting tasks deleted in ClickUp). */
  private seen = new Set<string>();
  private listsRead = new Set<string>();

  async run(opts: ImportOptions) {
    const full = !opts.updatedSince;
    const { teams } = await this.get<{ teams: { id: string; name: string; members: { user: CuUser }[] }[] }>('/team');
    const team = teams.find((t) => t.id === opts.teamId);
    if (!team) throw new Error('That ClickUp workspace was not found for this token');
    await this.members(team);
    this.log(`Matched ${this.memberByCu.size} ClickUp people (${this.counts.members} new, added as invited).`);

    const { spaces: live } = await this.get<{ spaces: CuSpace[] }>(`/team/${team.id}/space?archived=false`);
    // Archived spaces, folders, lists and tasks come over on full syncs, marked archived (hidden by default).
    const archivedSpaces = full ? (await this.get<{ spaces: CuSpace[] }>(`/team/${team.id}/space?archived=true`)).spaces.map((x) => ({ ...x, archived: true })) : [];
    const chosen = opts.allSpaces ? [...live, ...archivedSpaces] : live.filter((x) => opts.spaceIds.includes(x.id));
    const all: { list: CuList; listId: string; statuses: Status[]; fields: CuField[]; label: string; archived: boolean }[] = [];
    let spacePos = (await this.db.select({ id: schema.spaces.id }).from(schema.spaces).where(eq(schema.spaces.workspaceId, this.workspaceId))).length;

    for (const sp of chosen) {
      this.step(`Reading ${sp.name}`);
      const spArchived = !!sp.archived;
      const [prevSpace] = await this.db.select().from(schema.spaces).where(and(eq(schema.spaces.workspaceId, this.workspaceId), eq(schema.spaces.externalId, ext(sp.id))));
      const spaceStatuses = this.keepIds(this.statuses(sp.statuses), prevSpace?.statuses) ?? prevSpace?.statuses ?? [
        { id: uid('st-'), name: 'To do', color: '#8a8d90', group: 'notstarted' as const },
        { id: uid('st-'), name: 'Complete', color: '#2f9e6b', group: 'closed' as const },
      ];
      const { id: spaceId } = await this.upsert(schema.spaces, ext(sp.id), {
        id: uid('sp-'),
        name: sp.name,
        color: COLOR.test(sp.color ?? '') ? sp.color : '#3b6fd8',
        statuses: spaceStatuses,
        isPrivate: !!sp.private,
        archived: spArchived,
        ...(prevSpace ? {} : { position: ++spacePos }),
      });
      if (!prevSpace) {
        this.counts.spaces++;
        this.log(`New space: ${sp.name}${spArchived ? ' (archived)' : ''}`);
      }
      if (sp.private && !prevSpace) this.log(`  ${sp.name} is private in ClickUp: it is private here too. Grant access to the right people in K-OS.`);

      const folders: (CuFolder & { arch: boolean })[] = [];
      for (const arch of full ? [false, true] : [false]) {
        const r = await this.get<{ folders: CuFolder[] }>(`/space/${sp.id}/folder?archived=${arch}`);
        for (const f of r.folders) folders.push({ ...f, arch: arch || spArchived || !!f.archived });
      }
      const loose: (CuList & { arch: boolean })[] = [];
      for (const arch of full ? [false, true] : [false]) {
        const r = await this.get<{ lists: CuList[] }>(`/space/${sp.id}/list?archived=${arch}`);
        for (const l of r.lists) loose.push({ ...l, arch: arch || spArchived || !!l.archived });
      }
      const work: { list: CuList; folderId: string | null; folderStatuses: Status[] | null; arch: boolean }[] = [];
      for (const f of folders) {
        const [prevF] = await this.db.select().from(schema.folders).where(and(eq(schema.folders.workspaceId, this.workspaceId), eq(schema.folders.externalId, ext(f.id))));
        const fStatuses = f.override_statuses ? this.keepIds(this.statuses(f.statuses), prevF?.statuses) : null;
        const { id: folderId } = await this.upsert(schema.folders, ext(f.id), { id: uid('f-'), spaceId, name: f.name, statuses: fStatuses, position: Number(f.orderindex ?? 0), archived: f.arch });
        if (!prevF) this.counts.folders++;
        for (const l of f.lists ?? []) work.push({ list: l, folderId, folderStatuses: fStatuses, arch: f.arch || !!l.archived });
        if (full && !f.arch) {
          // Lists archived inside a live folder.
          const r = await this.get<{ lists: CuList[] }>(`/folder/${f.id}/list?archived=true`).catch(() => ({ lists: [] as CuList[] }));
          for (const l of r.lists) if (!(f.lists ?? []).some((x) => x.id === l.id)) work.push({ list: l, folderId, folderStatuses: fStatuses, arch: true });
        }
      }
      for (const l of loose) work.push({ list: l, folderId: null, folderStatuses: null, arch: l.arch });

      for (const { list, folderId, folderStatuses, arch } of work) {
        const [prevL] = await this.db.select().from(schema.lists).where(and(eq(schema.lists.workspaceId, this.workspaceId), eq(schema.lists.externalId, ext(list.id))));
        // Statuses and custom fields are read again on full syncs and for new lists; quick syncs reuse what K-OS has.
        let lStatuses: Status[] | null = prevL?.statuses ?? null;
        let fields: CuField[] = [];
        const values: Record<string, unknown> = { id: uid('l-'), spaceId, folderId, name: list.name, position: Number(list.orderindex ?? 0), archived: arch };
        if (full || !prevL) {
          const fullList = await this.get<CuList>(`/list/${list.id}`);
          fields = (await this.get<{ fields: CuField[] }>(`/list/${list.id}/field`)).fields;
          lStatuses = fullList.override_statuses ? this.keepIds(this.statuses(fullList.statuses), prevL?.statuses) : null;
          Object.assign(values, { statuses: lStatuses, fields: this.fieldDefs(fields) });
        }
        const { id: listId } = await this.upsert(schema.lists, ext(list.id), values);
        if (!prevL) this.counts.lists++;
        all.push({ list, listId, statuses: lStatuses ?? folderStatuses ?? spaceStatuses, fields, label: `${sp.name} / ${list.name}`, archived: arch });
      }
    }
    this.progress.listsTotal = all.length;
    this.log(`${all.length} lists in ${chosen.length} spaces${opts.updatedSince ? `; looking for tasks changed since ${new Date(opts.updatedSince).toISOString().slice(0, 16).replace('T', ' ')} UTC` : ''}.`);
    for (const w of all) {
      this.step(w.label);
      const n = await this.tasks(w.list.id, w.listId, w.statuses, w.fields, opts, w.archived);
      if (n || !opts.updatedSince) this.log(`${w.label}${w.archived ? ' (archived)' : ''}: ${n} ${opts.updatedSince ? 'changed ' : ''}tasks`);
      this.progress.listsDone++;
      this.onProgress(this.progress);
    }
    this.step('Linking dependencies');
    await this.linkDependencies();
    this.step('Time tracked');
    await this.timeEntries(team, opts.updatedSince);
    if (full) {
      this.step('Checking for tasks deleted in ClickUp');
      await this.removeDeleted();
    }
    return this.counts;
  }

  /** Time entries from ClickUp, matched to tasks and people. */
  private async timeEntries(team: { id: string; members: { user: CuUser }[] }, since?: number) {
    const assignee = team.members.map((m) => m.user.id).join(',');
    const from = since ?? Date.UTC(2018, 0, 1);
    let n = 0;
    for (let start = from; start < Date.now(); start += 365 * 864e5) {
      const end = Math.min(Date.now(), start + 365 * 864e5 - 1);
      const r = await this.get<{ data: CuTimeEntry[] }>(`/team/${team.id}/time_entries?start_date=${start}&end_date=${end}&assignee=${assignee}`).catch(() => ({ data: [] as CuTimeEntry[] }));
      for (const e of r.data) {
        const ms = Number(e.duration);
        if (!e.task?.id || !(ms > 0)) continue; // running timers have no length yet
        const taskId = await this.idOf(e.task.id);
        const memberId = this.who(e.user);
        if (!taskId || !memberId) continue;
        const values = {
          taskId,
          memberId,
          startedAt: new Date(Number(e.start)).toISOString(),
          endedAt: new Date(Number(e.end ?? Number(e.start) + ms)).toISOString(),
          minutes: Math.max(1, Math.round(ms / 60000)),
          note: (e.description ?? '').slice(0, 200),
        };
        const [prev] = await this.db.select({ id: schema.timeEntries.id }).from(schema.timeEntries).where(and(eq(schema.timeEntries.workspaceId, this.workspaceId), eq(schema.timeEntries.externalId, `cu:te:${e.id}`)));
        if (prev) await this.db.update(schema.timeEntries).set(values).where(eq(schema.timeEntries.id, prev.id));
        else {
          await this.db.insert(schema.timeEntries).values({ id: uid('te-'), workspaceId: this.workspaceId, externalId: `cu:te:${e.id}`, ...values });
          n++;
        }
      }
    }
    this.counts.timeEntries = (this.counts.timeEntries ?? 0) + n;
    if (n) this.log(`Time tracked: ${n} new entries`);
  }

  /**
   * After a full sync: tasks in the lists just read that ClickUp no longer has were deleted there. They are moved to
   * K-OS's deleted items (recoverable), never erased. If that would be an unusually large share, nothing is removed.
   */
  private async removeDeleted() {
    if (!this.listsRead.size) return;
    const rows = (
      await Promise.all(
        Array.from({ length: Math.ceil(this.listsRead.size / 500) }, (_, i) =>
          this.db
            .select({ id: schema.tasks.id, ext: schema.tasks.externalId })
            .from(schema.tasks)
            .where(and(eq(schema.tasks.workspaceId, this.workspaceId), isNull(schema.tasks.deletedAt), inArray(schema.tasks.listId, [...this.listsRead].slice(i * 500, i * 500 + 500)))),
        ),
      )
    ).flat();
    const gone = rows.filter((r) => r.ext?.startsWith('cu:') && !this.seen.has(r.ext.slice(3)));
    if (gone.length > Math.max(50, this.seen.size * 0.05)) {
      this.log(`${gone.length} tasks seem to be gone from ClickUp. That is more than expected, so none were removed. Check ClickUp, then sync again.`);
      this.counts.goneNotRemoved = gone.length;
      return;
    }
    const now = new Date().toISOString();
    for (let i = 0; i < gone.length; i += 1000) {
      const part = gone.slice(i, i + 1000).map((g) => g.id);
      await this.db.update(schema.tasks).set({ deletedAt: now }).where(inArray(schema.tasks.id, part));
      await this.db.insert(schema.activity).values(part.map((taskId) => ({ id: uid('a-'), workspaceId: this.workspaceId, taskId, actorId: this.actorId, text: 'removed: this task was deleted in ClickUp', at: now })));
    }
    this.counts.removed = gone.length;
    if (gone.length) this.log(`${gone.length} tasks deleted in ClickUp were moved to deleted items in K-OS (they can be restored).`);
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

  /** Every ClickUp Doc in the workspace (archived ones too), with where it sits. */
  async listDocs(teamId: string) {
    const out: CuDoc[] = [];
    for (const archived of [false, true]) {
      let cursor = '';
      for (let page = 0; page < 200; page++) {
        const r = await this.get<{ docs: CuDoc[]; next_cursor?: string | null }>(`/workspaces/${teamId}/docs?limit=100&archived=${archived}&deleted=false${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, API3);
        for (const d of r.docs ?? []) if (!out.some((x) => x.id === d.id)) out.push({ ...d, archived: archived || !!d.archived });
        if (!r.next_cursor || !(r.docs ?? []).length) break;
        cursor = r.next_cursor;
      }
    }
    return out;
  }

  /** A doc's pages, nested, with their content as Markdown. */
  async docPages(teamId: string, docId: string) {
    const r = await this.get<CuPage[] | { pages: CuPage[] }>(`/workspaces/${teamId}/docs/${docId}/pages?max_page_depth=-1&content_format=text%2Fmd`, API3);
    return Array.isArray(r) ? r : (r.pages ?? []);
  }

  /**
   * Compare K-OS with ClickUp without changing anything: every space, folder, list and task (archived ones too),
   * what K-OS has and lacks, what differs, and what K-OS does not bring over (files, time, docs).
   */
  async audit(teamId: string, syncedSpaceIds: string[] | null) {
    const report: Record<string, unknown> = {};
    this.step('Connecting to ClickUp');
    this.log('Reading the ClickUp workspace');
    const { teams } = await this.get<{ teams: { id: string; name: string; members: { user: CuUser }[] }[] }>('/team');
    const team = teams.find((t) => t.id === teamId);
    if (!team) throw new Error('That ClickUp workspace was not found for this token');
    await this.members(team, true);

    // Structure, archived included.
    this.step('Reading spaces, folders and lists');
    const spaces = [
      ...(await this.get<{ spaces: CuSpace[] }>(`/team/${teamId}/space?archived=false`)).spaces,
      ...(await this.get<{ spaces: CuSpace[] }>(`/team/${teamId}/space?archived=true`)).spaces.map((s) => ({ ...s, archived: true })),
    ];
    const lists = new Map<string, { name: string; space: string; spaceId: string; folder: string | null; archived: boolean }>();
    const folderInfo: { id: string; name: string; space: string; archived: boolean }[] = [];
    for (const sp of spaces) {
      for (const arch of [false, true]) {
        const { folders } = await this.get<{ folders: CuFolder[] }>(`/space/${sp.id}/folder?archived=${arch}`);
        for (const f of folders) {
          folderInfo.push({ id: f.id, name: f.name, space: sp.name, archived: arch || !!sp.archived });
          for (const l of f.lists ?? []) lists.set(l.id, { name: l.name, space: sp.name, spaceId: sp.id, folder: f.name, archived: arch || !!sp.archived || !!l.archived });
          if (!arch) {
            // Archived lists inside a live folder.
            const { lists: al } = await this.get<{ lists: CuList[] }>(`/folder/${f.id}/list?archived=true`).catch(() => ({ lists: [] as CuList[] }));
            for (const l of al) lists.set(l.id, { name: l.name, space: sp.name, spaceId: sp.id, folder: f.name, archived: true });
          }
        }
        const { lists: loose } = await this.get<{ lists: CuList[] }>(`/space/${sp.id}/list?archived=${arch}`);
        for (const l of loose) lists.set(l.id, { name: l.name, space: sp.name, spaceId: sp.id, folder: null, archived: arch || !!sp.archived });
      }
    }

    // Every task, list by list (ClickUp's workspace-wide task list leaves out many older closed tasks), archived ones too.
    const cu = new Map<string, CuTask & { archivedTask: boolean }>();
    let done = 0;
    for (const [listId] of lists) {
      this.step(`Reading tasks: ${cu.size} so far, list ${++done} of ${lists.size}`);
      for (const arch of [false, true]) {
        for (let page = 0; page < 200; page++) {
          const res = await this.get<{ tasks: CuTask[]; last_page?: boolean }>(`/list/${listId}/task?archived=${arch}&subtasks=true&include_closed=true&page=${page}`).catch(() => ({ tasks: [] as CuTask[], last_page: true }));
          for (const t of res.tasks) if (!cu.has(t.id)) cu.set(t.id, { ...t, list: t.list ?? { id: listId }, archivedTask: arch || !!t.archived });
          this.progress.tasks = cu.size;
          if (res.last_page !== false && (res.last_page === true || res.tasks.length < 100)) break;
        }
      }
    }
    // What K-OS has.
    this.step('Comparing with K-OS');
    const kTasks = await this.db
      .select({ id: schema.tasks.id, key: schema.tasks.key, ext: schema.tasks.externalId, name: schema.tasks.name, statusId: schema.tasks.statusId, listId: schema.tasks.listId, assignees: schema.tasks.assignees, dueDate: schema.tasks.dueDate, deletedAt: schema.tasks.deletedAt })
      .from(schema.tasks)
      .where(eq(schema.tasks.workspaceId, this.workspaceId));
    const kLists = await this.db.select({ id: schema.lists.id, ext: schema.lists.externalId, statuses: schema.lists.statuses, folderId: schema.lists.folderId, spaceId: schema.lists.spaceId }).from(schema.lists).where(eq(schema.lists.workspaceId, this.workspaceId));
    const kFolders = await this.db.select({ id: schema.folders.id, statuses: schema.folders.statuses }).from(schema.folders).where(eq(schema.folders.workspaceId, this.workspaceId));
    const kSpaces = await this.db.select({ id: schema.spaces.id, ext: schema.spaces.externalId, statuses: schema.spaces.statuses }).from(schema.spaces).where(eq(schema.spaces.workspaceId, this.workspaceId));
    const kByExt = new Map(kTasks.filter((t) => t.ext).map((t) => [t.ext!, t]));
    const kListByExt = new Map(kLists.filter((l) => l.ext).map((l) => [l.ext!, l]));
    const statusName = (listId: string, statusId: string) => {
      const l = kLists.find((x) => x.id === listId);
      const sts = l?.statuses ?? kFolders.find((f) => f.id === l?.folderId)?.statuses ?? kSpaces.find((s) => s.id === l?.spaceId)?.statuses ?? [];
      return sts.find((s) => s.id === statusId)?.name?.toLowerCase() ?? '';
    };
    const kListOf = new Map(kLists.map((l) => [l.id, l.ext]));

    const synced = new Set(syncedSpaceIds ?? spaces.map((x) => x.id));
    const missing: { cu: string; name: string; where: string; reason: string }[] = [];
    const drift = { name: 0, status: 0, assignees: 0, due: 0, list: 0, deletedInKos: 0 };
    const driftSamples: string[] = [];
    let files = 0;
    let fileBytes = 0;
    let archivedTasks = 0;
    for (const t of cu.values()) {
      const l = t.list ? lists.get(t.list.id) : undefined;
      const where = l ? `${l.space}${l.folder ? ' / ' + l.folder : ''} / ${l.name}` : `list ${t.list?.id}`;
      for (const a of t.attachments ?? []) {
        files++;
        fileBytes += Number(a.size ?? 0);
      }
      if (t.archivedTask) archivedTasks++;
      const k = kByExt.get(ext(t.id));
      if (!k) {
        const reason = t.archivedTask ? 'archived task' : l?.archived ? 'in an archived list' : l && !synced.has(l.spaceId) ? 'space not synced' : 'not imported';
        missing.push({ cu: t.id, name: t.name, where, reason });
        continue;
      }
      if (k.deletedAt) {
        drift.deletedInKos++;
        continue;
      }
      const sample = (what: string) => driftSamples.length < 60 && driftSamples.push(`KR-${k.key} ${what}`);
      if (k.name !== t.name.slice(0, 500)) {
        drift.name++;
        sample(`name: K-OS "${k.name}" / ClickUp "${t.name}"`);
      }
      const cuStatus = t.status?.status?.toLowerCase() ?? '';
      if (statusName(k.listId, k.statusId) !== cuStatus) {
        drift.status++;
        sample(`status: K-OS "${statusName(k.listId, k.statusId)}" / ClickUp "${cuStatus}"`);
      }
      const cuAssignees = (t.assignees ?? []).map((a) => this.who(a)).filter(Boolean).sort().join(',');
      if ([...k.assignees].sort().join(',') !== cuAssignees) {
        drift.assignees++;
        sample('assignees differ');
      }
      if ((k.dueDate ?? null) !== this.date(t.due_date)) {
        drift.due++;
        sample(`due: K-OS ${k.dueDate} / ClickUp ${this.date(t.due_date)}`);
      }
      if (t.list && kListOf.get(k.listId) !== ext(t.list.id)) {
        drift.list++;
        sample('in a different list');
      }
    }
    const cuIds = new Set([...cu.keys()].map(ext));
    const gone = kTasks.filter((t) => t.ext?.startsWith('cu:') && !t.deletedAt && !cuIds.has(t.ext));

    const byReason: Record<string, number> = {};
    for (const m of missing) byReason[m.reason] = (byReason[m.reason] ?? 0) + 1;
    const missingByPlace: Record<string, number> = {};
    for (const m of missing) missingByPlace[m.where] = (missingByPlace[m.where] ?? 0) + 1;

    // Time tracked and Docs, which K-OS does not bring over.
    this.step('Counting time entries and docs');
    let timeEntries = 0;
    let timeMs = 0;
    const assignee = team.members.map((m) => m.user.id).join(',');
    for (let year = 2018; year <= new Date().getFullYear(); year++) {
      const start = Date.UTC(year, 0, 1);
      const end = Date.UTC(year + 1, 0, 1) - 1;
      const r = await this.get<{ data: { duration: string | number }[] }>(`/team/${teamId}/time_entries?start_date=${start}&end_date=${end}&assignee=${assignee}`).catch(() => ({ data: [] }));
      timeEntries += r.data.length;
      timeMs += r.data.reduce((n, e) => n + Math.max(0, Number(e.duration) || 0), 0);
    }
    let docs: number | null = null;
    try {
      const res = await this.fetchImpl(`https://api.clickup.com/api/v3/workspaces/${teamId}/docs?limit=100`, { headers: { Authorization: this.token }, signal: AbortSignal.timeout(30_000) });
      if (res.ok) {
        const j = (await res.json()) as { docs?: unknown[]; next_cursor?: string };
        docs = j.docs?.length ?? 0;
        if (j.next_cursor) docs = -docs; // more than one page: at least this many
      }
    } catch {
      docs = null;
    }

    // K-OS side: when finished tasks are dated, and statuses by group (names like "Completed" in an in-progress group).
    const closedByMonth = await this.db
      .select({ m: sql<string>`to_char(${schema.tasks.closedAt}, 'YYYY-MM')`, n: sql<number>`count(*)::int` })
      .from(schema.tasks)
      .where(and(eq(schema.tasks.workspaceId, this.workspaceId), isNull(schema.tasks.deletedAt), sql`${schema.tasks.closedAt} is not null`))
      .groupBy(sql`1`)
      .orderBy(sql`1`);
    const groupOf = (listId: string, statusId: string) => {
      const l = kLists.find((x) => x.id === listId);
      const sts = l?.statuses ?? kFolders.find((f) => f.id === l?.folderId)?.statuses ?? kSpaces.find((sp) => sp.id === l?.spaceId)?.statuses ?? [];
      return sts.find((st) => st.id === statusId)?.group ?? '?';
    };
    const statusCounts: Record<string, number> = {};
    for (const t of kTasks) {
      if (t.deletedAt) continue;
      const k = `${groupOf(t.listId, t.statusId)}: ${statusName(t.listId, t.statusId)}`;
      statusCounts[k] = (statusCounts[k] ?? 0) + 1;
    }

    Object.assign(report, {
      clickup: {
        spaces: spaces.length,
        archivedSpaces: spaces.filter((s) => s.archived).length,
        folders: folderInfo.length,
        archivedFolders: folderInfo.filter((f) => f.archived).length,
        lists: lists.size,
        archivedLists: [...lists.values()].filter((l) => l.archived).length,
        tasks: cu.size,
        archivedTasks,
        filesOnTasks: files,
        fileMB: Math.round(fileBytes / 1048576),
        timeEntries,
        timeHours: Math.round(timeMs / 3600000),
        docs,
      },
      kos: { tasksFromClickUp: kTasks.filter((t) => t.ext?.startsWith('cu:') && !t.deletedAt).length, listsFromClickUp: kListByExt.size },
      spacesNotSynced: spaces.filter((s) => !synced.has(s.id)).map((s) => ({ name: s.name, archived: !!s.archived, tasks: [...cu.values()].filter((t) => t.list && lists.get(t.list.id)?.spaceId === s.id).length })),
      missing: { total: missing.length, byReason, byPlace: Object.entries(missingByPlace).sort((a, b) => b[1] - a[1]).slice(0, 60), sample: missing.filter((m) => m.reason === 'not imported').slice(0, 40) },
      drift,
      driftSamples,
      deletedInClickUp: { total: gone.length, sample: gone.slice(0, 30).map((t) => `KR-${t.key} ${t.name}`) },
      kosClosedByMonth: closedByMonth,
      kosStatuses: Object.entries(statusCounts).sort((a, b) => b[1] - a[1]),
    });
    return report;
  }

  /** Tasks closed by a K-OS clean-up (not undone) and still in that status: ClickUp must not reopen them. */
  private kept?: Map<string, string>;
  private async keptClosed() {
    if (!this.kept) {
      this.kept = new Map();
      const batches = await this.db.select({ changes: schema.bulkChanges.changes }).from(schema.bulkChanges).where(and(eq(schema.bulkChanges.workspaceId, this.workspaceId), isNull(schema.bulkChanges.undoneAt)));
      for (const b of batches) for (const c of b.changes) this.kept.set(c.taskId, c.to);
    }
    return this.kept;
  }

  private async tasks(cuListId: string, listId: string, statuses: Status[], fields: CuField[], opts: ImportOptions, listArchived = false) {
    const all: (CuTask & { arch: boolean })[] = [];
    const full = !opts.updatedSince;
    for (const arch of full ? [false, true] : [false]) {
      for (let page = 0; page < 200; page++) {
        const res = await this.get<{ tasks: CuTask[]; last_page?: boolean }>(`/list/${cuListId}/task?archived=${arch}&subtasks=true&include_markdown_description=true&include_closed=${opts.includeClosed !== false}&page=${page}${opts.updatedSince ? `&date_updated_gt=${opts.updatedSince}` : ''}`);
        for (const t of res.tasks) if (!all.some((x) => x.id === t.id)) all.push({ ...t, arch: arch || listArchived || !!t.archived });
        if (res.last_page !== false && (res.last_page === true || res.tasks.length < 100)) break;
      }
    }
    if (full) {
      this.listsRead.add(listId);
      for (const t of all) this.seen.add(t.id);
    }
    const idByCu = new Map<string, string>();
    // Parents first, so subtasks can point at them.
    const ordered = [...all.filter((t) => !t.parent), ...all.filter((t) => t.parent)];
    for (const t of ordered) {
      const statusName = t.status?.status?.toLowerCase() ?? '';
      const st = statuses.find((s) => s.name.toLowerCase() === statusName) ?? statuses.find((s) => s.group === (GROUP_OF[t.status?.type] ?? 'active')) ?? statuses[0];
      const fieldVals: Record<string, FieldValue> = {};
      for (const cf of t.custom_fields ?? []) {
        const v = this.fieldValue(fields.find((f) => f.id === cf.id) ?? cf, cf.value);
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
      // Closed in a K-OS clean-up and not reopened in K-OS since: keep it closed, take everything else from ClickUp.
      const keep = prev && (await this.keptClosed()).get(prev.id) === prev.statusId ? { statusId: prev.statusId, closedAt: prev.closedAt, statusChangedAt: prev.statusChangedAt } : null;
      const { id } = await this.upsert(schema.tasks, ext(t.id), {
        id: uid('t-'),
        key,
        listId,
        parentId: t.parent ? idByCu.get(t.parent) ?? (await this.idOf(t.parent)) : null,
        name: t.name.slice(0, 500),
        // The formatted (Markdown) description when ClickUp gives it: bold, links, lists and images survive.
        description: (t.markdown_description || t.text_content || t.description || '').slice(0, 50_000),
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
        archived: t.arch,
        ...(keep ?? {}),
      });
      idByCu.set(t.id, id);
      this.progress.tasks++;
      if (prev) this.counts.updated = (this.counts.updated ?? 0) + 1;
      for (const d of t.dependencies ?? []) if (d.task_id && d.depends_on) this.deps.push({ task: d.task_id, dependsOn: d.depends_on });
      if (!prev) {
        this.counts.tasks++;
        await this.db.insert(schema.activity).values({ id: uid('a-'), workspaceId: this.workspaceId, taskId: id, actorId: this.actorId, text: `imported this task from ClickUp${t.custom_id ? ` (${t.custom_id})` : ''}` });
      }
      // Comments (and replies) are read for new tasks and ones ClickUp says changed since K-OS last read them.
      const readComments = opts.includeComments !== false && (!prev || !prev.externalUpdatedAt || prev.externalUpdatedAt !== (t.date_updated ?? null));
      if (readComments) {
        const { comments } = await this.get<{ comments: CuComment[] }>(`/task/${t.id}/comment`);
        for (const c of [...comments].reverse()) {
          const [prevC] = await this.db.select().from(schema.comments).where(and(eq(schema.comments.workspaceId, this.workspaceId), eq(schema.comments.externalId, ext(c.id))));
          if (!prevC) {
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
          // Replies in the comment's thread come over as comments of their own, marked as replies.
          if (Number(c.reply_count ?? 0) > 0) {
            const { comments: replies } = await this.get<{ comments: CuComment[] }>(`/comment/${c.id}/reply`).catch(() => ({ comments: [] as CuComment[] }));
            for (const r of [...replies].sort((x, y) => Number(x.date ?? 0) - Number(y.date ?? 0))) {
              const [prevR] = await this.db.select({ id: schema.comments.id }).from(schema.comments).where(and(eq(schema.comments.workspaceId, this.workspaceId), eq(schema.comments.externalId, ext(r.id))));
              if (prevR) continue;
              await this.db.insert(schema.comments).values({
                id: uid('cm-'),
                workspaceId: this.workspaceId,
                taskId: id,
                authorId: this.who(r.user) ?? this.actorId,
                body: `↪ Reply: ${r.comment_text}`.slice(0, 20_000),
                createdAt: r.date ? new Date(Number(r.date)).toISOString() : new Date().toISOString(),
                externalId: ext(r.id),
              });
              this.counts.replies = (this.counts.replies ?? 0) + 1;
            }
          }
        }
      }
      // Only now, with its comments read, is the task marked as up to date (a stopped sync re-reads it next time).
      if (readComments || opts.includeComments === false) await this.db.update(schema.tasks).set({ externalUpdatedAt: t.date_updated ?? null }).where(eq(schema.tasks.id, id));
    }
    return all.length;
  }
}
