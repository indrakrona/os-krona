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
          <h1 className="page-title">{title}<span className="stop">.</span></h1>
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
  const [forgot, setForgot] = useState(false);
  const f = useForm(async () => {
    await post('/api/auth/login', { email, password });
    onDone();
  });
  if (forgot) return <ForgotScreen email={email} onBack={() => setForgot(false)} />;
  return (
    <Shell title="Sign in" sub="Use the email your invitation was sent to.">
      <form className="auth__form" onSubmit={f.submit}>
        <label className="fl"><span>Email</span><input type="text" inputMode="email" autoComplete="username" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label className="fl"><span>Password</span><input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {f.error && <p className="auth__err" role="alert">{f.error}</p>}
        <button className="btn btn--primary auth__btn" disabled={f.busy || !email || !password}>{f.busy ? 'Signing in…' : 'Sign in'}</button>
        <button type="button" className="auth__link" onClick={() => setForgot(true)}>Forgot your password?</button>
      </form>
    </Shell>
  );
}

function ForgotScreen({ email: initial, onBack }: { email: string; onBack: () => void }) {
  const [email, setEmail] = useState(initial);
  const [sent, setSent] = useState(false);
  const f = useForm(async () => {
    await post('/api/auth/forgot', { email });
    setSent(true);
  });
  if (sent)
    return (
      <Shell title="Check your email" sub={`If ${email} has a K-OS account, a link to set a new password is on its way. It works for an hour.`}>
        <p className="auth__note">Nothing after a few minutes? Ask a K-OS admin for a reset link. They can make one from the People page.</p>
        <button type="button" className="btn btn--ghost auth__btn" onClick={onBack}>Back to sign in</button>
      </Shell>
    );
  return (
    <Shell title="Reset your password" sub="Enter the email you sign in with. We will send you a link to set a new password.">
      <form className="auth__form" onSubmit={f.submit}>
        <label className="fl"><span>Email</span><input type="text" inputMode="email" autoComplete="username" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        {f.error && <p className="auth__err" role="alert">{f.error}</p>}
        <button className="btn btn--primary auth__btn" disabled={f.busy || !email}>{f.busy ? 'Sending…' : 'Send reset link'}</button>
        <button type="button" className="auth__link" onClick={onBack}>Back to sign in</button>
      </form>
    </Shell>
  );
}

export function ResetScreen({ token, onDone }: { token: string; onDone: () => void }) {
  const [info, setInfo] = useState<{ email: string; name: string } | null>(null);
  const [gone, setGone] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  useEffect(() => {
    get<{ email: string; name: string }>(`/api/reset/${encodeURIComponent(token)}`).then(setInfo, (e) => setGone(e.message));
  }, [token]);
  const f = useForm(async () => {
    if (password !== again) throw new Error('The two passwords do not match');
    await post(`/api/reset/${encodeURIComponent(token)}`, { password });
    history.replaceState(null, '', '/');
    onDone();
  });
  if (gone)
    return (
      <Shell title="Reset link not valid" sub={gone}>
        <a className="btn btn--ghost" href="/">Go to sign in</a>
      </Shell>
    );
  if (!info) return <Shell title="Opening your reset link" sub="One moment."><></></Shell>;
  return (
    <Shell title="Set a new password" sub={`For ${info.email}. Other devices will be signed out.`}>
      <form className="auth__form" onSubmit={f.submit}>
        <label className="fl"><span>New password, at least 10 characters</span><input type="password" autoFocus autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <label className="fl"><span>Type it again</span><input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></label>
        {f.error && <p className="auth__err" role="alert">{f.error}</p>}
        <button className="btn btn--primary auth__btn" disabled={f.busy || password.length < 10 || !again}>{f.busy ? 'Saving…' : 'Save and sign in'}</button>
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

/** After signing in with a password an admin chose: pick your own before using K-OS. */
export function ChoosePasswordScreen({ name, onDone }: { name: string; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const f = useForm(async () => {
    if (password !== again) throw new Error('The two passwords do not match');
    await post('/api/me/first-password', { password });
    onDone();
  });
  return (
    <Shell title={`Welcome, ${name.split(' ')[0]}`} sub="Your account was set up with a temporary password. Choose your own to continue.">
      <form className="auth__form" onSubmit={f.submit}>
        <label className="fl"><span>New password, at least 10 characters</span><input type="password" autoFocus autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <label className="fl"><span>Type it again</span><input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></label>
        {f.error && <p className="auth__err" role="alert">{f.error}</p>}
        <button className="btn btn--primary auth__btn" disabled={f.busy || password.length < 10 || !again}>{f.busy ? 'Saving…' : 'Save and continue'}</button>
        <button type="button" className="auth__link" onClick={async () => { await post('/api/auth/logout'); location.reload(); }}>Sign out</button>
      </form>
    </Shell>
  );
}
