import { useEffect, useState } from 'react';
import { useStore, useMe } from '../store';
import { del, get, patch, post } from '../lib/api';

interface Key {
  id: string;
  name: string;
  prefix: string;
  scope: 'read' | 'write';
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  owner: string;
  mine: boolean;
}

interface Delivery {
  id: string;
  event: string;
  status: 'pending' | 'done' | 'failed';
  attempts: number;
  responseCode: number | null;
  error: string | null;
  createdAt: string;
}

interface Hook {
  id: string;
  name: string;
  url: string;
  events: string[];
  locationType: 'space' | 'folder' | 'list' | null;
  locationId: string | null;
  active: boolean;
  disabledReason: string | null;
  failures: number;
  lastDeliveryAt: string | null;
  deliveries: Delivery[];
}

const EVENTS: { id: string; label: string }[] = [
  { id: 'task.created', label: 'Task created' },
  { id: 'task.updated', label: 'Task changed' },
  { id: 'task.completed', label: 'Task finished' },
  { id: 'task.deleted', label: 'Task deleted' },
  { id: 'comment.created', label: 'New comment' },
];

const when = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const time = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Shown once after making a key or webhook: the secret, with a copy button. */
function Secret({ label, value, onDone }: { label: string; value: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="api-secret">
      <b>{label}</b>
      <p>Copy it now. K-OS will not show it again.</p>
      <div className="mcp-url">
        <code>{value}</code>
        <button
          className="btn btn--ghost"
          onClick={() => {
            void navigator.clipboard.writeText(value).then(() => setCopied(true));
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <button className="btn" onClick={onDone}>Done</button>
    </div>
  );
}

/** Personal API keys: other platforms act as you, with your access. */
export function ApiKeys() {
  const toast = useStore((s) => s.toast);
  const me = useMe();
  const [keys, setKeys] = useState<Key[] | null>(null);
  const [name, setName] = useState('');
  const [scope, setScope] = useState<'read' | 'write'>('read');
  const [fresh, setFresh] = useState<string | null>(null);
  const load = () => get<Key[]>('/api/api-keys').then(setKeys).catch(() => setKeys([]));
  useEffect(() => {
    void load();
  }, []);
  if (me.role === 'guest') return null;
  const make = async () => {
    try {
      const k = await post<{ key: string }>('/api/api-keys', { name, scope });
      setFresh(k.key);
      setName('');
      void load();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const revoke = async (k: Key) => {
    if (!confirmRevoke(k)) return;
    try {
      await del(`/api/api-keys/${k.id}`);
      toast(`${k.name} revoked`);
      void load();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <section className="set-sec">
      <div className="set-sec__intro">
        <h2>API keys</h2>
        <p>
          Let another platform read or change work in K-OS. A key acts as you, so it sees only what you can open, and what it does appears under your name. <a href="/api/docs" target="_blank" rel="noreferrer">API reference</a>
        </p>
      </div>
      <div className="set-sec__body">
        {fresh ? (
          <Secret label="Your new API key" value={fresh} onDone={() => setFresh(null)} />
        ) : (
          <>
            <label className="fld">
              <span>What is it for?</span>
              <input value={name} placeholder="Website form, Zapier, reporting…" maxLength={80} onChange={(e) => setName(e.target.value)} />
            </label>
            <div className="fld">
              <span>It can</span>
              <div className="seg">
                <button className={`seg__b${scope === 'read' ? ' is-on' : ''}`} onClick={() => setScope('read')}>Only read</button>
                <button className={`seg__b${scope === 'write' ? ' is-on' : ''}`} onClick={() => setScope('write')}>Read and change</button>
              </div>
            </div>
            <div className="set-act">
              <button className="btn btn--primary" disabled={!name.trim()} onClick={() => void make()}>Make API key</button>
            </div>
          </>
        )}
        <div className="mcp-conns">
          <b>{me.role === 'owner' || me.role === 'admin' ? 'Keys in the workspace' : 'Your keys'}</b>
          {keys === null ? (
            <span className="muted">Loading…</span>
          ) : !keys.length ? (
            <span className="muted">No keys yet.</span>
          ) : (
            keys.map((k) => (
              <div className="mcp-conn" key={k.id}>
                <span>
                  <b>
                    {k.name} <code className="api-prefix">{k.prefix}…</code>
                  </b>
                  <small>
                    {k.scope === 'write' ? 'Read and change' : 'Only read'}
                    {!k.mine ? ` · ${k.owner}` : ''} · made {when(k.createdAt)} · {k.lastUsedAt ? `last used ${when(k.lastUsedAt)}` : 'not used yet'}
                    {k.expiresAt ? ` · expires ${when(k.expiresAt)}` : ''}
                  </small>
                </span>
                <button className="btn btn--ghost" onClick={() => void revoke(k)}>Revoke</button>
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
}

const confirmRevoke = (k: Key) => window.confirm(`Revoke "${k.name}"? Anything using it stops working at once.`);

/** Webhooks: K-OS tells another platform when work changes. Owners and admins. */
export function Webhooks() {
  const s = useStore();
  const toast = s.toast;
  const [hooks, setHooks] = useState<Hook[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<string[]>(['task.created', 'task.completed']);
  const [where, setWhere] = useState('');
  const [fresh, setFresh] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = () => get<Hook[]>('/api/v1/webhooks').then(setHooks).catch(() => setHooks([]));
  useEffect(() => {
    void load();
  }, []);

  const places = [
    ...s.spaces.filter((x) => !x.archived).map((x) => ({ v: `space:${x.id}`, label: x.name })),
    ...s.lists
      .filter((l) => !l.archived)
      .map((l) => {
        const sp = s.spaces.find((x) => x.id === l.spaceId)?.name ?? '';
        const f = l.folderId ? s.folders.find((x) => x.id === l.folderId)?.name : null;
        return { v: `list:${l.id}`, label: `${[sp, f, l.name].filter(Boolean).join(' / ')}` };
      })
      .sort((a, b) => a.label.localeCompare(b.label)),
  ];
  const placeName = (h: Hook) => (h.locationId ? (places.find((p) => p.v === `${h.locationType}:${h.locationId}`)?.label ?? 'one place') : 'all work');

  const add = async () => {
    try {
      const [locationType, locationId] = where ? where.split(':') : [null, null];
      const h = await post<{ secret: string }>('/api/v1/webhooks', { name, url, events, ...(locationId ? { locationType, locationId } : {}) });
      setFresh(h.secret);
      setAdding(false);
      setName('');
      setUrl('');
      void load();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const act = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      toast(done);
      void load();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const ping = async (h: Hook) => {
    try {
      const r = await post<{ ok: boolean; responseCode: number | null; error: string | null }>(`/api/v1/webhooks/${h.id}/ping`);
      toast(r.ok ? `Test delivered (answer ${r.responseCode})` : `Test failed: ${r.error}`);
      void load();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  return (
    <section className="set-sec">
      <div className="set-sec__intro">
        <h2>Webhooks</h2>
        <p>
          Tell another platform the moment work changes, for example to post finished tasks to a chat or update a client report. Each one sends only what you can open. <a href="/api/docs#webhooks" target="_blank" rel="noreferrer">How to receive them</a>
        </p>
      </div>
      <div className="set-sec__body">
        {fresh && <Secret label="Signing secret" value={fresh} onDone={() => setFresh(null)} />}
        {adding ? (
          <>
            <label className="fld">
              <span>Name</span>
              <input value={name} maxLength={80} placeholder="Slack #delivery, client dashboard…" onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="fld">
              <span>Address to send to</span>
              <input value={url} placeholder="https://" onChange={(e) => setUrl(e.target.value)} />
            </label>
            <div className="fld">
              <span>Send when</span>
              <div className="api-events">
                {EVENTS.map((ev) => (
                  <label className="chk" key={ev.id}>
                    <input type="checkbox" checked={events.includes(ev.id)} onChange={() => setEvents(events.includes(ev.id) ? events.filter((x) => x !== ev.id) : [...events, ev.id])} />
                    <span><b>{ev.label}</b></span>
                  </label>
                ))}
              </div>
            </div>
            <label className="fld">
              <span>From</span>
              <select value={where} onChange={(e) => setWhere(e.target.value)}>
                <option value="">All work I can open</option>
                {places.map((p) => (
                  <option key={p.v} value={p.v}>{p.label}</option>
                ))}
              </select>
            </label>
            <div className="set-act">
              <button className="btn btn--primary" disabled={!name.trim() || !url.trim() || !events.length} onClick={() => void add()}>Add webhook</button>
              <button className="btn btn--ghost" onClick={() => setAdding(false)}>Cancel</button>
            </div>
          </>
        ) : (
          <div className="set-act">
            <button className="btn" onClick={() => setAdding(true)}>Add webhook</button>
          </div>
        )}
        <div className="mcp-conns">
          {hooks === null ? (
            <span className="muted">Loading…</span>
          ) : !hooks.length ? (
            <span className="muted">No webhooks yet.</span>
          ) : (
            hooks.map((h) => (
              <div className="api-hook" key={h.id}>
                <div className="mcp-conn">
                  <span>
                    <b>
                      {h.name} {!h.active && <em className="api-off">Off</em>}
                    </b>
                    <small>
                      {h.url}
                      <br />
                      {h.events.map((e) => EVENTS.find((x) => x.id === e)?.label ?? e).join(', ')} · from {placeName(h)}
                      {h.lastDeliveryAt ? ` · last sent ${time(h.lastDeliveryAt)}` : ''}
                    </small>
                    {h.disabledReason && <small className="err">{h.disabledReason}</small>}
                  </span>
                  <span className="api-hook__acts">
                    <button className="btn btn--ghost" onClick={() => setOpen(open === h.id ? null : h.id)}>Deliveries</button>
                    <button className="btn btn--ghost" onClick={() => void ping(h)}>Test</button>
                    {h.active ? (
                      <button className="btn btn--ghost" onClick={() => void act(() => patch(`/api/v1/webhooks/${h.id}`, { active: false }), `${h.name} switched off`)}>Switch off</button>
                    ) : (
                      <button className="btn btn--ghost" onClick={() => void act(() => patch(`/api/v1/webhooks/${h.id}`, { active: true }), `${h.name} switched on`)}>Switch on</button>
                    )}
                    <button className="btn btn--ghost" onClick={() => window.confirm(`Remove "${h.name}"?`) && void act(() => del(`/api/v1/webhooks/${h.id}`), `${h.name} removed`)}>Remove</button>
                  </span>
                </div>
                {open === h.id && (
                  <div className="api-dels">
                    {!h.deliveries.length ? (
                      <span className="muted">Nothing sent yet.</span>
                    ) : (
                      h.deliveries.map((d) => (
                        <div className="api-del" key={d.id}>
                          <span className={`api-dot api-dot--${d.status}`} aria-hidden />
                          <span>{EVENTS.find((x) => x.id === d.event)?.label ?? 'Test'}</span>
                          <small>
                            {time(d.createdAt)} · {d.status === 'done' ? `delivered (${d.responseCode})` : d.status === 'pending' ? `retrying: ${d.error ?? 'waiting'}` : `failed: ${d.error}`}
                          </small>
                          {d.status !== 'done' && (
                            <button className="btn btn--ghost" onClick={() => void act(() => post(`/api/v1/webhooks/${h.id}/deliveries/${d.id}/redeliver`), 'Sent again')}>Send again</button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
}
