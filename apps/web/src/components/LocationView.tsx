import { useMemo } from 'react';
import { ArrowUpDown, CalendarDays, Columns3, Filter, Layers3, List as ListIcon, Menu, MoreHorizontal, Plus, Search, Star, Eye, GanttChart } from 'lucide-react';
import { useStore, statusesForList, levelOf, can } from '../store';
import { SERVER } from '../lib/api';
import { useDialog } from './Dialogs';
import { MenuItem, PageTitle, Popover, usePopover, Avatar } from './ui';
import type { GroupBy, Route, ViewKind, Task } from '../types';
import { GROUP_LABEL, GROUP_ORDER, PRIORITIES, listIdsInScope, matchesFilters, scopeKey, type SortBy } from '../lib/view';
import { ListView } from './views/ListView';
import { BoardView } from './views/BoardView';
import { CalendarView } from './views/CalendarView';
import { GanttView } from './views/GanttView';
import { cx } from '../lib/util';

export function useScope(route: Route) {
  const s = useStore();
  const key = scopeKey(route);
  const listIds = useMemo(() => listIdsInScope(s, route), [s.lists, route]); // eslint-disable-line react-hooks/exhaustive-deps
  const view: ViewKind = s.views[key] ?? 'list';
  const groupBy: GroupBy = s.groupBy[key] ?? 'status';
  const sortBy: SortBy = s.sortBy[key] ?? 'manual';
  const tasks = useMemo(
    () => s.tasks.filter((t) => !t.parentId && listIds.includes(t.listId) && matchesFilters(s, t, s.filters, s.showClosed)),
    [s.tasks, listIds, s.filters, s.showClosed], // eslint-disable-line react-hooks/exhaustive-deps
  );
  return { key, listIds, view, groupBy, sortBy, tasks, multi: route.kind !== 'list' };
}

export function Crumbs({ route }: { route: Route }) {
  const s = useStore();
  const parts: { label: string; to: Route }[] = [];
  if (route.kind === 'list') {
    const l = s.lists.find((x) => x.id === route.id);
    const sp = s.spaces.find((x) => x.id === l?.spaceId);
    const f = s.folders.find((x) => x.id === l?.folderId);
    if (sp) parts.push({ label: sp.name, to: { kind: 'space', id: sp.id } });
    if (f) parts.push({ label: f.name, to: { kind: 'folder', id: f.id } });
  } else if (route.kind === 'folder') {
    const f = s.folders.find((x) => x.id === route.id);
    const sp = s.spaces.find((x) => x.id === f?.spaceId);
    if (sp) parts.push({ label: sp.name, to: { kind: 'space', id: sp.id } });
  } else if (route.kind === 'space') parts.push({ label: 'Spaces', to: { kind: 'everything' } });
  else if (route.kind === 'project') parts.push({ label: 'Client projects', to: { kind: 'projects' } });
  else if (['settings', 'people', 'drive', 'import'].includes(route.kind)) parts.push({ label: 'Settings', to: { kind: 'settings' } });
  else parts.push({ label: 'Workspace', to: { kind: 'home' } });
  return (
    <div className="crumbs">
      {parts.map((p, i) => (
        <span key={i} style={{ display: 'contents' }}>
          {i > 0 && <span aria-hidden>/</span>}
          <button onClick={() => s.navigate(p.to)}>{p.label}</button>
        </span>
      ))}
    </div>
  );
}

export function TopShell({ route, title, actions, children }: { route: Route; title: string; actions?: React.ReactNode; children?: React.ReactNode }) {
  const setSidebarOpen = useStore((s) => s.setSidebarOpen);
  return (
    <header className="top">
      <div className="top__row">
        <button className="menu-btn" onClick={() => setSidebarOpen(true)} aria-label="Open navigation">
          <Menu className="ic" />
        </button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Crumbs route={route} />
          <PageTitle>{title}</PageTitle>
        </div>
        {actions && <div className="top__acts">{actions}</div>}
      </div>
      {children ?? <div style={{ height: 16 }} />}
    </header>
  );
}

