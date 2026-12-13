import { create } from 'zustand';
import { persist, createJSONStorage, type StateStorage } from 'zustand/middleware';
import type { Filters, Folder, GroupBy, List, Member, Notice, Route, Space, Status, Task, ViewKind, FieldDef, Level, Grant, Team, MemberAccess, Prefs } from './types';
import { buildSeed, defaultStatuses, ME } from './data/seed';
import { dueLabel, uid } from './lib/util';
import type { SortBy } from './lib/view';
import { cascadeShift } from './lib/deps';
import { SERVER, del, get as apiGet, patch as apiPatch, post, setReadOnly } from './lib/api';

const safeStorage: StateStorage = {
  getItem: (k) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  setItem: (k, v) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* storage unavailable: keep working in memory */
    }
  },
  removeItem: (k) => {
    try {
      localStorage.removeItem(k);
    } catch {
      /* ignore */
    }
  },
};

export const emptyFilters = (): Filters => ({ assignees: [], priorities: [], statusGroups: [], text: '' });

export interface Toast {
  id: string;
  text: string;
  undo?: () => void;
}

export interface Profile {
  notifyEmail: boolean;
  notifyDigest: boolean;
}

export interface Bootstrap {
  me: Member & Profile;
  workspace: { id: string; name: string; mail?: boolean; memberAccess?: MemberAccess };
  members: Member[];
  teams: Team[];
  spaces: Space[];
  folders: Folder[];
  lists: List[];
  tasks: Task[];
  notices: Notice[];
  levels: Record<string, Level | null>;
  grants: Grant[];
  nextKey: number;
  timer?: Timer | null;
  prefs?: Prefs;
  /** Server time this data is current as of; ask for changes since then. */
  serverTime?: string;
  /** 'start': open and recent tasks; 'since': only tasks changed since the time asked for. */
  scope?: 'start' | 'since' | 'all';
  removedTaskIds?: string[];
}

interface Data {
  members: Member[];
  spaces: Space[];
  folders: Folder[];
  lists: List[];
  tasks: Task[];
  notices: Notice[];
  nextKey: number;
  meId: string;
  workspaceName: string;
  profile: Profile;
  /** Access level per space, folder and list (server mode). Demo mode: everything is full. */
  levels: Record<string, Level | null>;
  grants: Grant[];
  teams: Team[];
  /** Whether the server can send email (SMTP set up). When not, invitation and reset links are shown to copy. */
  mailOn: boolean;
  /** My running timer, if any. */
  timer: Timer | null;
  /** Where members start (workspace setting). */
  memberAccess: MemberAccess;
  /** Previewing K-OS as this person (owners and admins), read-only. */
  previewAs: string | null;
  /** Who started the preview (their own id). */
  previewBy: string | null;
}

export interface Timer {
  id: string;
  taskId: string;
  startedAt: string;
}

interface UI {
  route: Route;
  views: Record<string, ViewKind>;
  groupBy: Record<string, GroupBy>;
  sortBy: Record<string, SortBy>;
  showClosed: boolean;
  filters: Filters;
  openTaskId: string | null;
  searchOpen: boolean;
  sidebarOpen: boolean;
  expanded: Record<string, boolean>;
  /** 'space:<id>', 'folder:<id>' or 'list:<id>'. */
  favorites: string[];
  /** My order of spaces in the sidebar. */
  spaceOrder: string[];
  /** Tasks pinned to my tray. */
  tray: string[];
  toasts: Toast[];
  online: boolean;
}

interface Actions {
  navigate: (r: Route) => void;
  setView: (scopeKey: string, v: ViewKind) => void;
  setGroupBy: (scopeKey: string, g: GroupBy) => void;
  setSortBy: (scopeKey: string, v: SortBy) => void;
  setShowClosed: (v: boolean) => void;
  setFilters: (f: Partial<Filters>) => void;
  clearFilters: () => void;
  openTask: (id: string | null) => void;
  setSearchOpen: (v: boolean) => void;
  setSidebarOpen: (v: boolean) => void;
  toggleExpanded: (id: string, force?: boolean) => void;
  /** key = 'space:<id>', 'folder:<id>' or 'list:<id>'. */
  toggleFavorite: (key: string) => void;
  setSpaceOrder: (ids: string[]) => void;
  toggleTray: (taskId: string) => void;
  toast: (text: string, undo?: () => void) => void;
  dismissToast: (id: string) => void;

  addSpace: (name: string, color: string, isPrivate: boolean) => string;
  addFolder: (spaceId: string, name: string, template: 'empty' | 'client') => string;
  addList: (spaceId: string, folderId: string | null, name: string) => string;
  rename: (kind: 'space' | 'folder' | 'list', id: string, name: string) => void;
  remove: (kind: 'space' | 'folder' | 'list', id: string) => void;
  setStatuses: (kind: 'space' | 'list', id: string, statuses: Status[] | undefined) => void;
  addField: (listId: string, field: FieldDef) => void;

