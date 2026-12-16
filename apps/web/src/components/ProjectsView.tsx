import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Briefcase, Check, Plus, Trash2, Lock, ExternalLink, Upload, Users, AlertTriangle, FileSpreadsheet } from 'lucide-react';
import { useStore, useMe } from '../store';
import { del, get, patch, post, put } from '../lib/api';
import { TopShell } from './LocationView';
import { Modal } from './ui';
import { cx } from '../lib/util';
import { DIVISIONS } from '../types';
import type { Brief, BudgetBlock, BudgetLine, CosPreview, Project, ProjectSummary } from '../types';

/* ---------- small helpers ---------- */

const rp = (n: number) => 'Rp ' + Math.round(n).toLocaleString('en-US');
const num = (n: number) => Math.round(n).toLocaleString('en-US');
/** Millions with one decimal: 120.5 for Rp 120,500,000. */
const mil = (n: number) => (Math.round(n / 1e5) / 10).toLocaleString('en-US', { maximumFractionDigits: 1 });
/** "4.500.000", "4,500,000" and "4500000" are all 4,500,000: rupiah have no decimals. */
const parseRp = (s: string) => Number(String(s).replace(/[^\d]/g, '')) || 0;
const monthName = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return y && m ? new Date(y, m - 1, 1).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }) : ym;
};
const endMonth = (ym: string, months: number) => {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m) return '';
  const d = new Date(y, m - 1 + Math.max(1, months) - 1, 1);
  return d.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
};
const day = (d: string | null) => (d ? new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const rid = () => Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);

const STAGE: Record<Project['stage'], { label: string; tone: string }> = {
  brief: { label: 'Brief in progress', tone: 'warn' },
  kickoff: { label: 'Waiting for kickoff', tone: 'warn' },
  running: { label: 'Running', tone: 'good' },
  closed: { label: 'Closed', tone: 'quiet' },
};
const BUDGET: Record<Project['budgetStatus'], { label: string; tone: string }> = {
  draft: { label: 'Budget draft', tone: 'warn' },
  submitted: { label: 'Budget waiting for approval', tone: 'warn' },
  locked: { label: 'Budget locked', tone: 'good' },
};
const BLOCKS: { id: BudgetBlock; label: string }[] = [
  { id: 'team', label: 'Team deployment' },
  { id: 'variable', label: 'Variable cost' },
  { id: 'fixed', label: 'Fixed / operational cost' },
  { id: 'indirect', label: 'Indirect roles' },
];

function Tag({ tone, children }: { tone: string; children: ReactNode }) {
  return <span className={cx('pj-tag', `pj-tag--${tone}`)}>{children}</span>;
}

/** Everyone who can be put on a project: members and guests (many of the team are guests), not removed people. */
function usePeople() {
  const members = useStore((s) => s.members);
  return useMemo(() => members.filter((m) => m.status !== 'removed').sort((a, b) => a.name.localeCompare(b.name)), [members]);
}

/** Who is in which division. Read once from the projects list and shared by every picker. */
let divisionCache: Record<string, string> | null = null;
let divisionWait: Promise<Record<string, string>> | null = null;
const divisionListeners = new Set<(d: Record<string, string>) => void>();
function setDivisionCache(d: Record<string, string>) {
  divisionCache = d;
  divisionListeners.forEach((fn) => fn(d));
}
function useDivisions() {
  const [d, setD] = useState<Record<string, string>>(divisionCache ?? {});
  useEffect(() => {
    divisionListeners.add(setD);
    if (!divisionCache) {
      divisionWait ??= get<{ divisions: Record<string, string> }>('/api/projects').then((r) => r.divisions ?? {}, () => ({}));
      void divisionWait.then((x) => { divisionWait = null; setDivisionCache(x); });
    }
    return () => void divisionListeners.delete(setD);
  }, []);
  return d;
}

/** The pickers: BD lead from Business Development, executing lead from Project and Account Management. */
const BD_DIVISIONS = ['Business Development'];
const LEAD_DIVISIONS = ['Project Management', 'Account Management'];
const teamDivisions = (team: string) => {
  const d = DIVISIONS.find((x) => x.toLowerCase() === team.trim().toLowerCase());
  return d ? [d] : undefined;
};
function useName() {
  const members = useStore((s) => s.members);
  return (id: string | null | undefined) => (id ? members.find((m) => m.id === id)?.name ?? 'Someone' : '—');
}

function PersonSelect({ value, onChange, label, empty = 'Nobody yet', divisions }: { value: string | null; onChange: (v: string | null) => void; label: string; empty?: string; divisions?: string[] }) {
  const people = usePeople();
  const div = useDivisions();
  // Only people in these divisions; if nobody has been put in them yet, everyone, so the picker is never empty.
  const inDiv = divisions ? people.filter((m) => divisions.includes(div[m.id] ?? '')) : people;
  const list = inDiv.length ? inDiv : people;
  const current = value && !list.some((m) => m.id === value) ? people.find((m) => m.id === value) : undefined;
  return (
    <select aria-label={label} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{empty}</option>
      {current && <option value={current.id}>{current.name}</option>}
      {list.map((m) => (
        <option key={m.id} value={m.id}>{m.name}{m.role === 'guest' ? ' (guest)' : ''}</option>
      ))}
    </select>
  );
}

/* ---------- the list ---------- */

interface ListResult {
  projects: ProjectSummary[];
  canCreate: boolean;
  canManageMoneyList: boolean;
  divisions: Record<string, string>;
}

