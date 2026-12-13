import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { ArrowDown, ArrowUp, Check, Lock, Plus, Trash2 } from 'lucide-react';
import { useStore, statusesForList } from '../store';
import { Modal } from './ui';
import { STATUS_COLORS } from '../data/seed';
import type { FieldType, Status, StatusGroup, GrantLevel } from '../types';
import { GRANT_LABEL, GRANT_ORDER, effective } from '../lib/access';
import { patch as apiPatch, put as apiPut, post as apiPost } from '../lib/api';
import { Avatar } from './ui';
import { uid } from '../lib/util';
import { GROUP_LABEL, GROUP_ORDER } from '../lib/view';

type Kind = 'space' | 'folder' | 'list';
export type Dialog =
  | { type: 'space' }
  | { type: 'folder'; spaceId: string }
  | { type: 'list'; spaceId: string; folderId: string | null }
  | { type: 'rename'; kind: Kind; id: string; name: string }
  | { type: 'delete'; kind: Kind; id: string; name: string }
  | { type: 'statuses'; kind: 'space' | 'list'; id: string }
  | { type: 'field'; listId: string }
  | { type: 'share'; kind: Kind; id: string }
  | { type: 'cleanup'; kind: Kind; id: string; name: string };

export const useDialog = create<{ d: Dialog | null; open: (d: Dialog) => void; close: () => void }>((set) => ({
  d: null,
  open: (d) => set({ d }),
  close: () => set({ d: null }),
}));

const SPACE_COLORS = ['#EC5051', '#16171D', '#3b6fd8', '#7b5cd6', '#1f9aa3', '#2f9e6b', '#d8912b', '#4b4e55'];

export function Dialogs() {
  const d = useDialog((s) => s.d);
  const close = useDialog((s) => s.close);
  if (!d) return null;
  switch (d.type) {
    case 'space':
      return <SpaceDialog onClose={close} />;
    case 'folder':
      return <FolderDialog spaceId={d.spaceId} onClose={close} />;
    case 'list':
      return <ListDialog spaceId={d.spaceId} folderId={d.folderId} onClose={close} />;
    case 'rename':
      return <RenameDialog {...d} onClose={close} />;
    case 'delete':
      return <DeleteDialog {...d} onClose={close} />;
    case 'statuses':
      return <StatusDialog kind={d.kind} id={d.id} onClose={close} />;
    case 'field':
      return <FieldDialog listId={d.listId} onClose={close} />;
    case 'share':
      return <ShareDialog kind={d.kind} id={d.id} onClose={close} />;
    case 'cleanup':
      return <CleanupDialog {...d} onClose={close} />;
  }
}

function SpaceDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [color, setColor] = useState(SPACE_COLORS[2]);
  const [priv, setPriv] = useState(false);
  const addSpace = useStore((s) => s.addSpace);
  const navigate = useStore((s) => s.navigate);
  const submit = () => {
    if (!name.trim()) return;
    const id = addSpace(name.trim(), color, priv);
    navigate({ kind: 'space', id });
    onClose();
  };
  return (
    <Modal
      title="Create a space"
      sub="A space holds one department, team or client group, with its own statuses."
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--quiet" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" onClick={submit} disabled={!name.trim()}>Create space</button>
        </>
      }
    >
      <label className="fl">
        <span>Name</span>
        <input type="text" autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} placeholder="For example: Social Media & Community" />
      </label>
      <div className="fl">
        <span>Colour</span>
        <div className="swatches">
          {SPACE_COLORS.map((c) => (
            <button key={c} type="button" className={`swatch${c === color ? ' is-on' : ''}`} style={{ background: c }} onClick={() => setColor(c)} aria-label={`Colour ${c}`}>
              {c === color && <Check className="ic" />}
            </button>
          ))}
        </div>
      </div>
      <label className="toggle">
        <input type="checkbox" checked={priv} onChange={(e) => setPriv(e.target.checked)} />
        <Lock className="ic" /> Private: only people you invite can see it
      </label>
    </Modal>
  );
}

