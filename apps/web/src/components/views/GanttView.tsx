import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { ChevronDown, ChevronRight, X } from 'lucide-react';
import { useStore, levelOf, can } from '../../store';
import type { Task } from '../../types';
import { groupTasks, statusOf } from '../../lib/view';
import { cascadeShift } from '../../lib/deps';
import { Avatar } from '../ui';
import type { useScope } from '../LocationView';
import { addDays, cx, daysBetween, monthName, parseDate, today } from '../../lib/util';

type Scope = ReturnType<typeof useScope>;
type Zoom = 'day' | 'week' | 'month';

const PX: Record<Zoom, number> = { day: 36, week: 14, month: 4.5 };
const ROW = 36;
/** Width of the task names column; narrower on phones. */
const LEFT = typeof window !== 'undefined' && window.innerWidth < 720 ? 170 : 300;
const HEAD = 52;

type Row = { kind: 'group'; key: string; label: string; color: string; count: number } | { kind: 'task'; t: Task; depth: number };
type Drag =
  | { mode: 'move' | 'start' | 'end'; id: string; x0: number; s0: string; e0: string; days: number }
  | { mode: 'draw'; id: string; x0: number; day0: number; day1: number }
  | { mode: 'link'; id: string; x: number; y: number };

const readZoom = (): Zoom => {
  try {
    const z = localStorage.getItem('kos-gantt-zoom');
    return z === 'day' || z === 'month' ? z : 'week';
  } catch {
    return 'week';
  }
};

/** A task's span: start to due. With only one of the two, a one-day bar on that date. */
const spanOf = (t: Task): [string, string] | null => {
  const s = t.startDate ?? t.dueDate;
  const e = t.dueDate ?? t.startDate;
  if (!s || !e) return null;
  return s <= e ? [s, e] : [e, s];
};

const fmt = (d: string) => {
  const x = parseDate(d);
  return `${x.getDate()} ${monthName(x.getMonth())}`;
};

