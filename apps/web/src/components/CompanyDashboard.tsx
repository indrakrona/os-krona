import { useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, CircleAlert } from 'lucide-react';
import { useStore, emptyFilters } from '../store';
import type { Task } from '../types';
import { TopShell } from './LocationView';
import { TaskLine } from './HomeView';
import { Avatar } from './ui';
import { Bars, RateLine, SplitBar, shortDay } from './charts';
import { fmtMinutes } from './TimeTracker';
import { useDashboard } from './PersonalDashboard';
import { cx, timeAgo } from '../lib/util';

type Health = 'green' | 'amber' | 'red';
interface Fig { current: number | null; previous?: number | null }
interface CompanyDash {
  today: string;
  clientsSpaceFound: boolean;
  headline: {
    onTime: Fig & { basis: number };
    overdue: Fig;
    dueThisWeek: Fig;
    throughput: Fig;
    cycleDays: Fig;
    activeTeam: Fig & { of: number };
    hours: Fig & { utilisation: number | null };
  };
  attention: { severity: 'high' | 'medium'; kind: string; title: string; detail: string; taskIds: string[]; personId?: string; clientId?: string }[];
  clients: {
    id: string; kind: 'folder' | 'list'; name: string; open: number; overdue: number; overduePct: number; health: Health; progress: number | null; dueThisMonth: number;
    waitingOnClient: number; next: { taskId: string; name: string; due: string } | null; minutes30: number; revisions30: number; lastActive: string | null; quiet: boolean;
    lead: { id: string; name: string; share: number | null } | null;
  }[];
  people: { id: string; name: string; title: string; open: number; dueWeek: number; overdue: number; inProgress: number; onTime30: number | null; closed7: number; minutes7: number; utilisation: number | null; lastActiveAt: string | null; load: 'over' | 'ok' | 'free' }[];
  trends: { start: string; end: string; closed: number; onTime: number | null; created: number; minutes: number }[];
  delivery: { overdueAge: { d1to3: number; d4to14: number; over14: number }; stuck: number; stuckIds: string[]; inProgress: number; reopened30: number; slipped30: number; unplanned30: number };
  clientExperience: { medianResponseHours: number | null; replies: number; unanswered: number; waitingOnClient: number; waitingDays: number | null; guestComments30: number };
  adoption: { active7: number; team: number; notJoined: number; noAssignee: number; noDueDate: number; trackingTime: number };
}

const TARGET = 95;
const HEALTH_LABEL: Record<Health, string> = { green: 'On track', amber: 'Watch', red: 'At risk' };

function Change({ now, before, better, unit = '' }: { now: number | null; before?: number | null; better: 'up' | 'down'; unit?: string }) {
  if (now === null || before === null || before === undefined) return <span className="kpi__d">–</span>;
  const d = Math.round((now - before) * 10) / 10;
  if (!d) return <span className="kpi__d">Same as last period</span>;
  const good = better === 'up' ? d > 0 : d < 0;
  return <span className={cx('kpi__d', good ? 'is-good' : 'is-bad')}>{d > 0 ? '▲' : '▼'} {Math.abs(d)}{unit} vs last period</span>;
}

