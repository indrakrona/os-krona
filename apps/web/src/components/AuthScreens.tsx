import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { get, post } from '../lib/api';

function Shell({ title, sub, children }: { title: string; sub: string; children: ReactNode }) {
  return (
    <div className="auth">
      <aside className="auth__brand">
        <span className="auth__logo">Krona.</span>
        <p>K-OS is where the Krona team plans, assigns and ships client work.</p>
      </aside>
      <main className="auth__main">
        <div className="auth__box">
          <h1 className="page-title">{title}<span className="dot">.</span></h1>
          <p className="auth__sub">{sub}</p>
          {children}
        </div>
      </main>
    </div>
  );
}

function useForm(run: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await run();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return { busy, error, submit };
}

export function LoginScreen({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const f = useForm(async () => {
    await post('/api/auth/login', { email, password });
    onDone();
  });
  return (
    <Shell title="Sign in" sub="Use the email your invitation was sent to.">
      <form className="auth__form" onSubmit={f.submit}>
        <label className="fl"><span>Email</span><input type="text" inputMode="email" autoComplete="username" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label className="fl"><span>Password</span><input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {f.error && <p className="auth__err" role="alert">{f.error}</p>}
        <button className="btn btn--primary auth__btn" disabled={f.busy || !email || !password}>{f.busy ? 'Signing in…' : 'Sign in'}</button>
        <p className="auth__note">Forgot your password? Ask a K-OS admin to send you a new invitation.</p>
      </form>
    </Shell>
  );
}

export function SetupScreen({ onDone, needsCode }: { onDone: () => void; needsCode?: boolean }) {
  const [code, setCode] = useState('');
  const [ws, setWs] = useState('Krona');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const f = useForm(async () => {
    await post('/api/setup', { workspaceName: ws, name, email, password, setupCode: code });
    onDone();
  });
  return (
    <Shell title="Set up K-OS" sub="Create the workspace and your owner account. You can invite the team next.">
      <form className="auth__form" onSubmit={f.submit}>
        {needsCode && <label className="fl"><span>Setup code</span><input type="text" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} /></label>}
        <label className="fl"><span>Workspace name</span><input type="text" value={ws} onChange={(e) => setWs(e.target.value)} /></label>
        <label className="fl"><span>Your name</span><input type="text" autoFocus value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="fl"><span>Work email</span><input type="text" inputMode="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label className="fl"><span>Password, at least 10 characters</span><input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {f.error && <p className="auth__err" role="alert">{f.error}</p>}
        <button className="btn btn--primary auth__btn" disabled={f.busy || !name || !email || password.length < 10}>{f.busy ? 'Creating…' : 'Create workspace'}</button>
      </form>
    </Shell>
  );
}

export function InviteScreen({ token, onDone }: { token: string; onDone: () => void }) {
  const [info, setInfo] = useState<{ email: string; name: string; workspace: string } | null>(null);
  const [gone, setGone] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  useEffect(() => {
    get<{ email: string; name: string; workspace: string }>(`/api/invites/${encodeURIComponent(token)}`)
      .then((i) => {
        setInfo(i);
        setName(i.name);
      })
      .catch((e) => setGone(e.message));
  }, [token]);
  const f = useForm(async () => {
    await post(`/api/invites/${encodeURIComponent(token)}/accept`, { name, password });
    history.replaceState(null, '', '/');
    onDone();
  });
  if (gone)
    return (
      <Shell title="Invitation not valid" sub={gone}>
        <a className="btn btn--ghost" href="/">Go to sign in</a>
      </Shell>
    );
  if (!info) return <Shell title="Opening your invitation" sub="One moment."><></></Shell>;
  return (
    <Shell title={`Join ${info.workspace}`} sub={`Set a password for ${info.email}.`}>
      <form className="auth__form" onSubmit={f.submit}>
        <label className="fl"><span>Your name</span><input type="text" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="fl"><span>Password, at least 10 characters</span><input type="password" autoFocus autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {f.error && <p className="auth__err" role="alert">{f.error}</p>}
        <button className="btn btn--primary auth__btn" disabled={f.busy || password.length < 10}>{f.busy ? 'Joining…' : 'Join the workspace'}</button>
      </form>
    </Shell>
  );
}