export function GanttView({ scope }: { scope: Scope }) {
  const s = useStore();
  const [zoom, setZoomState] = useState<Zoom>(readZoom);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [drag, setDrag] = useState<Drag | null>(null);
  const [linkSel, setLinkSel] = useState<{ from: string; to: string; x: number; y: number } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const px = PX[zoom];
  const T = today();

  const setZoom = (z: Zoom) => {
    // Keep the date in the middle of the screen in view.
    const el = scroller.current;
    const mid = el ? (el.scrollLeft + (el.clientWidth - LEFT) / 2) / px : 0;
    setZoomState(z);
    try {
      localStorage.setItem('kos-gantt-zoom', z);
    } catch {
      /* private mode */
    }
    requestAnimationFrame(() => {
      if (el) el.scrollLeft = mid * PX[z] - (el.clientWidth - LEFT) / 2;
    });
  };

  // Rows: groups, tasks, and their subtasks indented underneath.
  const groups = useMemo(() => groupTasks(s, scope.tasks, scope.groupBy, scope.listIds, s.members), [s, scope.tasks, scope.groupBy, scope.listIds]);
  const subsOf = useMemo(() => {
    const m = new Map<string, Task[]>();
    for (const t of s.tasks) if (t.parentId) m.set(t.parentId, [...(m.get(t.parentId) ?? []), t]);
    for (const v of m.values()) v.sort((a, b) => a.position - b.position);
    return m;
  }, [s.tasks]);
  const rows = useMemo(() => {
    const out: Row[] = [];
    const showGroups = scope.groupBy !== 'none';
    for (const g of groups) {
      if (showGroups) {
        if (!g.tasks.length) continue;
        out.push({ kind: 'group', key: g.key, label: g.label, color: g.color, count: g.tasks.length });
        if (collapsed.has(g.key)) continue;
      }
      const sorted = [...g.tasks].sort((a, b) => (spanOf(a)?.[0] ?? '9999').localeCompare(spanOf(b)?.[0] ?? '9999') || a.position - b.position);
      for (const t of sorted) {
        out.push({ kind: 'task', t, depth: 0 });
        for (const sub of subsOf.get(t.id) ?? []) if (s.showClosed || !['done', 'closed'].includes(statusOf(s, sub).group)) out.push({ kind: 'task', t: sub, depth: 1 });
      }
    }
    return out;
  }, [groups, collapsed, subsOf, scope.groupBy, s]);

  // Timeline range: everything scheduled, with room around today.
  const range = useMemo(() => {
    let lo = addDays(T, -21);
    let hi = addDays(T, 90);
    for (const r of rows) {
      if (r.kind !== 'task') continue;
      const sp = spanOf(r.t);
      if (!sp) continue;
      if (sp[0] < lo) lo = addDays(sp[0], -14);
      if (sp[1] > hi) hi = addDays(sp[1], 30);
    }
    // Start on a Monday (or the 1st, when zoomed out to months) so the scale lines up.
    const d = parseDate(lo);
    lo = zoom === 'month' ? addDays(lo, 1 - d.getDate()) : addDays(lo, -((d.getDay() + 6) % 7));
    return { start: lo, days: daysBetween(lo, hi) + 1 };
  }, [rows, T, zoom]);

  const W = range.days * px;
  const x = (d: string) => daysBetween(range.start, d) * px;
  const dayAt = (clientX: number) => {
    const el = scroller.current!;
    const rect = el.getBoundingClientRect();
    return Math.floor((clientX - rect.left - LEFT + el.scrollLeft) / px);
  };

  // Open on today.
  const didScroll = useRef(false);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || didScroll.current) return;
    didScroll.current = true;
    el.scrollLeft = Math.max(0, x(T) - (el.clientWidth - LEFT) * 0.3);
    el.style.setProperty('--gt-scroll', `${el.scrollLeft}px`);
  });

  const editable = (t: Task) => can(levelOf(s, t.listId), 'edit');

  // Dragging bars, drawing new bars, and linking.
  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      if (drag.mode === 'link') {
        const rect = scroller.current!.getBoundingClientRect();
        setDrag({ ...drag, x: e.clientX - rect.left + scroller.current!.scrollLeft, y: e.clientY - rect.top + scroller.current!.scrollTop });
      } else if (drag.mode === 'draw') setDrag({ ...drag, day1: dayAt(e.clientX) });
      else setDrag({ ...drag, days: Math.round((e.clientX - drag.x0) / px) });
    };
    const up = (e: PointerEvent) => {
      const t = s.tasks.find((x) => x.id === drag.id);
      setDrag(null);
      if (!t) return;
      if (drag.mode === 'link') {
        const target = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>('[data-gt-task]')?.dataset.gtTask;
        if (!target || target === t.id) return;
        const to = s.tasks.find((x) => x.id === target)!;
        if (!editable(to)) return s.toast('You cannot change that task');
        if ((to.waitingOn ?? []).includes(t.id)) return;
        s.updateTask(to.id, { waitingOn: [...(to.waitingOn ?? []), t.id] });
        return;
      }
      if (drag.mode === 'draw') {
        const a = Math.min(drag.day0, drag.day1);
        const b = Math.max(drag.day0, drag.day1);
        s.updateTask(t.id, { startDate: addDays(range.start, a), dueDate: addDays(range.start, b) });
        return;
      }
      if (!drag.days) return;
      const patch: Partial<Task> = {};
      if (drag.mode === 'move') {
        if (t.startDate) patch.startDate = addDays(t.startDate, drag.days);
        if (t.dueDate) patch.dueDate = addDays(t.dueDate, drag.days);
      } else if (drag.mode === 'start') {
        const ns = addDays(drag.s0, drag.days);
        patch.startDate = ns > drag.e0 ? drag.e0 : ns;
        if (!t.dueDate) patch.dueDate = drag.e0;
      } else {
        const ne = addDays(drag.e0, drag.days);
        patch.dueDate = ne < drag.s0 ? drag.s0 : ne;
        if (!t.startDate) patch.startDate = drag.s0;
      }
      s.updateTask(t.id, patch);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  }, [drag]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Where the dragged task would land, and the waiting tasks that would move with it. */
  const own = (t: Task): [string, string] | null => {
    const sp = spanOf(t);
    if (!drag || drag.id !== t.id || drag.mode === 'link' || drag.mode === 'draw' || !sp) return null;
    if (drag.mode === 'move') return [addDays(sp[0], drag.days), addDays(sp[1], drag.days)];
    if (drag.mode === 'start') {
      const ns = addDays(drag.s0, drag.days);
      return [ns > drag.e0 ? drag.e0 : ns, drag.e0];
    }
    const ne = addDays(drag.e0, drag.days);
    return [drag.s0, ne < drag.s0 ? drag.s0 : ne];
  };
  const dragTask = drag ? s.tasks.find((t) => t.id === drag.id) : undefined;
  const dragTo = dragTask ? own(dragTask) : null;
  const pushed = useMemo(
    () => (dragTask && dragTo && (drag as { days?: number }).days ? cascadeShift(s.tasks, dragTask.id, { startDate: dragTo[0], dueDate: dragTo[1] }, editable) : new Map<string, { startDate: string | null; dueDate: string | null }>()),
    [dragTask?.id, dragTo?.[0], dragTo?.[1]], // eslint-disable-line react-hooks/exhaustive-deps
  );

  /** Where a task's bar is drawn, including a drag in progress. */
  const barOf = (t: Task): [string, string] | null => {
    const p = pushed.get(t.id);
    if (p) return spanOf({ ...t, startDate: p.startDate, dueDate: p.dueDate });
    const sp = spanOf(t);
    if (drag && drag.id === t.id) {
      if (drag.mode === 'draw') {
        const a = Math.min(drag.day0, drag.day1);
        const b = Math.max(drag.day0, drag.day1);
        return [addDays(range.start, a), addDays(range.start, b)];
      }
      if (sp && drag.mode !== 'link') {
        if (drag.mode === 'move') return [addDays(sp[0], drag.days), addDays(sp[1], drag.days)];
        if (drag.mode === 'start') {
          const ns = addDays(drag.s0, drag.days);
          return [ns > drag.e0 ? drag.e0 : ns, drag.e0];
        }
        const ne = addDays(drag.e0, drag.days);
        return [drag.s0, ne < drag.s0 ? drag.s0 : ne];
      }
    }
    return sp;
  };

  const rowIndex = new Map<string, number>();
  rows.forEach((r, i) => r.kind === 'task' && rowIndex.set(r.t.id, i));

  // Dependency arrows between bars that are both on screen.
  const links = useMemo(() => {
    const out: { from: Task; to: Task; d: string; late: boolean; mx: number; my: number }[] = [];
    for (const r of rows) {
      if (r.kind !== 'task') continue;
      for (const dep of r.t.waitingOn ?? []) {
        const from = s.tasks.find((x) => x.id === dep);
        const fi = rowIndex.get(dep);
        const ti = rowIndex.get(r.t.id);
        if (!from || fi === undefined || ti === undefined) continue;
        const a = barOf(from);
        const b = barOf(r.t);
        if (!a || !b) continue;
        const x1 = x(a[1]) + px;
        const y1 = fi * ROW + ROW / 2;
        const x2 = x(b[0]);
        const y2 = ti * ROW + ROW / 2;
        const bend = Math.max(x1 + 10, Math.min(x2 - 10, x1 + 10));
        const d = x2 - 10 >= x1 + 10 ? `M${x1},${y1} H${bend} V${y2} H${x2 - 2}` : `M${x1},${y1} h10 V${y1 + (y2 > y1 ? ROW / 2 : -ROW / 2)} H${x2 - 12} V${y2} H${x2 - 2}`;
        out.push({ from, to: r.t, d, late: b[0] <= a[1], mx: (x1 + x2) / 2, my: (y1 + y2) / 2 });
      }
    }
    return out;
  }, [rows, s.tasks, drag, range.start, px]); // eslint-disable-line react-hooks/exhaustive-deps

  // Scale: months on top; days, week starts or months below.
  const scale = useMemo(() => {
    const top: { label: string; left: number; width: number }[] = [];
    const bottom: { label: string; left: number; width: number; weekend?: boolean; today?: boolean }[] = [];
    for (let i = 0; i < range.days; ) {
      const d = parseDate(addDays(range.start, i));
      const yearMode = zoom === 'month';
      const daysLeft = yearMode ? (new Date(d.getFullYear() + 1, 0, 1).getTime() - d.getTime()) / 864e5 : new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() - d.getDate() + 1;
      const n = Math.min(Math.round(daysLeft), range.days - i);
      top.push({ label: yearMode ? String(d.getFullYear()) : `${monthName(d.getMonth(), true)} ${d.getFullYear()}`, left: i * px, width: n * px });
      i += n;
    }
    for (let i = 0; i < range.days; ) {
      const ds = addDays(range.start, i);
      const d = parseDate(ds);
      if (zoom === 'day') {
        bottom.push({ label: String(d.getDate()), left: i * px, width: px, weekend: d.getDay() === 0 || d.getDay() === 6, today: ds === T });
        i += 1;
      } else if (zoom === 'week') {
        bottom.push({ label: `${d.getDate()} ${monthName(d.getMonth())}`, left: i * px, width: 7 * px });
        i += 7;
      } else {
        const n = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() - d.getDate() + 1;
        bottom.push({ label: monthName(d.getMonth()), left: i * px, width: n * px });
        i += n;
      }
    }
    return { top, bottom };
  }, [range, zoom, px, T]);

  // Weekend shading behind the rows (day and week zoom).
  const startDow = (parseDate(range.start).getDay() + 6) % 7; // 0 = Monday
  const weekendBg =
    zoom === 'month'
      ? undefined
      : {
          backgroundImage: `linear-gradient(to right, transparent ${5 * px}px, var(--gt-weekend) ${5 * px}px, var(--gt-weekend) ${7 * px}px, transparent ${7 * px}px)`,
          backgroundSize: `${7 * px}px 100%`,
          backgroundPosition: `${-startDow * px}px 0`,
        };

  const startBar = (e: RPointerEvent, t: Task, mode: 'move' | 'start' | 'end') => {
    if (!editable(t) || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const sp = spanOf(t)!;
    setDrag({ mode, id: t.id, x0: e.clientX, s0: sp[0], e0: sp[1], days: 0 });
  };

  const unscheduledCount = rows.filter((r) => r.kind === 'task' && !spanOf(r.t)).length;
  const dragged = drag && drag.mode !== 'link' ? barOf(s.tasks.find((t) => t.id === drag.id)!) : null;

  return (
    <div className="gt-wrap">
      <div className="gt-bar">
        <div className="seg" role="group" aria-label="Zoom">
          {(['day', 'week', 'month'] as Zoom[]).map((z) => (
            <button key={z} className={cx('seg__b', zoom === z && 'is-on')} onClick={() => setZoom(z)}>
              {z === 'day' ? 'Days' : z === 'week' ? 'Weeks' : 'Months'}
            </button>
          ))}
        </div>
        <button className="btn btn--ghost" onClick={() => scroller.current && (scroller.current.scrollLeft = Math.max(0, x(T) - (scroller.current.clientWidth - LEFT) * 0.3))}>Today</button>
        <span className="gt-hint">
          {dragged ? `${fmt(dragged[0])} – ${fmt(dragged[1])} · ${daysBetween(dragged[0], dragged[1]) + 1} ${daysBetween(dragged[0], dragged[1]) ? 'days' : 'day'}${pushed.size ? ` · moves ${pushed.size} waiting ${pushed.size === 1 ? 'task' : 'tasks'} too` : ''}` : unscheduledCount ? `${unscheduledCount} without dates: drag across their row to schedule` : 'Drag bars to move, their ends to change dates, and the dot to link tasks'}
        </span>
      </div>

      <div
        className={cx('gt', drag && 'is-dragging', drag?.mode === 'link' && 'is-linking')}
        ref={scroller}
        onPointerDown={() => setLinkSel(null)}
        onScroll={(e) => e.currentTarget.style.setProperty('--gt-scroll', `${e.currentTarget.scrollLeft}px`)}
      >
        <div className="gt__inner" style={{ width: LEFT + W }}>
          <div className="gt__head" style={{ height: HEAD }}>
            <div className="gt__corner" style={{ width: LEFT }}>Task</div>
            <div className="gt__scale" style={{ width: W }}>
              <div className="gt__scale-top">
                {scale.top.map((c) => <span key={c.left} style={{ left: c.left, width: c.width }}>{c.width > 60 ? c.label : ''}</span>)}
              </div>
              <div className="gt__scale-bot">
                {scale.bottom.map((c) => <span key={c.left} className={cx(c.weekend && 'is-weekend', c.today && 'is-today')} style={{ left: c.left, width: c.width }}>{c.label}</span>)}
              </div>
            </div>
          </div>

          <div className="gt__body" style={{ height: rows.length * ROW }}>
            <div className="gt__canvas" style={{ left: LEFT, width: W, height: rows.length * ROW }}>
              <div className="gt__grid" style={weekendBg} />
              {T >= range.start && <div className="gt__today" style={{ left: x(T) + px / 2 }} title="Today" />}
            </div>
            {rows.map((r, i) =>
              r.kind === 'group' ? (
                <div key={'g' + r.key} className="gt__row gt__row--group" style={{ top: i * ROW, height: ROW }}>
                  <button className="gt__cell" style={{ width: LEFT }} onClick={() => setCollapsed((c) => { const n = new Set(c); if (n.has(r.key)) n.delete(r.key); else n.add(r.key); return n; })}>
                    {collapsed.has(r.key) ? <ChevronRight className="ic" /> : <ChevronDown className="ic" />}
                    <i className="gt__dot" style={{ background: r.color }} />
                    <b>{r.label}</b>
                    <span className="muted">{r.count}</span>
                  </button>
                </div>
              ) : (
                <TaskRow
                  key={r.t.id}
                  t={r.t}
                  depth={r.depth}
                  top={i * ROW}
                  bar={barOf(r.t)}
                  x={x}
                  px={px}
                  W={W}
                  canEdit={editable(r.t)}
                  dragging={!!drag && drag.id === r.t.id}
                  pushed={pushed.has(r.t.id)}
                  onBar={startBar}
                  onDraw={(e) => {
                    if (!editable(r.t) || spanOf(r.t) || e.button !== 0) return;
                    e.preventDefault();
                    const d0 = dayAt(e.clientX);
                    setDrag({ mode: 'draw', id: r.t.id, x0: e.clientX, day0: d0, day1: d0 });
                  }}
                  onLink={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const rect = scroller.current!.getBoundingClientRect();
                    setDrag({ mode: 'link', id: r.t.id, x: e.clientX - rect.left + scroller.current!.scrollLeft, y: e.clientY - rect.top + scroller.current!.scrollTop });
                  }}
                />
              ),
            )}

            <div className="gt__canvas gt__canvas--top" style={{ left: LEFT, width: W, height: rows.length * ROW }}>
            <svg className="gt__links" style={{ width: W, height: rows.length * ROW }}>
              <defs>
                <marker id="gt-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="var(--gt-link)" /></marker>
                <marker id="gt-arrow-late" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="var(--coral)" /></marker>
              </defs>
              {links.map((l) => (
                <g key={l.from.id + l.to.id}>
                  <path d={l.d} className={cx('gt__link', l.late && 'is-late')} markerEnd={`url(#${l.late ? 'gt-arrow-late' : 'gt-arrow'})`} />
                  <path
                    d={l.d}
                    className="gt__link-hit"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      if (editable(l.to)) setLinkSel({ from: l.from.id, to: l.to.id, x: l.mx, y: l.my });
                    }}
                  >
                    <title>{`KR-${l.to.key} waits on KR-${l.from.key}${l.late ? '. It starts before that one is due.' : ''}`}</title>
                  </path>
                </g>
              ))}
              {drag?.mode === 'link' && (() => {
                const from = s.tasks.find((t) => t.id === drag.id);
                const sp = from && barOf(from);
                const i = rowIndex.get(drag.id);
                if (!sp || i === undefined) return null;
                return <path className="gt__link is-drawing" d={`M${x(sp[1]) + px},${i * ROW + ROW / 2} L${drag.x - LEFT},${drag.y - HEAD}`} />;
              })()}
            </svg>
            </div>
            {linkSel && (
              <div className="gt__linkpop" style={{ left: LEFT + linkSel.x, top: linkSel.y }} onPointerDown={(e) => e.stopPropagation()}>
                <button
                  className="btn btn--quiet"
                  onClick={() => {
                    const to = s.tasks.find((t) => t.id === linkSel.to)!;
                    s.updateTask(to.id, { waitingOn: (to.waitingOn ?? []).filter((x) => x !== linkSel.from) });
                    setLinkSel(null);
                  }}
                >
                  <X className="ic" /> Remove link
                </button>
              </div>
            )}
          </div>
          {rows.length === 0 && <div className="gt__empty">No tasks match. Change the filters or add a task.</div>}
        </div>
      </div>
    </div>
  );
}