function FolderDialog({ spaceId, onClose }: { spaceId: string; onClose: () => void }) {
  const [name, setName] = useState('');
  const [tpl, setTpl] = useState<'client' | 'empty'>('client');
  const addFolder = useStore((s) => s.addFolder);
  const navigate = useStore((s) => s.navigate);
  const submit = () => {
    if (!name.trim()) return;
    const id = addFolder(spaceId, name.trim(), tpl);
    navigate({ kind: 'folder', id });
    onClose();
  };
  return (
    <Modal
      title="Create a folder"
      sub="A folder groups the lists of one client or project."
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--quiet" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" onClick={submit} disabled={!name.trim()}>Create folder</button>
        </>
      }
    >
      <label className="fl">
        <span>Name</span>
        <input type="text" autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} placeholder="Client or project name" />
      </label>
      <div className="fl">
        <span>Start from</span>
        <div className="choice">
          <button type="button" className={tpl === 'client' ? 'is-on' : ''} onClick={() => setTpl('client')}>
            <b>Krona client template</b>
            <span>Content Calendar with Channel and Format fields, To-Dos, MoM and Documents.</span>
          </button>
          <button type="button" className={tpl === 'empty' ? 'is-on' : ''} onClick={() => setTpl('empty')}>
            <b>Empty folder</b>
            <span>One blank list to start from.</span>
          </button>
        </div>
      </div>
    </Modal>
  );
}

function ListDialog({ spaceId, folderId, onClose }: { spaceId: string; folderId: string | null; onClose: () => void }) {
  const [name, setName] = useState('');
  const addList = useStore((s) => s.addList);
  const navigate = useStore((s) => s.navigate);
  const submit = () => {
    if (!name.trim()) return;
    const id = addList(spaceId, folderId, name.trim());
    navigate({ kind: 'list', id });
    onClose();
  };
  return (
    <Modal
      title="Create a list"
      sub="Lists hold tasks. They use the statuses of their folder or space until you set their own."
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--quiet" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" onClick={submit} disabled={!name.trim()}>Create list</button>
        </>
      }
    >
      <label className="fl">
        <span>Name</span>
        <input type="text" autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} placeholder="For example: Content Calendar" />
      </label>
    </Modal>
  );
}

function RenameDialog({ kind, id, name: initial, onClose }: { kind: Kind; id: string; name: string; onClose: () => void }) {
  const [name, setName] = useState(initial);
  const rename = useStore((s) => s.rename);
  const submit = () => {
    if (!name.trim()) return;
    rename(kind, id, name.trim());
    onClose();
  };
  return (
    <Modal
      title={`Rename ${kind}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--quiet" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" onClick={submit} disabled={!name.trim()}>Save name</button>
        </>
      }
    >
      <label className="fl">
        <span>Name</span>
        <input type="text" autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} onFocus={(e) => e.target.select()} />
      </label>
    </Modal>
  );
}

function DeleteDialog({ kind, id, name, onClose }: { kind: Kind; id: string; name: string; onClose: () => void }) {
  const remove = useStore((s) => s.remove);
  const toast = useStore((s) => s.toast);
  const count = useStore((s) => {
    const lists = kind === 'list' ? [id] : s.lists.filter((l) => (kind === 'space' ? l.spaceId === id : l.folderId === id)).map((l) => l.id);
    return s.tasks.filter((t) => lists.includes(t.listId)).length;
  });
  return (
    <Modal
      title={`Delete "${name}"?`}
      sub={`This deletes the ${kind}${kind !== 'list' ? ', every list in it' : ''} and ${count} task${count === 1 ? '' : 's'}. It can't be undone.`}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--quiet" onClick={onClose}>Cancel</button>
          <button
            className="btn btn--danger"
            autoFocus
            onClick={() => {
              remove(kind, id);
              toast(`Deleted ${kind} "${name}"`);
              onClose();
            }}
          >
            Delete {kind}
          </button>
        </>
      }
    >
      <></>
    </Modal>
  );
}