  addTask: (listId: string, patch?: Partial<Task>) => Task;
  updateTask: (id: string, patch: Partial<Task>, note?: string) => void;
  deleteTask: (id: string) => void;
  deleteTasks: (ids: string[]) => void;
  moveTask: (id: string, listId: string) => void;
  addComment: (taskId: string, body: string, attachmentIds?: string[]) => void;
  markNotice: (id: string, read: boolean) => void;
  markAllNotices: () => void;
  resetDemo: () => void;

  /* server mode */
  loadBootstrap: (b: Bootstrap) => void;
  /** Merge a "since" load: changed tasks in, removed ones out, structure replaced. */
  applyChanges: (b: Bootstrap) => void;
  /** Bring in tasks loaded on demand (older finished ones, search results, a full task). */
  mergeTasks: (ts: Task[]) => void;
  resync: () => Promise<void>;
  upsertTask: (t: Task) => void;
  removeTasksLocal: (ids: string[]) => void;
  addNotice: (n: Notice) => void;
  setOnline: (v: boolean) => void;
  startTimer: (taskId: string) => Promise<void>;
  startPreview: (memberId: string) => Promise<void>;
  stopPreview: () => Promise<void>;
  stopTimer: () => Promise<void>;
}

export type Store = Data & UI & Actions;

export function statusesForList(s: Pick<Data, 'lists' | 'folders' | 'spaces'>, listId: string): Status[] {
  const l = s.lists.find((x) => x.id === listId);
  if (!l) return defaultStatuses();
  if (l.statuses) return l.statuses;
  const f = l.folderId ? s.folders.find((x) => x.id === l.folderId) : undefined;
  if (f?.statuses) return f.statuses;
  return s.spaces.find((x) => x.id === l.spaceId)?.statuses ?? defaultStatuses();
}

/** Map a status from one workflow to another: by name, then by group, then the first of the same group. */
function mapStatus(from: Status | undefined, to: Status[]): string {
  if (!from) return to[0].id;
  const byName = to.find((s) => s.name.toLowerCase() === from.name.toLowerCase());
  if (byName) return byName.id;
  const byGroup = to.find((s) => s.group === from.group);
  return (byGroup ?? to[0]).id;
}

function describeChange(s: Data, t: Task, patch: Partial<Task>): string[] {
  const out: string[] = [];
  const name = (id: string) => s.members.find((m) => m.id === id)?.name ?? 'someone';
  if (patch.statusId && patch.statusId !== t.statusId) {
    const sts = statusesForList(s, t.listId);
    const a = sts.find((x) => x.id === t.statusId)?.name ?? '';
    const b = sts.find((x) => x.id === patch.statusId)?.name ?? '';
    out.push(`changed status from ${a} to ${b}`);
  }
  if (patch.name !== undefined && patch.name !== t.name && t.name) out.push(`renamed the task to "${patch.name}"`);
  if (patch.priority !== undefined && patch.priority !== t.priority) out.push(patch.priority ? `set priority to ${patch.priority}` : 'cleared the priority');
  if (patch.dueDate !== undefined && patch.dueDate !== t.dueDate) out.push(patch.dueDate ? `set the due date to ${dueLabel(patch.dueDate)}` : 'removed the due date');
  if (patch.startDate !== undefined && patch.startDate !== t.startDate) out.push(patch.startDate ? `set the start date to ${dueLabel(patch.startDate)}` : 'removed the start date');
  if (patch.assignees) {
    const added = patch.assignees.filter((a) => !t.assignees.includes(a));
    const removed = t.assignees.filter((a) => !patch.assignees!.includes(a));
    added.forEach((a) => out.push(`assigned ${name(a)}`));
    removed.forEach((a) => out.push(`unassigned ${name(a)}`));
  }
  if (patch.description !== undefined && patch.description !== t.description) out.push('updated the description');
  if (patch.tags) {
    patch.tags.filter((x) => !t.tags.includes(x)).forEach((x) => out.push(`added tag ${x}`));
    t.tags.filter((x) => !patch.tags!.includes(x)).forEach((x) => out.push(`removed tag ${x}`));
  }
  return out;
}

const initialUI = (): UI => ({
  route: { kind: 'home' },
  views: {},
  groupBy: {},
  sortBy: {},
  showClosed: false,
  filters: emptyFilters(),
  openTaskId: null,
  searchOpen: false,
  sidebarOpen: false,
  expanded: SERVER ? {} : { 'sp-clients': true, 'f-plus500': true, 'sp-biz': true, 'f-proposal': true },
  favorites: SERVER ? [] : ['list:l-p5-cal', 'list:l-biz-pipe'],
  spaceOrder: [],
  tray: [],
  toasts: [],
  online: true,
});

