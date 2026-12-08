import { useMemo } from 'react';
import { useStore, useMe } from '../store';
import type { Task } from '../types';
import { isClosedish, statusOf } from '../lib/view';
import { StatusControl, DueControl, PriorityControl } from './cells';
import { TopShell } from './LocationView';
import { Avatar } from './ui';
import { cx, daysBetween, timeAgo, today } from '../lib/util';

export function TaskLine({ t }: { t: Task }) {
  const s = useStore();
  const list = s.lists.find((l) => l.id === t.listId);
  const folder = s.folders.find((f) => f.id === list?.folderId);
  const done = ['done', 'closed'].includes(statusOf(s, t).group);
  const parent = t.parentId ? s.tasks.find((x) => x.id === t.parentId) : undefined;
  return (
    <div className="mw-row">
      <StatusControl t={t} />
      <div className="info">
        <button className={cx('tname', done && 'done')} onClick={() => s.openTask(t.id)}>{t.name || 'Untitled task'}</button>
        <span className="tpath">{folder ? `${folder.name} / ` : ''}{list?.name}{parent ? ` / ${parent.name}` : ''}</span>
      </div>
      <span className="hide-sm"><PriorityControl t={t} compact /></span>
      <DueControl t={t} compact />
    </div>
  );
}

export function HomeView() {
  const s = useStore();
  const meId = s.meId;
  const me = useMe();
  const T = today();

  const mine = useMemo(() => s.tasks.filter((t) => t.assignees.includes(meId) && !isClosedish(s, t)), [s.tasks, s.lists, s.spaces, s.folders, meId]); // eslint-disable-line react-hooks/exhaustive-deps

  const buckets = useMemo(() => {
    const b = { overdue: [] as Task[], today: [] as Task[], week: [] as Task[], later: [] as Task[], none: [] as Task[] };
    for (const t of mine) {
      if (!t.dueDate) b.none.push(t);
      else {
        const d = daysBetween(T, t.dueDate);
        if (d < 0) b.overdue.push(t);
        else if (d === 0) b.today.push(t);
        else if (d <= 7) b.week.push(t);
        else b.later.push(t);
      }
    }
    const byDue = (a: Task, z: Task) => (a.dueDate ?? '').localeCompare(z.dueDate ?? '');
    Object.values(b).forEach((arr) => arr.sort(byDue));
    return b;
  }, [mine, T]);

  const hour = new Date().getHours();
  const greet = hour < 11 ? 'Good morning' : hour < 15 ? 'Good afternoon' : hour < 19 ? 'Good evening' : 'Working late';
  const unread = s.notices.filter((n) => !n.read);

  // Open tasks per person, to see who is overloaded.
  const load = s.members
    .filter((m) => m.role !== 'guest')
    .map((m) => ({ m, n: s.tasks.filter((t) => t.assignees.includes(m.id) && !isClosedish(s, t)).length }))
    .sort((a, b) => b.n - a.n);
  const maxLoad = Math.max(1, ...load.map((l) => l.n));

  const sections: [keyof typeof buckets, string][] = [
    ['overdue', 'Overdue'],
    ['today', 'Today'],
    ['week', 'Next 7 days'],
    ['later', 'Later'],
    ['none', 'No due date'],
  ];

  return (
    <>
      <TopShell route={{ kind: 'home' }} title={`${greet}, ${me.name.split(' ')[0]}`} />
      <div className="content">
        <div className="home">
          <div>
            <p className="home__lead">
              You have <b>{mine.length} open tasks</b>
              {buckets.overdue.length > 0 && <>, <b style={{ color: 'var(--coral-d)' }}>{buckets.overdue.length} overdue</b></>}
              {buckets.today.length > 0 && <> and <b>{buckets.today.length} due today</b></>}.
            </p>
            {sections.map(([k, label]) =>
              buckets[k].length ? (
                <section className="bucket" key={k}>
                  <div className={cx('bucket__h', k === 'overdue' && 'over')}>
                    <h3>{label}</h3>
                    <span>{buckets[k].length}</span>
                  </div>
                  {buckets[k].map((t) => (
                    <TaskLine key={t.id} t={t} />
                  ))}
                </section>
              ) : null,
            )}
            {!mine.length && (
              <div className="empty">
                <h3>Nothing assigned to you</h3>
                <p>Tasks you're assigned to show up here, sorted by when they're due.</p>
              </div>
            )}
          </div>
          <aside className="rail">
            <h3>
              Inbox
              <button onClick={() => s.navigate({ kind: 'inbox' })}>Open inbox</button>
            </h3>
            <div className="box">
              {unread.slice(0, 4).map((n) => {
                const t = s.tasks.find((x) => x.id === n.taskId);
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
              {!unread.length && <p className="muted" style={{ padding: '12px 0', margin: 0, fontSize: 13 }}>You're all caught up.</p>}
            </div>
            <h3>Open tasks per person</h3>
            <div className="box">
              {load.map(({ m, n }) => (
                <div className="load-row" key={m.id}>
                  <Avatar m={m} size="sm" />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.name}</span>
                  <span className="bar"><i style={{ width: `${(n / maxLoad) * 100}%` }} /></span>
                  <span className="n">{n}</span>
                </div>
              ))}
            </div>
          </aside>
        </div>
      </div>
    </>
  );
}