function StatusDialog({ kind, id, onClose }: { kind: 'space' | 'list'; id: string; onClose: () => void }) {
  const store = useStore();
  const list = kind === 'list' ? store.lists.find((l) => l.id === id) : undefined;
  const inherited = kind === 'list' && !list?.statuses;
  const current = kind === 'list' ? statusesForList(store, id) : store.spaces.find((s) => s.id === id)!.statuses;
  const [custom, setCustom] = useState(!inherited);
  const [rows, setRows] = useState<Status[]>(current.map((s) => ({ ...s })));
  const parentName =
    kind === 'list' && list
      ? (list.folderId && store.folders.find((f) => f.id === list.folderId)?.statuses ? store.folders.find((f) => f.id === list.folderId)!.name : store.spaces.find((s) => s.id === list.spaceId)?.name)
      : '';

  const upd = (i: number, p: Partial<Status>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const move = (i: number, dir: -1 | 1) =>
    setRows((r) => {
      const j = i + dir;
      if (j < 0 || j >= r.length) return r;
      const n = [...r];
      [n[i], n[j]] = [n[j], n[i]];
      return n;
    });
  const valid = rows.length > 0 && rows.every((r) => r.name.trim()) && rows.some((r) => r.group === 'done' || r.group === 'closed');
  const save = () => {
    const sorted = [...rows].sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));
    store.setStatuses(kind, id, kind === 'list' && !custom ? undefined : sorted.map((r) => ({ ...r, name: r.name.trim() })));
    store.toast('Statuses saved');
    onClose();
  };

  return (
    <Modal
      wide
      title={`Statuses for ${kind === 'list' ? list?.name : store.spaces.find((s) => s.id === id)?.name}`}
      sub="The group decides whether a task counts as open or complete. Tasks on a removed status move to the closest one."
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--quiet" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" onClick={save} disabled={custom && !valid}>Save statuses</button>
        </>
      }
    >
      {kind === 'list' && (
        <div className="choice">
          <button type="button" className={!custom ? 'is-on' : ''} onClick={() => setCustom(false)}>
            <b>Use {parentName}'s statuses</b>
            <span>Changes there apply here too.</span>
          </button>
          <button type="button" className={custom ? 'is-on' : ''} onClick={() => setCustom(true)}>
            <b>Custom for this list</b>
            <span>This list keeps its own workflow.</span>
          </button>
        </div>
      )}
      {custom && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {rows.map((r, i) => (
            <div className="st-row" key={r.id}>
              <ColorDot value={r.color} onChange={(c) => upd(i, { color: c })} />
              <input type="text" value={r.name} onChange={(e) => upd(i, { name: e.target.value })} aria-label="Status name" />
              <select value={r.group} onChange={(e) => upd(i, { group: e.target.value as StatusGroup })} aria-label="Status group">
                {GROUP_ORDER.map((g) => (
                  <option key={g} value={g}>{GROUP_LABEL[g]}</option>
                ))}
              </select>
              <span className="mv">
                <button type="button" onClick={() => move(i, -1)} aria-label="Move up"><ArrowUp className="ic" /></button>
                <button type="button" onClick={() => move(i, 1)} aria-label="Move down"><ArrowDown className="ic" /></button>
              </span>
              <button type="button" onClick={() => setRows((x) => x.filter((_, j) => j !== i))} aria-label="Remove status" disabled={rows.length <= 1}>
                <Trash2 className="ic" />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="btn btn--quiet"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => setRows((x) => [...x, { id: uid('st-'), name: 'New status', color: STATUS_COLORS[x.length % STATUS_COLORS.length], group: 'active' }])}
          >
            <Plus className="ic" /> Add status
          </button>
          {!valid && <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>Every status needs a name, and at least one must be in the Done or Closed group.</p>}
        </div>
      )}
    </Modal>
  );
}