const initialData = (): Data =>
  SERVER
    ? { members: [], spaces: [], folders: [], lists: [], tasks: [], notices: [], nextKey: 1, meId: '', workspaceName: '', profile: { notifyEmail: true, notifyDigest: true }, levels: {}, grants: [], teams: [], mailOn: false, timer: null, memberAccess: 'open-full', previewAs: null, previewBy: null }
    : { ...buildSeed(), meId: ME, workspaceName: 'Krona', profile: { notifyEmail: true, notifyDigest: true }, levels: {}, grants: [], teams: [], mailOn: false, timer: null, memberAccess: 'open-full', previewAs: null, previewBy: null };

/* ---------------------------------------------------------------- server sync */

/** Tasks created without a name yet (from "+ Task" or a calendar day). They reach the server once named. */
const drafts = new Set<string>();
/** Edits still on their way to the server, per task. Server copies are applied only when none are pending. */
const pending = new Map<string, number>();
/** Server time of the last load; reconnects and nudges ask only for changes since then. */
let syncedAt: string | null = null;
/** Lists whose older finished tasks are already loaded. */
const olderLoaded = new Set<string>();

/** Load the finished tasks older than the start-up window for these lists (once per list). */
export async function loadOlder(listIds: string[]) {
  if (!SERVER || useStore.getState().previewAs) return;
  const ids = listIds.filter((id) => !olderLoaded.has(id));
  if (!ids.length) return;
  ids.forEach((id) => olderLoaded.add(id));
  try {
    for (let i = 0; i < ids.length; i += 200) {
      useStore.getState().mergeTasks(await apiGet<Task[]>(`/api/tasks/older?lists=${ids.slice(i, i + 200).join(',')}`));
    }
  } catch {
    ids.forEach((id) => olderLoaded.delete(id));
  }
}

/** Fetch one task in full (description, comments, history) and put it in the store. */
export async function loadFullTask(id: string) {
  if (!SERVER) return null;
  const t = await apiGet<Task>(`/api/tasks/${encodeURIComponent(id)}`);
  useStore.getState().mergeTasks([t]);
  return t;
}

/** Fields that come straight from a load, apart from tasks. */
function structureOf(b: Bootstrap, s: Store) {
  const exists = (r: Route) =>
    r.kind === 'list' ? b.lists.some((l) => l.id === r.id) : r.kind === 'folder' ? b.folders.some((l) => l.id === r.id) : r.kind === 'space' ? b.spaces.some((l) => l.id === r.id) : true;
  return {
    members: b.members,
    spaces: b.spaces,
    folders: b.folders,
    lists: b.lists,
    notices: b.notices,
    nextKey: b.nextKey,
    meId: b.me.id,
    workspaceName: b.workspace.name,
    profile: { notifyEmail: b.me.notifyEmail, notifyDigest: b.me.notifyDigest },
    levels: b.levels,
    grants: b.grants,
    teams: b.teams ?? [],
    mailOn: !!b.workspace.mail,
    timer: b.timer ?? null,
    memberAccess: b.workspace.memberAccess ?? 'open-full',
    route: exists(s.route) ? s.route : ({ kind: 'home' } as Route),
    favorites: b.prefs ? (b.prefs.favorites.length ? b.prefs.favorites : legacyFavorites(s.favorites, b)) : s.favorites,
    spaceOrder: b.prefs ? b.prefs.spaceOrder : s.spaceOrder,
    tray: b.prefs ? b.prefs.tray : s.tray,
  };
}

function remote<T>(fn: () => Promise<T>, onOk?: (r: T) => void) {
  if (!SERVER) return;
  fn()
    .then((r) => onOk?.(r))
    .catch((e: Error) => {
      const st = useStore.getState();
      st.toast(e.message || 'That change did not save');
      void st.resync();
    });
}

function remoteTask(id: string, fn: () => Promise<Task>) {
  if (!SERVER) return;
  pending.set(id, (pending.get(id) ?? 0) + 1);
  fn()
    .then((t) => {
      const n = (pending.get(id) ?? 1) - 1;
      if (n <= 0) {
        pending.delete(id);
        useStore.getState().upsertTask(t);
      } else pending.set(id, n);
    })
    .catch((e: Error) => {
      pending.delete(id);
      const st = useStore.getState();
      st.toast(e.message || 'That change did not save');
      void st.resync();
    });
}

