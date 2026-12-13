import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Folder, Hash, Search, Layers } from 'lucide-react';
import { useStore } from '../store';
import type { Route, Task } from '../types';
import { get as apiGet, SERVER } from '../lib/api';
import { isClosedish, statusOf } from '../lib/view';
import { cx } from '../lib/util';

type Item = { id: string; kind: 'task' | 'place'; label: string; path: string; color?: string; icon?: JSX.Element; run: () => void };

export function SearchPalette() {
  const s = useStore();
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const close = () => s.setSearchOpen(false);
  // Older finished tasks are not loaded up front, so the server searches everything you can open.
  const [found, setFound] = useState<Task[]>([]);
  useEffect(() => {
    const query = q.trim();
    if (!SERVER || query.length < 2) return setFound([]);
    let live = true;
    const h = setTimeout(() => {
      apiGet<Task[]>(`/api/tasks/search?q=${encodeURIComponent(query)}`)
        .then((r) => live && setFound(r))
        .catch(() => undefined);
    }, 250);
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [q]);

  const items = useMemo(() => {
    const query = q.trim().toLowerCase();
    const pathOfList = (listId: string) => {
      const l = s.lists.find((x) => x.id === listId);
      const f = s.folders.find((x) => x.id === l?.folderId);
      return `${f ? f.name + ' / ' : ''}${l?.name ?? ''}`;
    };
    const go = (r: Route) => () => { s.navigate(r); close(); };

    const places: Item[] = [
      ...s.spaces.map((x) => ({ id: x.id, kind: 'place' as const, label: x.name, path: 'Space', icon: <span className="sq" style={{ background: x.color, width: 18, height: 18, fontSize: 10 }}>{x.name[0]}</span>, run: go({ kind: 'space', id: x.id }) })),
      ...s.folders.map((x) => ({ id: x.id, kind: 'place' as const, label: x.name, path: s.spaces.find((p) => p.id === x.spaceId)?.name ?? '', icon: <Folder className="ic" />, run: go({ kind: 'folder', id: x.id }) })),
      ...s.lists.map((x) => {
        const f = s.folders.find((p) => p.id === x.folderId);
        return { id: x.id, kind: 'place' as const, label: x.name, path: f ? f.name : s.spaces.find((p) => p.id === x.spaceId)?.name ?? '', icon: <Hash className="ic" />, run: go({ kind: 'list', id: x.id }) };
      }),
    ];

    const taskItem = (t: (typeof s.tasks)[number]): Item => ({
      id: t.id,
      kind: 'task',
      label: t.name || 'Untitled task',
      path: `KR-${t.key} · ${pathOfList(t.listId)}`,
      color: statusOf(s, t).color,
      run: () => {
        if (!s.tasks.some((x) => x.id === t.id)) s.mergeTasks([t]);
        s.openTask(t.id);
        close();
      },
    });

    if (!query) {
      const mine = s.tasks.filter((t) => t.assignees.includes(s.meId) && !isClosedish(s, t)).sort((a, b) => (a.dueDate ?? '9').localeCompare(b.dueDate ?? '9')).slice(0, 5);
      const favs = s.favorites.map((id) => places.find((p) => p.id === id)).filter(Boolean) as Item[];
      return [
        { title: 'Your next tasks', items: mine.map(taskItem) },
        { title: 'Go to', items: [{ id: 'everything', kind: 'place' as const, label: 'Everything', path: 'All tasks', icon: <Layers className="ic" />, run: go({ kind: 'everything' }) }, ...favs] },
      ];
    }
    const local = s.tasks.filter((t) => t.name.toLowerCase().includes(query) || `kr-${t.key}`.includes(query) || String(t.key).includes(query) || t.tags.some((x) => x.toLowerCase().includes(query)));
    const seen = new Set(local.map((t) => t.id));
    const tasks = [...local, ...found.filter((t) => !seen.has(t.id))].slice(0, 10).map(taskItem);
    const pl = places.filter((p) => p.label.toLowerCase().includes(query)).slice(0, 6);
    return [
      { title: 'Tasks', items: tasks },
      { title: 'Spaces, folders and lists', items: pl },
    ].filter((g) => g.items.length);
  }, [q, found, s.tasks, s.lists, s.folders, s.spaces, s.favorites]); // eslint-disable-line react-hooks/exhaustive-deps

  const flat = items.flatMap((g) => g.items);
  useEffect(() => setHi(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' });
  }, [hi]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  let idx = -1;
  return createPortal(
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="cmdk" role="dialog" aria-modal="true" aria-label="Search">
        <div className="cmdk__in">
          <Search className="ic" style={{ width: 18, height: 18 }} />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search tasks, lists and spaces"
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, flat.length - 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
              if (e.key === 'Enter') flat[hi]?.run();
            }}
            aria-label="Search"
          />
        </div>
        <div className="cmdk__list" ref={listRef}>
          {items.map((g) => (
            <div key={g.title}>
              <div className="cmdk__sec">{g.title}</div>
              {g.items.map((it) => {
                idx++;
                const me = idx;
                return (
                  <button key={it.kind + it.id} className={cx('cmdk__item', me === hi && 'is-active')} onMouseEnter={() => setHi(me)} onClick={it.run}>
                    {it.kind === 'task' ? <span className="sdot" style={{ background: it.color }} /> : it.icon}
                    <span className="nm">{it.label}</span>
                    <span className="pth">{it.path}</span>
                  </button>
                );
              })}
            </div>
          ))}
          {!flat.length && <div className="empty" style={{ padding: 32 }}><p style={{ margin: 0 }}>Nothing matches "{q}". Try a task ID such as KR-1004, or part of a name.</p></div>}
        </div>
        <div className="cmdk__foot">
          <span><span className="kbd">↑</span> <span className="kbd">↓</span> to move</span>
          <span><span className="kbd">Enter</span> to open</span>
          <span><span className="kbd">Esc</span> to close</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
