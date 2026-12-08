import { useEffect, useState } from 'react';
import { ExternalLink, RefreshCw } from 'lucide-react';
import { useStore, useMe } from '../store';
import { get, post } from '../lib/api';
import { TopShell } from './LocationView';

interface Status {
  configured: boolean;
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
          {st && !st.connected && (
            <section className="drive__card">
              <h2>Not connected</h2>
              {!st.configured ? (
                <p>Google sign-in is not set up on the server yet. It needs a Google Cloud client ID and secret.</p>
              ) : owner ? (
                <>
                  <p>You will sign in with Google and allow K-OS to create and manage its own folders and files. K-OS cannot see anything else in your Drive.</p>
                  <button className="btn btn--primary" onClick={connect}>Connect Google Drive</button>
                </>
              ) : (
                <p>An owner of this workspace can connect Google Drive.</p>
              )}
            </section>
          )}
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