const createBody = (t: Task) => ({
  id: t.id,
  listId: t.listId,
  parentId: t.parentId,
  name: t.name,
  description: t.description,
  statusId: t.statusId,
  assignees: t.assignees,
  priority: t.priority,
  startDate: t.startDate,
  dueDate: t.dueDate,
  tags: t.tags,
  fields: t.fields,
  checklist: t.checklist,
  position: t.position,
});

const SERVER_FIELDS = ['name', 'description', 'statusId', 'assignees', 'priority', 'startDate', 'dueDate', 'tags', 'fields', 'checklist', 'position', 'waitingOn', 'repeat'] as const;

export const useStore = create<Store>()(
  persist(
    (set, get) => ({
      ...initialData(),
      ...initialUI(),

      navigate: (route) => set({ route, sidebarOpen: false, filters: emptyFilters() }),
      setView: (k, v) => set((s) => ({ views: { ...s.views, [k]: v } })),
      setGroupBy: (k, g) => set((s) => ({ groupBy: { ...s.groupBy, [k]: g } })),
      setSortBy: (k, v) => set((s) => ({ sortBy: { ...s.sortBy, [k]: v } })),
      setShowClosed: (v) => set({ showClosed: v }),
      setFilters: (f) => set((s) => ({ filters: { ...s.filters, ...f } })),
      clearFilters: () => set({ filters: emptyFilters() }),
      openTask: (id) => set({ openTaskId: id }),
      setSearchOpen: (v) => set({ searchOpen: v }),
      setSidebarOpen: (v) => set({ sidebarOpen: v }),
      toggleExpanded: (id, force) => set((s) => ({ expanded: { ...s.expanded, [id]: force ?? !s.expanded[id] } })),
      toggleFavorite: (key) => {
        const was = get().favorites;
        const next = was.includes(key) ? was.filter((x) => x !== key) : [...was, key];
        set({ favorites: next });
        if (SERVER) apiPatch('/api/me/prefs', { favorites: next }).catch((e) => { set({ favorites: was }); get().toast((e as Error).message); });
      },
      setSpaceOrder: (ids) => {
        const was = get().spaceOrder;
        set({ spaceOrder: ids });
        if (SERVER) apiPatch('/api/me/prefs', { spaceOrder: ids }).catch((e) => { set({ spaceOrder: was }); get().toast((e as Error).message); });
      },
      toggleTray: (taskId) => {
        const was = get().tray;
        if (!was.includes(taskId) && was.length >= 20) return get().toast('The tray holds 20 tasks. Remove one first.');
        const next = was.includes(taskId) ? was.filter((x) => x !== taskId) : [...was, taskId];
        set({ tray: next });
        if (SERVER) apiPatch('/api/me/prefs', { tray: next }).catch((e) => { set({ tray: was }); get().toast((e as Error).message); });
      },
      toast: (text, undo) => {
        const id = uid('to-');
        set((s) => ({ toasts: [...s.toasts.slice(-2), { id, text, undo }] }));
        setTimeout(() => get().dismissToast(id), 5000);
      },
      dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

      addSpace: (name, color, isPrivate) => {
        const id = uid('sp-');
        const statuses = defaultStatuses();
        set((s) => ({
          spaces: [...s.spaces, { id, name, color, isPrivate, statuses, position: s.spaces.length + 1 }],
          expanded: { ...s.expanded, [id]: true },
          levels: { ...s.levels, [id]: 'full' },
        }));
        remote(() => post('/api/spaces', { id, name, color, isPrivate, statuses }));
        return id;
      },
      addFolder: (spaceId, name, template) => {
        const id = uid('f-');
        const s = get();
        const folder: Folder = { id, spaceId, name, position: s.folders.filter((f) => f.spaceId === spaceId).length + 1 };
        const names = template === 'client' ? ['Content Calendar', 'To-Dos', 'MoM', 'Documents'] : ['List'];
        const calFields: FieldDef[] = template === 'client' ? clientCalendarFields() : [];
        const lists: List[] = names.map((n, i) => ({ id: uid('l-'), spaceId, folderId: id, name: n, fields: n === 'Content Calendar' ? calFields : [], position: i + 1 }));
        const lv: Record<string, Level> = { [id]: 'full' };
        lists.forEach((l) => (lv[l.id] = 'full'));
        set({ folders: [...s.folders, folder], lists: [...s.lists, ...lists], expanded: { ...s.expanded, [spaceId]: true, [id]: true }, levels: { ...s.levels, ...lv } });
        remote(() => post('/api/folders', { folder: { id, spaceId, name }, lists: lists.map((l) => ({ id: l.id, name: l.name, fields: l.fields })) }));
        return id;
      },
      addList: (spaceId, folderId, name) => {
        const id = uid('l-');
        set((s) => ({
          lists: [...s.lists, { id, spaceId, folderId, name, fields: [], position: s.lists.filter((l) => l.spaceId === spaceId && l.folderId === folderId).length + 1 }],
          expanded: { ...s.expanded, [spaceId]: true, ...(folderId ? { [folderId]: true } : {}) },
          levels: { ...s.levels, [id]: 'full' },
        }));
        remote(() => post('/api/lists', { id, spaceId, folderId, name }));
        return id;
      },
      rename: (kind, id, name) => {
        set((s) => {
          if (kind === 'space') return { spaces: s.spaces.map((x) => (x.id === id ? { ...x, name } : x)) };
          if (kind === 'folder') return { folders: s.folders.map((x) => (x.id === id ? { ...x, name } : x)) };
          return { lists: s.lists.map((x) => (x.id === id ? { ...x, name } : x)) };
        });
        remote(() => apiPatch(`/api/${kind === 'space' ? 'spaces' : kind === 'folder' ? 'folders' : 'lists'}/${id}`, { name }));
      },
      remove: (kind, id) => {
        set((s) => {
          let listIds: string[] = [];
          let spaces = s.spaces;
          let folders = s.folders;
          if (kind === 'space') {
            listIds = s.lists.filter((l) => l.spaceId === id).map((l) => l.id);
            spaces = s.spaces.filter((x) => x.id !== id);
            folders = s.folders.filter((f) => f.spaceId !== id);
          } else if (kind === 'folder') {
            listIds = s.lists.filter((l) => l.folderId === id).map((l) => l.id);
            folders = s.folders.filter((f) => f.id !== id);
          } else listIds = [id];
          const route = s.route;
          const gone = ('id' in route && route.id === id) || (route.kind === 'list' && listIds.includes(route.id));
          return {
            spaces,
            folders,
            lists: s.lists.filter((l) => !listIds.includes(l.id)),
            tasks: s.tasks.filter((t) => !listIds.includes(t.listId)),
            route: gone ? { kind: 'home' } : route,
          };
        });
        remote(() => del(`/api/${kind === 'space' ? 'spaces' : kind === 'folder' ? 'folders' : 'lists'}/${id}`));
      },
      setStatuses: (kind, id, statuses) => {
        set((s) => {
          if (kind === 'space') {
            const old = s.spaces.find((x) => x.id === id)!.statuses;
            const next = statuses ?? defaultStatuses();
            const affected = s.lists.filter((l) => l.spaceId === id && !l.statuses).map((l) => l.id);
            return {
              spaces: s.spaces.map((x) => (x.id === id ? { ...x, statuses: next } : x)),
              tasks: s.tasks.map((t) => (affected.includes(t.listId) && !next.some((n) => n.id === t.statusId) ? { ...t, statusId: mapStatus(old.find((o) => o.id === t.statusId), next) } : t)),
            };
          }
          const before = statusesForList(s, id);
          const lists = s.lists.map((x) => (x.id === id ? { ...x, statuses } : x));
          const after = statusesForList({ ...s, lists }, id);
          return {
            lists,
            tasks: s.tasks.map((t) => (t.listId === id && !after.some((n) => n.id === t.statusId) ? { ...t, statusId: mapStatus(before.find((o) => o.id === t.statusId), after) } : t)),
          };
        });
        const st = get();
        remote(() =>
          kind === 'space'
            ? apiPatch(`/api/spaces/${id}`, { statuses: st.spaces.find((x) => x.id === id)!.statuses })
            : apiPatch(`/api/lists/${id}`, { statuses: statuses ?? null }),
        );
      },
      addField: (listId, field) => {
        set((s) => ({ lists: s.lists.map((l) => (l.id === listId ? { ...l, fields: [...l.fields, field] } : l)) }));
        remote(() => apiPatch(`/api/lists/${listId}`, { fields: get().lists.find((l) => l.id === listId)!.fields }));
      },

      addTask: (listId, patch = {}) => {
        const s = get();
        const sts = statusesForList(s, listId);
        const siblings = s.tasks.filter((t) => t.listId === listId && t.parentId === (patch.parentId ?? null));
        const now = new Date().toISOString();
        const t: Task = {
          id: uid('t-'),
          key: s.nextKey,
          listId,
          parentId: null,
          name: 'Untitled task',
          description: '',
          statusId: sts[0].id,
          assignees: [],
          watchers: [s.meId],
          priority: null,
          startDate: null,
          dueDate: null,
          tags: [],
          fields: {},
          checklist: [],
          comments: [],
          activity: [{ id: uid('a-'), actorId: s.meId, at: now, text: 'created this task' }],
          position: Math.max(0, ...siblings.map((x) => x.position)) + 1024,
          createdAt: now,
          createdBy: s.meId,
          ...patch,
        };
        t.watchers = Array.from(new Set([s.meId, ...t.assignees, ...t.watchers]));
        set({ tasks: [...s.tasks, t], nextKey: s.nextKey + 1 });
        if (SERVER) {
          if (!t.name.trim()) drafts.add(t.id);
          else remoteTask(t.id, () => post<Task>('/api/tasks', createBody(t)));
        }
        return t;
      },
      updateTask: (id, patch, note) => {
        set((s) => {
          const t = s.tasks.find((x) => x.id === id);
          if (!t) return {};
          const notes = note !== undefined ? (note.trim() ? [note] : []) : describeChange(s, t, patch);
          const now = new Date().toISOString();
          const activity = [...t.activity, ...notes.map((text) => ({ id: uid('a-'), actorId: s.meId, at: now, text }))];
          const watchers = patch.assignees ? Array.from(new Set([...t.watchers, ...patch.assignees])) : t.watchers;
          let tasks = s.tasks.map((x) => (x.id === id ? { ...x, ...patch, watchers, activity } : x));
          if ('startDate' in patch || 'dueDate' in patch) {
            // Push the tasks waiting on this one (the server does the same and sends its copies).
            const moved = cascadeShift(tasks, id, { startDate: patch.startDate !== undefined ? patch.startDate : t.startDate, dueDate: patch.dueDate !== undefined ? patch.dueDate : t.dueDate }, (x) => can(levelOf(s, x.listId), 'edit'));
            if (moved.size) {
              tasks = tasks.map((x) => {
                const m = moved.get(x.id);
                return m ? { ...x, startDate: m.startDate, dueDate: m.dueDate, activity: [...x.activity, { id: uid('a-'), actorId: s.meId, at: now, text: `moved it ${m.days} ${m.days === 1 ? 'day' : 'days'} later, because ${m.because} it waits on moved` }] } : x;
              });
              setTimeout(() => get().toast(`Also moved ${moved.size} ${moved.size === 1 ? 'task' : 'tasks'} that ${moved.size === 1 ? 'waits' : 'wait'} on this`), 0);
            }
          }
          return { tasks };
        });
        if (!SERVER) return;
        const t = get().tasks.find((x) => x.id === id);
        if (!t) return;
        if (drafts.has(id)) {
          if (t.name.trim()) {
            drafts.delete(id);
            remoteTask(id, () => post<Task>('/api/tasks', createBody(t)));
          }
          return;
        }
        const body: Record<string, unknown> = {};
        for (const k of SERVER_FIELDS) if (k in patch) body[k] = patch[k];
        if (Object.keys(body).length) remoteTask(id, () => apiPatch<Task>(`/api/tasks/${id}`, body));
      },
      deleteTask: (id) => get().deleteTasks([id]),
      deleteTasks: (ids) => {
        const s = get();
        const removed = s.tasks.filter((t) => ids.includes(t.id) || (t.parentId && ids.includes(t.parentId)));
        const roots = removed.filter((t) => ids.includes(t.id) && !(t.parentId && ids.includes(t.parentId)));
        set({ tasks: s.tasks.filter((t) => !removed.includes(t)), openTaskId: s.openTaskId && ids.includes(s.openTaskId) ? null : s.openTaskId });
        const real = roots.filter((t) => !drafts.has(t.id));
        roots.forEach((t) => drafts.delete(t.id));
        real.forEach((t) => remote(() => del(`/api/tasks/${t.id}`)));
        get().toast(roots.length === 1 ? `Deleted "${roots[0].name}"` : `Deleted ${roots.length} tasks`, () => {
          set((st) => ({ tasks: [...st.tasks, ...removed] }));
          real.forEach((t) => remoteTask(t.id, () => post<Task>(`/api/tasks/${t.id}/restore`)));
        });
      },
      moveTask: (id, listId) => {
        set((s) => {
          const t = s.tasks.find((x) => x.id === id);
          if (!t || t.listId === listId) return {};
          const from = statusesForList(s, t.listId);
          const to = statusesForList(s, listId);
          const listName = s.lists.find((l) => l.id === listId)?.name ?? '';
          const now = new Date().toISOString();
          const ids = new Set([id, ...s.tasks.filter((x) => x.parentId === id).map((x) => x.id)]);
          return {
            tasks: s.tasks.map((x) =>
              ids.has(x.id)
                ? {
                    ...x,
                    listId,
                    statusId: mapStatus(from.find((st) => st.id === x.statusId), to),
                    ...(x.id === id ? { activity: [...x.activity, { id: uid('a-'), actorId: s.meId, at: now, text: `moved this to ${listName}` }] } : {}),
                  }
                : x,
            ),
          };
        });
        if (!drafts.has(id)) remoteTask(id, () => post<Task>(`/api/tasks/${id}/move`, { listId }));
      },
      addComment: (taskId, body, attachmentIds = []) => {
        set((s) => {
          const now = new Date().toISOString();
          const mentioned = s.members.filter((m) => m.status !== 'removed' && body.includes('@' + m.name.split(' ')[0])).map((m) => m.id);
          return {
            tasks: s.tasks.map((t) =>
              t.id === taskId
                ? { ...t, comments: [...t.comments, { id: uid('cm-'), authorId: s.meId, body, createdAt: now }], watchers: Array.from(new Set([...t.watchers, ...mentioned])) }
                : t,
            ),
          };
        });
        remoteTask(taskId, () => post<Task>(`/api/tasks/${taskId}/comments`, { body, attachmentIds }));
      },
      markNotice: (id, read) => {
        set((s) => ({ notices: s.notices.map((n) => (n.id === id ? { ...n, read } : n)) }));
        remote(() => apiPatch(`/api/notices/${id}`, { read }));
      },
      markAllNotices: () => {
        set((s) => ({ notices: s.notices.map((n) => ({ ...n, read: true })) }));
        remote(() => post('/api/notices/read-all'));
      },
      resetDemo: () => {
        if (SERVER) return;
        set({ ...initialData(), ...initialUI() });
        get().toast('Sample workspace restored');
      },

      loadBootstrap: (b) => {
        syncedAt = b.serverTime ?? null;
        olderLoaded.clear();
        set((s) => {
          const visible = new Set(b.lists.map((l) => l.id));
          // Keep drafts, in-flight tasks the server does not know yet, and the task that is open.
          const local = s.tasks.filter(
            (t) => !b.tasks.some((x) => x.id === t.id) && (drafts.has(t.id) || pending.has(t.id) || (t.id === s.openTaskId && visible.has(t.listId))),
          );
          return {
            ...structureOf(b, s),
            tasks: [...b.tasks.map((t) => (pending.has(t.id) ? s.tasks.find((x) => x.id === t.id) ?? t : t)), ...local],
            openTaskId: s.openTaskId && (b.tasks.some((t) => t.id === s.openTaskId) || local.some((t) => t.id === s.openTaskId)) ? s.openTaskId : null,
          };
        });
      },
      applyChanges: (b) => {
        if (b.serverTime) syncedAt = b.serverTime;
        const removed = new Set(b.removedTaskIds ?? []);
        set((s) => {
          const visible = new Set(b.lists.map((l) => l.id));
          const changed = new Map(b.tasks.map((t) => [t.id, t]));
          const tasks: Task[] = [];
          for (const t of s.tasks) {
            if (drafts.has(t.id) || pending.has(t.id)) {
              tasks.push(t);
              changed.delete(t.id);
              continue;
            }
            if (removed.has(t.id) || !visible.has(t.listId)) continue;
            const n = changed.get(t.id);
            changed.delete(t.id);
            tasks.push(n ?? t);
          }
          for (const t of changed.values()) tasks.push(t);
          return { ...structureOf(b, s), tasks, openTaskId: s.openTaskId && tasks.some((t) => t.id === s.openTaskId) ? s.openTaskId : null };
        });
      },
      mergeTasks: (incoming) =>
        set((s) => {
          if (!incoming.length) return {};
          const byId = new Map(incoming.map((t) => [t.id, t]));
          const tasks = s.tasks.map((t) => {
            const n = byId.get(t.id);
            if (!n) return t;
            byId.delete(t.id);
            // Never swap a full task for a light copy, or overwrite edits still on their way.
            return pending.has(t.id) || (n.partial && !t.partial) ? t : n;
          });
          return { tasks: [...tasks, ...byId.values()] };
        }),
      startPreview: async (memberId) => {
        try {
          const realMe = get().previewAs ? null : get().meId;
          const b = await apiGet<Bootstrap>(`/api/access/preview/${memberId}`);
          setReadOnly(true);
          get().loadBootstrap(b);
          set({ previewAs: memberId, previewBy: realMe ?? get().previewBy, route: { kind: 'mytasks' }, openTaskId: null });
        } catch (e) {
          get().toast((e as Error).message);
        }
      },
      stopPreview: async () => {
        setReadOnly(false);
        set({ previewAs: null, previewBy: null, route: { kind: 'people' } });
        await get().resync();
      },
      resync: async () => {
        if (!SERVER) return;
        try {
          const p = get().previewAs;
          if (p || !syncedAt) return get().loadBootstrap(await apiGet<Bootstrap>(p ? `/api/access/preview/${p}` : '/api/bootstrap'));
          // Only what changed since the last load; much smaller than everything.
          const before = new Set(get().lists.map((l) => l.id));
          const b = await apiGet<Bootstrap>(`/api/bootstrap?since=${encodeURIComponent(syncedAt)}`);
          get().applyChanges(b);
          // Lists that just became visible (new, or shared with this person): bring in their tasks.
          const fresh = b.lists.filter((l) => !before.has(l.id)).map((l) => l.id);
          if (fresh.length) get().mergeTasks(await apiGet<Task[]>(`/api/tasks/older?all=1&lists=${fresh.join(',')}`));
        } catch {
          /* offline: keep what we have */
        }
      },
      upsertTask: (t) => {
        if (pending.has(t.id)) return;
        set((s) => (s.tasks.some((x) => x.id === t.id) ? { tasks: s.tasks.map((x) => (x.id === t.id ? t : x)) } : { tasks: [...s.tasks, t] }));
      },
      removeTasksLocal: (ids) => set((s) => ({ tasks: s.tasks.filter((t) => !ids.includes(t.id) && !(t.parentId && ids.includes(t.parentId))), openTaskId: s.openTaskId && ids.includes(s.openTaskId) ? null : s.openTaskId })),
      addNotice: (n) => set((s) => (s.notices.some((x) => x.id === n.id) ? {} : { notices: [n, ...s.notices] })),
      setOnline: (v) => set({ online: v }),
      startTimer: async (taskId) => {
        try {
          const t = await post<Timer>('/api/time/start', { taskId });
          set({ timer: t });
        } catch (e) {
          get().toast((e as Error).message);
        }
      },
      stopTimer: async () => {
        const was = get().timer;
        set({ timer: null });
        try {
          await post('/api/time/stop');
        } catch (e) {
          set({ timer: was });
          get().toast((e as Error).message);
        }
      },
    }),
    {
      name: SERVER ? 'k-os-server-v1' : 'k-os-v1',
      version: 1,
      storage: createJSONStorage(() => safeStorage),
      partialize: (s) => ({
        ...(SERVER
          ? {}
          : { members: s.members, spaces: s.spaces, folders: s.folders, lists: s.lists, tasks: s.tasks, notices: s.notices, nextKey: s.nextKey }),
        views: s.views,
        groupBy: s.groupBy,
        sortBy: s.sortBy,
        showClosed: s.showClosed,
        expanded: s.expanded,
        ...(SERVER ? {} : { favorites: s.favorites }),
      }),
    },
  ),
);