export function CompanyDashboard() {
  const s = useStore();
  const { data: d, err } = useDashboard<CompanyDash>('/api/dashboard/company');
  const [openItem, setOpenItem] = useState<number | null>(null);
  const [clientSort, setClientSort] = useState<'health' | 'open' | 'hours'>('health');

  if (err) return (<><TopShell route={{ kind: 'company' }} title="Company" /><div className="content"><div className="dash"><p className="dash__lead">{err}</p></div></div></>);
  if (!d) return (<><TopShell route={{ kind: 'company' }} title="Company" /><div className="content"><div className="dash"><p className="dash__lead">Adding up the numbers…</p></div></div></>);

  const h = d.headline;
  const tasks = (ids: string[]) => ids.map((id) => s.tasks.find((t) => t.id === id)).filter(Boolean) as Task[];
  const goClient = (id: string, kind: 'folder' | 'list') => s.navigate({ kind, id });
  const goPerson = (id: string) => {
    s.navigate({ kind: 'everything' });
    useStore.setState({ filters: { ...emptyFilters(), assignees: [id] } });
  };
  const counts = { red: d.clients.filter((c) => c.health === 'red').length, amber: d.clients.filter((c) => c.health === 'amber').length, green: d.clients.filter((c) => c.health === 'green').length };
  const clients = [...d.clients].sort((a, b) => (clientSort === 'open' ? b.open - a.open : clientSort === 'hours' ? b.minutes30 - a.minutes30 : 0));
  const maxLoad = Math.max(1, ...d.people.map((p) => p.overdue + p.dueWeek));
  const onTimeOk = (h.onTime.current ?? 100) >= TARGET;
  const weekLabel = (w: { start: string }) => shortDay(w.start);
  const dateLine = new Date(`${d.today}T00:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  return (
    <>
      <TopShell route={{ kind: 'company' }} title="Krona at a glance" />
      <div className="content">
        <div className="dash dash--wide">
          <p className="dash__lead">
            {dateLine}. {h.onTime.current === null ? 'No due work closed in the last 30 days yet.' : onTimeOk ? `Delivery is on target: ${h.onTime.current}% on time.` : `Delivery is below target: ${h.onTime.current}% on time against ${TARGET}%.`}{' '}
            {d.attention.length ? `${d.attention.length} ${d.attention.length === 1 ? 'thing needs' : 'things need'} you.` : 'Nothing needs you today.'}
          </p>

          <div className="kpis">
            <div className={cx('kpi', !onTimeOk && 'kpi--warn')}>
              <span className="kpi__k">On time, last 30 days</span>
              <b className="kpi__v">{h.onTime.current ?? '–'}{h.onTime.current !== null && <small>%</small>}</b>
              <Change now={h.onTime.current} before={h.onTime.previous} better="up" unit=" pts" />
            </div>
            <div className={cx('kpi', !!h.overdue.current && 'kpi--warn')}>
              <span className="kpi__k">Overdue now</span>
              <b className="kpi__v">{h.overdue.current}</b>
              <span className="kpi__d">{h.dueThisWeek.current} more due this week</span>
            </div>
            <div className="kpi">
              <span className="kpi__k">Finished this week</span>
              <b className="kpi__v">{h.throughput.current}</b>
              <Change now={h.throughput.current} before={h.throughput.previous} better="up" />
            </div>
            <div className="kpi">
              <span className="kpi__k">Days from start to done</span>
              <b className="kpi__v">{h.cycleDays.current === null ? '–' : Math.round(h.cycleDays.current * 10) / 10}</b>
              <Change now={h.cycleDays.current === null ? null : Math.round(h.cycleDays.current * 10) / 10} before={h.cycleDays.previous === null || h.cycleDays.previous === undefined ? null : Math.round(h.cycleDays.previous * 10) / 10} better="down" unit=" days" />
            </div>
            <div className="kpi">
              <span className="kpi__k">Hours tracked this week</span>
              <b className="kpi__v">{h.hours.current}</b>
              <span className="kpi__d">{h.hours.utilisation === null ? 'No one tracked time yet' : `${h.hours.utilisation}% of a 40-hour week per person`}</span>
            </div>
            <div className="kpi">
              <span className="kpi__k">Team active this week</span>
              <b className="kpi__v">{h.activeTeam.current}<small> of {h.activeTeam.of}</small></b>
              <span className="kpi__d">{d.adoption.notJoined ? `${d.adoption.notJoined} invited, not joined yet` : 'Everyone has joined'}</span>
            </div>
          </div>

          <section className="panel attn">
            <header className="panel__h"><h2>Needs your attention</h2><span className="panel__meta">Worst first</span></header>
            {!d.attention.length && <p className="panel__empty">Nothing is overdue, stuck or waiting too long. Good week.</p>}
            {d.attention.map((a, i) => {
              const open = openItem === i;
              const expandable = a.taskIds.length > 0;
              const client = a.clientId ? d.clients.find((c) => c.id === a.clientId) : undefined;
              return (
                <div key={i} className={cx('attn__item', `attn__item--${a.severity}`)}>
                  <button
                    className="attn__row"
                    aria-expanded={expandable ? open : undefined}
                    onClick={() => (expandable ? setOpenItem(open ? null : i) : client ? goClient(client.id, client.kind) : a.personId ? goPerson(a.personId) : undefined)}
                  >
                    {a.severity === 'high' ? <CircleAlert className="ic" /> : <AlertTriangle className="ic" />}
                    <span className="attn__txt">
                      <b>{a.title}</b>
                      <span>{a.detail}</span>
                    </span>
                    {expandable ? (open ? <ChevronDown className="ic" /> : <ChevronRight className="ic" />) : <ChevronRight className="ic" />}
                  </button>
                  {open && (
                    <div className="attn__tasks">
                      {tasks(a.taskIds).slice(0, 10).map((t) => <TaskLine key={t.id} t={t} />)}
                      {a.taskIds.length > 10 && <p className="panel__sub">And {a.taskIds.length - 10} more</p>}
                    </div>
                  )}
                </div>
              );
            })}
          </section>

          <section className="panel">
            <header className="panel__h">
              <h2>Clients</h2>
              {d.clientsSpaceFound && (
                <span className="panel__meta">
                  <span className="hdot hdot--red" /> {counts.red} at risk <span className="hdot hdot--amber" /> {counts.amber} to watch <span className="hdot hdot--green" /> {counts.green} on track
                </span>
              )}
            </header>
            {!d.clientsSpaceFound ? (
              <p className="panel__empty">Make a space called “Clients”, with a folder or list per client, and client health shows up here.</p>
            ) : (
              <div className="tbl-wrap">
                <table className="tbl">
                  <thead>
                    <tr>
                      <th>Client</th>
                      <th className="num"><button onClick={() => setClientSort('open')} className={cx(clientSort === 'open' && 'is-on')}>Open</button></th>
                      <th className="num">Overdue</th>
                      <th>Due this month, done</th>
                      <th className="num">Waiting on client</th>
                      <th className="num hide-md"><button onClick={() => setClientSort('hours')} className={cx(clientSort === 'hours' && 'is-on')}>Hours, 30 days</button></th>
                      <th className="hide-md">Next deadline</th>
                      <th className="hide-md">Main person</th>
                    </tr>
                  </thead>
                  <tbody>
                    {clients.map((c) => (
                      <tr key={c.id} onClick={() => goClient(c.id, c.kind)}>
                        <td>
                          <span className="client">
                            <span className={cx('hdot', `hdot--${c.health}`)} title={HEALTH_LABEL[c.health]} />
                            <span className="client__n">{c.name}</span>
                            <span className={cx('hlabel', `hlabel--${c.health}`)}>{HEALTH_LABEL[c.health]}</span>
                            {c.quiet && <span className="hlabel">Quiet 2 weeks</span>}
                          </span>
                        </td>
                        <td className="num">{c.open}</td>
                        <td className={cx('num', c.overdue > 0 && 'is-bad')}>{c.overdue}{c.overdue > 0 && <small> · {c.overduePct}%</small>}</td>
                        <td>
                          {c.progress === null ? <span className="muted">Nothing due</span> : (
                            <span className="prog"><span className="prog__t"><i style={{ width: `${c.progress}%` }} /></span><span>{c.progress}%</span></span>
                          )}
                        </td>
                        <td className="num">{c.waitingOnClient || <span className="muted">0</span>}</td>
                        <td className="num hide-md">{c.minutes30 ? Math.round(c.minutes30 / 6) / 10 : <span className="muted">0</span>}</td>
                        <td className="hide-md">{c.next ? <span className="nextd"><b>{shortDay(c.next.due)}</b> {c.next.name}</span> : <span className="muted">None set</span>}</td>
                        <td className="hide-md">{c.lead ? c.lead.name.split(' ')[0] : <span className="muted">No one</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <div className="dash__trio">
            <section className="panel">
              <header className="panel__h"><h2>Tasks finished per week</h2></header>
              <Bars label="Tasks finished per week, last 8 weeks" data={d.trends.map((w) => ({ label: weekLabel(w), value: w.closed, tip: `${shortDay(w.start)} – ${shortDay(w.end)} · ${w.created} new tasks` }))} />
            </section>
            <section className="panel">
              <header className="panel__h"><h2>On time per week</h2></header>
              <RateLine label="Share of tasks finished on time per week" target={TARGET} data={d.trends.map((w) => ({ label: weekLabel(w), value: w.onTime, tip: `${shortDay(w.start)} – ${shortDay(w.end)}` }))} />
            </section>
            <section className="panel">
              <header className="panel__h"><h2>Hours tracked per week</h2></header>
              <Bars label="Hours tracked per week" format={(n) => fmtMinutes(n)} data={d.trends.map((w) => ({ label: weekLabel(w), value: w.minutes, tip: `${shortDay(w.start)} – ${shortDay(w.end)}` }))} />
            </section>
          </div>

          <section className="panel">
            <header className="panel__h">
              <h2>Team</h2>
              <span className="panel__meta"><span className="lg lg--over" /> overdue <span className="lg lg--week" /> due this week</span>
            </header>
            <div className="tbl-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Person</th>
                    <th>Workload</th>
                    <th className="num">Open</th>
                    <th className="num">On time, 30 days</th>
                    <th className="num">Finished, 7 days</th>
                    <th className="num hide-md">Hours, 7 days</th>
                    <th className="hide-md">Last seen</th>
                  </tr>
                </thead>
                <tbody>
                  {d.people.map((p) => {
                    const m = s.members.find((x) => x.id === p.id);
                    return (
                      <tr key={p.id} onClick={() => goPerson(p.id)}>
                        <td>
                          <span className="person">
                            <Avatar m={m} size="sm" />
                            <span className="person__n">{p.name}<small>{p.title}</small></span>
                            {p.load === 'over' && <span className="hlabel hlabel--red">Overloaded</span>}
                            {p.load === 'free' && <span className="hlabel">Free</span>}
                          </span>
                        </td>
                        <td><SplitBar max={maxLoad} parts={[{ value: p.overdue, cls: 'split--over', label: 'overdue' }, { value: p.dueWeek, cls: 'split--week', label: 'due this week' }]} /></td>
                        <td className="num">{p.open}</td>
                        <td className={cx('num', p.onTime30 !== null && p.onTime30 < TARGET && 'is-bad')}>{p.onTime30 === null ? <span className="muted">–</span> : `${p.onTime30}%`}</td>
                        <td className="num">{p.closed7}</td>
                        <td className="num hide-md">{p.minutes7 ? fmtMinutes(p.minutes7) : <span className="muted">None</span>}</td>
                        <td className="hide-md muted">{p.lastActiveAt ? timeAgo(p.lastActiveAt) : 'Never'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <div className="dash__trio">
            <section className="panel">
              <header className="panel__h"><h2>Client experience</h2><span className="panel__meta">Last 30 days</span></header>
              <dl className="facts">
                <dt>Time to answer a client comment</dt>
                <dd>{d.clientExperience.medianResponseHours === null ? '–' : `${d.clientExperience.medianResponseHours} h`}<small>{d.clientExperience.replies ? `typical, over ${d.clientExperience.replies} replies` : 'no client comments yet'}</small></dd>
                <dt>Client comments with no reply after a day</dt>
                <dd className={cx(d.clientExperience.unanswered > 0 && 'is-bad')}>{d.clientExperience.unanswered}</dd>
                <dt>Tasks waiting on a client</dt>
                <dd>{d.clientExperience.waitingOnClient}<small>{d.clientExperience.waitingDays === null ? '' : `waiting ${Math.round(d.clientExperience.waitingDays)} days typically`}</small></dd>
                <dt>Revision rounds</dt>
                <dd>{d.clients.reduce((n, c) => n + c.revisions30, 0)}<small>sent back from review</small></dd>
              </dl>
            </section>
            <section className="panel">
              <header className="panel__h"><h2>Delivery health</h2></header>
              <dl className="facts">
                <dt>Overdue by age</dt>
                <dd>{d.delivery.overdueAge.d1to3} · {d.delivery.overdueAge.d4to14} · <span className={cx(d.delivery.overdueAge.over14 > 0 && 'is-bad')}>{d.delivery.overdueAge.over14}</span><small>1–3 days · 4–14 days · over 2 weeks</small></dd>
                <dt>In progress with no update for 2 weeks</dt>
                <dd className={cx(d.delivery.stuck > 0 && 'is-bad')}>{d.delivery.stuck}<small>of {d.delivery.inProgress} in progress</small></dd>
                <dt>Due dates pushed later</dt>
                <dd>{d.delivery.slipped30}<small>tasks, last 30 days</small></dd>
                <dt>Reopened after done</dt>
                <dd>{d.delivery.reopened30}</dd>
                <dt>Rush jobs</dt>
                <dd>{d.delivery.unplanned30}<small>created with 2 days or less to deliver</small></dd>
              </dl>
            </section>
            <section className="panel">
              <header className="panel__h"><h2>How K-OS is used</h2></header>
              <dl className="facts">
                <dt>People active this week</dt>
                <dd>{d.adoption.active7}<small>of {d.adoption.team}</small></dd>
                <dt>People tracking time</dt>
                <dd>{d.adoption.trackingTime}<small>of {d.adoption.team}, this week</small></dd>
                <dt>Open tasks with no one assigned</dt>
                <dd className={cx(d.adoption.noAssignee > 0 && 'is-bad')}>{d.adoption.noAssignee}</dd>
                <dt>Open tasks with no due date</dt>
                <dd>{d.adoption.noDueDate}</dd>
              </dl>
            </section>
          </div>
        </div>
      </div>
    </>
  );
}