function TaskRow(p: {
  t: Task;
  depth: number;
  top: number;
  bar: [string, string] | null;
  x: (d: string) => number;
  px: number;
  W: number;
  canEdit: boolean;
  dragging: boolean;
  pushed?: boolean;
  onBar: (e: RPointerEvent, t: Task, mode: 'move' | 'start' | 'end') => void;
  onDraw: (e: RPointerEvent) => void;
  onLink: (e: RPointerEvent) => void;
}) {
  const s = useStore();
  const { t, bar, x, px } = p;
  const st = statusOf(s, t);
  const done = st.group === 'done' || st.group === 'closed';
  const who = t.assignees.map((a) => s.members.find((m) => m.id === a)).filter(Boolean);
  const left = bar ? x(bar[0]) : 0;
  const width = bar ? Math.max(px, (daysBetween(bar[0], bar[1]) + 1) * px) : 0;
  const late = !done && !!t.dueDate && t.dueDate < today();
  const label = bar ? `${t.name} · ${fmt(bar[0])}${bar[0] !== bar[1] ? ` – ${fmt(bar[1])}` : ''}` : t.name;
  return (
    <div className={cx('gt__row', done && 'is-done')} style={{ top: p.top, height: ROW }} data-gt-task={t.id}>
      <button className="gt__cell" style={{ width: LEFT, paddingLeft: 12 + p.depth * 18 }} onClick={() => s.openTask(t.id)} title={t.name}>
        <i className="gt__dot" style={{ background: st.color }} />
        <span className="gt__name">{t.name || 'Untitled task'}</span>
        {(t.waitingOn?.length ?? 0) > 0 && <span className="gt__waits" title={`Waits on ${t.waitingOn!.length} ${t.waitingOn!.length === 1 ? 'task' : 'tasks'}`}>{t.waitingOn!.length}</span>}
        {who.length > 0 && <span className="av-stack">{who.slice(0, 2).map((m) => <Avatar key={m!.id} m={m!} size="sm" />)}</span>}
      </button>
      <div className={cx('gt__track', !bar && p.canEdit && 'is-drawable')} style={{ width: p.W }} onPointerDown={p.onDraw}>
        {bar && (
          <div
            className={cx('gt__barwrap', p.dragging && 'is-dragging', p.pushed && 'is-pushed')}
            style={{ left, width }}
          >
            <div
              className={cx('gt__bar', late && 'is-late', p.canEdit && 'is-editable', width < 70 && 'is-narrow')}
              style={{ ['--c' as string]: st.color }}
              onPointerDown={(e) => p.onBar(e, t, 'move')}
              onDoubleClick={() => s.openTask(t.id)}
              title={label}
            >
              {p.canEdit && <span className="gt__h gt__h--l" onPointerDown={(e) => p.onBar(e, t, 'start')} aria-hidden />}
              <span className="gt__label">{width >= 70 ? t.name : ''}</span>
              {p.canEdit && <span className="gt__h gt__h--r" onPointerDown={(e) => p.onBar(e, t, 'end')} aria-hidden />}
            </div>
            {width < 70 && <span className="gt__outside">{t.name}</span>}
            {p.canEdit && <span className="gt__linker" title="Drag to a task that should wait on this one" onPointerDown={p.onLink} />}
          </div>
        )}
      </div>
    </div>
  );
}

