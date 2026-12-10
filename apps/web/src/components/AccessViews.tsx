import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Eye, History, Lock, Search, Undo2, X } from 'lucide-react';
import { useStore, useMe } from '../store';
import { get, post } from '../lib/api';
import type { AccessEvent, GrantLevel, Member, MemberAccess } from '../types';
import { GRANT_HINT, GRANT_LABEL, GRANT_ORDER, MEMBER_ACCESS_LABEL, effective, type LocType, type Who } from '../lib/access';
import { Avatar, MenuItem, Modal, Popover, usePopover } from './ui';
import { cx, timeAgo } from '../lib/util';

export interface Row {
  type: LocType;
  id: string;
  name: string;
  depth: number;
  isPrivate: boolean;
  parentKey: string | null;
  hasKids: boolean;
}
export interface Change {
  locationType: LocType;
  locationId: string;
  principal: 'member' | 'team';
  memberId: string;
  level: GrantLevel | null;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

/** The workspace as rows: spaces, their folders, and lists. */
export function useTreeRows(): Row[] {
  const s = useStore();
  return useMemo(() => {
    const out: Row[] = [];
    const byPos = <T extends { position: number }>(a: T, b: T) => a.position - b.position;
    for (const sp of [...s.spaces].sort(byPos)) {
      const sk = `space:${sp.id}`;
      const folders = s.folders.filter((f) => f.spaceId === sp.id).sort(byPos);
      const loose = s.lists.filter((l) => l.spaceId === sp.id && !l.folderId).sort(byPos);
      out.push({ type: 'space', id: sp.id, name: sp.name, depth: 0, isPrivate: !!sp.isPrivate, parentKey: null, hasKids: folders.length + loose.length > 0 });
      for (const f of folders) {
        const lists = s.lists.filter((l) => l.folderId === f.id).sort(byPos);
        out.push({ type: 'folder', id: f.id, name: f.name, depth: 1, isPrivate: !!f.isPrivate, parentKey: sk, hasKids: lists.length > 0 });
        for (const l of lists) out.push({ type: 'list', id: l.id, name: l.name, depth: 2, isPrivate: !!l.isPrivate, parentKey: `folder:${f.id}`, hasKids: false });
      }
      for (const l of loose) out.push({ type: 'list', id: l.id, name: l.name, depth: 1, isPrivate: !!l.isPrivate, parentKey: sk, hasKids: false });
    }
    return out;
  }, [s.spaces, s.folders, s.lists]);
}

/** Send changes, update the screen, and offer Undo. */
export function useApplyAccess() {
  const s = useStore();
  return async (changes: Change[], label?: string) => {
    if (!changes.length) return true;
    const before = changes.map((c) => ({
      ...c,
      level: s.grants.find((g) => g.locationType === c.locationType && g.locationId === c.locationId && (g.principal ?? 'member') === c.principal && g.memberId === c.memberId)?.level ?? null,
    }));
    try {
      await post('/api/access/set', { changes });
      await s.resync();
      s.toast(label ?? 'Access saved', async () => {
        await post('/api/access/set', { changes: before }).catch((e) => s.toast(errText(e)));
        await s.resync();
      });
      return true;
    } catch (e) {
      s.toast(errText(e));
      return false;
    }
  };
}

/** One cell: the level and a menu to change it. */
function Cell({ who, row, guest, manage, onPick }: { who: Who; row: Row; guest: boolean; manage: boolean; onPick: (l: GrantLevel | null) => void }) {
  const s = useStore();
  const pop = usePopover();
  const e = effective(s, s.memberAccess, who, row.type, row.id);
  const inheritedNow = e.here ? effective({ ...s, grants: s.grants.filter((g) => !(g.locationType === row.type && g.locationId === row.id && (g.principal ?? 'member') === who.kind && g.memberId === who.id)) }, s.memberAccess, who, row.type, row.id) : e;
  const text = e.level ? GRANT_LABEL[e.level] : 'No';
  return (
    <>
      <button
        className={cx('acell', e.here && 'acell--here', !e.level && 'acell--none', e.level === 'full' && 'acell--full')}
        title={`${text}: ${e.why}`}
        disabled={!manage}
        onClick={(ev) => pop.toggle(ev.currentTarget)}
        aria-label={`${text}, ${e.why}`}
      >
        {text}
      </button>
      {pop.open && pop.rect && (
        <Popover rect={pop.rect} onClose={pop.close} width={248}>
          <div className="pop__title">{row.name}</div>
          <MenuItem checked={!e.here} hint={inheritedNow.level ? GRANT_LABEL[inheritedNow.level] : 'No access'} onClick={() => { pop.close(); if (e.here) onPick(null); }}>
            Inherit from above
          </MenuItem>
          <div className="sep" />
          {GRANT_ORDER.map((l) => {
            const blocked = guest && (l === 'edit' || l === 'full');
            return (
              <MenuItem key={l} checked={e.here === l} hint={blocked ? 'Not for guests' : GRANT_HINT[l]} onClick={() => { if (blocked) return; pop.close(); if (e.here !== l) onPick(l); }}>
                <span className={cx(blocked && 'muted')}>{GRANT_LABEL[l]}</span>
              </MenuItem>
            );
          })}
        </Popover>
      )}
    </>
  );
}

function RowName({ row, open, onToggle }: { row: Row; open: boolean; onToggle: () => void }) {
  return (
    <span className="arow__name" style={{ paddingLeft: 8 + row.depth * 18 }}>
      {row.hasKids ? (
        <button className="arow__tog" onClick={onToggle} aria-label={open ? 'Collapse' : 'Expand'}>
          {open ? <ChevronDown className="ic" /> : <ChevronRight className="ic" />}
        </button>
      ) : (
        <span className="arow__tog" />
      )}
      <span className={cx('arow__label', row.type === 'space' && 'is-space')}>{row.name}</span>
      {row.isPrivate && <Lock className="ic arow__lock" aria-label="Private" />}
    </span>
  );
}

function useCollapse(rows: Row[]) {
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const visible = rows.filter((r) => {
    let p = r.parentKey;
    while (p) {
      if (closed[p]) return false;
      p = rows.find((x) => `${x.type}:${x.id}` === p)?.parentKey ?? null;
    }
    return true;
  });
  return { visible, isOpen: (r: Row) => !closed[`${r.type}:${r.id}`], toggle: (r: Row) => setClosed((c) => ({ ...c, [`${r.type}:${r.id}`]: !c[`${r.type}:${r.id}`] })) };
}

// ------------------------------------------------------------------ Screen 1

type ColFilter = 'all' | 'members' | 'guests' | 'teams';

export function AccessMap() {
  const s = useStore();
  const me = useMe();
  const rows = useTreeRows();
  const apply = useApplyAccess();
  const [filter, setFilter] = useState<ColFilter>('all');
  const [q, setQ] = useState('');
  const [space, setSpace] = useState('');
  const [onlySet, setOnlySet] = useState(false);
  const [history, setHistory] = useState(false);
  const [defaults, setDefaults] = useState(false);
  const col = useCollapse(rows);

  const people = s.members.filter((m) => m.role !== 'owner' && m.role !== 'admin' && m.status !== 'removed');
  const match = (name: string) => !q.trim() || name.toLowerCase().includes(q.trim().toLowerCase());
  const cols: (Who & { name: string; m?: Member; color?: string; count?: number })[] = [
    ...(filter === 'all' || filter === 'teams' ? s.teams.filter((t) => match(t.name)).map((t) => ({ kind: 'team' as const, id: t.id, name: t.name, color: t.color, count: t.memberIds.length })) : []),
    ...(filter !== 'teams' ? people.filter((m) => (filter === 'all' || (filter === 'guests' ? m.role === 'guest' : m.role === 'member')) && match(m.name)).map((m) => ({ kind: 'member' as const, id: m.id, name: m.name, m })) : []),
  ];
  const admins = s.members.filter((m) => (m.role === 'owner' || m.role === 'admin') && m.status !== 'removed');
  const spaceOf = (r: Row) => (r.type === 'space' ? r.id : r.type === 'folder' ? s.folders.find((f) => f.id === r.id)?.spaceId : s.lists.find((l) => l.id === r.id)?.spaceId);
  const hasSetting = (r: Row) => s.grants.some((g) => g.locationType === r.type && g.locationId === r.id);
  const shown = col.visible.filter((r) => (!space || spaceOf(r) === space) && (!onlySet || hasSetting(r) || r.type === 'space'));

  const pick = (who: Who & { name: string }, r: Row, level: GrantLevel | null) =>
    apply([{ locationType: r.type, locationId: r.id, principal: who.kind, memberId: who.id, level }], `${who.name}: ${level ? GRANT_LABEL[level] : 'inherits'} on ${r.name}`);

  return (
    <div className="amap">
      <div className="amap__top">
        <div className="amap__start">
          <span className="muted">Members start with</span>
          <b>{MEMBER_ACCESS_LABEL[s.memberAccess]}</b>
          {me.role === 'owner' && <button className="link" onClick={() => setDefaults(true)}>Change</button>}
        </div>
        <button className="btn btn--ghost" onClick={() => setHistory(true)}><History className="ic" /> History</button>
      </div>
      <div className="amap__filters">
        <div className="seg" role="tablist" aria-label="Show">
          {(['all', 'members', 'guests', 'teams'] as ColFilter[]).map((f) => (
            <button key={f} role="tab" aria-selected={filter === f} className={cx('seg__b', filter === f && 'is-on')} onClick={() => setFilter(f)}>{f[0].toUpperCase() + f.slice(1)}</button>
          ))}
        </div>
        <label className="amap__search"><Search className="ic" /><input placeholder="Find a person or team" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        <select value={space} onChange={(e) => setSpace(e.target.value)} aria-label="Space">
          <option value="">All spaces</option>
          {s.spaces.map((sp) => <option key={sp.id} value={sp.id}>{sp.name}</option>)}
        </select>
        <label className="chk chk--inline"><input type="checkbox" checked={onlySet} onChange={(e) => setOnlySet(e.target.checked)} /> <span>Only places with settings</span></label>
      </div>
      <p className="amap__legend">
        <span className="acell acell--here acell--demo">Edit</span> set on this row
        <span className="acell acell--demo">Edit</span> passed down
        <span className="acell acell--none acell--demo">No</span> no access
        <Lock className="ic" /> private. Hover a cell to see why.
      </p>
      <div className="amap__scroll">
        <table className="agrid">
          <thead>
            <tr>
              <th className="agrid__corner">Space, folder, list</th>
              <th className="agrid__admins" title={admins.map((a) => a.name).join(', ')}>
                <span className="agrid__h">Owners and admins<small>{admins.length} · Full everywhere</small></span>
              </th>
              {cols.map((c) => (
                <th key={c.kind + c.id}>
                  <span className="agrid__h">
                    {c.kind === 'team' ? <i className="team-sq" style={{ background: c.color }} /> : <Avatar m={c.m} size="sm" />}
                    <span>
                      {c.name.split(' ')[0]}
                      <small>{c.kind === 'team' ? `Team of ${c.count}` : c.m?.role === 'guest' ? 'Guest' : c.m?.title || 'Member'}</small>
                    </span>
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.type + r.id} className={cx(`arow--${r.type}`, r.isPrivate && 'arow--private')}>
                <th scope="row"><RowName row={r} open={col.isOpen(r)} onToggle={() => col.toggle(r)} /></th>
                <td className="agrid__admins"><span className="acell acell--full acell--fixed">Full</span></td>
                {cols.map((c) => (
                  <td key={c.kind + c.id}>
                    <Cell who={c} row={r} guest={c.m?.role === 'guest'} manage onPick={(l) => void pick(c, r, l)} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!cols.length && <p className="panel__empty" style={{ padding: 16 }}>No one matches. Owners and admins always have Full access.</p>}
      </div>
      {history && <HistoryModal onClose={() => setHistory(false)} />}
      {defaults && <MemberDefaultModal onClose={() => setDefaults(false)} />}
    </div>
  );
}

// ------------------------------------------------------------------ Screen 2

export function PersonAccess({ m, manage }: { m: Member; manage: boolean }) {
  const s = useStore();
  const rows = useTreeRows();
  const apply = useApplyAccess();
  const col = useCollapse(rows);
  const [copy, setCopy] = useState(false);
  const isAdminRole = m.role === 'owner' || m.role === 'admin';
  const own = s.grants.filter((g) => (g.principal ?? 'member') === 'member' && g.memberId === m.id);
  const who: Who = { kind: 'member', id: m.id };
  const canOpen = rows.filter((r) => r.type === 'list' && effective(s, s.memberAccess, who, 'list', r.id).level).length;
  const totalLists = rows.filter((r) => r.type === 'list').length;

  if (isAdminRole) return <p className="pp__p">{m.role === 'owner' ? 'Owners' : 'Admins'} have Full access to everything, so there is no map to set.</p>;
  return (
    <div className="pacc">
      <p className="pp__p">
        Can open {canOpen} of {totalLists} lists. {m.role === 'guest' ? 'Guests see only what is shared with them.' : s.memberAccess === 'closed' ? 'Members see only what they are given.' : 'Members see everything that is not private.'}
      </p>
      {manage && (
        <div className="pacc__actions">
          <button className="btn btn--ghost" onClick={() => setCopy(true)}>Copy access from…</button>
          {m.status === 'active' && <button className="btn btn--ghost" onClick={() => void s.startPreview(m.id)}><Eye className="ic" /> Preview as {m.name.split(' ')[0]}</button>}
          {m.role === 'guest' && own.length > 0 && (
            <button className="btn btn--ghost" onClick={() => void apply(own.map((g) => ({ locationType: g.locationType, locationId: g.locationId, principal: 'member' as const, memberId: m.id, level: null })), `Removed all of ${m.name}'s access`)}>
              <X className="ic" /> Remove all access
            </button>
          )}
        </div>
      )}
      <div className="pacc__list">
        {col.visible.map((r) => {
          const e = effective(s, s.memberAccess, who, r.type, r.id);
          return (
            <div key={r.type + r.id} className={cx('pacc__row', `arow--${r.type}`, !e.level && 'is-none')}>
              <RowName row={r} open={col.isOpen(r)} onToggle={() => col.toggle(r)} />
              <span className="pacc__why">{e.why}</span>
              <Cell who={who} row={r} guest={m.role === 'guest'} manage={manage} onPick={(l) => void apply([{ locationType: r.type, locationId: r.id, principal: 'member', memberId: m.id, level: l }], `${m.name}: ${l ? GRANT_LABEL[l] : 'inherits'} on ${r.name}`)} />
            </div>
          );
        })}
      </div>
      {copy && <CopyAccessModal target={m} onClose={() => setCopy(false)} />}
    </div>
  );
}

export function CopyAccessModal({ target, onClose }: { target: Member; onClose: () => void }) {
  const s = useStore();
  const [from, setFrom] = useState('');
  const [plan, setPlan] = useState<{ add: number; change: number; remove: number; teams: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const options = s.members.filter((m) => m.id !== target.id && m.status !== 'removed' && m.role !== 'owner' && m.role !== 'admin');
  useEffect(() => {
    setPlan(null);
    setErr('');
    if (!from) return;
    post<typeof plan>('/api/access/copy', { targetId: target.id, fromId: from, dryRun: true }).then(setPlan).catch((e) => setErr(errText(e)));
  }, [from, target.id]);
  const nothing = plan && !plan.add && !plan.change && !plan.remove && !plan.teams.length;
  const go = async () => {
    setBusy(true);
    try {
      await post('/api/access/copy', { targetId: target.id, fromId: from });
      await s.resync();
      s.toast(`${target.name} now has the same access as ${s.members.find((m) => m.id === from)?.name}`);
      onClose();
    } catch (e) {
      setErr(errText(e));
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Copy access to ${target.name}`}
      sub="They get the same settings and teams as the person you pick. Their own settings that the other person does not have are removed."
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--quiet" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" disabled={!plan || !!nothing || busy} onClick={() => void go()}>Copy access</button>
        </>
      }
    >
      <label className="fld">
        <span>Copy from</span>
        <select value={from} onChange={(e) => setFrom(e.target.value)}>
          <option value="">Choose a person…</option>
          {options.map((m) => <option key={m.id} value={m.id}>{m.name}{m.role === 'guest' ? ' (guest)' : m.title ? ` · ${m.title}` : ''}</option>)}
        </select>
      </label>
      {plan && (
        <ul className="plan">
          {nothing ? <li>They already have the same access. Nothing to change.</li> : (
            <>
              {plan.add > 0 && <li>{plan.add} new {plan.add === 1 ? 'setting' : 'settings'}</li>}
              {plan.change > 0 && <li>{plan.change} {plan.change === 1 ? 'setting changes' : 'settings change'} level</li>}
              {plan.remove > 0 && <li>{plan.remove} of their own {plan.remove === 1 ? 'setting is' : 'settings are'} removed</li>}
              {plan.teams.length > 0 && <li>Joins {plan.teams.join(', ')}</li>}
              {target.role === 'guest' && <li className="muted">As a guest, anything above Comment is lowered to Comment.</li>}
            </>
          )}
        </ul>
      )}
      {err && <p className="err">{err}</p>}
    </Modal>
  );
}

// ------------------------------------------------------------------ History

export function HistoryModal({ onClose, memberId }: { onClose: () => void; memberId?: string }) {
  const s = useStore();
  const [rows, setRows] = useState<AccessEvent[] | null>(null);
  const [err, setErr] = useState('');
  const load = () => get<AccessEvent[]>(`/api/access/history${memberId ? `?memberId=${memberId}` : ''}`).then(setRows).catch((e) => setErr(errText(e)));
  useEffect(() => {
    void load();
  }, [memberId]); // eslint-disable-line react-hooks/exhaustive-deps
  const place = (e: AccessEvent) => {
    if (e.locationType === 'space') return s.spaces.find((x) => x.id === e.locationId)?.name;
    if (e.locationType === 'folder') return s.folders.find((x) => x.id === e.locationId)?.name;
    return s.lists.find((x) => x.id === e.locationId)?.name;
  };
  const who = (e: AccessEvent) => (e.principal === 'team' ? `team ${s.teams.find((t) => t.id === e.memberId)?.name ?? '(removed)'}` : s.members.find((m) => m.id === e.memberId)?.name ?? 'someone');
  const undo = async (e: AccessEvent) => {
    try {
      await post('/api/access/set', { changes: [{ locationType: e.locationType, locationId: e.locationId, principal: e.principal, memberId: e.memberId, level: e.from }] });
      await s.resync();
      await load();
    } catch (x) {
      s.toast(errText(x));
    }
  };
  const recent = (e: AccessEvent) => Date.now() - Date.parse(e.at) < 30 * 864e5;
  return (
    <Modal wide title="Access history" sub="Every change to who can open what, newest first." onClose={onClose} footer={<button className="btn btn--primary" onClick={onClose}>Done</button>}>
      {err && <p className="err">{err}</p>}
      {rows && !rows.length && <p className="muted">No changes yet.</p>}
      <ul className="ahist">
        {rows?.map((e) => (
          <li key={e.id}>
            <span className="ahist__txt">
              <b>{s.members.find((m) => m.id === e.actorId)?.name.split(' ')[0] ?? 'Someone'}</b> {e.to ? `gave ${who(e)} ${GRANT_LABEL[e.to]}` : `removed ${who(e)}'s setting`} on <b>{place(e) ?? 'a deleted place'}</b>
              {e.from && e.to ? <span className="muted"> (was {GRANT_LABEL[e.from]})</span> : null}
            </span>
            <span className="ahist__when">{timeAgo(e.at)}</span>
            {recent(e) && place(e) ? <button className="icon-btn" title="Undo this change" aria-label="Undo this change" onClick={() => void undo(e)}><Undo2 className="ic" /></button> : <span />}
          </li>
        ))}
      </ul>
    </Modal>
  );
}

// ------------------------------------------------------------------ Member starting point

export function MemberDefaultModal({ onClose }: { onClose: () => void }) {
  const s = useStore();
  const [mode, setMode] = useState<MemberAccess>(s.memberAccess);
  const [keep, setKeep] = useState(true);
  const [plan, setPlan] = useState<{ kept: number; people: number; seeNothing: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    setPlan(null);
    if (mode !== 'closed' || s.memberAccess === 'closed') return;
    post<typeof plan>('/api/access/member-default', { memberAccess: mode, keepWork: keep, dryRun: true }).then(setPlan).catch((e) => setErr(errText(e)));
  }, [mode, keep, s.memberAccess]);
  const save = async () => {
    setBusy(true);
    try {
      await post('/api/access/member-default', { memberAccess: mode, keepWork: keep });
      await s.resync();
      s.toast(`Members now start with: ${MEMBER_ACCESS_LABEL[mode].toLowerCase()}`);
      onClose();
    } catch (e) {
      setErr(errText(e));
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Where members start"
      sub="Guests always start with nothing. Owners and admins always have Full access."
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--quiet" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" disabled={busy || mode === s.memberAccess} onClick={() => void save()}>Save</button>
        </>
      }
    >
      {(['closed', 'open-edit', 'open-full'] as MemberAccess[]).map((m) => (
        <label key={m} className="chk radio">
          <input type="radio" name="ma" checked={mode === m} onChange={() => setMode(m)} />
          <span>
            <b>{MEMBER_ACCESS_LABEL[m]}</b>
            {m === 'closed' ? 'Members see only the spaces, folders and lists you give them, like guests.' : m === 'open-edit' ? 'Members work on tasks everywhere; only Full holders change settings or sharing.' : 'Every member can also delete and change sharing everywhere. This is how K-OS started.'}
          </span>
        </label>
      ))}
      {mode === 'closed' && s.memberAccess !== 'closed' && (
        <div className="warnbox">
          <label className="chk">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
            <span><b>Keep each member's access to lists where they have work</b>Lists with tasks assigned to them or made by them stay open to them at Edit.</span>
          </label>
          {plan && (
            <p>
              {keep && plan.kept ? `${plan.kept} list ${plan.kept === 1 ? 'setting' : 'settings'} will be added for ${plan.people} ${plan.people === 1 ? 'member' : 'members'}. ` : ''}
              {plan.seeNothing.length ? `${plan.seeNothing.length} ${plan.seeNothing.length === 1 ? 'member' : 'members'} will see nothing until you give them access: ${plan.seeNothing.slice(0, 8).join(', ')}${plan.seeNothing.length > 8 ? '…' : ''}.` : 'Every member keeps at least one list.'}
            </p>
          )}
        </div>
      )}
      {err && <p className="err">{err}</p>}
    </Modal>
  );
}

// ------------------------------------------------------------------ Bulk

export function GiveAccessModal({ people, onClose }: { people: Member[]; onClose: () => void }) {
  const rows = useTreeRows();
  const apply = useApplyAccess();
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [level, setLevel] = useState<GrantLevel>('edit');
  const [busy, setBusy] = useState(false);
  const targets = people.filter((m) => m.role !== 'owner' && m.role !== 'admin');
  const hasGuest = targets.some((m) => m.role === 'guest');
  const places = rows.filter((r) => picked[`${r.type}:${r.id}`]);
  const go = async () => {
    setBusy(true);
    const lv = hasGuest && (level === 'edit' || level === 'full') ? level : level;
    const changes: Change[] = [];
    for (const m of targets) for (const r of places) changes.push({ locationType: r.type, locationId: r.id, principal: 'member', memberId: m.id, level: m.role === 'guest' && (lv === 'edit' || lv === 'full') ? 'comment' : lv });
    if (await apply(changes, `${GRANT_LABEL[level]} for ${targets.length} ${targets.length === 1 ? 'person' : 'people'} on ${places.length} ${places.length === 1 ? 'place' : 'places'}`)) onClose();
    else setBusy(false);
  };
  return (
    <Modal
      wide
      title={`Give access to ${targets.length} ${targets.length === 1 ? 'person' : 'people'}`}
      sub={targets.map((m) => m.name).join(', ')}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--quiet" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" disabled={!places.length || !targets.length || busy} onClick={() => void go()}>
            Give {GRANT_LABEL[level]} on {places.length} {places.length === 1 ? 'place' : 'places'}
          </button>
        </>
      }
    >
      <label className="fld">
        <span>Level</span>
        <select value={level} onChange={(e) => setLevel(e.target.value as GrantLevel)}>
          {GRANT_ORDER.map((l) => <option key={l} value={l}>{GRANT_LABEL[l]}: {GRANT_HINT[l].toLowerCase()}</option>)}
        </select>
      </label>
      {hasGuest && (level === 'edit' || level === 'full') && <p className="muted" style={{ fontSize: 12.5 }}>Guests get Comment, the most a guest can have.</p>}
      <div className="givelist">
        {rows.map((r) => (
          <label key={r.type + r.id} className="givelist__r" style={{ paddingLeft: 8 + r.depth * 18 }}>
            <input type="checkbox" checked={!!picked[`${r.type}:${r.id}`]} onChange={(e) => setPicked((p) => ({ ...p, [`${r.type}:${r.id}`]: e.target.checked }))} />
            <span className={cx(r.type === 'space' && 'is-space')}>{r.name}</span>
            {r.isPrivate && <Lock className="ic arow__lock" />}
          </label>
        ))}
      </div>
    </Modal>
  );
}

/** The bar shown at the top of K-OS while previewing as someone. */
export function PreviewBar() {
  const s = useStore();
  if (!s.previewAs) return null;
  const m = s.members.find((x) => x.id === s.previewAs);
  return (
    <div className="previewbar" role="status">
      <Eye className="ic" />
      <span>Previewing K-OS as <b>{m?.name ?? 'someone'}</b>. This is exactly what they can open. Nothing can be changed.</span>
      <button className="btn" onClick={() => void s.stopPreview()}>Exit preview</button>
    </div>
  );
}