export function ProjectsView() {
  const s = useStore();
  const [data, setData] = useState<ListResult | null>(null);
  const [err, setErr] = useState('');
  const [creating, setCreating] = useState(false);
  const [money, setMoney] = useState(false);
  const [divs, setDivs] = useState(false);
  const load = () =>
    get<ListResult>('/api/projects').then(
      (r) => {
        setData(r);
        setDivisionCache(r.divisions ?? {});
      },
      (e) => setErr((e as Error).message),
    );
  useEffect(() => {
    void load();
  }, []);

  return (
    <>
      <TopShell
        route={{ kind: 'projects' }}
        title="Client projects"
        actions={
          <>
            {data?.canManageMoneyList && <button className="btn btn--quiet" onClick={() => setDivs(true)}><Users className="ic" /> Divisions</button>}
            {data?.canManageMoneyList && <button className="btn btn--quiet" onClick={() => setMoney(true)}><Lock className="ic" /> Who sees money</button>}
            {data?.canCreate && <button className="btn btn--primary" onClick={() => setCreating(true)}><Plus className="ic" /> New project</button>}
          </>
        }
      />
      <div className="content">
        <div className="pj">
          <p className="pj__intro">Signed deals handed from BD to the executing team: the brief, kickoff confirmations and the budget. You see the projects you lead or work on.</p>
          {err && <p className="auth__err">{err}</p>}
          {data && !data.projects.length && (
            <div className="empty">
              <Briefcase className="ic" style={{ width: 28, height: 28 }} />
              <h3>No client projects for you yet</h3>
              <p>{data.canCreate ? 'Start one when a client signs a quotation.' : 'A project appears here when BD hands one over to you or your team.'}</p>
            </div>
          )}
          {data && data.projects.length > 0 && (
            <div className="pj-tbl-wrap">
              <table className="tbl pj-list">
                <thead>
                  <tr>
                    <th>Project</th>
                    <th>Type</th>
                    <th>Period</th>
                    <th>Kickoff</th>
                    <th>Stage</th>
                    <th className="num">Teams confirmed</th>
                    <th className="num">Open gaps</th>
                    <th>Budget</th>
                  </tr>
                </thead>
                <tbody>
                  {data.projects.map((p) => (
                    <tr key={p.id} onClick={() => s.navigate({ kind: 'project', id: p.id })}>
                      <td>
                        <button className="pj-link" onClick={(e) => { e.stopPropagation(); s.navigate({ kind: 'project', id: p.id }); }}>{p.name}</button>
                        <div className="muted pj-sub">{p.client}</div>
                      </td>
                      <td>{p.kind === 'retainer' ? `Retainer · ${p.months} mo` : 'One-off'}</td>
                      <td>{monthName(p.startMonth)}{p.kind === 'retainer' && p.months > 1 ? ` – ${endMonth(p.startMonth, p.months)}` : ''}</td>
                      <td>{p.kickoffDate ? day(p.kickoffDate) : '—'}</td>
                      <td><Tag tone={STAGE[p.stage].tone}>{STAGE[p.stage].label}</Tag></td>
                      <td className="num">{p.confirmed} of {p.teams}</td>
                      <td className={cx('num', p.openGaps > 0 && 'is-bad')}>{p.openGaps}</td>
                      <td><Tag tone={BUDGET[p.budgetStatus].tone}>{BUDGET[p.budgetStatus].label}</Tag></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
      {creating && <NewProject onClose={() => setCreating(false)} onDone={(id) => { setCreating(false); s.navigate({ kind: 'project', id }); }} />}
      {money && <MoneyList onClose={() => setMoney(false)} />}
      {divs && <Divisions onClose={() => { setDivs(false); void load(); }} />}
    </>
  );
}

function NewProject({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const s = useStore();
  const [f, setF] = useState({ client: '', name: '', kind: 'retainer', startMonth: new Date().toISOString().slice(0, 7), months: '6', kickoffDate: '', execLeadId: null as string | null, qNo: '', qVer: '', qDate: '', qAmount: '', vat: '11' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k: keyof typeof f) => (v: string | null) => setF((x) => ({ ...x, [k]: v }));
  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await post<{ id: string }>('/api/projects', {
        client: f.client,
        name: f.name,
        kind: f.kind,
        startMonth: f.startMonth,
        months: f.kind === 'oneoff' ? 1 : Number(f.months),
        kickoffDate: f.kickoffDate,
        execLeadId: f.execLeadId,
        quote: { number: f.qNo, version: f.qVer, date: f.qDate, amount: parseRp(f.qAmount), vatRate: Number(f.vat) },
      });
      s.toast('Project created');
      onDone(r.id);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="New client project"
      sub="One project per signed quotation. The amount is visible only to management, Finance and the BD lead."
      wide
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--quiet" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" disabled={busy || !f.client.trim() || !f.name.trim()} onClick={save}>Create project</button>
        </>
      }
    >
      <div className="pj-form">
        <div className="row2">
          <label className="fl"><span>Client</span><input type="text" value={f.client} onChange={(e) => set('client')(e.target.value)} placeholder="Client or group name" /></label>
          <label className="fl"><span>Project</span><input type="text" value={f.name} onChange={(e) => set('name')(e.target.value)} placeholder="Brand or campaign" /></label>
        </div>
        <div className="row2">
          <label className="fl"><span>Type</span>
            <select value={f.kind} onChange={(e) => set('kind')(e.target.value)}>
              <option value="retainer">Monthly retainer</option>
              <option value="oneoff">One-off project</option>
            </select>
          </label>
          <label className="fl"><span>Executing lead</span><PersonSelect label="Executing lead" divisions={LEAD_DIVISIONS} value={f.execLeadId} onChange={set('execLeadId')} /></label>
        </div>
        <div className="row3">
          <label className="fl"><span>Start month</span><input type="month" value={f.startMonth} onChange={(e) => set('startMonth')(e.target.value)} /></label>
          {f.kind === 'retainer' && <label className="fl"><span>Months</span><input type="number" min={1} max={60} value={f.months} onChange={(e) => set('months')(e.target.value)} /></label>}
          <label className="fl"><span>Kickoff date</span><input type="date" value={f.kickoffDate} onChange={(e) => set('kickoffDate')(e.target.value)} /></label>
        </div>
        <h3 className="pj-form__h">Signed quotation</h3>
        <div className="row3">
          <label className="fl"><span>Quote number</span><input type="text" value={f.qNo} onChange={(e) => set('qNo')(e.target.value)} placeholder="0001A01012027" /></label>
          <label className="fl"><span>Version</span><input type="text" value={f.qVer} onChange={(e) => set('qVer')(e.target.value)} placeholder="A" /></label>
          <label className="fl"><span>Signed on</span><input type="date" value={f.qDate} onChange={(e) => set('qDate')(e.target.value)} /></label>
        </div>
        <div className="row2">
          <label className="fl"><span>Amount before VAT (Rp)</span><input type="text" inputMode="numeric" value={f.qAmount} onChange={(e) => set('qAmount')(e.target.value)} placeholder="100,000,000" /></label>
          <label className="fl"><span>VAT %</span><input type="number" min={0} max={50} value={f.vat} onChange={(e) => set('vat')(e.target.value)} /></label>
        </div>
        {err && <p className="auth__err">{err}</p>}
      </div>
    </Modal>
  );
}

function MoneyList({ onClose }: { onClose: () => void }) {
  const s = useStore();
  const people = usePeople();
  const [ids, setIds] = useState<string[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    get<{ moneyViewers: string[] }>('/api/projects/settings').then((r) => setIds(r.moneyViewers), (e) => setErr((e as Error).message));
  }, []);
  const save = async () => {
    try {
      await put('/api/projects/settings', { moneyViewers: ids });
      s.toast('Saved');
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <Modal
      title="Who sees money"
      sub="Owners and admins always see quotation prices and margins. Add Finance and BD here: they also can start projects. A project's BD lead sees its own quotation."
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--quiet" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" disabled={!ids} onClick={save}>Save</button>
        </>
      }
    >
      {err && <p className="auth__err">{err}</p>}
      <div className="pj-checks">
        {ids &&
          people
            .filter((m) => m.role === 'member')
            .map((m) => (
              <label key={m.id} className="pj-check">
                <input type="checkbox" checked={ids.includes(m.id)} onChange={(e) => setIds(e.target.checked ? [...ids, m.id] : ids.filter((x) => x !== m.id))} />
                {m.name}
                {m.title ? <span className="muted"> · {m.title}</span> : null}
              </label>
            ))}
      </div>
    </Modal>
  );
}

function Divisions({ onClose }: { onClose: () => void }) {
  const s = useStore();
  const people = usePeople();
  const [map, setMap] = useState<Record<string, string> | null>(null);
  const [q, setQ] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    get<{ divisions: Record<string, string> }>('/api/projects/settings').then((r) => setMap(r.divisions ?? {}), (e) => setErr((e as Error).message));
  }, []);
  const save = async () => {
    setBusy(true);
    try {
      const r = await put<{ divisions: Record<string, string> }>('/api/projects/settings', { divisions: map });
      setDivisionCache(r.divisions);
      s.toast('Divisions saved');
      onClose();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  const shown = people.filter((m) => !q.trim() || m.name.toLowerCase().includes(q.trim().toLowerCase()) || (map?.[m.id] ?? '').toLowerCase().includes(q.trim().toLowerCase()));
  const counts = DIVISIONS.map((d) => [d, Object.values(map ?? {}).filter((x) => x === d).length] as const).filter(([, n]) => n > 0);
  return (
    <Modal
      title="Divisions"
      sub="Put each person in their division. The people pickers follow it: BD lead lists Business Development, executing lead lists Project Management and Account Management, and each kickoff team lists its own division."
      wide
      onClose={onClose}
      footer={
        <>
          <span className="muted pj-small" style={{ marginRight: 'auto' }}>{counts.map(([d, n]) => `${d} ${n}`).join(' · ') || 'Nobody placed yet'}</span>
          <button className="btn btn--quiet" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" disabled={!map || busy} onClick={save}>Save</button>
        </>
      }
    >
      {err && <p className="auth__err">{err}</p>}
      <input className="pj-in" style={{ height: 38, marginBottom: 12 }} aria-label="Find a person" placeholder="Find a person or division" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="pj-divs">
        {map &&
          shown.map((m) => (
            <label key={m.id} className="pj-div">
              <span>{m.name}<span className="muted pj-sub">{m.role === 'guest' ? 'Guest' : m.role === 'member' ? 'Member' : m.role === 'admin' ? 'Admin' : 'Owner'} · {m.email}</span></span>
              <select aria-label={`Division of ${m.name}`} value={map[m.id] ?? ''} onChange={(e) => setMap((x) => { const n = { ...x }; if (e.target.value) n[m.id] = e.target.value; else delete n[m.id]; return n; })}>
                <option value="">No division</option>
                {DIVISIONS.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </label>
          ))}
      </div>
    </Modal>
  );
}

/* ---------- one project ---------- */

type Tab = 'brief' | 'kickoff' | 'budget' | 'history';

export function ProjectView({ id }: { id: string }) {
  const [p, setP] = useState<Project | null>(null);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState<Tab>('brief');
  const load = () => get<Project>(`/api/projects/${id}`).then(setP, (e) => setErr((e as Error).message));
  useEffect(() => {
    void load();
  }, [id]);

  if (!p)
    return (
      <>
        <TopShell route={{ kind: 'project', id }} title="Client project" />
        <div className="content"><div className="pj">{err ? <p className="auth__err">{err}</p> : <p className="muted">Loading…</p>}</div></div>
      </>
    );

  const tabs: { id: Tab; label: string; extra?: string }[] = [
    { id: 'brief', label: 'Brief' },
    { id: 'kickoff', label: 'Kickoff', extra: `${p.confirmed}/${p.teams}` },
    { id: 'budget', label: 'Budget' },
    { id: 'history', label: 'History' },
  ];
  return (
    <>
      <TopShell route={{ kind: 'project', id }} title={p.name}>
        <div className="pj-head">
          <div className="pj-head__tags">
            <span className="muted">{p.client}</span>
            <Tag tone="quiet">{p.kind === 'retainer' ? `Retainer · ${p.months} months · ${monthName(p.startMonth)} – ${endMonth(p.startMonth, p.months)}` : `One-off · ${monthName(p.startMonth)}`}</Tag>
            {p.kickoffDate && <Tag tone="warn">Kickoff {day(p.kickoffDate)}</Tag>}
            <Tag tone={STAGE[p.stage].tone}>{STAGE[p.stage].label}</Tag>
            <Tag tone={BUDGET[p.budgetStatus].tone}>{BUDGET[p.budgetStatus].label}</Tag>
          </div>
          <nav className="tabs" role="tablist">
            {tabs.map((t) => (
              <button key={t.id} role="tab" aria-selected={tab === t.id} className={cx('tab', tab === t.id && 'is-on')} onClick={() => setTab(t.id)}>
                {t.label} {t.extra && <span className="muted">{t.extra}</span>}
              </button>
            ))}
          </nav>
        </div>
      </TopShell>
      <div className="content">
        <div className="pj">
          <Stepper p={p} />
          {tab === 'brief' && <BriefTab p={p} reload={load} />}
          {tab === 'kickoff' && <KickoffTab p={p} reload={load} />}
          {tab === 'budget' && <BudgetTab p={p} reload={load} />}
          {tab === 'history' && <HistoryTab p={p} />}
        </div>
      </div>
    </>
  );
}

function Stepper({ p }: { p: Project }) {
  const steps = [
    { label: 'Brief handed over', done: p.stage !== 'brief', note: p.stage === 'brief' ? 'BD is writing the brief' : 'Done' },
    { label: 'Budget locked', done: p.budgetStatus === 'locked', note: p.budgetStatus === 'locked' ? 'Approved' : p.budgetStatus === 'submitted' ? 'Waiting for management' : 'Draft' },
    { label: 'Kickoff confirmed', done: p.stage === 'running' || p.stage === 'closed', note: `${p.confirmed} of ${p.teams} teams` },
    { label: 'Running monthly', done: p.stage === 'closed', note: p.stage === 'running' ? 'In progress' : p.stage === 'closed' ? 'Closed' : 'Not yet' },
  ];
  return (
    <ol className="pj-steps" aria-label="Handover stages">
      {steps.map((st, i) => (
        <li key={i} className={cx(st.done && 'is-done')}>
          <span className="pj-steps__n">{st.done ? <Check className="ic" /> : i + 1}</span>
          <span><b>{st.label}</b><small>{st.note}</small></span>
        </li>
      ))}
    </ol>
  );
}

/* ---------- editable rows ---------- */

interface Col<T> {
  key: keyof T & string;
  label: string;
  width?: string;
  type?: 'text' | 'check';
  placeholder?: string;
}

function Rows<T extends { id: string }>({ rows, cols, edit, onChange, blank, addLabel }: { rows: T[]; cols: Col<T>[]; edit: boolean; onChange: (r: T[]) => void; blank: () => T; addLabel: string }) {
  if (!edit && !rows.length) return <p className="muted pj-none">Nothing yet.</p>;
  return (
    <div className="pj-tbl-wrap">
      <table className="tbl pj-rows">
        <thead>
          <tr>
            {cols.map((c) => <th key={c.key} style={c.width ? { width: c.width } : undefined}>{c.label}</th>)}
            {edit && <th style={{ width: 40 }}><span className="sr-only">Remove</span></th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id}>
              {cols.map((c) => (
                <td key={c.key}>
                  {c.type === 'check' ? (
                    <input type="checkbox" aria-label={c.label} disabled={!edit} checked={!!r[c.key]} onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, [c.key]: e.target.checked } : x)))} />
                  ) : edit ? (
                    <input className="pj-in" aria-label={c.label} value={String(r[c.key] ?? '')} placeholder={c.placeholder} onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, [c.key]: e.target.value } : x)))} />
                  ) : c.key === 'url' ? (
                    <a href={String(r[c.key])} target="_blank" rel="noreferrer">{String(r[c.key])} <ExternalLink className="ic pj-ext" /></a>
                  ) : (
                    String(r[c.key] ?? '')
                  )}
                </td>
              ))}
              {edit && (
                <td>
                  <button className="icon-btn" aria-label="Remove row" onClick={() => onChange(rows.filter((_, j) => j !== i))}><Trash2 className="ic" /></button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {edit && <button className="btn btn--quiet pj-add" onClick={() => onChange([...rows, blank()])}><Plus className="ic" /> {addLabel}</button>}
    </div>
  );
}

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="panel pj-sec">
      <div className="panel__h"><h2>{title}</h2>{aside}</div>
      {children}
    </section>
  );
}