/** Channel and Format fields for the Krona client template's Content Calendar. */
function clientCalendarFields(): FieldDef[] {
  return [
    {
      id: uid('fd-'),
      name: 'Channel',
      type: 'dropdown',
      options: [
        { id: uid('o-'), name: 'Instagram', color: '#7b5cd6' },
        { id: uid('o-'), name: 'TikTok', color: '#16171D' },
        { id: uid('o-'), name: 'LinkedIn', color: '#3b6fd8' },
        { id: uid('o-'), name: 'YouTube', color: '#c93c3d' },
      ],
    },
    {
      id: uid('fd-'),
      name: 'Format',
      type: 'dropdown',
      options: [
        { id: uid('o-'), name: 'Reels', color: '#d8912b' },
        { id: uid('o-'), name: 'Carousel', color: '#1f9aa3' },
        { id: uid('o-'), name: 'Static', color: '#8a8d90' },
        { id: uid('o-'), name: 'Article', color: '#2f9e6b' },
      ],
    },
  ];
}

/** The signed-in person. */
export function useMe() {
  return useStore((s) => s.members.find((m) => m.id === s.meId)) ?? { id: '', name: '', initials: '', color: '#8a8d90', role: 'member' as const };
}

/** Access level for a location. In demo mode everyone has full access. */
export function levelOf(s: Pick<Data, 'levels'>, id: string): Level | null {
  if (!SERVER) return 'full';
  return s.levels[id] ?? null;
}

const RANK: Level[] = ['view', 'comment', 'edit', 'full'];
export const can = (have: Level | null, need: Level) => !!have && RANK.indexOf(have) >= RANK.indexOf(need);

export function isAdmin(s: Pick<Data, 'members' | 'meId'>) {
  if (!SERVER) return true;
  const r = s.members.find((m) => m.id === s.meId)?.role;
  return r === 'owner' || r === 'admin';
}

/**
 * Favourites used to live only in this browser, as bare list ids. The first time the server has none,
 * bring those over (as 'list:<id>') and save them to the account.
 */
function legacyFavorites(local: string[], b: Bootstrap) {
  const moved = local.filter((f) => !f.includes(':') && b.lists.some((l) => l.id === f)).map((id) => `list:${id}`);
  if (moved.length) void apiPatch('/api/me/prefs', { favorites: moved }).catch(() => undefined);
  return moved;
}
