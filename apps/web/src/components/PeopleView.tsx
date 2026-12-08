import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Copy, GitMerge, KeyRound, LogOut, Mail, MoreHorizontal, Plus, Search, Trash2, UserCheck, UserPlus, UserX, Users, X } from 'lucide-react';
import { useStore, useMe } from '../store';
import { del, get, patch, post, put } from '../lib/api';
import { cx } from '../lib/util';
import { TopShell } from './LocationView';
import { Avatar, MenuItem, Modal, Popover, usePopover } from './ui';
import type { Grant, Level, Member, Role, Team } from '../types';

/* ------------------------------------------------------------------ helpers */

type State = 'joined' | 'invited' | 'notinvited' | 'deactivated';
const stateOf = (m: Member): State => (m.status === 'removed' ? 'deactivated' : m.status === 'invited' ? (m.invitedAt ? 'invited' : 'notinvited') : 'joined');
const STATE_LABEL: Record<State, string> = { joined: 'Joined', invited: 'Invited', notinvited: 'Not invited', deactivated: 'Deactivated' };
const ROLES: Role[] = ['owner', 'admin', 'member', 'guest'];
const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', admin: 'Admin', member: 'Member', guest: 'Guest' };
const ROLE_HELP: Record<Role, string> = {
  owner: 'Everything, including other owners',
  admin: 'Everything except changing owners',
  member: 'Every space that is not private, plus what is shared with them',
  guest: 'Only what is shared with them, for clients and freelancers',
};
const LEVEL_LABEL: Record<Level, string> = { view: 'Can view', comment: 'Can comment', edit: 'Can edit', full: 'Full access' };
const TEAM_COLORS = ['#EC5051', '#16171D', '#2f7de1', '#1f9d74', '#d99a1c', '#7b5cd6', '#d1478a', '#5b6b7a'];

function ago(iso?: string | null) {
  if (!iso) return '';
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 14) return `${Math.round(s / 86400)} days ago`;
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function stateLine(m: Member) {
  const st = stateOf(m);
  if (st === 'joined') return m.lastActiveAt ? `Active ${ago(m.lastActiveAt)}` : 'Joined';
  if (st === 'invited') return `Invited ${ago(m.invitedAt)}`;
  if (st === 'notinvited') return 'Not invited yet';
  return 'Deactivated';
}

const copy = (text: string, toast: (t: string) => void, ok = 'Copied') =>
  navigator.clipboard?.writeText(text).then(() => toast(ok), () => toast('Select the text and copy it by hand')) ?? toast('Select the text and copy it by hand');

const errMsg = (e: unknown) => (e as Error).message;

/** People who are probably the same person: one joined, one not, with the same first name or email name. */
function likelyDuplicates(members: Member[]) {
  const first = (m: Member) => m.name.trim().split(/\s+/)[0].toLowerCase();
  const local = (m: Member) => (m.email ?? '').split('@')[0].toLowerCase().replace(/[^a-z]/g, '');
  const joined = members.filter((m) => stateOf(m) === 'joined');
  const waiting = members.filter((m) => stateOf(m) === 'invited' || stateOf(m) === 'notinvited');
  const pairs: { dup: Member; keep: Member }[] = [];
  for (const d of waiting) {
    const k = joined.find((j) => first(j).length > 2 && (first(j) === first(d) || (local(d).length > 3 && (local(d).startsWith(local(j)) || local(j).startsWith(local(d))))));
    if (k) pairs.push({ dup: d, keep: k });
  }
  return pairs;
}

const readDismissed = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem('kos-not-duplicates') ?? '[]');
  } catch {
    return [];
  }
};

type Links = { title: string; links: { name: string; email: string; link: string }[]; failed: { name: string; message: string }[] };
type Creds = { title: string; items: { name: string; email: string; password: string }[]; mustChange: boolean; signInUrl: string; failed: { name: string; message: string }[] };

/* -------------------------------------------------------------------- view */