/* ---------- brief ---------- */

function BriefTab({ p, reload }: { p: Project; reload: () => void }) {
  const s = useStore();
  const name = useName();
  const spaces = useStore((x) => x.spaces);
  const edit = p.can.editBrief;
  const [b, setB] = useState<Brief>(p.brief);
  const [d, setD] = useState({ client: p.client, name: p.name, startMonth: p.startMonth, months: String(p.months), kickoffDate: p.kickoffDate ?? '', bdLeadId: p.bdLeadId, execLeadId: p.execLeadId, spaceId: p.spaceId ?? '' });
  const [q, setQ] = useState(p.quote ? { number: p.quote.number, version: p.quote.version, date: p.quote.date, amount: p.quote.amount ? num(p.quote.amount) : '', vatRate: String(p.quote.vatRate) } : null);
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(b) !== JSON.stringify(p.brief) || d.client !== p.client || d.name !== p.name || d.startMonth !== p.startMonth || d.months !== String(p.months) || d.kickoffDate !== (p.kickoffDate ?? '') || d.bdLeadId !== p.bdLeadId || d.execLeadId !== p.execLeadId || d.spaceId !== (p.spaceId ?? '') || (!!q && !!p.quote && (q.number !== p.quote.number || q.version !== p.quote.version || q.date !== p.quote.date || parseRp(q.amount) !== p.quote.amount || Number(q.vatRate) !== p.quote.vatRate));

  const save = async () => {
    setBusy(true);
    try {
      await patch(`/api/projects/${p.id}`, {
        ...d,
        months: p.kind === 'oneoff' ? 1 : Number(d.months),
        brief: b,
        ...(q ? { quote: { ...q, amount: parseRp(q.amount), vatRate: Number(q.vatRate) } } : {}),
      });
      s.toast('Brief saved');
      reload();
    } catch (e) {
      s.toast((e as Error).message);
    }
    setBusy(false);
  };
  const handOver = async () => {
    try {
      await post(`/api/projects/${p.id}/ready`);
      s.toast('Handed over. Team leads can now confirm.');
      reload();
    } catch (e) {
      s.toast((e as Error).message);
    }
  };
  const remove = async () => {
    const typed = prompt(`Delete ${p.name} with its brief, kickoff, gaps, budget and history? This cannot be undone.\n\nType the project name to confirm:`);
    if (typed === null) return;
    if (typed.trim() !== p.name.trim()) {
      s.toast('The name did not match. Nothing was deleted.');
      return;
    }
    try {
      await del(`/api/projects/${p.id}`);
      s.navigate({ kind: 'projects' });
    } catch (e) {
      s.toast((e as Error).message);
    }
  };

  const setStage = async (stage: 'running' | 'closed') => {
    if (stage === 'closed' && !confirm(`Close ${p.name}? It stays in the list as closed, and you can reopen it.`)) return;
    try {
      await patch(`/api/projects/${p.id}`, { stage });
      s.toast(stage === 'closed' ? 'Project closed' : 'Project reopened');
      reload();
    } catch (e) {
      s.toast((e as Error).message);
    }
  };

  return (
    <div className="pj-stack">
      {edit && (
        <div className="pj-bar">
          <span className="muted">{dirty ? 'You have unsaved changes.' : p.stage === 'brief' ? 'When the brief is complete, hand it over so the team leads can confirm.' : 'Changes to the brief are recorded in History.'}</span>
          <div className="pp__acts">
            {p.can.admin && <button className="btn btn--quiet pj-danger" onClick={remove}><Trash2 className="ic" /> Delete project</button>}
            {p.can.admin && p.stage === 'running' && <button className="btn btn--quiet" onClick={() => setStage('closed')}>Close project</button>}
            {p.can.admin && p.stage === 'closed' && <button className="btn btn--quiet" onClick={() => setStage('running')}>Reopen</button>}
            <button className="btn btn--ghost" disabled={!dirty || busy} onClick={save}>Save brief</button>
            {p.stage === 'brief' && <button className="btn btn--primary" disabled={dirty} title={dirty ? 'Save first' : undefined} onClick={handOver}>Hand over for kickoff →</button>}
          </div>
        </div>
      )}

      <div className="pj-two">
        <Section title="Project">
          {edit ? (
            <div className="pj-form">
              <div className="row2">
                <label className="fl"><span>Client</span><input type="text" value={d.client} onChange={(e) => setD({ ...d, client: e.target.value })} /></label>
                <label className="fl"><span>Project</span><input type="text" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} /></label>
              </div>
              <div className="row3">
                <label className="fl"><span>Start month</span><input type="month" value={d.startMonth} onChange={(e) => setD({ ...d, startMonth: e.target.value })} /></label>
                {p.kind === 'retainer' && <label className="fl"><span>Months</span><input type="number" min={1} max={60} value={d.months} onChange={(e) => setD({ ...d, months: e.target.value })} /></label>}
                <label className="fl"><span>Kickoff date</span><input type="date" value={d.kickoffDate} onChange={(e) => setD({ ...d, kickoffDate: e.target.value })} /></label>
              </div>
              <div className="row2">
                <label className="fl"><span>BD lead</span><PersonSelect label="BD lead" divisions={BD_DIVISIONS} value={d.bdLeadId} onChange={(v) => setD({ ...d, bdLeadId: v })} /></label>
                <label className="fl"><span>Executing lead</span><PersonSelect label="Executing lead" divisions={LEAD_DIVISIONS} value={d.execLeadId} onChange={(v) => setD({ ...d, execLeadId: v })} /></label>
              </div>
              <label className="fl"><span>K-OS space for the tasks</span>
                <select value={d.spaceId} onChange={(e) => setD({ ...d, spaceId: e.target.value })}>
                  <option value="">Not linked</option>
                  {spaces.map((sp) => <option key={sp.id} value={sp.id}>{sp.name}</option>)}
                </select>
              </label>
            </div>
          ) : (
            <dl className="pj-facts">
              <dt>BD lead</dt><dd>{name(p.bdLeadId)}</dd>
              <dt>Executing lead</dt><dd>{name(p.execLeadId)}</dd>
              <dt>Kickoff</dt><dd>{day(p.kickoffDate)}</dd>
              <dt>Tasks</dt><dd>{p.spaceId ? <button className="pj-link" onClick={() => s.navigate({ kind: 'space', id: p.spaceId! })}>{spaces.find((x) => x.id === p.spaceId)?.name ?? 'Open space'}</button> : 'Not linked yet'}</dd>
            </dl>
          )}
        </Section>

        {q && (
          <Section title="Signed quotation" aside={<span className="panel__meta"><Lock className="ic" /> Management, Finance and BD only</span>}>
            {edit ? (
              <div className="pj-form">
                <div className="row3">
                  <label className="fl"><span>Quote number</span><input type="text" value={q.number} onChange={(e) => setQ({ ...q, number: e.target.value })} /></label>
                  <label className="fl"><span>Version</span><input type="text" value={q.version} onChange={(e) => setQ({ ...q, version: e.target.value })} /></label>
                  <label className="fl"><span>Signed on</span><input type="date" value={q.date} onChange={(e) => setQ({ ...q, date: e.target.value })} /></label>
                </div>
                <div className="row2">
                  <label className="fl"><span>Amount before VAT (Rp)</span><input type="text" inputMode="numeric" value={q.amount} onChange={(e) => setQ({ ...q, amount: e.target.value })} onBlur={() => setQ({ ...q, amount: q.amount ? num(parseRp(q.amount)) : '' })} /></label>
                  <label className="fl"><span>VAT %</span><input type="number" min={0} max={50} value={q.vatRate} onChange={(e) => setQ({ ...q, vatRate: e.target.value })} /></label>
                </div>
                <p className="muted pj-small">With VAT: {rp(parseRp(q.amount) * (1 + Number(q.vatRate || 0) / 100))}{p.kind === 'retainer' && p.months > 1 ? ` · ${rp(parseRp(q.amount) / p.months)} a month before VAT` : ''}</p>
              </div>
            ) : (
              <dl className="pj-facts">
                <dt>Quote</dt><dd>{p.quote!.number || '—'} {p.quote!.version}</dd>
                <dt>Before VAT</dt><dd>{rp(p.quote!.amount)}</dd>
                <dt>With VAT {p.quote!.vatRate}%</dt><dd>{rp(p.quote!.amount * (1 + p.quote!.vatRate / 100))}</dd>
              </dl>
            )}
          </Section>
        )}
      </div>

      <Section title="Scope">
        {edit ? (
          <textarea className="pj-text" rows={4} value={b.scope} onChange={(e) => setB({ ...b, scope: e.target.value })} placeholder="What Krona delivers for this client, in a few sentences." />
        ) : (
          <p className="pj-scope">{b.scope || <span className="muted">No scope written yet.</span>}</p>
        )}
      </Section>

      <div className="pj-two">
        <Section title="Deliverables">
          <Rows rows={b.deliverables} edit={edit} onChange={(r) => setB({ ...b, deliverables: r })} blank={() => ({ id: rid(), item: '', perMonth: '', total: '' })} addLabel="Add deliverable"
            cols={[{ key: 'item', label: 'Deliverable', width: '56%', placeholder: 'Instagram feed posts' }, { key: 'perMonth', label: 'Per month', placeholder: '8' }, { key: 'total', label: 'Total', placeholder: '48' }]} />
        </Section>
        <Section title="KPI targets">
          <Rows rows={b.kpis} edit={edit} onChange={(r) => setB({ ...b, kpis: r })} blank={() => ({ id: rid(), metric: '', now: '', target: '' })} addLabel="Add KPI"
            cols={[{ key: 'metric', label: 'KPI', width: '50%', placeholder: 'Instagram followers' }, { key: 'now', label: 'Now', placeholder: '1,000' }, { key: 'target', label: 'Target', placeholder: '5,000' }]} />
        </Section>
      </div>

      <div className="pj-two">
        <Section title="Team roles">
          <Rows rows={b.roles} edit={edit} onChange={(r) => setB({ ...b, roles: r })} blank={() => ({ id: rid(), role: '', person: '' })} addLabel="Add role"
            cols={[{ key: 'role', label: 'Role', width: '50%', placeholder: 'Account manager' }, { key: 'person', label: 'Person', placeholder: 'Name' }]} />
        </Section>
        <Section title="From the client">
          <Rows rows={b.checklist} edit={edit} onChange={(r) => setB({ ...b, checklist: r })} blank={() => ({ id: rid(), item: '', done: false })} addLabel="Add item"
            cols={[{ key: 'done', label: 'Received', type: 'check', width: '90px' }, { key: 'item', label: 'Item', placeholder: 'Instagram and TikTok access' }]} />
        </Section>
      </div>

      <Section title="Files and links">
        <Rows rows={b.links} edit={edit} onChange={(r) => setB({ ...b, links: r })} blank={() => ({ id: rid(), label: '', url: '' })} addLabel="Add link"
          cols={[{ key: 'label', label: 'Name', width: '36%', placeholder: 'Signed quotation (PDF)' }, { key: 'url', label: 'Link', placeholder: 'https://drive.google.com/…' }]} />
      </Section>
    </div>
  );
}

