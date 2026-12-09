import { useState } from 'react';
import { useStore, useMe } from '../store';
import { patch } from '../lib/api';
import { TopShell } from './LocationView';
import { Avatar } from './ui';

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
        </div>
      </div>
    </>
  );
}
