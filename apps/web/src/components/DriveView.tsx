import { useEffect, useState } from 'react';
import { Copy, ExternalLink, RefreshCw } from 'lucide-react';
import { put } from '../lib/api';
import { useStore, useMe } from '../store';
import { get, post } from '../lib/api';
import { TopShell } from './LocationView';

interface Status {
  configured: boolean;
  canStoreSettings: boolean;
  clientId: string | null;
  redirectUri: string;
  origin: string;
  connected: boolean;
  email: string | null;
  rootUrl: string | null;
  folders: { total: number; synced: number };
  files: { total: number; synced: number };
  running: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'not yet');

export function DriveView() {
  const s = useStore();
  const me = useMe();
  const owner = me.role === 'owner';
  const [st, setSt] = useState<Status | null>(null);
  const [err, setErr] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState(false);

  const load = () => get<Status>('/api/drive/status').then(setSt, (e) => setErr((e as Error).message));
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    if (q.get('drive') === 'connected') setNote({ ok: true, text: 'Google Drive is connected. K-OS is creating the folders now.' });
    if (q.get('drive') === 'error') setNote({ ok: false, text: q.get('message') ?? 'Connecting Google Drive did not work.' });
    if (q.has('drive')) history.replaceState(null, '', location.pathname + location.hash);
    void load();
  }, []);
  // Refresh while the first sync runs.
  useEffect(() => {
    if (!st?.connected) return;
    const busy = st.running || st.folders.synced < st.folders.total || st.files.synced < st.files.total;
    const id = setTimeout(load, busy ? 3000 : 30000);
    return () => clearTimeout(id);
  }, [st]);

  const connect = async () => {
    try {
      const r = await post<{ url: string }>('/api/drive/connect');
      location.href = r.url;
    } catch (e) {
      s.toast((e as Error).message);
    }
  };

  const pct = (x: { total: number; synced: number }) => (x.total ? Math.round((x.synced / x.total) * 100) : 100);

  return (
    <>
      <TopShell route={{ kind: 'drive' }} title="Google Drive" />
      <div className="content">
        <div className="drive">
          <p className="drive__intro">
            K-OS keeps a copy of your work structure in Google Drive. Every space, folder and list gets a Drive folder in the same place, and every file uploaded to a task goes into its list's folder. Renames and moves follow. Anything deleted in K-OS stays in Drive, renamed "… - Deleted from K-OS".
          </p>
          {note && <p className={note.ok ? 'drive__ok' : 'auth__err'} role="status">{note.text}</p>}
          {err && <p className="auth__err">{err}</p>}
          {st && owner && (!st.configured || editing) && <AppForm st={st} onSaved={() => { setEditing(false); void load(); }} onCancel={st.configured ? () => setEditing(false) : undefined} />}
          {st && !st.connected && st.configured && !editing && (
            <section className="drive__card">
              <h2>Not connected</h2>
              {owner ? (
                <>
                  <p>You will sign in with Google and allow K-OS to create and manage its own folders and files, and to read (never change) other files you open in K-OS, such as a COS Google Sheet imported into a client project.</p>
                  <button className="btn btn--primary" onClick={connect}>Connect Google Drive</button>
                  <button type="button" className="auth__link" onClick={() => setEditing(true)}>Change the Google client ({st.clientId})</button>
                </>
              ) : (
                <p>An owner of this workspace can connect Google Drive.</p>
              )}
            </section>
          )}
          {st && !st.configured && !owner && <section className="drive__card"><h2>Not set up</h2><p>An owner of this workspace can set up Google Drive.</p></section>}
          {st?.connected && (
            <section className="drive__card">
              <h2>Connected to {st.email}</h2>
              <div className="drive__bars">
                <div>
                  <span>Folders for spaces, folders and lists</span>
                  <b>{st.folders.synced} of {st.folders.total}</b>
                  <i className="bar"><i style={{ width: `${pct(st.folders)}%` }} /></i>
                </div>
                <div>
                  <span>Files</span>
                  <b>{st.files.synced} of {st.files.total}</b>
                  <i className="bar"><i style={{ width: `${pct(st.files)}%` }} /></i>
                </div>
              </div>
              <p className="drive__meta">{st.running ? 'Syncing now…' : `Last checked ${when(st.lastSyncAt)}. K-OS checks every minute and right after each change.`}</p>
              {st.lastError && <p className="auth__err">{st.lastError}</p>}
              <div className="pp__acts">
                {st.rootUrl && <a className="btn btn--ghost" href={st.rootUrl} target="_blank" rel="noreferrer"><ExternalLink className="ic" /> Open the K-OS folder in Drive</a>}
                <button className="btn btn--quiet" onClick={async () => { await post('/api/drive/sync'); s.toast('Syncing'); setTimeout(load, 1500); }}><RefreshCw className="ic" /> Sync now</button>
                {owner && <button className="btn btn--quiet" onClick={connect}>Reconnect</button>}
                {owner && <button className="btn btn--quiet" onClick={async () => { await post('/api/drive/disconnect'); s.toast('Google Drive disconnected. Files already in Drive stay there.'); void load(); }}>Disconnect</button>}
              </div>
            </section>
          )}
        </div>
      </div>
    </>
  );
}

function CopyRow({ label, value }: { label: string; value: string }) {
  const s = useStore();
  return (
    <div className="copyrow">
      <span>{label}</span>
      <code>{value}</code>
      <button type="button" className="icon-btn" aria-label={`Copy ${label}`} onClick={() => navigator.clipboard?.writeText(value).then(() => s.toast('Copied'), () => s.toast('Select it and copy by hand'))}><Copy className="ic" /></button>
    </div>
  );
}

/** One-time: the Google Cloud OAuth client K-OS signs in with. */
function AppForm({ st, onSaved, onCancel }: { st: Status; onSaved: () => void; onCancel?: () => void }) {
  const s = useStore();
  const [clientId, setClientId] = useState(st.clientId ?? '');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      await put('/api/drive/app', { clientId, clientSecret: secret });
      s.toast('Google sign-in saved');
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <section className="drive__card">
      <h2>Set up Google sign-in</h2>
      <p>This is done once. In Google Cloud, create an OAuth client of the type "Web application" and give it these two values:</p>
      <CopyRow label="Authorised JavaScript origin" value={st.origin} />
      <CopyRow label="Authorised redirect URI" value={st.redirectUri} />
      <p>Then paste the client ID and secret that Google shows you. The secret is stored encrypted and never shown again.</p>
      {!st.canStoreSettings && <p className="auth__err">The server is missing SECRET_KEY, so it cannot store these yet.</p>}
      <div className="row2">
        <label className="fl"><span>Client ID</span><input type="text" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="…apps.googleusercontent.com" spellCheck={false} name="google_client_id" autoComplete="off" data-1p-ignore data-lpignore="true" /></label>
        <label className="fl"><span>Client secret</span><input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="GOCSPX-…" name="google_client_secret" autoComplete="new-password" data-1p-ignore data-lpignore="true" /></label>
      </div>
      {err && <p className="auth__err">{err}</p>}
      <div className="pp__acts">
        <button className="btn btn--primary" disabled={busy || !clientId || !secret || !st.canStoreSettings} onClick={save}>Save</button>
        {onCancel && <button className="btn btn--quiet" onClick={onCancel}>Cancel</button>}
      </div>
    </section>
  );
}