function ColorDot({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  const i = STATUS_COLORS.indexOf(value);
  return (
    <button type="button" className="colorbtn" style={{ background: value, borderRadius: '50%' }} onClick={() => onChange(STATUS_COLORS[(i + 1) % STATUS_COLORS.length])} aria-label="Change colour" title="Click to change colour" />
  );
}

const FIELD_TYPES: { id: FieldType; name: string }[] = [
  { id: 'dropdown', name: 'Dropdown' },
  { id: 'text', name: 'Text' },
  { id: 'number', name: 'Number' },
  { id: 'money', name: 'Money (Rp)' },
  { id: 'date', name: 'Date' },
  { id: 'checkbox', name: 'Checkbox' },
  { id: 'url', name: 'Link' },
];

function FieldDialog({ listId, onClose }: { listId: string; onClose: () => void }) {
  const [name, setName] = useState('');
  const [type, setType] = useState<FieldType>('dropdown');
  const [opts, setOpts] = useState('');
  const addField = useStore((s) => s.addField);
  const toast = useStore((s) => s.toast);
  const options = opts.split(',').map((o) => o.trim()).filter(Boolean);
  const ok = name.trim() && (type !== 'dropdown' || options.length > 0);
  const submit = () => {
    if (!ok) return;
    addField(listId, {
      id: uid('fd-'),
      name: name.trim(),
      type,
      ...(type === 'dropdown' ? { options: options.map((o, i) => ({ id: uid('o-'), name: o, color: STATUS_COLORS[(i + 1) % STATUS_COLORS.length] })) } : {}),
    });
    toast(`Added field "${name.trim()}"`);
    onClose();
  };
  return (
    <Modal
      title="Add a custom field"
      sub="The field appears on every task in this list, as a column and in the task panel."
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--quiet" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" onClick={submit} disabled={!ok}>Add field</button>
        </>
      }
    >
      <label className="fl">
        <span>Name</span>
        <input type="text" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="For example: Approval by" />
      </label>
      <label className="fl">
        <span>Type</span>
        <select value={type} onChange={(e) => setType(e.target.value as FieldType)}>
          {FIELD_TYPES.map((t) => (
            <option key={t.id} value={t.id}>{t.name}</option>
          ))}
        </select>
      </label>
      {type === 'dropdown' && (
        <label className="fl">
          <span>Options, separated by commas</span>
          <input type="text" value={opts} onChange={(e) => setOpts(e.target.value)} placeholder="Draft, Waiting client, Approved" onKeyDown={(e) => e.key === 'Enter' && submit()} />
        </label>
      )}
    </Modal>
  );
}

const LEVEL_LABEL: Record<GrantLevel, string> = { none: 'No access', view: 'Can view', comment: 'Can comment', edit: 'Can edit', full: 'Full access' };

