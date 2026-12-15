import { useState, type MouseEvent } from 'react';
import { Archive, ArrowDown, ArrowUp, ChevronRight, ChevronsUpDown, Folder as FolderIcon, Home, Inbox, Layers, Lock, MoreHorizontal, Plus, Search, Star, RotateCcw, Users, Download, LogOut, WifiOff, HardDrive, ListChecks, BarChart3, UserRound, Briefcase } from 'lucide-react';
import { useStore, useMe, isAdmin, levelOf, can } from '../store';
import { SERVER, post } from '../lib/api';
import { useDialog } from './Dialogs';
import { Avatar, MenuItem, Popover, usePopover } from './ui';
import type { List, Route, Space } from '../types';
import { cx } from '../lib/util';
import { TimerPill } from './TimeTracker';
import { SyncPill } from './SyncPill';
import { isClosedish } from '../lib/view';

function useOpenCount() {
  const s = useStore();
  return (listIds: string[]) => s.tasks.filter((t) => !t.parentId && listIds.includes(t.listId) && !isClosedish(s, t)).length;
}

function same(a: Route, b: Route) {
  return a.kind === b.kind && ('id' in a ? a.id : '') === ('id' in b ? b.id : '');
}

export function Sidebar() {
  const s = useStore();
  const open = useDialog((d) => d.open);
  const count = useOpenCount();
  const unread = s.notices.filter((n) => !n.read).length;
  const me = useMe();
  const admin = isAdmin(s);
  const full = (id: string) => can(levelOf(s, id), 'full');
  const settings = usePopover();
  const [menu, setMenu] = useState<{ rect: DOMRect; kind: 'space' | 'folder' | 'list'; id: string; mode: 'add' | 'more' } | null>(null);

  const go = (r: Route) => s.navigate(r);
  const openMenu = (e: MouseEvent, kind: 'space' | 'folder' | 'list', id: string, mode: 'add' | 'more') => {
    e.stopPropagation();
    setMenu({ rect: (e.currentTarget as HTMLElement).getBoundingClientRect(), kind, id, mode });
  };

  // Favourites: spaces, folders and lists, in the order they were starred.
  const favs = s.favorites
    .map((key) => {
      const [kind, id] = key.split(':') as ['space' | 'folder' | 'list', string];
      if (kind === 'space') {
        const sp = s.spaces.find((x) => x.id === id);
        return sp && { key, kind, id, name: sp.name, sub: '', color: sp.color };
      }
      if (kind === 'folder') {
        const f = s.folders.find((x) => x.id === id);
        return f && { key, kind, id, name: f.name, sub: s.spaces.find((x) => x.id === f.spaceId)?.name ?? '', color: '' };
      }
      const l = s.lists.find((x) => x.id === id);
      return l && { key, kind, id, name: l.name, sub: (s.folders.find((x) => x.id === l.folderId) ?? s.spaces.find((x) => x.id === l.spaceId))?.name ?? '', color: '' };
    })
    .filter(Boolean) as { key: string; kind: 'space' | 'folder' | 'list'; id: string; name: string; sub: string; color: string }[];

  // Spaces in my own order (spaces I have not placed yet follow, in the workspace order).
  // Archived spaces, folders and lists (from ClickUp) stay hidden unless asked for.
  const [showArchived, setShowArchived] = useState(() => {
    try {
      return localStorage.getItem('kos-show-archived') === '1';
    } catch {
      return false;
    }
  });
  const toggleArchived = () =>
    setShowArchived((v) => {
      try {
        localStorage.setItem('kos-show-archived', v ? '0' : '1');
      } catch {
        /* storage unavailable */
      }
      return !v;
    });
  const hasArchived = s.spaces.some((x) => x.archived) || s.folders.some((x) => x.archived) || s.lists.some((x) => x.archived);
  const ordered: Space[] = [...s.spaces].filter((x) => showArchived || !x.archived).sort((a, b) => {
    const ia = s.spaceOrder.indexOf(a.id);
    const ib = s.spaceOrder.indexOf(b.id);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.position - b.position;
  });
  const [drag, setDrag] = useState<{ id: string; over: string | null; after: boolean } | null>(null);
  const moveSpace = (id: string, target: string, after: boolean) => {
    const ids = ordered.map((x) => x.id).filter((x) => x !== id);
    const at = ids.indexOf(target);
    if (at < 0) return;
    ids.splice(after ? at + 1 : at, 0, id);
    s.setSpaceOrder(ids);
  };

  const listRow = (l: List, depth: number) => {
    const r: Route = { kind: 'list', id: l.id };
    return (
      <div key={l.id} className={cx('tree-row', same(s.route, r) && 'is-on')} style={{ paddingLeft: 20 + depth * 16 }}>
        <span className="tree-row__caret" />
        <button className="tree-row__main" onClick={() => go(r)}>
          <span className="tree-row__name">{l.name}{l.archived && <span className="arch-tag">archived</span>}</span>
          {l.isPrivate && <Lock className="ic" style={{ width: 12, color: 'var(--side-muted)' }} />}
          <span className="tree-row__n">{count([l.id]) || ''}</span>
        </button>
        <span className="tree-row__act">
          <button onClick={(e) => openMenu(e, 'list', l.id, 'more')} aria-label={`More actions for ${l.name}`}>
            <MoreHorizontal className="ic" />
          </button>
        </span>
      </div>
    );
  };

  return (
    <>
      {s.sidebarOpen && <div className="scrim" onClick={() => s.setSidebarOpen(false)} />}
      <aside className={cx('side', s.sidebarOpen && 'open')} aria-label="Workspace navigation">
        <div className="side__top">
          <span className="logo">Krona.</span>
          <span className="logo__os">OS</span>
        </div>
        <button className="side__search" onClick={() => s.setSearchOpen(true)}>
          <Search className="ic" /> Search
          <kbd>{navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'} K</kbd>
        </button>
        <nav className="side__scroll">
          <button className={cx('nav-item', s.route.kind === 'home' && 'is-on')} onClick={() => go({ kind: 'home' })}>
            <Home className="ic" /> Home
          </button>
          <button className={cx('nav-item', s.route.kind === 'mytasks' && 'is-on')} onClick={() => go({ kind: 'mytasks' })}>
            <ListChecks className="ic" /> My tasks
          </button>
          <button className={cx('nav-item', s.route.kind === 'inbox' && 'is-on')} onClick={() => go({ kind: 'inbox' })}>
            <Inbox className="ic" /> Inbox
            {unread > 0 && <span className="count">{unread}</span>}
          </button>
          <button className={cx('nav-item', s.route.kind === 'everything' && 'is-on')} onClick={() => go({ kind: 'everything' })}>
            <Layers className="ic" /> Everything
          </button>
          {SERVER && me.role !== 'guest' && !s.previewAs && (
            <button className={cx('nav-item', (s.route.kind === 'projects' || s.route.kind === 'project') && 'is-on')} onClick={() => go({ kind: 'projects' })}>
              <Briefcase className="ic" /> Client projects
            </button>
          )}
          {SERVER && me.role === 'owner' && (
            <button className={cx('nav-item', s.route.kind === 'company' && 'is-on')} onClick={() => go({ kind: 'company' })}>
              <BarChart3 className="ic" /> Company
            </button>
          )}

          {favs.length > 0 && (
            <>
              <div className="side__label">Favorites</div>
              {favs.map((f) => {
                const r: Route = { kind: f.kind, id: f.id } as Route;
                return (
                  <div key={f.key} className={cx('tree-row', same(s.route, r) && 'is-on')} style={{ paddingLeft: 14 }}>
                    <span className="tree-row__caret" />
                    <button className="tree-row__main" onClick={() => go(r)} title={f.sub ? `${f.name} · ${f.sub}` : f.name}>
                      {f.kind === 'space' ? (
                        <span className="sq" style={{ background: f.color }}>{f.name[0]}</span>
                      ) : f.kind === 'folder' ? (
                        <FolderIcon className="ic" style={{ width: 15, color: 'var(--side-muted)' }} />
                      ) : (
                        <ListChecks className="ic" style={{ width: 15, color: 'var(--side-muted)' }} />
                      )}
                      <span className="tree-row__name">{f.name}{f.sub && <span className="fav-sub"> · {f.sub}</span>}</span>
                    </button>
                    <span className="tree-row__act">
                      <button onClick={() => s.toggleFavorite(f.key)} aria-label={`Remove ${f.name} from favorites`} title="Remove from favorites"><Star className="ic" style={{ fill: 'currentColor' }} /></button>
                    </span>
                  </div>
                );
              })}
            </>
          )}

          <div className="side__label">
            Spaces
            {hasArchived && (
              <button className={showArchived ? 'is-on' : ''} onClick={toggleArchived} aria-pressed={showArchived} aria-label={showArchived ? 'Hide archived' : 'Show archived'} title={showArchived ? 'Hide archived' : 'Show archived'}>
                <Archive className="ic" />
              </button>
            )}
            {admin && (
              <button onClick={() => open({ type: 'space' })} aria-label="Create a space" title="Create a space">
                <Plus className="ic" />
              </button>
            )}
          </div>
          {ordered.map((sp) => {
            const expanded = !!s.expanded[sp.id];
            const r: Route = { kind: 'space', id: sp.id };
            const folders = s.folders.filter((f) => f.spaceId === sp.id && (showArchived || !f.archived)).sort((a, b) => a.position - b.position);
            const lists = s.lists.filter((l) => l.spaceId === sp.id && !l.folderId && (showArchived || !l.archived)).sort((a, b) => a.position - b.position);
            return (
              <div
                key={sp.id}
                className={cx('space-drop', drag?.over === sp.id && drag.id !== sp.id && (drag.after ? 'drop-after' : 'drop-before'), drag?.id === sp.id && 'is-dragging')}
                onDragOver={(e) => {
                  if (!drag) return;
                  e.preventDefault();
                  const box = e.currentTarget.getBoundingClientRect();
                  const after = e.clientY > box.top + Math.min(box.height, 36) / 2;
                  if (drag.over !== sp.id || drag.after !== after) setDrag({ ...drag, over: sp.id, after });
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (drag && drag.id !== sp.id) moveSpace(drag.id, sp.id, drag.after);
                  setDrag(null);
                }}
              >
                <div
                  className={cx('tree-row', same(s.route, r) && 'is-on')}
                  style={{ paddingLeft: 14 }}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', sp.name);
                    setDrag({ id: sp.id, over: null, after: false });
                  }}
                  onDragEnd={() => setDrag(null)}
                  title="Drag to reorder"
                >
                  <button className={cx('tree-row__caret', expanded && 'open')} onClick={() => s.toggleExpanded(sp.id)} aria-label={expanded ? `Collapse ${sp.name}` : `Expand ${sp.name}`} aria-expanded={expanded}>
                    <ChevronRight className="ic" style={{ width: 14 }} />
                  </button>
                  <button className="tree-row__main" onClick={() => { go(r); s.toggleExpanded(sp.id, true); }}>
                    <span className="sq" style={{ background: sp.color, outline: sp.color === '#16171D' ? '1px solid rgba(255,255,255,.25)' : undefined }}>{sp.name[0]}</span>
                    <span className="tree-row__name">{sp.name}{sp.archived && <span className="arch-tag">archived</span>}</span>
                    {sp.isPrivate && <Lock className="ic" style={{ width: 12, color: 'var(--side-muted)' }} />}
                  </button>
                  <span className="tree-row__act">
                    <button onClick={(e) => openMenu(e, 'space', sp.id, 'more')} aria-label={`More actions for ${sp.name}`}><MoreHorizontal className="ic" /></button>
                    {full(sp.id) && <button onClick={(e) => openMenu(e, 'space', sp.id, 'add')} aria-label={`Add to ${sp.name}`}><Plus className="ic" /></button>}
                  </span>
                </div>
                {expanded && (
                  <>
                    {folders.map((f) => {
                      const fo = !!s.expanded[f.id];
                      const fr: Route = { kind: 'folder', id: f.id };
                      const fl = s.lists.filter((l) => l.folderId === f.id && (showArchived || !l.archived)).sort((a, b) => a.position - b.position);
                      return (
                        <div key={f.id}>
                          <div className={cx('tree-row', same(s.route, fr) && 'is-on')} style={{ paddingLeft: 30 }}>
                            <button className={cx('tree-row__caret', fo && 'open')} onClick={() => s.toggleExpanded(f.id)} aria-label={fo ? `Collapse ${f.name}` : `Expand ${f.name}`} aria-expanded={fo}>
                              <ChevronRight className="ic" style={{ width: 14 }} />
                            </button>
                            <button className="tree-row__main" onClick={() => { go(fr); s.toggleExpanded(f.id, true); }}>
                              <FolderIcon className="ic" style={{ width: 15, color: 'var(--side-muted)' }} />
                              <span className="tree-row__name">{f.name}{f.archived && <span className="arch-tag">archived</span>}</span>
                              {f.isPrivate && <Lock className="ic" style={{ width: 12, color: 'var(--side-muted)' }} />}
                            </button>
                            <span className="tree-row__act">
                              <button onClick={(e) => openMenu(e, 'folder', f.id, 'more')} aria-label={`More actions for ${f.name}`}><MoreHorizontal className="ic" /></button>
                              {full(f.id) && <button onClick={(e) => openMenu(e, 'folder', f.id, 'add')} aria-label={`Add a list to ${f.name}`}><Plus className="ic" /></button>}
                            </span>
                          </div>
                          {fo && fl.map((l) => listRow(l, 2))}
                        </div>
                      );
                    })}
                    {lists.map((l) => listRow(l, 1))}
                    {!folders.length && !lists.length && full(sp.id) && (
                      <button className="tree-row" style={{ paddingLeft: 52, color: 'var(--side-muted)', width: '100%' }} onClick={() => open({ type: 'list', spaceId: sp.id, folderId: null })}>
                        <Plus className="ic" style={{ width: 14, marginRight: 6 }} /> Add a list
                      </button>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </nav>
        {SERVER && admin && !s.previewAs && <SyncPill />}
        {SERVER && <TimerPill />}
        <button className={cx('side__foot', settings.open && 'is-open')} onClick={(e) => settings.toggle(e.currentTarget)} aria-label="Profile and settings" aria-haspopup="menu" aria-expanded={settings.open}>
          <Avatar m={me} size="lg" />
          <span className="who">
            <b>{me?.name}</b>
            <span>{SERVER ? `${me.role[0]?.toUpperCase()}${me.role.slice(1)} · ${s.workspaceName}` : 'Owner · sample data'}</span>
          </span>
          {!s.online && <span title="Reconnecting to the server" style={{ color: 'var(--coral)', display: 'grid' }}><WifiOff className="ic" /></span>}
          <ChevronsUpDown className="ic side__foot-ic" />
        </button>
      </aside>

      {settings.open && settings.rect && (
        <Popover rect={settings.rect} onClose={settings.close} width={272}>
          {SERVER ? (
            <>
              <div className="pmenu__me">
                <b>{me.name}</b>
                <span>{me.email}</span>
              </div>
              <div className="sep" />
              <MenuItem onClick={() => { go({ kind: 'settings' }); settings.close(); }}>
                <UserRound className="ic" /> Profile and settings
              </MenuItem>
              <MenuItem onClick={() => { go({ kind: 'people' }); settings.close(); }}>
                <Users className="ic" /> {admin ? 'People and teams' : 'Team directory'}
              </MenuItem>
              {admin && (
                <>
                  <div className="pop__title">Workspace setup</div>
                  <MenuItem onClick={() => { go({ kind: 'drive' }); settings.close(); }}>
                    <HardDrive className="ic" /> Google Drive
                  </MenuItem>
                  <MenuItem onClick={() => { go({ kind: 'import' }); settings.close(); }}>
                    <Download className="ic" /> ClickUp import and sync
                  </MenuItem>
                </>
              )}
              <div className="sep" />
              <MenuItem onClick={() => { post('/api/auth/logout').finally(() => location.assign('/')); }}>
                <LogOut className="ic" /> Sign out
              </MenuItem>
            </>
          ) : (
            <>
              <div className="pop__title">This workspace is sample data, saved only in this browser.</div>
              <MenuItem onClick={() => { s.resetDemo(); settings.close(); }}>
                <RotateCcw className="ic" /> Restore sample workspace
              </MenuItem>
            </>
          )}
        </Popover>
      )}

      {menu && (
        <Popover rect={menu.rect} onClose={() => setMenu(null)} width={220}>
          <SideMenu {...menu} done={() => setMenu(null)} />
        </Popover>
      )}
    </>
  );
}

function SideMenu({ kind, id, mode, done }: { kind: 'space' | 'folder' | 'list'; id: string; mode: 'add' | 'more'; done: () => void }) {
  const s = useStore();
  const open = useDialog((d) => d.open);
  const run = (fn: () => void) => () => { fn(); done(); };
  const order = [...s.spaces]
    .sort((a, b) => {
      const ia = s.spaceOrder.indexOf(a.id);
      const ib = s.spaceOrder.indexOf(b.id);
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1;
      if (ib >= 0) return 1;
      return a.position - b.position;
    })
    .map((x) => x.id);
  const moveBy = (d: number) => {
    const i = order.indexOf(id);
    const j = i + d;
    if (i < 0 || j < 0 || j >= order.length) return;
    const next = [...order];
    [next[i], next[j]] = [next[j], next[i]];
    s.setSpaceOrder(next);
  };
  const name = kind === 'space' ? s.spaces.find((x) => x.id === id)?.name : kind === 'folder' ? s.folders.find((x) => x.id === id)?.name : s.lists.find((x) => x.id === id)?.name;

  if (mode === 'add') {
    if (kind === 'space')
      return (
        <>
          <MenuItem onClick={run(() => open({ type: 'folder', spaceId: id }))}><FolderIcon className="ic" /> New folder</MenuItem>
          <MenuItem onClick={run(() => open({ type: 'list', spaceId: id, folderId: null }))}><Plus className="ic" /> New list</MenuItem>
        </>
      );
    const f = s.folders.find((x) => x.id === id)!;
    return <MenuItem onClick={run(() => open({ type: 'list', spaceId: f.spaceId, folderId: id }))}><Plus className="ic" /> New list</MenuItem>;
  }

  return (
    <>
      <MenuItem onClick={run(() => s.toggleFavorite(`${kind}:${id}`))}>
        <Star className="ic" /> {s.favorites.includes(`${kind}:${id}`) ? 'Remove from favorites' : 'Add to favorites'}
      </MenuItem>
      {kind === 'space' && order.length > 1 && (
        <>
          <MenuItem onClick={run(() => moveBy(-1))}><ArrowUp className="ic" /> Move up</MenuItem>
          <MenuItem onClick={run(() => moveBy(1))}><ArrowDown className="ic" /> Move down</MenuItem>
        </>
      )}
      {can(levelOf(s, id), 'full') && <div className="sep" />}
      {can(levelOf(s, id), 'full') && (
        <>
          <MenuItem onClick={run(() => open({ type: 'rename', kind, id, name: name ?? '' }))}>Rename</MenuItem>
          {SERVER && <MenuItem onClick={run(() => open({ type: 'share', kind, id }))}>Share and access</MenuItem>}
          {kind !== 'folder' && <MenuItem onClick={run(() => open({ type: 'statuses', kind, id }))}>Edit statuses</MenuItem>}
          {kind === 'list' && <MenuItem onClick={run(() => open({ type: 'field', listId: id }))}>Add custom field</MenuItem>}
          {(kind !== 'space' || isAdmin(s)) && (
            <>
              <div className="sep" />
              <MenuItem danger onClick={run(() => open({ type: 'delete', kind, id, name: name ?? '' }))}>Delete {kind}</MenuItem>
            </>
          )}
        </>
      )}
    </>
  );
}
