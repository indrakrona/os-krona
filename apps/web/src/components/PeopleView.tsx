import { useState, type FormEvent } from 'react';
import { Copy, UserPlus } from 'lucide-react';
import { useStore, useMe } from '../store';
import { del, patch, post } from '../lib/api';
import { TopShell } from './LocationView';
import { Avatar } from './ui';
import type { Role } from '../types';

const ROLE_HELP: Record<Role, string> = {
  owner: 'Everything, including owners and billing',
  admin: 'Everything except changing owners',
  member: 'All public spaces, plus what is shared',
  guest: 'Only what is shared with them',
};

export function PeopleView() {
  const s = useStore();
  const me = useMe();
  const isOwner = me.role === 'owner';
  const admin = isOwner || me.role === 'admin';
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('member');
  const [link, setLink] = useState<{ email: string; url: string } | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const invite = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const r = await post<{ link: string }>('/api/members/invite', { email, name, role });
      setLink({ email, url: r.link });
      setEmail('');
      setName('');
      s.toast(`Invitation sent to ${email}`);
      void s.resync();
    } catch (x) {
      setErr((x as Error).message);
    }
    setBusy(false);
  };

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      s.toast(ok);
      void s.resync();
    } catch (x) {
      s.toast((x as Error).message);
    }
  };

  const active = s.members.filter((m) => m.status !== 'invited');
  const invited = s.members.filter((m) => m.status === 'invited');

  return (
    <>
      <TopShell route={{ kind: 'people' }} title="People" />
      <div className="content">
        <div className="people">
          {admin && (
            <form className="invite" onSubmit={invite}>
              <h2>Invite someone</h2>
              <div className="invite__row">
                <label className="fl"><span>Email</span><input type="text" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@krona.co.id" /></label>
                <label className="fl"><span>Name</span><input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Optional" /></label>
                <label className="fl"><span>Role</span>
                  <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
                    {(isOwner ? ['owner', 'admin', 'member', 'guest'] : ['admin', 'member', 'guest']).map((r) => <option key={r} value={r}>{r[0].toUpperCase() + r.slice(1)}</option>)}
                  </select>
                </label>
                <button className="btn btn--primary" disabled={busy || !email}><UserPlus className="ic" /> Send invitation</button>
              </div>
              <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>{ROLE_HELP[role]}. The invitation link works for 14 days.</p>
              {err && <p className="auth__err" role="alert">{err}</p>}
              {link && (
                <div className="invite__link">
                  <span>If the email does not arrive, send {link.email} this link:</span>
                  <code>{link.url}</code>
                  <button type="button" className="btn btn--ghost" onClick={() => navigator.clipboard?.writeText(link.url).then(() => s.toast('Link copied'), () => s.toast('Copy the link by hand'))}><Copy className="ic" /> Copy</button>
                </div>
              )}
            </form>
          )}

          <h2 className="people__h">Members <span className="muted">{active.length}</span></h2>
          <div className="ptable" role="table">
            {active.map((m) => (
              <div className="prow" role="row" key={m.id}>
                <Avatar m={m} size="lg" />
                <div className="prow__who"><b>{m.name}{m.id === me.id ? ' (you)' : ''}</b><span>{m.email}</span></div>
                {admin && m.id !== me.id && (isOwner || m.role !== 'owner') ? (
                  <select className="prow__role" value={m.role} onChange={(e) => act(() => patch(`/api/members/${m.id}`, { role: e.target.value }), `${m.name} is now ${e.target.value}`)} aria-label={`Role for ${m.name}`}>
                    {(isOwner ? ['owner', 'admin', 'member', 'guest'] : ['admin', 'member', 'guest']).map((r) => <option key={r} value={r}>{r[0].toUpperCase() + r.slice(1)}</option>)}
                  </select>
                ) : (
                  <span className="prow__role prow__role--ro">{m.role[0].toUpperCase() + m.role.slice(1)}</span>
                )}
                {admin && m.id !== me.id && (isOwner || m.role !== 'owner') ? (
                  <button className="btn btn--quiet" onClick={() => act(() => del(`/api/members/${m.id}`), `Removed ${m.name}`)}>Remove</button>
                ) : <span />}
              </div>
            ))}
          </div>

          {invited.length > 0 && (
            <>
              <h2 className="people__h">Invited, not joined yet <span className="muted">{invited.length}</span></h2>
              <div className="ptable">
                {invited.map((m) => (
                  <div className="prow" key={m.id}>
                    <Avatar m={m} size="lg" />
                    <div className="prow__who"><b>{m.name}</b><span>{m.email}</span></div>
                    <span className="prow__role prow__role--ro">{m.role[0].toUpperCase() + m.role.slice(1)}</span>
                    {admin ? (
                      <button className="btn btn--quiet" onClick={() => act(async () => { const r = await post<{ link: string }>('/api/members/invite', { email: m.email, name: m.name, role: m.role }); setLink({ email: m.email!, url: r.link }); }, `Invitation sent again to ${m.email}`)}>Send again</button>
                    ) : <span />}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