export function LocationView({ route }: { route: Route }) {
  const s = useStore();
  const isAdmin = ['owner', 'admin'].includes(s.members.find((m) => m.id === s.meId)?.role ?? '') && !s.previewAs;
  const open = useDialog((d) => d.open);
  const sc = useScope(route);
  const more = usePopover();
  const filter = usePopover();
  const group = usePopover();
  const sort = usePopover();
  const addPick = usePopover();

  const title =
    route.kind === 'people' ? 'People' : route.kind === 'import' ? 'Import' : route.kind === 'list' ? s.lists.find((l) => l.id === route.id)?.name
    : route.kind === 'folder' ? s.folders.find((l) => l.id === route.id)?.name
    : route.kind === 'space' ? s.spaces.find((l) => l.id === route.id)?.name
    : 'Everything';

  const f = s.filters;
  const nFilters = f.assignees.length + f.priorities.length + f.statusGroups.length;

  const editable = sc.listIds.filter((id) => can(levelOf(s, id), 'edit'));
  const full = 'id' in route && can(levelOf(s, route.id), 'full');
  const createIn = (listId: string) => {
    const t = s.addTask(listId, { name: '' } as Partial<Task>);
    s.openTask(t.id);
  };

  const toggle = <T,>(arr: T[], v: T) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  const kind = route.kind === 'space' || route.kind === 'list' ? route.kind : null;

  const tabs: { id: ViewKind; label: string; icon: JSX.Element }[] = [
    { id: 'list', label: 'List', icon: <ListIcon className="ic" /> },
    { id: 'board', label: 'Board', icon: <Columns3 className="ic" /> },
    { id: 'calendar', label: 'Calendar', icon: <CalendarDays className="ic" /> },
    { id: 'gantt', label: 'Gantt', icon: <GanttChart className="ic" /> },
  ];

  return (
    <>
      <TopShell
        route={route}
        title={title ?? 'Not found'}
        actions={
          <>
            {(route.kind === 'list' || route.kind === 'folder' || route.kind === 'space') && (() => {
              const key = `${route.kind}:${route.id}`;
              const on = s.favorites.includes(key);
              return (
                <button className={cx('icon-btn', on && 'is-on')} onClick={() => s.toggleFavorite(key)} aria-label={on ? 'Remove from favorites' : 'Add to favorites'} aria-pressed={on} title={on ? 'Remove from favorites' : 'Add to favorites'}>
                  <Star className="ic" style={on ? { fill: 'currentColor' } : undefined} />
                </button>
              );
            })()}
            {kind && full && (
              <button className="icon-btn" onClick={(e) => more.toggle(e.currentTarget)} aria-label="More actions">
                <MoreHorizontal className="ic" />
              </button>
            )}
          </>
        }
      >
        <div className="top__bar">
          <div className="tabs" role="tablist">
            {tabs.map((t) => (
              <button key={t.id} role="tab" aria-selected={sc.view === t.id} className={cx('tab', sc.view === t.id && 'is-on')} onClick={() => s.setView(sc.key, t.id)}>
                {t.icon}
                {t.label}
              </button>
            ))}
          </div>
          <div className="tools">
            <label className="search-in">
              <Search className="ic" />
              <input value={f.text} onChange={(e) => s.setFilters({ text: e.target.value })} placeholder="Find tasks" aria-label="Find tasks in this view" />
            </label>
            <button className={cx('tool', nFilters > 0 && 'is-on')} onClick={(e) => filter.toggle(e.currentTarget)}>
              <Filter className="ic" /> <span className="lbl">Filter</span>
              {nFilters > 0 && <span className="badge">{nFilters}</span>}
            </button>
            {sc.view !== 'calendar' && (
              <button className="tool" onClick={(e) => group.toggle(e.currentTarget)}>
                <Layers3 className="ic" /> <span className="lbl">Group: {sc.groupBy === 'none' ? 'None' : sc.groupBy[0].toUpperCase() + sc.groupBy.slice(1)}</span>
              </button>
            )}
            {sc.view === 'list' && (
              <button className="tool" onClick={(e) => sort.toggle(e.currentTarget)}>
                <ArrowUpDown className="ic" /> <span className="lbl">Sort</span>
              </button>
            )}
            <button className={cx('tool', s.showClosed && 'is-on')} onClick={() => s.setShowClosed(!s.showClosed)} aria-pressed={s.showClosed}>
              <Eye className="ic" /> <span className="lbl">{s.showClosed ? 'Hide closed' : 'Show closed'}</span>
            </button>
            <button
              className="btn btn--primary"
              onClick={(e) => {
                if (editable.length === 1) createIn(editable[0]);
                else if (editable.length) addPick.toggle(e.currentTarget);
              }}
              disabled={!editable.length}
              title={editable.length ? undefined : 'You can view this, but not add tasks'}
            >
              <Plus className="ic" /> Task
            </button>
          </div>
        </div>
      </TopShell>

      <div className="content" key={sc.key + sc.view}>
        {!sc.listIds.length ? (
          <div className="empty">
            <h3>Nothing here yet</h3>
            <p>Lists hold tasks. Create the first list to start planning work here.</p>
            {route.kind === 'space' && <button className="btn btn--primary" onClick={() => open({ type: 'list', spaceId: route.id, folderId: null })}><Plus className="ic" /> Create a list</button>}
            {route.kind === 'folder' && <button className="btn btn--primary" onClick={() => { const fo = s.folders.find((x) => x.id === route.id)!; open({ type: 'list', spaceId: fo.spaceId, folderId: fo.id }); }}><Plus className="ic" /> Create a list</button>}
          </div>
        ) : sc.view === 'list' ? (
          <ListView route={route} scope={sc} />
        ) : sc.view === 'board' ? (
          <BoardView scope={sc} />
        ) : sc.view === 'gantt' ? (
          <GanttView scope={sc} />
        ) : (
          <CalendarView scope={sc} />
        )}
      </div>

      {more.open && more.rect && kind && (
        <Popover rect={more.rect} onClose={more.close} align="end" width={220}>
          <MenuItem onClick={() => { open({ type: 'rename', kind, id: (route as { id: string }).id, name: title ?? '' }); more.close(); }}>Rename</MenuItem>
          {SERVER && <MenuItem onClick={() => { open({ type: 'share', kind, id: (route as { id: string }).id }); more.close(); }}>Share and access</MenuItem>}
          <MenuItem onClick={() => { open({ type: 'statuses', kind, id: (route as { id: string }).id }); more.close(); }}>Edit statuses</MenuItem>
          {route.kind === 'list' && <MenuItem onClick={() => { open({ type: 'field', listId: route.id }); more.close(); }}>Add custom field</MenuItem>}
          {SERVER && isAdmin && <MenuItem onClick={() => { open({ type: 'cleanup', kind, id: (route as { id: string }).id, name: title ?? '' }); more.close(); }}>Close old open tasks…</MenuItem>}
          <div className="sep" />
          <MenuItem danger onClick={() => { open({ type: 'delete', kind, id: (route as { id: string }).id, name: title ?? '' }); more.close(); }}>Delete {kind}</MenuItem>
        </Popover>
      )}

      {filter.open && filter.rect && (
        <Popover rect={filter.rect} onClose={filter.close} width={280}>
          <div className="pop__title">Assignee</div>
          {s.members.filter((m) => m.status !== 'removed' || f.assignees.includes(m.id)).map((m) => (
            <MenuItem key={m.id} onClick={() => s.setFilters({ assignees: toggle(f.assignees, m.id) })} checked={f.assignees.includes(m.id)}>
              <Avatar m={m} size="sm" /> {m.name}
            </MenuItem>
          ))}
          <MenuItem onClick={() => s.setFilters({ assignees: toggle(f.assignees, '__none') })} checked={f.assignees.includes('__none')}>
            <span className="av-add" style={{ width: 20, height: 20 }} /> Unassigned
          </MenuItem>
          <div className="sep" />
          <div className="pop__title">Priority</div>
          {PRIORITIES.map((p) => (
            <MenuItem key={p.id} onClick={() => s.setFilters({ priorities: toggle(f.priorities, p.id) })} checked={f.priorities.includes(p.id)}>
              <span className="sdot" style={{ background: p.color }} /> {p.name}
            </MenuItem>
          ))}
          <div className="sep" />
          <div className="pop__title">Status group</div>
          {GROUP_ORDER.map((g) => (
            <MenuItem key={g} onClick={() => s.setFilters({ statusGroups: toggle(f.statusGroups, g) })} checked={f.statusGroups.includes(g)}>
              {GROUP_LABEL[g]}
            </MenuItem>
          ))}
          {nFilters > 0 && (
            <>
              <div className="sep" />
              <MenuItem onClick={() => s.clearFilters()}>Clear all filters</MenuItem>
            </>
          )}
        </Popover>
      )}

      {group.open && group.rect && (
        <Popover rect={group.rect} onClose={group.close} width={200}>
          <div className="pop__title">Group by</div>
          {(['status', 'assignee', 'priority', 'none'] as GroupBy[]).map((g) => (
            <MenuItem key={g} onClick={() => { s.setGroupBy(sc.key, g); group.close(); }} checked={sc.groupBy === g}>
              {g === 'none' ? 'None' : g[0].toUpperCase() + g.slice(1)}
            </MenuItem>
          ))}
        </Popover>
      )}

      {sort.open && sort.rect && (
        <Popover rect={sort.rect} onClose={sort.close} width={200}>
          <div className="pop__title">Sort tasks by</div>
          {([['manual', 'Manual order'], ['due', 'Due date'], ['priority', 'Priority'], ['name', 'Name']] as [SortBy, string][]).map(([v, l]) => (
            <MenuItem key={v} onClick={() => { s.setSortBy(sc.key, v); sort.close(); }} checked={sc.sortBy === v}>
              {l}
            </MenuItem>
          ))}
        </Popover>
      )}

      {addPick.open && addPick.rect && (
        <Popover rect={addPick.rect} onClose={addPick.close} align="end" width={280}>
          <div className="pop__title">Create the task in</div>
          {editable.map((id) => {
            const l = s.lists.find((x) => x.id === id)!;
            const fo = s.folders.find((x) => x.id === l.folderId);
            const st = statusesForList(s, id)[0];
            return (
              <MenuItem key={id} onClick={() => { addPick.close(); createIn(id); }}>
                <span className="sdot" style={{ background: st.color }} />
                {fo ? `${fo.name} / ` : ''}
                {l.name}
              </MenuItem>
            );
          })}
        </Popover>
      )}
    </>
  );
}
