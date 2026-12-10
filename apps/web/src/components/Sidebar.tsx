import { useState, type MouseEvent } from 'react';
import { ChevronRight, ChevronsUpDown, Folder as FolderIcon, Home, Inbox, Layers, Lock, MoreHorizontal, Plus, Search, Star, RotateCcw, Users, Download, LogOut, WifiOff, HardDrive, ListChecks, BarChart3, UserRound } from 'lucide-react';
import { useStore, useMe, isAdmin, levelOf, can } from '../store';
import { SERVER, post } from '../lib/api';
import { useDialog } from './Dialogs';
import { Avatar, MenuItem, Popover, usePopover } from './ui';
import type { List, Route } from '../types';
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

  const favLists = s.favorites.map((id) => s.lists.find((l) => l.id === id)).filter(Boolean) as List[];

  const listRow = (l: List, depth: number) => {
    const r: Route = { kind: 'list', id: l.id };
    return (
      <div key={l.id} className={cx('tree-row', same(s.route, r) && 'is-on')} style={{ paddingLeft: 20 + depth * 16 }}>
        <span className="tree-row__caret" />
        <button className="tree-row__main" onClick={() => go(r)}>
          <span className="tree-row__name">{l.name}</span>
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
          {SERVER && me.role === 'owner' && (
            <button className={cx('nav-item', s.route.kind === 'company' && 'is-on')} onClick={() => go({ kind: 'company' })}>
              <BarChart3 className="ic" /> Company
            </button>
          )}

          {favLists.length > 0 && (
            <>
              <div className="side__label">Favorites</div>
              {favLists.map((l) => {
                const r: Route = { kind: 'list', id: l.id };
                const f = s.folders.find((x) => x.id === l.folderId);
                return (
                  <div key={l.id} className={cx('tree-row', same(s.route, r) && 'is-on')} style={{ paddingLeft: 20 }}>
                    <span className="tree-row__caret"><Star className="ic" style={{ width: 13, color: 'var(--side-muted)' }} /></span>
                    <button className="tree-row__main" onClick={() => go(r)}>
                      <span className="tree-row__name">{f ? `${f.name} · ` : ''}{l.name}</span>
                    </button>
                  </div>
                );
              })}
            </>
          )}

          <div className="side__label">
            Spaces
            {admin && (
              <button onClick={() => open({ type: 'space' })} aria-label="Create a space" title="Create a space">
                <Plus className="ic" />
              </button>
            )}
          </div>
          {[...s.spaces].sort((a, b) => a.position - b.position).map((sp) => {
            const expanded = !!s.expanded[sp.id];
            const r: Route = { kind: 'space', id: sp.id };
            const folders = s.folders.filter((f) => f.spaceId === sp.id).sort((a, b) => a.position - b.position);
            const lists = s.lists.filter((l) => l.spaceId === sp.id && !l.folderId).sort((a, b) => a.position - b.position);
            return (
              <div key={sp.id}>
                <div className={cx('tree-row', same(s.route, r) && 'is-on')} style={{ paddingLeft: 14 }}>
                  <button className={cx('tree-row__caret', expanded && 'open')} onClick={() => s.toggleExpanded(sp.id)} aria-label={expanded ? `Collapse ${sp.name}` : `Expand ${sp.name}`} aria-expanded={expanded}>
                    <ChevronRight className="ic" style={{ width: 14 }} />
                  </button>
                  <button className="tree-row__main" onClick={() => { go(r); s.toggleExpanded(sp.id, true); }}>
                    <span className="sq" style={{ background: sp.color, outline: sp.color === '#16171D' ? '1px solid rgba(255,255,255,.25)' : undefined }}>{sp.name[0]}</span>
                    <span className="tree-row__name">{sp.name}</span>
                    {sp.isPrivate && <Lock className="ic" style={{ width: 12, color: 'var(--side-muted)' }} />}
                  </button>
                  {full(sp.id) && (
                    <span className="tree-row__act">
                      <button onClick={(e) => openMenu(e, 'space', sp.id, 'more')} aria-label={`More actions for ${sp.name}`}><MoreHorizontal className="ic" /></button>
                      <button onClick={(e) => openMenu(e, 'space', sp.id, 'add')} aria-label={`Add to ${sp.name}`}><Plus className="ic" /></button>
                    </span>
                  )}
                </div>
                {expanded && (
                  <>
                    {folders.map((f) => {
                      const fo = !!s.expanded[f.id];
                      const fr: Route = { kind: 'folder', id: f.id };
                      const fl = s.lists.filter((l) => l.folderId === f.id).sort((a, b) => a.position - b.position);
                      return (
                        <div key={f.id}>
                          <div className={cx('tree-row', same(s.route, fr) && 'is-on')} style={{ paddingLeft: 30 }}>
                            <button className={cx('tree-row__caret', fo && 'open')} onClick={() => s.toggleExpanded(f.id)} aria-label={fo ? `Collapse ${f.name}` : `Expand ${f.name}`} aria-expanded={fo}>
                              <ChevronRight className="ic" style={{ width: 14 }} />
                            </button>
                            <button className="tree-row__main" onClick={() => { go(fr); s.toggleExpanded(f.id, true); }}>
                              <FolderIcon className="ic" style={{ width: 15, color: 'var(--side-muted)' }} />
                              <span className="tree-row__name">{f.name}</span>
                              {f.isPrivate && <Lock className="ic" style={{ width: 12, color: 'var(--side-muted)' }} />}
                            </button>
                            {full(f.id) && (
                              <span className="tree-row__act">
                                <button onClick={(e) => openMenu(e, 'folder', f.id, 'more')} aria-label={`More actions for ${f.name}`}><MoreHorizontal className="ic" /></button>
                                <button onClick={(e) => openMenu(e, 'folder', f.id, 'add')} aria-label={`Add a list to ${f.name}`}><Plus className="ic" /></button>
                              </span>
                            )}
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
      {kind === 'list' && (
        <MenuItem onClick={run(() => s.toggleFavorite(id))}>
          <Star className="ic" /> {s.favorites.includes(id) ? 'Remove from favorites' : 'Add to favorites'}
        </MenuItem>
      )}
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
