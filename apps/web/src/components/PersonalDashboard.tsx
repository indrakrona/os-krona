import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Timer as TimerIcon } from 'lucide-react';
import { useStore, useMe } from '../store';
import { get } from '../lib/api';
import type { Task } from '../types';
import { isClosedish } from '../lib/view';
import { TopShell } from './LocationView';
import { TaskLine } from './HomeView';
import { Avatar } from './ui';
import { Bars, shortDay } from './charts';
import { fmtMinutes } from './TimeTracker';
import { cx, daysBetween, timeAgo, today } from '../lib/util';

export interface MyDash {
  today: string;
  counts: { open: number; overdue: number; dueToday: number; dueThisWeek: number; inProgress: number; noDueDate: number; waitingOnClient: number };
  onTime: { current: { rate: number | null; count: number }; previous: { rate: number | null; count: number } };
  weekly: { start: string; end: string; closed: number }[];
  time: { daily: { day: string; minutes: number }[]; weekMinutes: number; lastWeekMinutes: number; topTasks: { taskId: string; minutes: number }[] };
  blockedByOthers: string[];
  blockingOthers: string[];
  unread: { all: number; mentions: number };
  workBy: { label: string; open: number }[];
}

/** Fetch a dashboard, and fetch again (quietly) a moment after tasks change. */
export function useDashboard<T>(path: string) {
  const tasks = useStore((s) => s.tasks);
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState('');
  const first = useRef(true);
  useEffect(() => {
    const run = () => get<T>(path).then((d) => { setData(d); setErr(''); }).catch((e) => setErr(e.message));
    if (first.current) {
      first.current = false;
      void run();
      return;
    }
    const t = setTimeout(run, 1500);
    return () => clearTimeout(t);
  }, [path, tasks]);
  return { data, err };
}

function Delta({ now, before, unit = '', better = 'up' }: { now: number | null; before: number | null; unit?: string; better?: 'up' | 'down' }) {
  if (now === null || before === null) return <span className="delta">No earlier figure yet</span>;
  const d = Math.round((now - before) * 10) / 10;
  if (!d) return <span className="delta">Same as before</span>;
  const good = better === 'up' ? d > 0 : d < 0;
  return (
    <span className={cx('delta', good ? 'delta--good' : 'delta--bad')}>
      {d > 0 ? '▲' : '▼'} {Math.abs(d)}
      {unit} vs the 30 days before
    </span>
  );
}