export function PeopleView() {
  const s = useStore();
  const me = useMe();
  const admin = me.role === 'owner' || me.role === 'admin';
  const [tab, setTab] = useState<'people' | 'teams'>('people');
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<State | 'all'>('all');
  const [roleFilter, setRoleFilter] = useState<Role | ''>('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [links, setLinks] = useState<Links | null>(null);
  const [creds, setCreds] = useState<Creds | null>(null);
  const [pwFor, setPwFor] = useState<string | null>(null);
  const [merging, setMerging] = useState<{ from: string; into?: string } | null>(null);
  const [confirmOff, setConfirmOff] = useState<string[] | null>(null);
  const [dismissed, setDismissed] = useState<string[]>(readDismissed);

  const counts = useMemo(() => {
    const c: Record<State | 'all', number> = { all: 0, joined: 0, invited: 0, notinvited: 0, deactivated: 0 };
    for (const m of s.members) {
      c[stateOf(m)]++;
      if (stateOf(m) !== 'deactivated') c.all++;
    }
    return c;
  }, [s.members]);

  const openTasks = useMemo(() => {
    const done = new Set<string>();
    for (const sp of s.spaces) for (const st of sp.statuses) if (st.group === 'done' || st.group === 'closed') done.add(st.id);
    for (const l of [...s.folders, ...s.lists]) for (const st of l.statuses ?? []) if (st.group === 'done' || st.group === 'closed') done.add(st.id);
    const n: Record<string, number> = {};
    for (const t of s.tasks) if (!done.has(t.statusId)) for (const a of t.assignees) n[a] = (n[a] ?? 0) + 1;
    return n;
  }, [s.tasks, s.spaces, s.folders, s.lists]);

  const order: Record<State, number> = { joined: 0, invited: 1, notinvited: 2, deactivated: 3 };
  const rows = s.members
    .filter((m) => (filter === 'all' ? stateOf(m) !== 'deactivated' : stateOf(m) === filter))
    .filter((m) => !roleFilter || m.role === roleFilter)
    .filter((m) => !q || `${m.name} ${m.email} ${m.title ?? ''}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => (a.id === me.id ? -1 : b.id === me.id ? 1 : order[stateOf(a)] - order[stateOf(b)] || a.name.localeCompare(b.name)));

  const dupes = admin ? likelyDuplicates(s.members).filter((p) => !dismissed.includes(p.dup.id + p.keep.id)) : [];
  const allSel = rows.length > 0 && rows.every((m) => sel.has(m.id) || m.id === me.id);
  const toggle = (id: string) => setSel((x) => { const n = new Set(x); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const selected = s.members.filter((m) => sel.has(m.id));

  const runBulk = async (action: string, extra: Record<string, unknown> = {}, title = 'Invitations ready') => {
    try {
      const r = await post<{ done: string[]; failed: { name: string; message: string }[]; links: { name: string; email: string; link: string }[]; logins: { name: string; email: string; password: string }[]; signInUrl: string; mustChange: boolean }>('/api/members/bulk', { action, ids: [...sel], ...extra });
      await s.resync();
      setSel(new Set());
      if (r.logins.length) setCreds({ title: `${r.logins.length} ${r.logins.length === 1 ? 'login' : 'logins'} ready`, items: r.logins, mustChange: r.mustChange, signInUrl: r.signInUrl, failed: r.failed });
      else if (r.links.length || r.failed.length) setLinks({ title: r.links.length ? title : 'Some changes did not go through', links: r.links, failed: r.failed });
      else s.toast(`Done for ${r.done.length} ${r.done.length === 1 ? 'person' : 'people'}`);
    } catch (e) {
      s.toast(errMsg(e));
    }
  };

  const notSame = (key: string) => {
    const next = [...dismissed, key];
    setDismissed(next);
    try {
      localStorage.setItem('kos-not-duplicates', JSON.stringify(next));
    } catch {
      /* private mode: forget on reload */
    }
  };

  return (
    <>
      <TopShell
        route={{ kind: 'people' }}
        title="People"
        actions={admin && <button className="btn btn--primary" onClick={() => setInviting(true)}><UserPlus className="ic" /> Add people</button>}
      >
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'people'} className={cx('tab', tab === 'people' && 'is-on')} onClick={() => setTab('people')}>People <span className="muted">{counts.all}</span></button>
          <button role="tab" aria-selected={tab === 'teams'} className={cx('tab', tab === 'teams' && 'is-on')} onClick={() => setTab('teams')}>Teams <span className="muted">{s.teams.length}</span></button>
        </div>
      </TopShell>
      <div className="content">
        {tab === 'teams' ? (
          <TeamsTab admin={admin} />
        ) : (
          <div className="ppl">
            {dupes.length > 0 && (
              <section className="dupes" aria-label="Possible duplicates">
                <h2>These might be the same person</h2>
                <p>Merging moves tasks, comments and access to the person who stays. Usually that is the account that has joined.</p>
                {dupes.slice(0, 4).map(({ dup, keep }) => (
                  <div className="dupes__row" key={dup.id + keep.id}>
                    <span className="dupes__pair">
                      <Avatar m={dup} size="sm" /> <b>{dup.name}</b> <span className="muted">{dup.email}</span>
                      <span className="dupes__arrow">into</span>
                      <Avatar m={keep} size="sm" /> <b>{keep.name}</b> <span className="muted">{keep.email}</span>
                    </span>
                    <span className="dupes__acts">
                      <button className="btn btn--ghost" onClick={() => setMerging({ from: dup.id, into: keep.id })}><GitMerge className="ic" /> Merge</button>
                      <button className="btn btn--quiet" onClick={() => notSame(dup.id + keep.id)}>Not the same</button>
                    </span>
                  </div>
                ))}
              </section>
            )}

            <div className="ppl__bar">
              <div className="seg" role="group" aria-label="Filter by status">
                {(['all', 'joined', 'invited', 'notinvited', 'deactivated'] as const).map((k) =>
                  k === 'all' || counts[k] > 0 || filter === k ? (
                    <button key={k} className={cx('seg__b', filter === k && 'is-on')} onClick={() => { setFilter(k); setSel(new Set()); }}>
                      {k === 'all' ? 'Everyone' : STATE_LABEL[k]} <span>{counts[k]}</span>
                    </button>
                  ) : null,
                )}
              </div>
              <span style={{ flex: 1 }} />
              <select className="ppl__select" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value as Role | '')} aria-label="Filter by role">
                <option value="">All roles</option>
                {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}s</option>)}
              </select>
              <label className="search-in"><Search className="ic" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or email" /></label>
            </div>

            <div className={cx('pt', admin && 'pt--admin')} role="table" aria-label="People">
              <div className="pt__h" role="row">
                {admin && <span className="pt__check"><input type="checkbox" aria-label="Select everyone shown" checked={allSel} onChange={() => setSel(allSel ? new Set() : new Set(rows.filter((m) => m.id !== me.id).map((m) => m.id)))} /></span>}
                <span>Person</span>
                <span>Role</span>
                <span>Status</span>
                <span className="pt__num">Open tasks</span>
                <span className="pt__teams">Teams</span>
              </div>
              {rows.map((m) => {
                const st = stateOf(m);
                const canOpen = admin || m.id === me.id;
                const teams = s.teams.filter((t) => t.memberIds.includes(m.id));
                return (
                  <div key={m.id} role="row" className={cx('pt__r', sel.has(m.id) && 'is-sel', st === 'deactivated' && 'is-off', canOpen && 'is-link')} onClick={() => canOpen && setOpenId(m.id)}>
                    {admin && (
                      <span className="pt__check" onClick={(e) => e.stopPropagation()}>
                        {m.id !== me.id && <input type="checkbox" aria-label={`Select ${m.name}`} checked={sel.has(m.id)} onChange={() => toggle(m.id)} />}
                      </span>
                    )}
                    <span className="pt__who">
                      <Avatar m={m} size="lg" />
                      <span>
                        <b>{m.name}{m.id === me.id && <span className="muted"> (you)</span>}</b>
                        <small>{[m.title, m.email].filter(Boolean).join(' · ')}</small>
                      </span>
                    </span>
                    <span className="pt__role">{ROLE_LABEL[m.role]}</span>
                    <span className={cx('pt__state', `st--${st}`)}><i />{stateLine(m)}</span>
                    <span className="pt__num">{openTasks[m.id] ?? 0}</span>
                    <span className="pt__teams">{teams.slice(0, 2).map((t) => <span key={t.id} className="tchip"><i style={{ background: t.color }} />{t.name}</span>)}{teams.length > 2 && <span className="muted">+{teams.length - 2}</span>}</span>
                  </div>
                );
              })}
              {rows.length === 0 && (
                <div className="pt__empty">
                  {q ? `No one matches "${q}".` : filter === 'deactivated' ? 'No one is deactivated.' : 'No one here yet.'}
                  {admin && !q && filter === 'all' && <button className="btn btn--primary" onClick={() => setInviting(true)}><UserPlus className="ic" /> Add people</button>}
                </div>
              )}
            </div>
          </div>
        )}

        {admin && selected.length > 0 && tab === 'people' && (
          <BulkBar
            selected={selected}
            onClear={() => setSel(new Set())}
            onInvite={() => runBulk('invite')}
            onCreateLogins={() => runBulk('createLogin')}
            onRole={(role) => runBulk('role', { role })}
            onTeam={(teamId, on) => runBulk(on ? 'addToTeam' : 'removeFromTeam', { teamId })}
            onDeactivate={() => setConfirmOff([...sel])}
            onReactivate={() => runBulk('reactivate', {}, 'Reactivated. Send them these links.')}
            onCancelInvite={() => runBulk('cancelInvite')}
          />
        )}
      </div>

      {openId && <PersonPanel id={openId} onClose={() => setOpenId(null)} onMerge={(from) => setMerging({ from })} onDeactivate={(id) => setConfirmOff([id])} onLinks={setLinks} onSetPassword={setPwFor} />}
      {inviting && <InviteModal onClose={() => setInviting(false)} onDone={(l) => { setInviting(false); setLinks(l); }} onCreds={(c) => { setInviting(false); setCreds(c); }} />}
      {pwFor && <PasswordModal id={pwFor} onClose={() => setPwFor(null)} onDone={(c) => { setPwFor(null); setCreds(c); }} />}
      {creds && <CredsModal data={creds} onClose={() => setCreds(null)} />}
      {links && <LinksModal data={links} onClose={() => setLinks(null)} />}
      {merging && <MergeModal from={merging.from} into={merging.into} onClose={() => setMerging(null)} onDone={() => { setMerging(null); setOpenId(null); }} />}
      {confirmOff && (
        <ConfirmModal
          title={confirmOff.length === 1 ? `Deactivate ${s.members.find((m) => m.id === confirmOff[0])?.name}?` : `Deactivate ${confirmOff.length} people?`}
          body="They can no longer sign in, and lose access straight away. Their tasks and comments keep their name. You can reactivate them later."
          action="Deactivate"
          onClose={() => setConfirmOff(null)}
          onConfirm={async () => {
            const ids = confirmOff;
            setConfirmOff(null);
            if (ids.length === 1) {
              try {
                await del(`/api/members/${ids[0]}`);
                await s.resync();
                s.toast('Deactivated');
              } catch (e) {
                s.toast(errMsg(e));
              }
            } else {
              setSel(new Set(ids));
              await runBulk('deactivate');
            }
          }}
        />
      )}
    </>
  );
}

/* --------------------------------------------------------------- bulk bar */

function BulkBar(p: {
  selected: Member[];
  onClear: () => void;
  onInvite: () => void;
  onCreateLogins: () => void;
  onRole: (r: Role) => void;
  onTeam: (teamId: string, on: boolean) => void;
  onDeactivate: () => void;
  onReactivate: () => void;
  onCancelInvite: () => void;
}) {
  const s = useStore();
  const me = useMe();
  const role = usePopover();
  const team = usePopover();
  const states = new Set(p.selected.map(stateOf));
  const canInvite = states.has('notinvited') || states.has('invited');
  return (
    <div className="bulk" role="toolbar" aria-label="Actions for the selected people">
      <b>{p.selected.length} selected</b>
      {canInvite && <button className="btn btn--quiet" onClick={p.onCreateLogins}><KeyRound className="ic" /> Create logins</button>}
      {canInvite && <button className="btn btn--quiet" onClick={p.onInvite}><Mail className="ic" /> {states.has('notinvited') && !states.has('invited') ? 'Send invitations' : 'Send invitations again'}</button>}
      <button className="btn btn--quiet" onClick={(e) => role.toggle(e.currentTarget)}>Change role</button>
      <button className="btn btn--quiet" onClick={(e) => team.toggle(e.currentTarget)}><Users className="ic" /> Teams</button>
      {states.has('invited') && <button className="btn btn--quiet" onClick={p.onCancelInvite}>Withdraw invitations</button>}
      {states.has('deactivated') ? <button className="btn btn--quiet" onClick={p.onReactivate}><UserCheck className="ic" /> Reactivate</button> : <button className="btn btn--quiet" onClick={p.onDeactivate}><UserX className="ic" /> Deactivate</button>}
      <button className="icon-btn" style={{ color: '#fff' }} onClick={p.onClear} aria-label="Clear selection"><X className="ic" /></button>
      {role.open && role.rect && (
        <Popover rect={role.rect} onClose={role.close} width={240}>
          <div className="pop__title">Change role to</div>
          {ROLES.filter((r) => r !== 'owner' || me.role === 'owner').map((r) => <MenuItem key={r} onClick={() => { role.close(); p.onRole(r); }} hint={r === 'guest' ? 'Shared items only' : undefined}>{ROLE_LABEL[r]}</MenuItem>)}
        </Popover>
      )}
      {team.open && team.rect && (
        <Popover rect={team.rect} onClose={team.close} width={260}>
          {s.teams.length === 0 && <p className="pop__empty">No teams yet. Make one on the Teams tab.</p>}
          {s.teams.length > 0 && <div className="pop__title">Add to team</div>}
          {s.teams.map((t) => <MenuItem key={t.id} onClick={() => { team.close(); p.onTeam(t.id, true); }}><i className="tdot" style={{ background: t.color }} /> {t.name}</MenuItem>)}
          {s.teams.some((t) => p.selected.some((m) => t.memberIds.includes(m.id))) && <div className="pop__title">Remove from team</div>}
          {s.teams.filter((t) => p.selected.some((m) => t.memberIds.includes(m.id))).map((t) => <MenuItem key={t.id} danger onClick={() => { team.close(); p.onTeam(t.id, false); }}><i className="tdot" style={{ background: t.color }} /> {t.name}</MenuItem>)}
        </Popover>
      )}
    </div>
  );
}

/* ------------------------------------------------------------ person panel */

interface Detail {
  events: { id: string; actorId: string; text: string; at: string }[];
  sessions: number;
  inviteExpiresAt: string | null;
  mergedFrom: { name: string; email: string }[];
}

function PersonPanel({ id, onClose, onMerge, onDeactivate, onLinks, onSetPassword }: { id: string; onClose: () => void; onMerge: (id: string) => void; onDeactivate: (id: string) => void; onLinks: (l: Links) => void; onSetPassword: (id: string) => void }) {
  const s = useStore();
  const me = useMe();
  const m = s.members.find((x) => x.id === id);
  const admin = me.role === 'owner' || me.role === 'admin';
  const self = id === me.id;
  const manage = admin && !!m && (m.role !== 'owner' || me.role === 'owner');
  const [detail, setDetail] = useState<Detail | null>(null);
  const [form, setForm] = useState({ name: m?.name ?? '', email: m?.email ?? '', title: m?.title ?? '', role: m?.role ?? 'member' });
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<{ label: string; url: string } | null>(null);

  const load = () => get<Detail>(`/api/members/${id}/detail`).then(setDetail, () => setDetail(null));
  useEffect(() => {
    void load();
  }, [id, m?.status, m?.invitedAt, m?.role, m?.name, m?.email, m?.title]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (m) setForm({ name: m.name, email: m.email ?? '', title: m.title ?? '', role: m.role });
  }, [m?.name, m?.email, m?.title, m?.role]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);

  if (!m) return null;
  const st = stateOf(m);
  const dirty = form.name !== m.name || form.email !== (m.email ?? '') || form.title !== (m.title ?? '') || form.role !== m.role;

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try {
      await fn();
      await s.resync();
      await load();
      if (ok) s.toast(ok);
    } catch (e) {
      s.toast(errMsg(e));
    }
    setBusy(false);
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    void act(async () => {
      if (manage && !self) await patch(`/api/members/${id}`, { name: form.name, email: form.email, title: form.title, role: form.role });
      else if (self && admin) await patch(`/api/members/${id}`, { name: form.name, email: form.email, title: form.title, ...(form.role !== m.role ? { role: form.role } : {}) });
      else await patch('/api/me', { name: form.name, title: form.title });
    }, 'Saved');
  };

  const invite = () =>
    act(async () => {
      const r = await post<{ link: string }>('/api/members/invite', { email: m.email, name: m.name, role: m.role });
      if (s.mailOn) s.toast(`Invitation emailed to ${m.email}`);
      setLink({ label: s.mailOn ? 'Invitation link, in case the email does not arrive' : 'Email is not set up, so send this invitation link yourself', url: r.link });
    });

  const name = (aid: string) => (aid === me.id ? 'You' : s.members.find((x) => x.id === aid)?.name ?? 'Someone');
  const isSelf = (aid: string) => aid === id;

  return createPortal(
    <>
      <div className="overlay-bg" onClick={onClose} />
      <aside className="pp" role="dialog" aria-modal="true" aria-label={m.name}>
        <header className="pp__h">
          <Avatar m={m} size="lg" />
          <div className="pp__who">
            <h2>{m.name}</h2>
            <span>{[m.title, m.email].filter(Boolean).join(' · ')}</span>
          </div>
          <span className={cx('pt__state', `st--${st}`)}><i />{STATE_LABEL[st]}</span>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X className="ic" /></button>
        </header>
        <div className="pp__b">
          <Section title="Profile">
            <form className="pp__form" onSubmit={save}>
              <label className="fl"><span>Name</span><input type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} disabled={!manage && !self} /></label>
              <label className="fl"><span>Job title</span><input type="text" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="For example Account Manager" disabled={!manage && !self} /></label>
              <label className="fl"><span>Email</span><input type="text" inputMode="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} disabled={!manage} /></label>
              <label className="fl"><span>Role</span>
                <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })} disabled={!manage || self}>
                  {ROLES.filter((r) => r !== 'owner' || me.role === 'owner' || m.role === 'owner').map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                </select>
              </label>
              <p className="pp__hint">{ROLE_HELP[form.role]}.</p>
              {dirty && <div className="pp__save"><button className="btn btn--primary" disabled={busy}>Save changes</button><button type="button" className="btn btn--quiet" onClick={() => setForm({ name: m.name, email: m.email ?? '', title: m.title ?? '', role: m.role })}>Cancel</button></div>}
            </form>
          </Section>

          <Section title="Sign-in">
            {st === 'notinvited' && <p className="pp__p">No login yet. Create one with a password you share, or send an invitation link so {m.name.split(' ')[0]} sets their own.</p>}
            {st === 'invited' && <p className="pp__p">Invitation sent {ago(m.invitedAt)}.{detail?.inviteExpiresAt ? ` The link works until ${new Date(detail.inviteExpiresAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}.` : ' The link has expired.'}</p>}
            {st === 'joined' && <p className="pp__p">{m.lastActiveAt ? `Last active ${ago(m.lastActiveAt)}.` : 'Has not been active yet.'}{detail ? ` Signed in on ${detail.sessions} ${detail.sessions === 1 ? 'device' : 'devices'}.` : ''}</p>}
            {st === 'deactivated' && <p className="pp__p">Deactivated. {m.name.split(' ')[0]} cannot sign in. Their tasks and comments still show their name.</p>}
            <div className="pp__acts">
              {manage && (st === 'notinvited' || st === 'invited') && <button className="btn btn--primary" disabled={busy} onClick={() => onSetPassword(id)}><KeyRound className="ic" /> Create login</button>}
              {manage && st === 'notinvited' && <button className="btn btn--ghost" disabled={busy} onClick={invite}><Mail className="ic" /> Send invitation link</button>}
              {manage && st === 'invited' && <button className="btn btn--ghost" disabled={busy} onClick={invite}><Mail className="ic" /> Send again</button>}
              {manage && st === 'joined' && !self && <button className="btn btn--ghost" disabled={busy} onClick={() => onSetPassword(id)}><KeyRound className="ic" /> Set a new password</button>}
              {manage && st === 'invited' && <button className="btn btn--quiet" disabled={busy} onClick={() => act(() => del(`/api/members/${id}/invite`), 'Invitation withdrawn')}>Withdraw invitation</button>}
              {manage && st === 'joined' && !self && (
                <button className="btn btn--ghost" disabled={busy} onClick={() => act(async () => { const r = await post<{ link: string }>(`/api/members/${id}/reset-link`); setLink({ label: s.mailOn ? `Reset link, also emailed to ${m.email}` : 'Send this reset link yourself. It works for 3 days.', url: r.link }); })}>
                  <KeyRound className="ic" /> Make a password reset link
                </button>
              )}
              {st === 'joined' && (self || manage) && (detail?.sessions ?? 0) > (self ? 1 : 0) && (
                <button className="btn btn--quiet" disabled={busy} onClick={() => act(() => post(`/api/members/${id}/sign-out`), self ? 'Signed out of your other devices' : `Signed ${m.name.split(' ')[0]} out everywhere`)}>
                  <LogOut className="ic" /> {self ? 'Sign out other devices' : 'Sign out everywhere'}
                </button>
              )}
              {manage && st === 'deactivated' && (
                <button className="btn btn--primary" disabled={busy} onClick={() => act(async () => { const r = await post<{ link: string }>(`/api/members/${id}/reactivate`); onLinks({ title: `${m.name} is back`, links: [{ name: m.name, email: m.email ?? '', link: r.link }], failed: [] }); })}>
                  <UserCheck className="ic" /> Reactivate
                </button>
              )}
            </div>
            {link && (
              <div className="linkbox">
                <span>{link.label}</span>
                <code>{link.url}</code>
                <button className="btn btn--ghost" onClick={() => copy(link.url, s.toast, 'Link copied')}><Copy className="ic" /> Copy</button>
              </div>
            )}
          </Section>

          <AccessSection m={m} manage={admin} />

          <WorkSection m={m} onShow={() => { s.navigate({ kind: 'everything' }); s.setFilters({ assignees: [m.id] }); onClose(); }} />

          {detail && (detail.events.length > 0 || detail.mergedFrom.length > 0) && (
            <Section title="History">
              {detail.mergedFrom.length > 0 && <p className="pp__p">Also known as {detail.mergedFrom.map((x) => `${x.name} (${x.email})`).join(', ')}.</p>}
              <ol className="hist">
                {detail.events.map((e) => (
                  <li key={e.id}><span>{isSelf(e.actorId) ? '' : `${name(e.actorId)}: `}{e.text}</span><time dateTime={e.at} title={new Date(e.at).toLocaleString()}>{ago(e.at)}</time></li>
                ))}
              </ol>
            </Section>
          )}

          {manage && !self && st !== 'deactivated' && (
            <Section title="Manage">
              <div className="pp__acts">
                <button className="btn btn--ghost" onClick={() => onMerge(m.id)}><GitMerge className="ic" /> Merge into another person</button>
                <button className="btn btn--danger" onClick={() => onDeactivate(m.id)}><UserX className="ic" /> Deactivate</button>
              </div>
              <p className="pp__hint">Merge when this is a duplicate, for example an old ClickUp account of someone who has already joined.</p>
            </Section>
          )}
        </div>
      </aside>
    </>,
    document.body,
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="pp__s">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

/* ------------------------------------------------------------------ access */

type LocType = 'space' | 'folder' | 'list';

function useLocations() {
  const s = useStore();
  return useMemo(() => {
    const out: { type: LocType; id: string; label: string; path: string; depth: number }[] = [];
    for (const sp of [...s.spaces].sort((a, b) => a.position - b.position)) {
      out.push({ type: 'space', id: sp.id, label: sp.name, path: sp.name, depth: 0 });
      for (const l of s.lists.filter((x) => x.spaceId === sp.id && !x.folderId).sort((a, b) => a.position - b.position)) out.push({ type: 'list', id: l.id, label: l.name, path: `${sp.name} / ${l.name}`, depth: 1 });
      for (const f of s.folders.filter((x) => x.spaceId === sp.id).sort((a, b) => a.position - b.position)) {
        out.push({ type: 'folder', id: f.id, label: f.name, path: `${sp.name} / ${f.name}`, depth: 1 });
        for (const l of s.lists.filter((x) => x.folderId === f.id).sort((a, b) => a.position - b.position)) out.push({ type: 'list', id: l.id, label: l.name, path: `${sp.name} / ${f.name} / ${l.name}`, depth: 2 });
      }
    }
    return out;
  }, [s.spaces, s.folders, s.lists]);
}

function AccessSection({ m, manage }: { m: Member; manage: boolean }) {
  const s = useStore();
  const locs = useLocations();
  const [pick, setPick] = useState('');
  const [level, setLevel] = useState<Level>('comment');
  const [busy, setBusy] = useState(false);
  const isAdminRole = m.role === 'owner' || m.role === 'admin';
  const myTeams = s.teams.filter((t) => t.memberIds.includes(m.id));
  const own = s.grants.filter((g) => g.principal !== 'team' && g.memberId === m.id);
  const viaTeams = s.grants.filter((g) => g.principal === 'team' && myTeams.some((t) => t.id === g.memberId));
  const loc = (g: Pick<Grant, 'locationType' | 'locationId'>) => locs.find((l) => l.type === g.locationType && l.id === g.locationId);

  /** Grants are saved per location, so rewrite that location's list with this person's change. */
  const setAt = async (type: LocType, locId: string, lv: Level | null) => {
    setBusy(true);
    const others = s.grants.filter((g) => g.locationType === type && g.locationId === locId && !(g.principal !== 'team' && g.memberId === m.id)).map((g) => ({ memberId: g.memberId, principal: g.principal ?? 'member', level: g.level }));
    try {
      await put(`/api/grants/${type}/${locId}`, { grants: lv ? [...others, { memberId: m.id, principal: 'member', level: lv }] : others });
      await s.resync();
    } catch (e) {
      s.toast(errMsg(e));
    }
    setBusy(false);
  };

  return (
    <Section title="Access">
      <p className="pp__p">
        {isAdminRole ? `${ROLE_LABEL[m.role]}s have full access to everything.` : m.role === 'member' ? 'Sees every space, folder and list that is not private. Below is what was shared on top of that.' : 'Guests see only what is shared with them, directly or through a team.'}
      </p>
      {!isAdminRole && (
        <>
          {own.length === 0 && viaTeams.length === 0 && <p className="pp__empty">{m.role === 'guest' ? 'Nothing is shared with them yet.' : 'Nothing extra is shared.'}</p>}
          <div className="acc">
            {own.map((g) => (
              <div className="acc__r" key={g.locationType + g.locationId}>
                <span className="acc__path"><small>{g.locationType}</small>{loc(g)?.path ?? 'A location you cannot see'}</span>
                {manage ? (
                  <>
                    <select value={g.level} disabled={busy} onChange={(e) => setAt(g.locationType, g.locationId, e.target.value as Level)} aria-label="Access level">
                      {(Object.keys(LEVEL_LABEL) as Level[]).map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}
                    </select>
                    <button className="icon-btn" disabled={busy} onClick={() => setAt(g.locationType, g.locationId, null)} aria-label="Remove access"><X className="ic" /></button>
                  </>
                ) : <span className="muted">{LEVEL_LABEL[g.level]}</span>}
              </div>
            ))}
            {viaTeams.map((g) => {
              const t = s.teams.find((x) => x.id === g.memberId)!;
              return (
                <div className="acc__r acc__r--team" key={'t' + g.memberId + g.locationId}>
                  <span className="acc__path"><small>{g.locationType}</small>{loc(g)?.path ?? 'A location you cannot see'}</span>
                  <span className="muted">{LEVEL_LABEL[g.level]} via <i className="tdot" style={{ background: t.color }} /> {t.name}</span>
                </div>
              );
            })}
          </div>
          {manage && (
            <div className="acc__add">
              <select value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Share a location">
                <option value="">Share a space, folder or list…</option>
                {locs.filter((l) => !own.some((g) => g.locationType === l.type && g.locationId === l.id)).map((l) => <option key={l.type + l.id} value={`${l.type}:${l.id}`}>{' '.repeat(l.depth)}{l.label}</option>)}
              </select>
              <select value={level} onChange={(e) => setLevel(e.target.value as Level)} aria-label="Access level">
                {(Object.keys(LEVEL_LABEL) as Level[]).map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}
              </select>
              <button className="btn btn--ghost" disabled={!pick || busy} onClick={async () => { const [t, i] = pick.split(':'); await setAt(t as LocType, i, level); setPick(''); }}><Plus className="ic" /> Share</button>
            </div>
          )}
        </>
      )}
      <TeamsOf m={m} manage={manage} />
    </Section>
  );
}

function TeamsOf({ m, manage }: { m: Member; manage: boolean }) {
  const s = useStore();
  const mine = s.teams.filter((t) => t.memberIds.includes(m.id));
  const others = s.teams.filter((t) => !t.memberIds.includes(m.id));
  const setMembers = async (t: Team, ids: string[]) => {
    try {
      await patch(`/api/teams/${t.id}`, { memberIds: ids });
      await s.resync();
    } catch (e) {
      s.toast(errMsg(e));
    }
  };
  if (!mine.length && (!manage || !others.length)) return null;
  return (
    <div className="pp__teams">
      <span className="pp__label">Teams</span>
      <div className="pp__chips">
        {mine.map((t) => (
          <span key={t.id} className="tchip tchip--lg"><i style={{ background: t.color }} />{t.name}
            {manage && <button onClick={() => setMembers(t, t.memberIds.filter((x) => x !== m.id))} aria-label={`Remove from ${t.name}`}><X className="ic" /></button>}
          </span>
        ))}
        {manage && others.length > 0 && (
          <select className="pp__addteam" value="" onChange={(e) => { const t = s.teams.find((x) => x.id === e.target.value); if (t) void setMembers(t, [...t.memberIds, m.id]); }} aria-label="Add to a team">
            <option value="">Add to team…</option>
            {others.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------- work */

function WorkSection({ m, onShow }: { m: Member; onShow: () => void }) {
  const s = useStore();
  const stats = useMemo(() => {
    const statusGroup = new Map<string, string>();
    for (const x of [...s.spaces, ...s.folders, ...s.lists]) for (const st of x.statuses ?? []) statusGroup.set(st.id, st.group);
    const today = new Date().toISOString().slice(0, 10);
    let open = 0, overdue = 0, done = 0;
    for (const t of s.tasks) {
      if (!t.assignees.includes(m.id)) continue;
      const g = statusGroup.get(t.statusId);
      if (g === 'done' || g === 'closed') done++;
      else {
        open++;
        if (t.dueDate && t.dueDate < today) overdue++;
      }
    }
    return { open, overdue, done };
  }, [s.tasks, s.spaces, s.folders, s.lists, m.id]);
  return (
    <Section title="Work">
      <div className="stats">
        <span><b>{stats.open}</b> open</span>
        <span className={cx(stats.overdue > 0 && 'is-over')}><b>{stats.overdue}</b> overdue</span>
        <span><b>{stats.done}</b> done</span>
      </div>
      {stats.open + stats.done > 0 && <button className="btn btn--ghost" onClick={onShow}>See their tasks</button>}
    </Section>
  );
}

/* ------------------------------------------------------------------ modals */

function parseInvitees(text: string) {
  const out: { email: string; name: string }[] = [];
  for (const part of text.split(/[\n,;]+/)) {
    const t = part.trim();
    if (!t) continue;
    const angle = t.match(/^(.*)<([^>]+)>$/);
    const email = (angle ? angle[2] : t).trim().toLowerCase();
    const name = angle ? angle[1].trim().replace(/^"|"$/g, '') : '';
    if (!out.some((x) => x.email === email)) out.push({ email, name });
  }
  return out;
}

function PasswordChoice({ pw, setPw, mustChange, setMustChange }: { pw: { mode: 'generate' | 'type'; value: string }; setPw: (p: { mode: 'generate' | 'type'; value: string }) => void; mustChange: boolean; setMustChange: (v: boolean) => void }) {
  return (
    <div className="fl">
      <span>Password</span>
      <div className="seg" role="radiogroup" aria-label="Password">
        <button type="button" className={cx('seg__b', pw.mode === 'generate' && 'is-on')} onClick={() => setPw({ mode: 'generate', value: '' })}>Generate a strong one</button>
        <button type="button" className={cx('seg__b', pw.mode === 'type' && 'is-on')} onClick={() => setPw({ mode: 'type', value: pw.value })}>Type my own</button>
      </div>
      {pw.mode === 'type' && <input type="text" value={pw.value} onChange={(e) => setPw({ mode: 'type', value: e.target.value })} placeholder="At least 10 characters" autoComplete="off" spellCheck={false} name="kos_new_member_password" data-1p-ignore data-lpignore="true" />}
      <label className="toggle" style={{ marginTop: 4 }}>
        <input type="checkbox" checked={mustChange} onChange={(e) => setMustChange(e.target.checked)} /> Ask them to choose their own password when they first sign in
      </label>
    </div>
  );
}

function InviteModal({ onClose, onDone, onCreds }: { onClose: () => void; onDone: (l: Links) => void; onCreds: (c: Creds) => void }) {
  const s = useStore();
  const me = useMe();
  const [mode, setMode] = useState<'account' | 'link'>('account');
  const [acc, setAcc] = useState({ name: '', email: '', title: '' });
  const [pw, setPw] = useState<{ mode: 'generate' | 'type'; value: string }>({ mode: 'generate', value: '' });
  const [mustChange, setMustChange] = useState(true);
  const [err, setErr] = useState('');
  const [text, setText] = useState('');
  const [role, setRole] = useState<Role>('member');
  const [team, setTeam] = useState('');
  const [busy, setBusy] = useState(false);
  const people = parseInvitees(text);
  const createAccount = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await post<{ name: string; email: string; password: string; mustChange: boolean; signInUrl: string }>('/api/members/accounts', { ...acc, role, teamId: team || undefined, password: pw.mode === 'type' ? pw.value : undefined, mustChange });
      await s.resync();
      onCreds({ title: `${r.name}'s account is ready`, items: [{ name: r.name, email: r.email, password: r.password }], mustChange: r.mustChange, signInUrl: r.signInUrl, failed: [] });
    } catch (e) {
      setErr(errMsg(e));
      setBusy(false);
    }
  };
  const accReady = !!acc.email.trim() && !!acc.name.trim() && (pw.mode === 'generate' || pw.value.length >= 10);
  const submit = async () => {
    setBusy(true);
    const links: Links['links'] = [];
    const failed: Links['failed'] = [];
    const ids: string[] = [];
    for (const p of people) {
      try {
        const r = await post<{ link: string; memberId: string }>('/api/members/invite', { email: p.email, name: p.name, role });
        links.push({ name: p.name || p.email.split('@')[0], email: p.email, link: r.link });
        ids.push(r.memberId);
      } catch (e) {
        failed.push({ name: p.email, message: errMsg(e) });
      }
    }
    if (team && ids.length) await post('/api/members/bulk', { action: 'addToTeam', teamId: team, ids }).catch(() => undefined);
    await s.resync();
    onDone({ title: links.length ? `${links.length} ${links.length === 1 ? 'invitation' : 'invitations'} ready` : 'No invitations sent', links, failed });
  };
  return (
    <Modal
      wide
      title="Add people"
      sub={mode === 'account' ? 'Create a login now and share the details yourself, for example on WhatsApp.' : 'Paste one or more email addresses. Each person gets a link to set their own password.'}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--quiet" onClick={onClose}>Cancel</button>
          {mode === 'account' ? (
            <button className="btn btn--primary" disabled={busy || !accReady} onClick={createAccount}>{busy ? 'Creating…' : 'Create account'}</button>
          ) : (
            <button className="btn btn--primary" disabled={busy || people.length === 0} onClick={submit}>{busy ? 'Inviting…' : people.length > 1 ? `Invite ${people.length} people` : 'Invite'}</button>
          )}
        </>
      }
    >
      <div className="seg" role="tablist" aria-label="How to add">
        <button type="button" role="tab" aria-selected={mode === 'account'} className={cx('seg__b', mode === 'account' && 'is-on')} onClick={() => setMode('account')}>Create account with password</button>
        <button type="button" role="tab" aria-selected={mode === 'link'} className={cx('seg__b', mode === 'link' && 'is-on')} onClick={() => setMode('link')}>Send invitation links</button>
      </div>
      {mode === 'account' ? (
        <>
          <div className="row2">
            <label className="fl"><span>Name</span><input type="text" autoFocus value={acc.name} onChange={(e) => setAcc({ ...acc, name: e.target.value })} placeholder="Sekar Ayu" autoComplete="off" name="kos_new_member_name" /></label>
            <label className="fl"><span>Email, used to sign in</span><input type="text" inputMode="email" value={acc.email} onChange={(e) => setAcc({ ...acc, email: e.target.value })} placeholder="sekar@krona.co.id" autoComplete="off" name="kos_new_member_email" data-1p-ignore data-lpignore="true" /></label>
          </div>
          <label className="fl"><span>Job title, optional</span><input type="text" value={acc.title} onChange={(e) => setAcc({ ...acc, title: e.target.value })} placeholder="Account Manager" autoComplete="off" /></label>
        </>
      ) : (
        <label className="fl">
          <span>Email addresses</span>
          <textarea className="ta" rows={4} autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder={'sekar@krona.co.id\nDimas Pratama <dimas@krona.co.id>'} />
        </label>
      )}
      <div className="row2">
        <label className="fl"><span>Role</span>
          <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {ROLES.filter((r) => r !== 'owner' || me.role === 'owner').map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
          </select>
        </label>
        <label className="fl"><span>Team, optional</span>
          <select value={team} onChange={(e) => setTeam(e.target.value)}>
            <option value="">No team</option>
            {s.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
      </div>
      <p className="pp__hint" style={{ margin: 0 }}>{ROLE_HELP[role]}.{mode === 'link' ? ' Links work for 14 days.' : ''}</p>
      {mode === 'account' && <PasswordChoice pw={pw} setPw={setPw} mustChange={mustChange} setMustChange={setMustChange} />}
      {err && <p className="auth__err">{err}</p>}
    </Modal>
  );
}

function LinksModal({ data, onClose }: { data: Links; onClose: () => void }) {
  const s = useStore();
  const all = data.links.map((l) => `${l.name} (${l.email}): ${l.link}`).join('\n');
  return (
    <Modal
      wide
      title={data.title}
      sub={data.links.length ? (s.mailOn ? 'Each person was emailed their link. The links are here too, in case an email does not arrive.' : 'Email is not set up on K-OS yet, so no one was emailed. Send each person their own link, for example on WhatsApp.') : undefined}
      onClose={onClose}
      footer={
        <>
          {data.links.length > 1 && <button className="btn btn--ghost" onClick={() => copy(all, s.toast, `${data.links.length} links copied`)}><Copy className="ic" /> Copy all links</button>}
          <button className="btn btn--primary" onClick={onClose}>Done</button>
        </>
      }
    >
      {data.links.length > 0 && (
        <div className="links">
          {data.links.map((l) => (
            <div className="links__r" key={l.link}>
              <span className="links__who"><b>{l.name}</b><small>{l.email}</small></span>
              <code>{l.link}</code>
              <button className="icon-btn" onClick={() => copy(l.link, s.toast, `Link for ${l.name} copied`)} aria-label={`Copy link for ${l.name}`}><Copy className="ic" /></button>
            </div>
          ))}
        </div>
      )}
      {data.failed.length > 0 && (
        <div className="links__failed">
          <b>Not done for {data.failed.length}:</b>
          <ul>{data.failed.map((f) => <li key={f.name}>{f.name}: {f.message}</li>)}</ul>
        </div>
      )}
    </Modal>
  );
}

function MergeModal({ from, into: initial, onClose, onDone }: { from: string; into?: string; onClose: () => void; onDone: () => void }) {
  const s = useStore();
  const src = s.members.find((m) => m.id === from);
  const [into, setInto] = useState(initial ?? '');
  const [busy, setBusy] = useState(false);
  const target = s.members.find((m) => m.id === into);
  const assigned = s.tasks.filter((t) => t.assignees.includes(from)).length;
  const commented = s.tasks.reduce((n, t) => n + (t.comments ?? []).filter((c) => c.authorId === from).length, 0);
  if (!src) return null;
  const run = async () => {
    setBusy(true);
    try {
      const r = await post<{ tasks: number; comments: number }>(`/api/members/${from}/merge`, { into });
      await s.resync();
      s.toast(`Merged into ${target?.name}: ${r.tasks} tasks and ${r.comments} comments moved`);
      onDone();
    } catch (e) {
      s.toast(errMsg(e));
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Merge ${src.name}`}
      sub={`${src.email}. Use this for duplicates, such as an old ClickUp account of someone who already joined.`}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--quiet" onClick={onClose}>Cancel</button>
          <button className="btn btn--danger" disabled={!into || busy} onClick={run}>{busy ? 'Merging…' : target ? `Merge into ${target.name}` : 'Merge'}</button>
        </>
      }
    >
      <label className="fl"><span>Keep this person</span>
        <select value={into} onChange={(e) => setInto(e.target.value)} autoFocus>
          <option value="">Choose who stays…</option>
          {s.members.filter((m) => m.id !== from && stateOf(m) !== 'deactivated').sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name)).map((m) => <option key={m.id} value={m.id}>{m.name} ({m.email}){stateOf(m) !== 'joined' ? ' · not joined' : ''}</option>)}
        </select>
      </label>
      <ul className="merge-list">
        <li><b>{assigned}</b> assigned {assigned === 1 ? 'task moves' : 'tasks move'}{target ? ` to ${target.name}` : ''}</li>
        <li><b>{commented}</b> {commented === 1 ? 'comment' : 'comments'}, plus tasks they created, watching and notifications</li>
        <li>Their access and teams. Where both have access, the higher level stays.</li>
        <li>{src.name} is then deactivated and leaves the list. A new ClickUp import maps to the person who stays.</li>
      </ul>
      <p className="pp__hint" style={{ margin: 0 }}>This cannot be undone.</p>
    </Modal>
  );
}
const order = (m: Member) => ({ joined: 0, invited: 1, notinvited: 2, deactivated: 3 })[stateOf(m)];

function ConfirmModal({ title, body, action, onClose, onConfirm }: { title: string; body: string; action: string; onClose: () => void; onConfirm: () => void }) {
  return (
    <Modal title={title} sub={body} onClose={onClose} footer={<><button className="btn btn--quiet" onClick={onClose}>Cancel</button><button className="btn btn--danger" autoFocus onClick={onConfirm}>{action}</button></>}>
      <></>
    </Modal>
  );
}

/* ------------------------------------------------------------------- teams */

function TeamsTab({ admin }: { admin: boolean }) {
  const s = useStore();
  const [edit, setEdit] = useState<Team | 'new' | null>(null);
  const [remove, setRemove] = useState<Team | null>(null);
  const more = usePopover();
  const [menuFor, setMenuFor] = useState<Team | null>(null);
  const sharedCount = (t: Team) => s.grants.filter((g) => g.principal === 'team' && g.memberId === t.id).length;
  return (
    <div className="ppl">
      <div className="teams__intro">
        <p>Teams group people, like Design or the Hanwa client team. Share a space, folder or list with a team and everyone in it gets access, including people who join the team later.</p>
        {admin && <button className="btn btn--primary" onClick={() => setEdit('new')}><Plus className="ic" /> New team</button>}
      </div>
      {s.teams.length === 0 ? (
        <div className="pt__empty">No teams yet.</div>
      ) : (
        <div className="teams">
          {s.teams.map((t) => {
            const people = t.memberIds.map((id) => s.members.find((m) => m.id === id)).filter((m): m is Member => !!m && m.status !== 'removed');
            return (
              <div className="team" key={t.id}>
                <i className="team__sw" style={{ background: t.color }} />
                <div className="team__main">
                  <b>{t.name}</b>
                  <small>{people.length} {people.length === 1 ? 'person' : 'people'} · shared on {sharedCount(t)} {sharedCount(t) === 1 ? 'location' : 'locations'}</small>
                </div>
                <span className="av-stack">{people.slice(0, 6).map((m) => <Avatar key={m.id} m={m} />)}{people.length > 6 && <span className="av" style={{ background: 'var(--bg-3)', color: 'var(--text-2)' }}>+{people.length - 6}</span>}</span>
                {admin && (
                  <>
                    <button className="btn btn--ghost" onClick={() => setEdit(t)}>Edit</button>
                    <button className="icon-btn" aria-label={`More for ${t.name}`} onClick={(e) => { setMenuFor(t); more.toggle(e.currentTarget); }}><MoreHorizontal className="ic" /></button>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
      {more.open && more.rect && menuFor && (
        <Popover rect={more.rect} onClose={more.close} width={200} align="end">
          <MenuItem danger onClick={() => { more.close(); setRemove(menuFor); }}><Trash2 className="ic" /> Delete team</MenuItem>
        </Popover>
      )}
      {edit && <TeamModal team={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {remove && (
        <ConfirmModal
          title={`Delete the ${remove.name} team?`}
          body="The people stay in K-OS. Anything shared with this team is no longer shared with them through it."
          action="Delete team"
          onClose={() => setRemove(null)}
          onConfirm={async () => {
            const t = remove;
            setRemove(null);
            try {
              await del(`/api/teams/${t.id}`);
              await s.resync();
              s.toast(`Deleted ${t.name}`);
            } catch (e) {
              s.toast(errMsg(e));
            }
          }}
        />
      )}
    </div>
  );
}

function TeamModal({ team, onClose }: { team: Team | null; onClose: () => void }) {
  const s = useStore();
  const [name, setName] = useState(team?.name ?? '');
  const [color, setColor] = useState(team?.color ?? TEAM_COLORS[s.teams.length % TEAM_COLORS.length]);
  const [ids, setIds] = useState<string[]>(team?.memberIds ?? []);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const people = s.members.filter((m) => m.status !== 'removed' && (!q || `${m.name} ${m.email}`.toLowerCase().includes(q.toLowerCase()))).sort((a, b) => Number(ids.includes(b.id)) - Number(ids.includes(a.id)) || a.name.localeCompare(b.name));
  const save = async () => {
    setBusy(true);
    try {
      if (team) await patch(`/api/teams/${team.id}`, { name, color, memberIds: ids });
      else await post('/api/teams', { name, color, memberIds: ids });
      await s.resync();
      s.toast(team ? 'Team saved' : `Created ${name}`);
      onClose();
    } catch (e) {
      s.toast(errMsg(e));
      setBusy(false);
    }
  };
  return (
    <Modal
      wide
      title={team ? `Edit ${team.name}` : 'New team'}
      onClose={onClose}
      footer={<><button className="btn btn--quiet" onClick={onClose}>Cancel</button><button className="btn btn--primary" disabled={!name.trim() || busy} onClick={save}>{team ? 'Save team' : 'Create team'}</button></>}
    >
      <div className="row2">
        <label className="fl"><span>Name</span><input type="text" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Design" /></label>
        <div className="fl"><span>Colour</span>
          <div className="swatches">{TEAM_COLORS.map((c) => <button key={c} type="button" className={cx('swatch', c === color && 'is-on')} style={{ background: c }} onClick={() => setColor(c)} aria-label={`Colour ${c}`} />)}</div>
        </div>
      </div>
      <div className="fl">
        <span>People · {ids.length} chosen</span>
        <label className="search-in" style={{ width: '100%' }}><Search className="ic" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people" /></label>
        <div className="picklist">
          {people.map((m) => (
            <label key={m.id} className="picklist__r">
              <input type="checkbox" checked={ids.includes(m.id)} onChange={() => setIds((x) => (x.includes(m.id) ? x.filter((y) => y !== m.id) : [...x, m.id]))} />
              <Avatar m={m} size="sm" />
              <span>{m.name}</span>
              <small>{ROLE_LABEL[m.role]}{stateOf(m) !== 'joined' ? ' · not joined' : ''}</small>
            </label>
          ))}
        </div>
      </div>
    </Modal>
  );
}

function PasswordModal({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: (c: Creds) => void }) {
  const s = useStore();
  const m = s.members.find((x) => x.id === id);
  const [pw, setPw] = useState<{ mode: 'generate' | 'type'; value: string }>({ mode: 'generate', value: '' });
  const [mustChange, setMustChange] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!m) return null;
  const joined = stateOf(m) === 'joined';
  const run = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await post<{ name: string; email: string; password: string; mustChange: boolean; signInUrl: string }>(`/api/members/${id}/password`, { password: pw.mode === 'type' ? pw.value : undefined, mustChange });
      await s.resync();
      onDone({ title: joined ? `New password for ${r.name}` : `${r.name}'s login is ready`, items: [{ name: r.name, email: r.email, password: r.password }], mustChange: r.mustChange, signInUrl: r.signInUrl, failed: [] });
    } catch (e) {
      setErr(errMsg(e));
      setBusy(false);
    }
  };
  return (
    <Modal
      title={joined ? `Set a new password for ${m.name}` : `Create a login for ${m.name}`}
      sub={joined ? 'Their current password stops working and they are signed out everywhere.' : `They sign in with ${m.email}. Their tasks and comments stay theirs.`}
      onClose={onClose}
      footer={<><button className="btn btn--quiet" onClick={onClose}>Cancel</button><button className="btn btn--primary" disabled={busy || (pw.mode === 'type' && pw.value.length < 10)} onClick={run}>{joined ? 'Set password' : 'Create login'}</button></>}
    >
      <PasswordChoice pw={pw} setPw={setPw} mustChange={mustChange} setMustChange={setMustChange} />
      {err && <p className="auth__err">{err}</p>}
    </Modal>
  );
}

function credMessage(c: { name: string; email: string; password: string }, url: string, mustChange: boolean) {
  return [
    `Hi ${c.name.split(' ')[0]}, your K-OS account is ready.`,
    '',
    `Sign in: ${url}`,
    `Email: ${c.email}`,
    `Password: ${c.password}`,
    ...(mustChange ? ['', 'You will be asked to choose your own password when you first sign in.'] : []),
  ].join('\n');
}

function CredsModal({ data, onClose }: { data: Creds; onClose: () => void }) {
  const s = useStore();
  const all = data.items.map((c) => credMessage(c, data.signInUrl, data.mustChange)).join('\n\n---\n\n');
  return (
    <Modal
      wide
      title={data.title}
      sub="Send each person their own details, for example on WhatsApp. The password is shown only now: K-OS stores it scrambled and cannot show it again."
      onClose={onClose}
      footer={
        <>
          {data.items.length > 1 && <button className="btn btn--ghost" onClick={() => copy(all, s.toast, `${data.items.length} logins copied`)}><Copy className="ic" /> Copy all</button>}
          <button className="btn btn--primary" onClick={onClose}>Done</button>
        </>
      }
    >
      <div className="creds">
        {data.items.map((c) => (
          <div className="cred" key={c.email}>
            <div className="cred__h"><b>{c.name}</b><button className="btn btn--ghost" onClick={() => copy(credMessage(c, data.signInUrl, data.mustChange), s.toast, `Message for ${c.name.split(' ')[0]} copied`)}><Copy className="ic" /> Copy message</button></div>
            <dl>
              <dt>Sign in</dt><dd>{data.signInUrl}</dd>
              <dt>Email</dt><dd>{c.email}</dd>
              <dt>Password</dt><dd><code>{c.password}</code></dd>
            </dl>
          </div>
        ))}
      </div>
      {data.mustChange && <p className="pp__hint" style={{ margin: 0 }}>They will choose their own password the first time they sign in.</p>}
      {data.failed.length > 0 && (
        <div className="links__failed">
          <b>Not done for {data.failed.length}:</b>
          <ul>{data.failed.map((f) => <li key={f.name}>{f.name}: {f.message}</li>)}</ul>
        </div>
      )}
    </Modal>
  );
}
