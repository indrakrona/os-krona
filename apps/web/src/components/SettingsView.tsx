import { useEffect, useState } from 'react';
import { useStore, useMe } from '../store';
import { del, get, patch, SERVER } from '../lib/api';
import { TopShell } from './LocationView';
import { Avatar } from './ui';
import { ApiKeys, Webhooks } from './ApiSettings';

const ROLE: Record<string, string> = { owner: 'Owner', admin: 'Admin', member: 'Member', guest: 'Guest' };

export function SettingsView() {
  const s = useStore();
  const me = useMe();
  const [name, setName] = useState(me.name);
  const [title, setTitle] = useState(me.title ?? '');
  const [saved, setSaved] = useState('');
  const [cur, setCur] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [pwMsg, setPwMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const saveProfile = async () => {
    if (!name.trim()) return setSaved('Your name cannot be empty');
    try {
      await patch('/api/me', { name, title });
      useStore.setState({ members: s.members.map((m) => (m.id === me.id ? { ...m, name: name.trim(), title: title.trim() } : m)) });
      setSaved('Profile saved');
    } catch (e) {
      setSaved((e as Error).message);
    }
  };

  const savePassword = async () => {
    if (pw !== pw2) return setPwMsg({ ok: false, text: 'The two new passwords are not the same' });
    try {
      await patch('/api/me', { currentPassword: cur, password: pw });
      setCur('');
      setPw('');
      setPw2('');
      setPwMsg({ ok: true, text: 'Password changed' });
    } catch (e) {
      setPwMsg({ ok: false, text: (e as Error).message });
    }
  };

  const toggle = (k: 'notifyEmail' | 'notifyDigest') => {
    const v = !s.profile[k];
    useStore.setState({ profile: { ...s.profile, [k]: v } });
    patch('/api/me', { [k]: v }).catch((e) => s.toast(e.message));
  };

  return (
    <>
      <TopShell route={{ kind: 'settings' }} title="Your profile" />
      <div className="content">
        <div className="settings">
          <section className="set-sec">
            <div className="set-sec__intro">
              <h2>Profile</h2>
              <p>How you appear to the team on tasks, comments and mentions.</p>
            </div>
            <div className="set-sec__body">
              <div className="set-me">
                <Avatar m={me} size="lg" />
                <div>
                  <b>{me.email}</b>
                  <span>{ROLE[me.role]} · {s.workspaceName}</span>
                </div>
              </div>
              <label className="fld">
                <span>Full name</span>
                <input value={name} onChange={(e) => { setName(e.target.value); setSaved(''); }} maxLength={80} />
              </label>
              <label className="fld">
                <span>Job title</span>
                <input value={title} placeholder="Account manager, designer…" onChange={(e) => { setTitle(e.target.value); setSaved(''); }} maxLength={80} />
              </label>
              <div className="set-act">
                <button className="btn btn--primary" onClick={() => void saveProfile()} disabled={name === me.name && title === (me.title ?? '')}>Save profile</button>
                {saved && <span className="muted">{saved}</span>}
              </div>
            </div>
          </section>

          <section className="set-sec">
            <div className="set-sec__intro">
              <h2>Password</h2>
              <p>Use at least 10 characters. A few words you will remember work well.</p>
            </div>
            <div className="set-sec__body">
              <label className="fld">
                <span>Current password</span>
                <input type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} />
              </label>
              <label className="fld">
                <span>New password</span>
                <input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
              </label>
              <label className="fld">
                <span>New password again</span>
                <input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void savePassword()} />
              </label>
              <div className="set-act">
                <button className="btn btn--primary" onClick={() => void savePassword()} disabled={!cur || !pw || !pw2}>Change password</button>
                {pwMsg && <span className={pwMsg.ok ? 'muted' : 'err'}>{pwMsg.text}</span>}
              </div>
            </div>
          </section>

          <section className="set-sec">
            <div className="set-sec__intro">
              <h2>Email notifications</h2>
              <p>Everything also arrives in your K-OS inbox.</p>
            </div>
            <div className="set-sec__body">
              <label className="chk">
                <input type="checkbox" checked={s.profile.notifyEmail} onChange={() => toggle('notifyEmail')} />
                <span><b>When I am assigned or mentioned</b>Sent as it happens.</span>
              </label>
              <label className="chk">
                <input type="checkbox" checked={s.profile.notifyDigest} onChange={() => toggle('notifyDigest')} />
                <span><b>A morning summary of my day</b>What is due and what changed, each morning.</span>
              </label>
            </div>
          </section>
          {SERVER && <ConnectClaude />}
          {SERVER && <ApiKeys />}
          {SERVER && (me.role === 'owner' || me.role === 'admin') && <Webhooks />}
        </div>
      </div>
    </>
  );
}

interface Connection {
  clientId: string;
  name: string;
  since: string;
  lastUsedAt: string | null;
}

const when = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** Add K-OS to Claude as a connector, and see or remove the connections made with this account. */
function ConnectClaude() {
  const toast = useStore((s) => s.toast);
  const url = `${location.origin}/mcp`;
  const [list, setList] = useState<Connection[] | null>(null);
  const [copied, setCopied] = useState(false);
  const load = () => get<Connection[]>('/api/connections').then(setList).catch(() => setList([]));
  useEffect(() => {
    void load();
  }, []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast('Copy the address by hand');
    }
  };
  const remove = async (c: Connection) => {
    try {
      await del(`/api/connections/${encodeURIComponent(c.clientId)}`);
      toast(`${c.name} disconnected`);
      void load();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <section className="set-sec">
      <div className="set-sec__intro">
        <h2>Connect Claude</h2>
        <p>Let Claude find, create and update your K-OS tasks in chat. It works as you, so it sees only what you can open.</p>
      </div>
      <div className="set-sec__body">
        <div className="mcp-url">
          <code>{url}</code>
          <button className="btn btn--ghost" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy address'}</button>
        </div>
        <ol className="mcp-steps">
          <li>In Claude, open Settings, then Connectors, and choose Add custom connector.</li>
          <li>Name it K-OS and paste the address above. Leave the advanced settings empty.</li>
          <li>Choose Connect, sign in to K-OS and allow it.</li>
        </ol>
        <div className="mcp-conns">
          <b>Connected</b>
          {list === null ? (
            <span className="muted">Loading…</span>
          ) : list.length === 0 ? (
            <span className="muted">Nothing is connected with your account yet.</span>
          ) : (
            list.map((c) => (
              <div className="mcp-conn" key={c.clientId}>
                <span>
                  <b>{c.name}</b>
                  <small>Connected {when(c.since)}{c.lastUsedAt ? ` · last used ${when(c.lastUsedAt)}` : ''}</small>
                </span>
                <button className="btn btn--ghost" onClick={() => void remove(c)}>Disconnect</button>
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
}