export function PersonalDashboard() {
  const s = useStore();
  const me = useMe();
  const { data: d } = useDashboard<MyDash>('/api/dashboard/me');
  const T = today();

  const next = useMemo(() => {
    const mine = s.tasks.filter((t) => t.assignees.includes(s.meId) && !isClosedish(s, t) && t.dueDate);
    return mine.sort((a, b) => a.dueDate!.localeCompare(b.dueDate!)).filter((t) => daysBetween(T, t.dueDate!) <= 7).slice(0, 8);
  }, [s.tasks, s.meId, T]); // eslint-disable-line react-hooks/exhaustive-deps

  const hour = new Date().getHours();
  const greet = hour < 11 ? 'Good morning' : hour < 15 ? 'Good afternoon' : hour < 19 ? 'Good evening' : 'Working late';
  const taskOf = (id: string) => s.tasks.find((t) => t.id === id);
  const lines = (ids: string[]) => ids.map(taskOf).filter(Boolean) as Task[];
  const unread = s.notices.filter((n) => !n.read);
  const whereOf = (id: string) => {
    const l = s.lists.find((x) => x.id === taskOf(id)?.listId);
    return s.folders.find((f) => f.id === l?.folderId)?.name ?? l?.name ?? '';
  };
  const c = d?.counts;
  const maxWhere = Math.max(1, ...(d?.workBy.map((w) => w.open) ?? [1]));

  const sentence = !c ? 'Getting your numbers…' : !c.open ? 'Nothing is assigned to you right now.' : [
    `You have ${c.open} open ${c.open === 1 ? 'task' : 'tasks'}`,
    c.overdue ? `${c.overdue} overdue` : '',
    c.dueToday ? `${c.dueToday} due today` : '',
  ].filter(Boolean).join(', ') + '.';

  return (
    <>
      <TopShell route={{ kind: 'home' }} title={`${greet}, ${me.name.split(' ')[0]}`} />
      <div className="content">
        <div className="dash">
          <p className="dash__lead">{sentence}</p>

          <div className="figs" role="list">
            {[
              { k: 'Overdue', v: c?.overdue, warn: !!c?.overdue, note: c?.overdue ? 'Start here' : 'Nothing late' },
              { k: 'Due today', v: c?.dueToday, note: 'Finish by tonight' },
              { k: 'Due in the next 7 days', v: c?.dueThisWeek, note: `${c?.inProgress ?? 0} in progress now` },
              { k: 'Waiting on the client', v: c?.waitingOnClient, note: 'Their update or review' },
            ].map((f) => (
              <button role="listitem" key={f.k} className={cx('fig', f.warn && 'fig--warn')} onClick={() => s.navigate({ kind: 'mytasks' })}>
                <span className="fig__k">{f.k}</span>
                <b className="fig__v">{f.v ?? '–'}</b>
                <span className="fig__n">{f.note}</span>
              </button>
            ))}
          </div>

          <div className="dash__grid">
            <div className="dash__col">
              <section className="panel">
                <header className="panel__h">
                  <h2>Up next</h2>
                  <button className="link" onClick={() => s.navigate({ kind: 'mytasks' })}>All my tasks <ArrowRight className="ic" /></button>
                </header>
                {next.map((t) => <TaskLine key={t.id} t={t} />)}
                {!next.length && <p className="panel__empty">Nothing due in the next 7 days. Tasks with a due date show up here.</p>}
              </section>

              {d && (d.blockedByOthers.length > 0 || d.blockingOthers.length > 0) && (
                <section className="panel">
                  <header className="panel__h"><h2>Dependencies</h2></header>
                  {d.blockingOthers.length > 0 && (
                    <>
                      <p className="panel__sub">Teammates are waiting on these from you</p>
                      {[...new Set(lines(d.blockingOthers).flatMap((t) => (t.waitingOn ?? []).filter((w) => taskOf(w)?.assignees.includes(s.meId))))]
                        .map(taskOf)
                        .filter((t): t is Task => !!t && !isClosedish(s, t))
                        .slice(0, 6)
                        .map((t) => <TaskLine key={t.id} t={t} />)}
                    </>
                  )}
                  {d.blockedByOthers.length > 0 && (
                    <>
                      <p className="panel__sub">You are waiting on someone else for these</p>
                      {lines(d.blockedByOthers).slice(0, 6).map((t) => <TaskLine key={t.id} t={t} />)}
                    </>
                  )}
                </section>
              )}

              {d && d.workBy.length > 0 && (
                <section className="panel">
                  <header className="panel__h"><h2>Where your open work is</h2></header>
                  <div className="hbars">
                    {d.workBy.slice(0, 8).map((w) => (
                      <div className="hbar" key={w.label}>
                        <span className="hbar__l">{w.label}</span>
                        <span className="hbar__t"><i style={{ width: `${(w.open / maxWhere) * 100}%` }} /></span>
                        <span className="hbar__n">{w.open}</span>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>

            <aside className="dash__rail">
              <section className="panel">
                <header className="panel__h"><h2>On time</h2></header>
                <div className="big">
                  <b>{d?.onTime.current.rate ?? '–'}{d?.onTime.current.rate !== null && d ? '%' : ''}</b>
                  <span>
                    {d ? (d.onTime.current.count ? `of ${d.onTime.current.count} tasks with a due date, finished in the last 30 days` : 'Finish a task with a due date to see this') : ''}
                  </span>
                </div>
                {d && <Delta now={d.onTime.current.rate} before={d.onTime.previous.rate} unit=" pts" />}
              </section>

              <section className="panel">
                <header className="panel__h"><h2>Finished per week</h2></header>
                {d && <Bars label="Tasks you finished per week, last 8 weeks" data={d.weekly.map((w) => ({ label: shortDay(w.start), value: w.closed, tip: `${shortDay(w.start)} – ${shortDay(w.end)}` }))} />}
              </section>

              <section className="panel">
                <header className="panel__h">
                  <h2>Time tracked</h2>
                  {d && <span className="panel__meta">{fmtMinutes(d.time.weekMinutes)} this week · {fmtMinutes(d.time.lastWeekMinutes)} last week</span>}
                </header>
                {d && (
                  <Bars
                    label="Minutes you tracked per day, last 7 days"
                    format={(n) => fmtMinutes(n)}
                    data={d.time.daily.map((x) => ({ label: new Date(`${x.day}T00:00:00`).toLocaleDateString(undefined, { weekday: 'narrow' }), value: x.minutes, tip: shortDay(x.day) }))}
                  />
                )}
                {d && !d.time.weekMinutes && (
                  <p className="panel__empty"><TimerIcon className="ic" /> Open a task and press Start timer to track your time.</p>
                )}
                {d && d.time.topTasks.length > 0 && (
                  <ul className="mini">
                    {d.time.topTasks.map((x) => (
                      <li key={x.taskId}>
                        <button onClick={() => s.openTask(x.taskId)}>
                          {taskOf(x.taskId)?.name ?? 'A task'}
                          <small>{whereOf(x.taskId)}</small>
                        </button>
                        <span>{fmtMinutes(x.minutes)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="panel">
                <header className="panel__h">
                  <h2>Inbox</h2>
                  <button className="link" onClick={() => s.navigate({ kind: 'inbox' })}>Open <ArrowRight className="ic" /></button>
                </header>
                {unread.slice(0, 4).map((n) => {
                  const t = taskOf(n.taskId);
                  const m = s.members.find((x) => x.id === n.actorId);
                  return (
                    <button key={n.id} className="note-row unread" onClick={() => { s.markNotice(n.id, true); if (t) s.openTask(t.id); }}>
                      <Avatar m={m} />
                      <span className="txt">
                        <b>{m?.name.split(' ')[0]}</b> {n.text}
                        <span className="task">{t?.name ?? 'Deleted task'}</span>
                      </span>
                      <span className="when">{timeAgo(n.at)}</span>
                    </button>
                  );
                })}
                {!unread.length && <p className="panel__empty">You're all caught up.</p>}
              </section>
            </aside>
          </div>
        </div>
      </div>
    </>
  );
}
