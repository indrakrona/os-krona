import { useMemo, useState } from 'react';
import { DndContext, DragOverlay, PointerSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { useStore } from '../../store';
import type { Task } from '../../types';
import { statusOf } from '../../lib/view';
import { Popover, usePopover } from '../ui';
import type { useScope } from '../LocationView';
import { addDays, cx, dayName, monthName, parseDate, toDateStr, today } from '../../lib/util';

type Scope = ReturnType<typeof useScope>;

export function CalendarView({ scope }: { scope: Scope }) {
  const s = useStore();
  const [cursor, setCursor] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [active, setActive] = useState<Task | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const days = useMemo(() => {
    const first = new Date(cursor);
    const offset = (first.getDay() + 6) % 7; // Monday first
    const start = toDateStr(new Date(first.getFullYear(), first.getMonth(), 1 - offset));
    return Array.from({ length: 42 }, (_, i) => addDays(start, i));
  }, [cursor]);

  const byDay = useMemo(() => {
    const m = new Map<string, Task[]>();
    for (const t of scope.tasks) {
      if (!t.dueDate) continue;
      if (!m.has(t.dueDate)) m.set(t.dueDate, []);
      m.get(t.dueDate)!.push(t);
    }
    return m;
  }, [scope.tasks]);

  const unscheduled = scope.tasks.filter((t) => !t.dueDate && statusOf(s, t).group !== 'done' && statusOf(s, t).group !== 'closed');
  const T = today();
  const month = cursor.getMonth();

  const onEnd = (e: DragEndEvent) => {
    setActive(null);
    if (!e.over) return;
    const t = s.tasks.find((x) => x.id === e.active.id);
    if (!t) return;
    const target = String(e.over.id);
    const due = target === 'unscheduled' ? null : target;
    if (due === t.dueDate) return;
    s.updateTask(t.id, { dueDate: due });
  };

  const shift = (n: number) => setCursor((c) => new Date(c.getFullYear(), c.getMonth() + n, 1));

  return (
    <DndContext sensors={sensors} onDragStart={(e) => setActive(s.tasks.find((t) => t.id === e.active.id) ?? null)} onDragEnd={onEnd} onDragCancel={() => setActive(null)}>
      <div className="cv">
        <div className="cv__main">
          <div className="cv__bar">
            <h2>{monthName(month, true)} {cursor.getFullYear()}</h2>
            <button className="icon-btn" onClick={() => shift(-1)} aria-label="Previous month"><ChevronLeft className="ic" /></button>
            <button className="icon-btn" onClick={() => shift(1)} aria-label="Next month"><ChevronRight className="ic" /></button>
            <button className="btn btn--ghost" onClick={() => { const d = new Date(); setCursor(new Date(d.getFullYear(), d.getMonth(), 1)); }}>Today</button>
            <span className="muted" style={{ marginLeft: 'auto', fontSize: 12.5 }}>Drag a task to change its due date</span>
          </div>
          <div className="cv__dow" aria-hidden>
            {[1, 2, 3, 4, 5, 6, 0].map((d) => (
              <div key={d}>{dayName(d)}</div>
            ))}
          </div>
          <div className="cv__grid">
            {days.map((d) => (
              <Day key={d} date={d} tasks={byDay.get(d) ?? []} out={parseDate(d).getMonth() !== month} isToday={d === T} scope={scope} />
            ))}
          </div>
        </div>
        <aside className="cv__side">
          <h3>No due date</h3>
          <p>{unscheduled.length ? 'Drag onto a day to schedule.' : 'Every open task has a date.'}</p>
          <Unscheduled tasks={unscheduled} />
        </aside>
      </div>
      <DragOverlay dropAnimation={null}>{active ? <EvBody t={active} overlay /> : null}</DragOverlay>
    </DndContext>
  );
}

function Unscheduled({ tasks }: { tasks: Task[] }) {
  const { setNodeRef, isOver } = useDroppable({ id: 'unscheduled' });
  return (
    <div ref={setNodeRef} className={cx('list', isOver && 'is-over')}>
      {tasks.map((t) => (
        <Ev key={t.id} t={t} />
      ))}
    </div>
  );
}

function Day({ date, tasks, out, isToday, scope }: { date: string; tasks: Task[]; out: boolean; isToday: boolean; scope: Scope }) {
  const s = useStore();
  const { setNodeRef, isOver } = useDroppable({ id: date });
  const more = usePopover();
  const n = parseDate(date).getDate();
  const shown = tasks.slice(0, 3);
  const add = () => {
    const t = s.addTask(scope.listIds[0], { name: '', dueDate: date });
    s.openTask(t.id);
  };
  return (
    <div ref={setNodeRef} className={cx('day', out && 'out', isToday && 'today', isOver && 'is-over')}>
      <div className="day__h">
        <span className="day__n">{n}</span>
        <button className="day__add" onClick={add} aria-label={`Add a task due ${date}`}><Plus className="ic" style={{ width: 14 }} /></button>
      </div>
      {shown.map((t) => (
        <Ev key={t.id} t={t} />
      ))}
      {tasks.length > 3 && (
        <button className="more" onClick={(e) => more.toggle(e.currentTarget)}>+{tasks.length - 3} more</button>
      )}
      {more.open && more.rect && (
        <Popover rect={more.rect} onClose={more.close} width={260}>
          <div className="pop__title">{tasks.length} tasks due</div>
          <div style={{ padding: '0 8px 6px', display: 'flex', flexDirection: 'column', gap: 4 }}>
            {tasks.map((t) => (
              <button key={t.id} className="ev" style={{ cursor: 'pointer' }} onClick={() => { s.openTask(t.id); more.close(); }}>
                <span className="sdot" style={{ background: statusOf(s, t).color, width: 8, height: 8 }} />
                <span>{t.name}</span>
              </button>
            ))}
          </div>
        </Popover>
      )}
    </div>
  );
}

function Ev({ t }: { t: Task }) {
  const s = useStore();
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: t.id });
  const st = statusOf(s, t);
  const done = st.group === 'done' || st.group === 'closed';
  return (
    <div ref={setNodeRef} {...attributes} {...listeners} className={cx('ev', done && 'done', isDragging && 'is-drag')} onClick={() => s.openTask(t.id)} title={t.name}>
      <span className="sdot" style={{ background: st.color, width: 8, height: 8 }} />
      <span>{t.name || 'Untitled task'}</span>
    </div>
  );
}

function EvBody({ t, overlay }: { t: Task; overlay?: boolean }) {
  const s = useStore();
  const st = statusOf(s, t);
  return (
    <div className={cx('ev', overlay && 'overlay')}>
      <span className="sdot" style={{ background: st.color, width: 8, height: 8 }} />
      <span>{t.name}</span>
    </div>
  );
}