/* ---------- kickoff ---------- */

function KickoffTab({ p, reload }: { p: Project; reload: () => void }) {
  const s = useStore();
  const name = useName();
  const me = useMe();
  const [editing, setEditing] = useState(false);
  const [teams, setTeams] = useState(p.kickoff.map((t) => ({ id: t.id, team: t.team, leadId: t.leadId, na: t.status === 'na' })));
  const [gap, setGap] = useState({ role: '', plan: '' });
  const canTeams = p.can.editBrief && (p.stage === 'brief' || p.stage === 'kickoff' || p.can.admin);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      s.toast(ok);
      reload();
    } catch (e) {
      s.toast((e as Error).message);
    }
  };
  const saveTeams = () => run(async () => {
    await put(`/api/projects/${p.id}/teams`, { teams: teams.map((t) => ({ id: t.id, team: t.team, leadId: t.leadId, status: t.na ? 'na' : 'pending' })) });
    setEditing(false);
  }, 'Teams saved');
  const PRESET = DIVISIONS.filter((d) => !['Management', 'Business Development', 'Finance', 'HR', 'Legal', 'Freelancer', 'Vendor'].includes(d));

  return (
    <div className="pj-stack">
      <Section
        title="Kickoff confirmation"
        aside={canTeams && !editing ? <button className="btn btn--ghost" onClick={() => setEditing(true)}>Choose teams</button> : undefined}
      >
        <p className="muted pj-small">Each team lead confirms the handover. There is no reject: a lead who is short of people raises a resource gap below.{p.stage === 'brief' ? ' Confirming opens once BD hands the brief over.' : ''}</p>
        {editing ? (
          <div className="pj-tbl-wrap">
            <table className="tbl pj-rows">
              <thead><tr><th style={{ width: '38%' }}>Team</th><th>Lead</th><th style={{ width: 120 }}>Not needed</th><th style={{ width: 40 }}><span className="sr-only">Remove</span></th></tr></thead>
              <tbody>
                {teams.map((t, i) => (
                  <tr key={t.id}>
                    <td><input className="pj-in" aria-label="Team" list="pj-teams" value={t.team} onChange={(e) => setTeams(teams.map((x, j) => (j === i ? { ...x, team: e.target.value } : x)))} /></td>
                    <td><PersonSelect label="Lead" divisions={teamDivisions(t.team)} value={t.leadId} onChange={(v) => setTeams(teams.map((x, j) => (j === i ? { ...x, leadId: v } : x)))} /></td>
                    <td><input type="checkbox" aria-label="Not needed" checked={t.na} onChange={(e) => setTeams(teams.map((x, j) => (j === i ? { ...x, na: e.target.checked } : x)))} /></td>
                    <td><button className="icon-btn" aria-label="Remove team" onClick={() => setTeams(teams.filter((_, j) => j !== i))}><Trash2 className="ic" /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <datalist id="pj-teams">{PRESET.map((x) => <option key={x} value={x} />)}</datalist>
            <div className="pp__acts pj-add">
              <button className="btn btn--quiet" onClick={() => setTeams([...teams, { id: rid(), team: '', leadId: null, na: false }])}><Plus className="ic" /> Add team</button>
              <span style={{ flex: 1 }} />
              <button className="btn btn--quiet" onClick={() => { setEditing(false); setTeams(p.kickoff.map((t) => ({ id: t.id, team: t.team, leadId: t.leadId, na: t.status === 'na' }))); }}>Cancel</button>
              <button className="btn btn--primary" onClick={saveTeams}>Save teams</button>
            </div>
          </div>
        ) : p.kickoff.length ? (
          <div className="pj-tbl-wrap">
            <table className="tbl pj-rows">
              <thead><tr><th style={{ width: '32%' }}>Team</th><th>Lead</th><th>Status</th><th style={{ width: 150 }}><span className="sr-only">Action</span></th></tr></thead>
              <tbody>
                {p.kickoff.map((t) => (
                  <tr key={t.id}>
                    <td><b>{t.team}</b></td>
                    <td>{name(t.leadId)}</td>
                    <td>
                      {t.status === 'confirmed' ? <Tag tone="good">Confirmed{t.confirmedAt ? ` · ${when(t.confirmedAt)}` : ''}</Tag> : t.status === 'na' ? <Tag tone="quiet">Not in this scope</Tag> : <Tag tone="quiet">Not yet confirmed</Tag>}
                      {t.status === 'confirmed' && t.confirmedBy && t.confirmedBy !== t.leadId && <div className="muted pj-sub">by {name(t.confirmedBy)}</div>}
                    </td>
                    <td>
                      {t.status === 'pending' && p.stage !== 'brief' && p.can.confirmFor.includes(t.id) && (
                        <button className="btn btn--primary" onClick={() => run(() => post(`/api/projects/${p.id}/teams/${t.id}/confirm`), `${t.team} confirmed`)}>Confirm handover</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted pj-none">No teams chosen yet.{canTeams ? ' Choose the teams that will deliver this project.' : ''}</p>
        )}
      </Section>

      <Section title="Resource gaps" aside={<span className="panel__meta">{p.openGaps} open</span>}>
        <form
          className="pj-gapform"
          onSubmit={(e) => {
            e.preventDefault();
            if (!gap.role.trim()) return;
            void run(async () => {
              await post(`/api/projects/${p.id}/gaps`, gap);
              setGap({ role: '', plan: '' });
            }, 'Gap raised');
          }}
        >
          <label className="fl"><span>Missing role</span><input type="text" value={gap.role} onChange={(e) => setGap({ ...gap, role: e.target.value })} placeholder="Videographer and editor" /></label>
          <label className="fl"><span>Plan</span>
            <select value={gap.plan} onChange={(e) => setGap({ ...gap, plan: e.target.value })}>
              <option value="">Not decided</option>
              <option>Freelancer</option>
              <option>Vendor</option>
              <option>Internal</option>
              <option>Intern</option>
            </select>
          </label>
          <button className="btn btn--ghost" type="submit" disabled={!gap.role.trim()}><Plus className="ic" /> Raise gap</button>
        </form>
        {p.gaps.length > 0 && (
          <div className="pj-tbl-wrap">
            <table className="tbl pj-rows">
              <thead><tr><th style={{ width: '36%' }}>Role</th><th>Plan</th><th>Raised by</th><th>Status</th><th style={{ width: 110 }}><span className="sr-only">Action</span></th></tr></thead>
              <tbody>
                {p.gaps.map((g) => {
                  const mayChange = p.can.editBrief || p.execLeadId === me.id || g.raisedBy === me.id;
                  return (
                    <tr key={g.id}>
                      <td><b>{g.role}</b></td>
                      <td>{g.plan || <span className="muted">Not decided</span>}</td>
                      <td>{name(g.raisedBy)}</td>
                      <td>{g.status === 'open' ? <Tag tone="bad">Open</Tag> : <Tag tone="good">Filled</Tag>}</td>
                      <td>{mayChange && <button className="btn btn--quiet" onClick={() => run(() => patch(`/api/projects/${p.id}/gaps/${g.id}`, { status: g.status === 'open' ? 'closed' : 'open' }), g.status === 'open' ? 'Marked filled' : 'Reopened')}>{g.status === 'open' ? 'Mark filled' : 'Reopen'}</button>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  );
}

/* ---------- budget ---------- */

type EditLine = { id: string; block: BudgetBlock; team: string; item: string; unitCost: string; qty: string; unit: string };
const toEdit = (l: BudgetLine): EditLine => ({ id: l.id, block: l.block, team: l.team, item: l.item, unitCost: num(l.unitCost), qty: String(l.qty), unit: l.unit });

function BudgetTab({ p, reload }: { p: Project; reload: () => void }) {
  const s = useStore();
  const name = useName();
  const me = useMe();
  const [editing, setEditing] = useState(false);
  const [lines, setLines] = useState<EditLine[]>(p.lines.map(toEdit));
  const [note, setNote] = useState('');
  const [importing, setImporting] = useState(false);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      s.toast(ok);
      reload();
    } catch (e) {
      s.toast((e as Error).message);
    }
  };
  const total = (block?: BudgetBlock) => p.lines.filter((l) => !block || l.block === block).reduce((a, l) => a + l.planned, 0);
  const direct = total('team') + total('variable') + total('fixed');
  const missing = (['team', 'variable', 'fixed'] as BudgetBlock[]).filter((b) => !p.lines.some((l) => l.block === b)).map((b) => BLOCKS.find((x) => x.id === b)!.label.toLowerCase());
  const draftTotal = lines.reduce((a, l) => a + parseRp(l.unitCost) * (Number(l.qty) || 0), 0);
  const saveLines = () => run(async () => {
    await put(`/api/projects/${p.id}/lines`, { lines: lines.map((l) => ({ ...l, unitCost: parseRp(l.unitCost), qty: Number(l.qty) || 0 })) });
    setEditing(false);
  }, 'Draft budget saved');

  return (
    <div className="pj-stack">
      <div className={cx('pj-banner', p.budgetStatus === 'locked' ? 'is-good' : 'is-warn')}>
        <div>
          <b>{BUDGET[p.budgetStatus].label}.</b>{' '}
          {p.budgetStatus === 'locked'
            ? `Approved by ${name(p.budgetApprovedBy)}${p.budgetApprovedAt ? ` on ${when(p.budgetApprovedAt)}` : ''}. Spending beyond a line needs an extra budget request.`
            : p.budgetStatus === 'submitted'
              ? `Submitted by ${name(p.budgetSubmittedBy)}. Management approves it, or returns it with a note.`
              : p.budgetSource === 'exec' && p.lines.length
                ? 'Drafted by the executing team from the quotation. Management approves it once submitted.'
                : 'BD drafts the lines from the COS. The executing lead can also draft them from the quotation.'}
          {p.budgetNote && <div className="pj-small">Note: {p.budgetNote}</div>}
        </div>
        <div className="pp__acts">
          {p.can.editBudget && !editing && <button className="btn btn--primary" onClick={() => setImporting(true)}><Upload className="ic" /> Import COS</button>}
          {p.can.editBudget && !editing && <button className="btn btn--ghost" onClick={() => { setLines(p.lines.map(toEdit)); setEditing(true); }}>{p.lines.length ? 'Edit draft' : 'Type lines in'}</button>}
          {p.budgetStatus === 'locked' && p.can.admin && (
            <button className="btn btn--quiet" onClick={() => { const n = prompt('Unlock the budget so it can be changed? It goes back to draft and must be approved again. Add a reason:', ''); if (n !== null) void run(() => post(`/api/projects/${p.id}/budget/unlock`, { note: n }), 'Budget unlocked'); }}>Unlock</button>
          )}
          {p.budgetStatus === 'submitted' && (p.can.approveBudget || p.budgetSubmittedBy === me.id) && (
            <button className="btn btn--quiet" onClick={() => { const n = prompt(p.can.approveBudget ? 'What should be changed?' : 'Withdraw the budget? Add a note if you like.', ''); if (n !== null) void run(() => post(`/api/projects/${p.id}/budget/return`, { note: n }), p.can.approveBudget ? 'Returned for changes' : 'Withdrawn'); }}>{p.can.approveBudget ? 'Return' : 'Withdraw'}</button>
          )}
          {p.can.approveBudget && <button className="btn btn--primary" onClick={() => run(() => post(`/api/projects/${p.id}/budget/approve`), 'Budget approved and locked')}>Approve and lock</button>}
        </div>
      </div>

      {p.quote && (
        <div className="kpis pj-kpis">
          <div className="kpi"><span className="kpi__k">Revenue before VAT</span><span className="kpi__v">{mil(p.quote.amount)}<small>M</small></span><span className="kpi__d">{rp(p.quote.amount)}</span></div>
          <div className="kpi"><span className="kpi__k">Direct cost planned</span><span className="kpi__v">{mil(direct)}<small>M</small></span><span className={cx('kpi__d', missing.length > 0 && 'is-bad')}>{missing.length ? `Not in yet: ${missing.join(', ')}` : 'Team, variable and fixed'}</span></div>
          <div className={cx('kpi', p.quote.amount > 0 && p.quote.amount - direct < 0 && 'kpi--warn')}><span className="kpi__k">Planned gross profit</span><span className="kpi__v">{mil(p.quote.amount - direct)}<small>M</small></span><span className={cx('kpi__d', p.quote.amount - direct < 0 || missing.length ? 'is-bad' : 'is-good')}>{!p.quote.amount ? 'Enter the quotation amount' : `${(((p.quote.amount - direct) / p.quote.amount) * 100).toFixed(1)}% of revenue before VAT${missing.length ? '. Too high until every block is in.' : ''}`}</span></div>
        </div>
      )}

      {editing ? (
        <Section title="Draft budget lines" aside={<span className="panel__meta">Total {rp(draftTotal)}</span>}>
          <p className="muted pj-small">Amounts in rupiah. Planned = cost × quantity. Lines stay editable until the budget is submitted.</p>
          <div className="pj-tbl-wrap">
            <table className="tbl pj-rows">
              <thead><tr><th style={{ width: 170 }}>Block</th><th style={{ width: 120 }}>Team</th><th>Item</th><th style={{ width: 140 }}>Cost (Rp)</th><th style={{ width: 70 }}>Qty</th><th style={{ width: 90 }}>Per</th><th className="num" style={{ width: 130 }}>Planned</th><th style={{ width: 40 }}><span className="sr-only">Remove</span></th></tr></thead>
              <tbody>
                {lines.map((l, i) => {
                  const up = (k: keyof EditLine) => (v: string) => setLines(lines.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
                  return (
                    <tr key={l.id}>
                      <td><select aria-label="Block" value={l.block} onChange={(e) => up('block')(e.target.value)}>{BLOCKS.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</select></td>
                      <td><input className="pj-in" aria-label="Team" value={l.team} onChange={(e) => up('team')(e.target.value)} placeholder="SMM" /></td>
                      <td><input className="pj-in" aria-label="Item" value={l.item} onChange={(e) => up('item')(e.target.value)} placeholder="Freelance videographer and editor" /></td>
                      <td><input className="pj-in" aria-label="Cost" inputMode="numeric" value={l.unitCost} onChange={(e) => up('unitCost')(e.target.value)} onBlur={() => up('unitCost')(l.unitCost ? num(parseRp(l.unitCost)) : '')} /></td>
                      <td><input className="pj-in" aria-label="Quantity" inputMode="decimal" value={l.qty} onChange={(e) => up('qty')(e.target.value)} /></td>
                      <td><input className="pj-in" aria-label="Per" value={l.unit} onChange={(e) => up('unit')(e.target.value)} placeholder="month" /></td>
                      <td className="num">{num(parseRp(l.unitCost) * (Number(l.qty) || 0))}</td>
                      <td><button className="icon-btn" aria-label="Remove line" onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 className="ic" /></button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="pp__acts pj-add">
            <button className="btn btn--quiet" onClick={() => setLines([...lines, { id: rid(), block: 'variable', team: '', item: '', unitCost: '', qty: '1', unit: 'month' }])}><Plus className="ic" /> Add line</button>
            <span style={{ flex: 1 }} />
            <button className="btn btn--quiet" onClick={() => setEditing(false)}>Cancel</button>
            <button className="btn btn--primary" onClick={saveLines}>Save draft</button>
          </div>
        </Section>
      ) : (
        <>
          {BLOCKS.map((b) => {
            const ls = p.lines.filter((l) => l.block === b.id);
            return (
              <Section key={b.id} title={b.label} aside={<span className="panel__meta">{ls.length ? `Planned ${rp(total(b.id))}` : 'No lines'}</span>}>
                {ls.length ? (
                  <div className="pj-tbl-wrap">
                    <table className="tbl pj-rows">
                      <thead><tr><th>Line</th><th>Basis</th><th className="num">Planned</th><th className="num">Committed</th><th className="num">Actual</th><th className="num">Remaining</th></tr></thead>
                      <tbody>
                        {ls.map((l) => (
                          <tr key={l.id}>
                            <td><b>{l.item}</b>{l.team && <div className="muted pj-sub">{l.team}</div>}</td>
                            <td className="muted">{rp(l.unitCost)}{l.qty !== 1 || l.unit ? ` × ${l.qty}${l.unit ? ` ${l.unit}${l.qty !== 1 ? 's' : ''}` : ''}` : ''}</td>
                            <td className="num">{num(l.planned)}</td>
                            <td className="num">{num(l.committed)}</td>
                            <td className="num">{num(l.actual)}</td>
                            <td className="num"><b>{num(l.remaining)}</b></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="muted pj-none">Waiting for lines{p.budgetStatus === 'draft' ? ' (from BD’s revised COS, or drafted by the executing lead)' : ''}.</p>
                )}
              </Section>
            );
          })}
          {p.can.editBudget && p.lines.length > 0 && (
            <div className="pj-bar">
              <input className="pj-in pj-note" aria-label="Note for management" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note for management (optional)" />
              <button className="btn btn--primary" onClick={() => run(() => post(`/api/projects/${p.id}/budget/submit`, { note }), 'Submitted for approval')}>Submit for approval →</button>
            </div>
          )}
        </>
      )}
      {importing && <ImportCos p={p} onClose={() => setImporting(false)} onDone={() => { setImporting(false); reload(); }} />}
    </div>
  );
}

function ImportCos({ p, onClose, onDone }: { p: Project; onClose: () => void; onDone: () => void }) {
  const s = useStore();
  const [mode, setMode] = useState<'file' | 'link'>('file');
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [pv, setPv] = useState<CosPreview | null>(null);

  const read = async (sheet?: string) => {
    setBusy(true);
    setErr('');
    try {
      let r: CosPreview;
      if (mode === 'file') {
        if (!file) throw new Error('Choose the COS file first.');
        const fd = new FormData();
        fd.append('file', file, file.name);
        if (sheet) fd.append('sheet', sheet);
        const res = await fetch(`/api/projects/${p.id}/cos`, { method: 'POST', body: fd, credentials: 'same-origin' });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error((body as { message?: string }).message || (res.status === 413 ? 'That file is too big.' : 'K-OS could not read that file.'));
        r = body as CosPreview;
      } else {
        r = await post<CosPreview>(`/api/projects/${p.id}/cos`, { url, sheet });
      }
      setPv(r);
    } catch (e) {
      setErr((e as Error).message);
      setPv(null);
    }
    setBusy(false);
  };
  const use = async () => {
    if (!pv) return;
    setBusy(true);
    try {
      await put(`/api/projects/${p.id}/lines`, { lines: pv.lines, source: `${pv.fileName} · ${pv.sheet}` });
      s.toast(`${pv.lines.length} lines saved to the draft budget. Check them, then submit.`);
      onDone();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  const grand = pv ? pv.lines.reduce((a, l) => a + l.planned, 0) : 0;
  return (
    <Modal
      title="Import COS"
      sub="Upload the COS spreadsheet or paste its Google Sheets link. K-OS reads the four cost blocks; you check the lines before they are saved to the draft budget."
      wide
      onClose={onClose}
      footer={
        pv ? (
          <>
            <button className="btn btn--quiet" onClick={() => setPv(null)}>Back</button>
            <button className="btn btn--primary" disabled={busy} onClick={use}>Use these {pv.lines.length} lines</button>
          </>
        ) : (
          <>
            <button className="btn btn--quiet" onClick={onClose}>Cancel</button>
            <button className="btn btn--primary" disabled={busy || (mode === 'file' ? !file : !url.trim())} onClick={() => read()}>{busy ? 'Reading…' : 'Read COS'}</button>
          </>
        )
      }
    >
      {!pv && (
        <div className="pj-form">
          <div className="pj-seg" role="tablist">
            <button role="tab" aria-selected={mode === 'file'} className={cx(mode === 'file' && 'is-on')} onClick={() => setMode('file')}><Upload className="ic" /> Upload file</button>
            <button role="tab" aria-selected={mode === 'link'} className={cx(mode === 'link' && 'is-on')} onClick={() => setMode('link')}><FileSpreadsheet className="ic" /> Google Sheet link</button>
          </div>
          {mode === 'file' ? (
            <label className="pj-drop">
              <input type="file" accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              <Upload className="ic" />
              <b>{file ? file.name : 'Choose the COS file (.xlsx)'}</b>
              <span className="muted">{file ? `${Math.round(file.size / 1024)} KB` : 'Excel file with a COS tab. Old .xls files: save as .xlsx first.'}</span>
            </label>
          ) : (
            <label className="fl"><span>Google Sheets link</span><input type="text" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://docs.google.com/spreadsheets/d/…" /></label>
          )}
          {mode === 'link' && <p className="muted pj-small">K-OS opens the sheet with the Google account connected on the Google Drive page, so the sheet must be shared with that account.</p>}
          {p.lines.length > 0 && <p className="muted pj-small">The {p.lines.length} lines in the draft now will be replaced when you use the imported ones.</p>}
          {err && <p className="auth__err">{err}</p>}
        </div>
      )}
      {pv && (
        <div className="pj-stack" style={{ gap: 14 }}>
          <div className="pj-cosmeta">
            <span><b>{pv.fileName}</b></span>
            {pv.sheets.length > 1 ? (
              <label className="pj-cosmeta__sheet">Tab
                <select value={pv.sheet} disabled={busy} onChange={(e) => void read(e.target.value)}>{pv.sheets.map((x) => <option key={x} value={x}>{x}</option>)}</select>
              </label>
            ) : (
              <span className="muted">Tab: {pv.sheet}</span>
            )}
            {pv.quoteNo && <span className="muted">Quote {pv.quoteNo}</span>}
            {pv.revenue !== null && <span className="muted">COS revenue {rp(pv.revenue)} (with VAT)</span>}
          </div>
          {pv.warnings.map((w, i) => (
            <div key={i} className="pj-warn"><AlertTriangle className="ic" /> {w}</div>
          ))}
          {BLOCKS.map((b) => {
            const ls = pv.lines.filter((l) => l.block === b.id);
            return (
              <div key={b.id}>
                <div className="pj-cos-h"><b>{b.label}</b><span className="muted">{ls.length ? rp(pv.totals[b.id]) : 'Nothing found'}</span></div>
                {ls.length > 0 && (
                  <table className="tbl pj-rows pj-cos">
                    <tbody>
                      {ls.map((l, i) => (
                        <tr key={i}>
                          <td>{l.item}{l.team && <span className="muted"> · {l.team}</span>}</td>
                          <td className="muted">{rp(l.unitCost)} × {l.qty} {l.unit}</td>
                          <td className="num">{num(l.planned)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            );
          })}
          <div className="pj-cos-h pj-cos-total"><b>Total COS</b><b>{rp(grand)}</b></div>
          {err && <p className="auth__err">{err}</p>}
        </div>
      )}
    </Modal>
  );
}

/* ---------- history ---------- */

function HistoryTab({ p }: { p: Project }) {
  const name = useName();
  return (
    <Section title="History">
      {p.events.length ? (
        <ul className="pj-hist">
          {p.events.map((e) => (
            <li key={e.id}><b>{name(e.actorId)}</b> {e.action}<span className="muted">{when(e.at)}</span></li>
          ))}
        </ul>
      ) : (
        <p className="muted pj-none">Nothing yet.</p>
      )}
    </Section>
  );
}