function ShareDialog({ kind, id, onClose }: { kind: Kind; id: string; onClose: () => void }) {
  const s = useStore();
  const loc = kind === 'space' ? s.spaces.find((x) => x.id === id) : kind === 'folder' ? s.folders.find((x) => x.id === id) : s.lists.find((x) => x.id === id);
  const [priv, setPriv] = useState(!!loc?.isPrivate);
  const [rows, setRows] = useState(s.grants.filter((g) => g.locationType === kind && g.locationId === id).map((g) => ({ memberId: g.memberId, principal: g.principal ?? 'member', level: g.level })));
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const candidates = s.members.filter((m) => m.role !== 'owner' && m.role !== 'admin' && m.status !== 'removed' && !rows.some((r) => r.principal === 'member' && r.memberId === m.id));
  const teamCandidates = s.teams.filter((t) => !rows.some((r) => r.principal === 'team' && r.memberId === t.id));
  // Everyone who can open it with the settings as they stand in this dialog (unsaved changes included).
  const sim = (isPrivate: boolean) => {
    const t = {
      ...s,
      spaces: s.spaces.map((x) => (kind === 'space' && x.id === id ? { ...x, isPrivate } : x)),
      folders: s.folders.map((x) => (kind === 'folder' && x.id === id ? { ...x, isPrivate } : x)),
      lists: s.lists.map((x) => (kind === 'list' && x.id === id ? { ...x, isPrivate } : x)),
      grants: [...s.grants.filter((g) => !(g.locationType === kind && g.locationId === id)), ...rows.map((r) => ({ ...r, locationType: kind, locationId: id }))],
    };
    return s.members
      .filter((m) => m.status !== 'removed' && m.role !== 'owner' && m.role !== 'admin')
      .map((m) => ({ m, e: effective(t, s.memberAccess, { kind: 'member', id: m.id }, kind, id) }))
      .filter((x) => x.e.level);
  };
  const canOpen = sim(priv);
  const lose = priv && !loc?.isPrivate ? sim(false).length - canOpen.length : 0;
  const groups = [
    { label: 'Set here', items: canOpen.filter((x) => x.e.why === 'Set here') },
    { label: 'Through a team', items: canOpen.filter((x) => x.e.why.startsWith('Through')) },
    { label: 'Passed down from above', items: canOpen.filter((x) => x.e.why.startsWith('Set on')) },
    { label: 'Member default', items: canOpen.filter((x) => x.e.why === 'Member default') },
  ].filter((g) => g.items.length);
  const admins = s.members.filter((m) => (m.role === 'owner' || m.role === 'admin') && m.status !== 'removed').length;
  const save = async () => {
    setBusy(true);
    try {
      if (priv !== !!loc?.isPrivate) await apiPatch(`/api/${kind === 'space' ? 'spaces' : kind === 'folder' ? 'folders' : 'lists'}/${id}`, { isPrivate: priv });
      await apiPut(`/api/grants/${kind}/${id}`, { grants: rows });
      s.toast('Access saved');
      await s.resync();
      onClose();
    } catch (e) {
      s.toast((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal
      wide
      title={`Share "${loc?.name ?? ''}"`}
      sub={`Owners and admins always have access. ${s.memberAccess === 'closed' ? 'Members and guests see only what is shared with them' : 'Members see everything that is not private. Guests see only what you share with them'}. No access shuts one person out.`}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--quiet" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" onClick={save} disabled={busy}>Save access</button>
        </>
      }
    >
      <label className="toggle">
        <input type="checkbox" checked={priv} onChange={(e) => setPriv(e.target.checked)} />
        <Lock className="ic" /> Private: only people listed below, plus owners and admins
      </label>
      {priv && !loc?.isPrivate && lose > 0 && <p className="warnline">{lose} {lose === 1 ? 'person' : 'people'} will no longer see this.</p>}
      <div className="fl">
        <span>People and teams with explicit access</span>
        {rows.length === 0 && <p className="muted" style={{ margin: 0, fontSize: 13 }}>{priv ? 'No one yet besides owners and admins.' : 'No one has explicit access. Members already see this; add guests to share it with clients.'}</p>}
        {rows.map((r, i) => {
          const m = r.principal === 'member' ? s.members.find((x) => x.id === r.memberId) : undefined;
          const t = r.principal === 'team' ? s.teams.find((x) => x.id === r.memberId) : undefined;
          return (
            <div key={r.principal + r.memberId} className="share-row">
              {t ? <span className="team-sq" style={{ background: t.color }} /> : <Avatar m={m} size="sm" />}
              <span className="share-row__name">{t ? <>{t.name}<span className="muted"> · team of {t.memberIds.length}</span></> : <>{m?.name}{m?.role === 'guest' ? <span className="muted"> · guest</span> : null}</>}</span>
              <select value={r.level} onChange={(e) => setRows((x) => x.map((y, j) => (j === i ? { ...y, level: e.target.value as GrantLevel } : y)))} aria-label={`Access for ${t?.name ?? m?.name}`}>
                {GRANT_ORDER.filter((l) => !(m?.role === 'guest' && (l === 'edit' || l === 'full'))).map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}
              </select>
              <button type="button" className="btn btn--quiet" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>Remove</button>
            </div>
          );
        })}
        {candidates.length + teamCandidates.length > 0 && (
          <div className="share-row share-row--add">
            <select value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Add a person or team" style={{ flex: 1 }}>
              <option value="">Add a person or team…</option>
              {teamCandidates.length > 0 && <optgroup label="Teams">{teamCandidates.map((t) => <option key={t.id} value={`team:${t.id}`}>{t.name} ({t.memberIds.length})</option>)}</optgroup>}
              <optgroup label="People">{candidates.map((m) => <option key={m.id} value={`member:${m.id}`}>{m.name}{m.role === 'guest' ? ' (guest)' : ''}</option>)}</optgroup>
            </select>
            <button type="button" className="btn btn--ghost" disabled={!pick} onClick={() => { const [principal, memberId] = pick.split(':') as ['member' | 'team', string]; setRows((x) => [...x, { memberId, principal, level: 'comment' }]); setPick(''); }}>Add</button>
          </div>
        )}
      </div>
      <div className="fl">
        <span>Who can open it ({canOpen.length + admins})</span>
        <div className="whocan">
          {groups.map((g) => (
            <div key={g.label} className="whocan__g">
              <b>{g.label}</b>
              {g.items.map(({ m, e }) => (
                <span key={m.id} className="whocan__p" title={e.why}>
                  <Avatar m={m} size="sm" /> {m.name}
                  <small>{GRANT_LABEL[e.level!]}{m.role === 'guest' ? ' · Guest' : ''}{g.label === 'Through a team' || g.label === 'Passed down from above' ? ` · ${e.why.replace(/^Through /, '').replace(/^Set on /, 'from ')}` : ''}</small>
                </span>
              ))}
            </div>
          ))}
          <div className="whocan__g"><b>Owners and admins</b><span className="muted">{admins} with Full access everywhere</span></div>
        </div>
      </div>
    </Modal>
  );
}

interface CleanupPreview {
  count: number;
  subtasks: number;
  assigned: number;
  oldest: string | null;
  newest: string | null;
}

const fmtDay = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** Mark old open tasks done in one go: quietly, dated to their own dates, with undo. */
function CleanupDialog({ kind, id, name, onClose }: { kind: Kind; id: string; name: string; onClose: () => void }) {
  const store = useStore();
  const [before, setBefore] = useState(() => new Date(Date.now() - 182 * 864e5).toISOString().slice(0, 10));
  const [pv, setPv] = useState<CleanupPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ id: string | null; count: number } | null>(null);
  const [undone, setUndone] = useState<number | null>(null);
  useEffect(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(before)) return;
    let live = true;
    setPv(null);
    apiPost<CleanupPreview>('/api/cleanup/preview', { kind, id, before })
      .then((r) => live && setPv(r))
      .catch((e: Error) => live && store.toast(e.message));
    return () => {
      live = false;
    };
  }, [before]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async () => {
    setBusy(true);
    try {
      const r = await apiPost<{ id: string | null; count: number }>('/api/cleanup', { kind, id, before });
      setDone(r);
      await store.resync();
    } catch (e) {
      store.toast((e as Error).message);
    }
    setBusy(false);
  };
  const undo = async () => {
    if (!done?.id) return;
    setBusy(true);
    try {
      const r = await apiPost<{ restored: number }>(`/api/cleanup/${done.id}/undo`);
      setUndone(r.restored);
      await store.resync();
    } catch (e) {
      store.toast((e as Error).message);
    }
    setBusy(false);
  };

  if (done) {
    return (
      <Modal
        title={undone !== null ? 'Clean-up undone' : `${done.count} ${done.count === 1 ? 'task' : 'tasks'} marked done`}
        sub={undone !== null ? `${undone} ${undone === 1 ? 'task is' : 'tasks are'} open again.` : `Old open work in ${name} is closed. Changed your mind? Undo puts every task back as it was, unless someone has changed it since.`}
        onClose={onClose}
        footer={
          <>
            {undone === null && done.id && <button className="btn btn--quiet" disabled={busy} onClick={() => void undo()}>{busy ? 'Undoing…' : 'Undo'}</button>}
            <button className="btn btn--primary" autoFocus onClick={onClose}>Close</button>
          </>
        }
      >
        <></>
      </Modal>
    );
  }
  return (
    <Modal
      title="Close old open tasks"
      sub={`Mark open tasks in ${name} as done, when their due date (or created date, if they have none) is before the date you pick.`}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--quiet" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" disabled={busy || !pv?.count} onClick={() => void run()}>
            {busy ? 'Marking done…' : pv ? `Mark ${pv.count} ${pv.count === 1 ? 'task' : 'tasks'} done` : 'Mark done'}
          </button>
        </>
      }
    >
      <label className="fld">
        <span>Before</span>
        <input type="date" value={before} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setBefore(e.target.value)} />
      </label>
      <div className="cleanup-pv" aria-live="polite">
        {!pv ? (
          <span className="muted">Counting…</span>
        ) : pv.count === 0 ? (
          <span className="muted">No open tasks here from before {fmtDay(before)}.</span>
        ) : (
          <>
            <b>{pv.count} open {pv.count === 1 ? 'task' : 'tasks'}</b>
            <span>
              From {fmtDay(pv.oldest!)} to {fmtDay(pv.newest!)}. {pv.subtasks} {pv.subtasks === 1 ? 'is a subtask' : 'are subtasks'}, {pv.assigned} {pv.assigned === 1 ? 'has' : 'have'} someone assigned.
            </span>
          </>
        )}
      </div>
      <ul className="cleanup-notes">
        <li>Nobody is notified.</li>
        <li>Each task is dated to its own due or created date, so this week's numbers stay as they are.</li>
        <li>You can undo it afterwards.</li>
      </ul>
    </Modal>
  );
}
