import { useMemo, useState } from 'react';
import { Link2, Plus, X } from 'lucide-react';
import { useStore, can } from '../store';
import type { Level, Task } from '../types';
import { statusOf } from '../lib/view';
import { MenuItem, Popover, SearchBox, usePopover } from './ui';

/** "Waiting on" (must finish first) and "Blocking" (waits on this one). The Gantt view draws these as arrows. */
export function Dependencies({ t, level }: { t: Task; level: Level | null }) {
  const s = useStore();
  const add = usePopover();
  const [q, setQ] = useState('');
  const edit = can(level, 'edit');
  const waiting = (t.waitingOn ?? []).map((id) => s.tasks.find((x) => x.id === id)).filter((x): x is Task => !!x);
  const blocking = s.tasks.filter((x) => (x.waitingOn ?? []).includes(t.id));

  // Tasks that (indirectly) wait on this one cannot become something it waits on: that would be a loop.
  const downstream = useMemo(() => {
    const out = new Set<string>([t.id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const x of s.tasks) if (!out.has(x.id) && (x.waitingOn ?? []).some((d) => out.has(d))) { out.add(x.id); grew = true; }
    }
    return out;
  }, [s.tasks, t.id]);
  const choices = q.trim()
    ? s.tasks.filter((x) => !downstream.has(x.id) && !(t.waitingOn ?? []).includes(x.id) && (`kr-${x.key} ${x.name}`.toLowerCase().includes(q.trim().toLowerCase()))).slice(0, 8)
    : s.tasks.filter((x) => x.listId === t.listId && !downstream.has(x.id) && !(t.waitingOn ?? []).includes(x.id)).slice(0, 8);

  if (!edit && !waiting.length && !blocking.length) return null;
  const chip = (x: Task, onRemove?: () => void) => {
    const st = statusOf(s, x);
    return (
      <span key={x.id} className="dep">
        <i style={{ background: st.color }} />
        <button className="dep__name" onClick={() => s.openTask(x.id)} title={x.name}><span className="muted">KR-{x.key}</span> {x.name || 'Untitled task'}</button>
        {onRemove && <button className="dep__x" onClick={onRemove} aria-label={`Stop waiting on ${x.name}`}><X className="ic" /></button>}
      </span>
    );
  };
  return (
    <div>
      <div className="sec-h">
        <h3>Dependencies</h3>
        <span className="grow" />
        {edit && <button className="btn btn--quiet" onClick={(e) => { setQ(''); add.toggle(e.currentTarget); }}><Link2 className="ic" /> Add</button>}
      </div>
      <div className="deps">
        <div className="deps__row">
          <span className="deps__label">Waiting on</span>
          <div className="deps__chips">{waiting.length ? waiting.map((x) => chip(x, edit ? () => s.updateTask(t.id, { waitingOn: (t.waitingOn ?? []).filter((d) => d !== x.id) }) : undefined)) : <span className="muted">Nothing. This can start any time.</span>}</div>
        </div>
        {blocking.length > 0 && (
          <div className="deps__row">
            <span className="deps__label">Blocking</span>
            <div className="deps__chips">{blocking.map((x) => chip(x))}</div>
          </div>
        )}
      </div>
      {add.open && add.rect && (
        <Popover rect={add.rect} onClose={add.close} width={340} align="end">
          <div className="pop__title">This task waits on…</div>
          <SearchBox value={q} onChange={setQ} placeholder="Search tasks by name or KR number" />
          {choices.map((x) => (
            <MenuItem key={x.id} onClick={() => { s.updateTask(t.id, { waitingOn: [...(t.waitingOn ?? []), x.id] }); add.close(); }}>
              <Plus className="ic" /><span className="muted">KR-{x.key}</span> <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.name || 'Untitled task'}</span>
            </MenuItem>
          ))}
          {!choices.length && <p className="pop__empty">{q ? 'No matching task.' : 'Type to search all tasks.'}</p>}
        </Popover>
      )}
    </div>
  );
}
