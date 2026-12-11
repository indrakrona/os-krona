import { useEffect, useRef, useState } from 'react';
import { CircleCheck, Download, RefreshCw, TriangleAlert, Unplug } from 'lucide-react';
import { useStore } from '../store';
import { del, patch, post } from '../lib/api';
import { AUTO_LABEL, KIND_LABEL, pct, useSync, type JobBrief } from '../lib/clickupSync';
import { TopShell } from './LocationView';
import { cx, timeAgo } from '../lib/util';

type Team = { id: string; name: string; members: number; spaces: { id: string; name: string; private: boolean }[] };

const elapsed = (from: string, to?: string | null) => {
  const s = Math.max(0, Math.round(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
};

function summary(j: JobBrief) {
  const c = j.counts;
  if (j.status === 'running') return 'In progress';
  if (j.status !== 'done') return j.error ?? 'Stopped';
  const parts = [`${c.tasks ?? 0} new tasks`, `${c.updated ?? 0} updated`];
  if (c.comments) parts.push(`${c.comments} new comments`);
  if (c.members) parts.push(`${c.members} new people`);
  return parts.join(', ');
}

/** The Sync panel: live state of the current or last job, Sync buttons and the schedule. */
function SyncPanel({ onChange }: { onChange: () => void }) {
  const s = useStore();
  const { status: st, syncNow, refresh } = useSync();
  const [showLog, setShowLog] = useState(false);
  const logRef = useRef<HTMLPreElement>(null);
  const [, tick] = useState(0);
  const j = st?.latest;
  const running = j?.status === 'running';
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [running]);
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [j?.log.length, showLog]);
  if (!st) return null;
  const c = st.connection;
  const who = (id: string | null) => (id === 'auto' ? 'on schedule' : s.members.find((m) => m.id === id)?.name.split(' ')[0] ?? '');

  return (
    <section className="syncp">
      <div className="syncp__head">
        <div>
          <h2>Sync with ClickUp</h2>
          {c ? (
            <p className="muted">
              {c.teamName || 'ClickUp'}: {c.spaceNames.length ? c.spaceNames.join(', ') : `${c.spaceCount} spaces`}. {c.includeClosed ? 'Closed tasks included' : 'Open tasks only'}{c.includeComments ? ', with comments' : ''}.
            </p>
          ) : (
            <p className="muted">Not connected yet. Run an import below and K-OS remembers the connection, so you can sync with one button afterwards.</p>
          )}
        </div>
        {c && (
          <div className="syncp__btns">
            <button className="btn btn--primary" disabled={running} onClick={() => void syncNow()}>
              <RefreshCw className={cx('ic', running && 'spin')} /> {running ? 'Syncing…' : 'Sync now'}
            </button>
            <button className="btn btn--ghost" disabled={running} onClick={() => void syncNow(true)} title="Reads every task again, not only what changed. Slower.">Sync everything</button>
          </div>
        )}
      </div>

      {j && (
        <div className={cx('syncp__state', `is-${j.status}`)}>
          <div className="syncp__line">
            {j.status === 'running' ? <RefreshCw className="ic spin" /> : j.status === 'done' ? <CircleCheck className="ic" /> : <TriangleAlert className="ic" />}
            <b>
              {j.status === 'running'
                ? `${KIND_LABEL[j.kind]} running`
                : j.status === 'done'
                  ? `${KIND_LABEL[j.kind]} finished ${timeAgo(j.finishedAt ?? j.startedAt)}`
                  : j.status === 'interrupted'
                    ? `${KIND_LABEL[j.kind]} interrupted`
                    : `${KIND_LABEL[j.kind]} failed`}
            </b>
            <span className="muted">
              {who(j.startedBy) ? `started by ${who(j.startedBy)} · ` : ''}
              {running ? `${elapsed(j.startedAt)} so far` : `took ${elapsed(j.startedAt, j.finishedAt)}`}
            </span>
          </div>
          {running ? (
            <>
              <div className="syncp__bar" role="progressbar" aria-valuenow={pct(j.progress)} aria-valuemin={0} aria-valuemax={100}>
                <i style={{ width: `${Math.max(3, pct(j.progress))}%` }} />
              </div>
              <p className="syncp__now">
                {j.progress.listsTotal ? `${j.progress.listsDone} of ${j.progress.listsTotal} lists · ${j.progress.tasks} tasks read` : 'Reading spaces and lists'}
                {j.progress.step ? <span className="muted"> · now: {j.progress.step}</span> : null}
              </p>
              <p className="muted syncp__note">You can leave this page: it keeps going, and the sidebar shows progress. ClickUp allows about 100 requests a minute, so a first import of big spaces takes a while.</p>
            </>
          ) : (
            <p className={cx('syncp__now', j.status !== 'done' && 'err')}>{summary(j)}</p>
          )}
          {j.status !== 'running' && j.status !== 'done' && c && (
            <button className="btn" onClick={() => void syncNow()}>Try again</button>
          )}
          <button className="link" onClick={() => setShowLog((v) => !v)}>{showLog ? 'Hide details' : 'Show details'}</button>
          {showLog && <pre className="importer__log" ref={logRef}>{j.log.join('\n') || 'Starting…'}</pre>}
        </div>
      )}

      {c && (
        <div className="syncp__opts">
          <label className="fl">
            <span>Sync automatically</span>
            <select
              value={c.auto}
              onChange={async (e) => {
                try {
                  await patch('/api/import/clickup/settings', { auto: e.target.value });
                  await refresh();
                } catch (x) {
                  s.toast((x as Error).message);
                }
              }}
            >
              {(Object.keys(AUTO_LABEL) as (keyof typeof AUTO_LABEL)[]).map((k) => <option key={k} value={k}>{AUTO_LABEL[k]}</option>)}
            </select>
          </label>
          <p className="muted syncp__note">
            Last synced {c.lastSyncedAt ? timeAgo(c.lastSyncedAt) : 'never'}. Sync brings over what changed in ClickUp: new tasks, edits, status changes and new comments. ClickUp stays the source for these spaces: if a task changes in ClickUp, its K-OS copy is updated to match. Tasks made in K-OS are never touched.
          </p>
          <div className="syncp__btns">
            <button className="btn btn--ghost" onClick={onChange}>Change spaces or token</button>
            <button
              className="btn btn--quiet"
              onClick={async () => {
                await del('/api/import/clickup/settings').catch((x) => s.toast((x as Error).message));
                await refresh();
                s.toast('ClickUp disconnected. What was imported stays.');
              }}
            >
              <Unplug className="ic" /> Disconnect
            </button>
          </div>
        </div>
      )}

      {st.recent.length > 0 && (
        <details className="syncp__hist">
          <summary>Earlier runs</summary>
          <ul>
            {st.recent.map((r) => (
              <li key={r.id}>
                <span className={cx('runmark', `runmark--${r.status}`)} />
                <b>{KIND_LABEL[r.kind]}</b>
                <span>{summary(r)}</span>
                <span className="muted">{timeAgo(r.startedAt)}{who(r.startedBy) ? ` · ${who(r.startedBy)}` : ''}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

export function ImportView() {
  const st = useSync((x) => x.status);
  const refresh = useSync((x) => x.refresh);
  const [token, setToken] = useState('');
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [teamId, setTeamId] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [closed, setClosed] = useState(true);
  const [comments, setComments] = useState(true);
  const [remember, setRemember] = useState(true);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [wizard, setWizard] = useState(false);
  const wizRef = useRef<HTMLDivElement>(null);
  const connected = !!st?.connection;
  const running = st?.latest?.status === 'running';
  const showWizard = !connected || wizard;

  const connect = async () => {
    setBusy(true);
    setErr('');
    try {
      const t = await post<Team[]>('/api/import/clickup/preview', { token: token.trim() });
      setTeams(t);
      setTeamId(t[0]?.id ?? '');
      setChosen([]);
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };

  const start = async () => {
    setErr('');
    const team = teams?.find((t) => t.id === teamId);
    try {
      await post('/api/import/clickup', {
        token: token.trim(),
        teamId,
        teamName: team?.name,
        spaceIds: chosen,
        spaceNames: team?.spaces.filter((x) => chosen.includes(x.id)).map((x) => x.name),
        includeClosed: closed,
        includeComments: comments,
        remember,
      });
      setWizard(false);
      setTeams(null);
      setToken('');
      await refresh();
      window.scrollTo({ top: 0 });
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const team = teams?.find((t) => t.id === teamId);
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));

  return (
    <>
      <TopShell route={{ kind: 'import' }} title="ClickUp" />
      <div className="content">
        <div className="importer">
          <SyncPanel onChange={() => { setWizard(true); setTimeout(() => wizRef.current?.scrollIntoView({ behavior: 'smooth' }), 50); }} />
          {showWizard && (
            <div ref={wizRef}>
              <h2 className="importer__h">{connected ? 'Change the connection' : 'Connect and import'}</h2>
              <ol className="steps">
                <li className={teams ? 'done' : 'on'}>
                  <h2>Connect ClickUp</h2>
                  <p>In ClickUp, open your avatar menu, then Settings, then Apps, and copy your personal API token. It starts with pk_.</p>
                  <div className="importer__row">
                    <input type="password" className="importer__in" value={token} onChange={(e) => setToken(e.target.value)} placeholder="pk_…" aria-label="ClickUp API token" autoComplete="off" data-1p-ignore />
                    <button className="btn btn--primary" onClick={connect} disabled={busy || !token.trim()}>{busy ? 'Checking…' : 'Connect'}</button>
                  </div>
                </li>
                {teams && (
                  <li className="on">
                    <h2>Choose what to bring over</h2>
                    {teams.length > 1 && (
                      <label className="fl" style={{ maxWidth: 360, marginBottom: 12 }}>
                        <span>ClickUp workspace</span>
                        <select value={teamId} onChange={(e) => { setTeamId(e.target.value); setChosen([]); }}>
                          {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                        </select>
                      </label>
                    )}
                    <p>{team?.name}: {team?.spaces.length} spaces, {team?.members} people. Pick the spaces to import and keep in sync.</p>
                    <div className="importer__spaces">
                      {team?.spaces.map((sp) => (
                        <label key={sp.id} className="toggle">
                          <input type="checkbox" checked={chosen.includes(sp.id)} onChange={() => toggle(sp.id)} /> {sp.name}{sp.private ? <span className="muted"> · private</span> : null}
                        </label>
                      ))}
                    </div>
                    <div className="importer__opts">
                      <label className="toggle"><input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} /> Include closed tasks</label>
                      <label className="toggle"><input type="checkbox" checked={comments} onChange={(e) => setComments(e.target.checked)} /> Include comments (slower)</label>
                      {st?.canSave !== false && <label className="toggle"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember this connection for Sync (the token is stored encrypted)</label>}
                    </div>
                    <p className="muted" style={{ fontSize: 12.5 }}>People are matched by email. Anyone not in K-OS yet is added as invited, so their assignments carry over. Running it again updates what was imported before, without duplicates.</p>
                    <button className="btn btn--primary" onClick={start} disabled={!chosen.length || running}><Download className="ic" /> Import {chosen.length || ''} space{chosen.length === 1 ? '' : 's'}</button>
                    {running && <p className="muted" style={{ fontSize: 12.5 }}>Wait for the current run to finish first.</p>}
                  </li>
                )}
              </ol>
              {connected && <button className="btn btn--quiet" onClick={() => setWizard(false)}>Cancel</button>}
            </div>
          )}
          {err && <p className="auth__err" role="alert">{err}</p>}
        </div>
      </div>
    </>
  );
}
