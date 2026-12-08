import { useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { useStore } from '../store';
import { get, post } from '../lib/api';
import { TopShell } from './LocationView';

type Team = { id: string; name: string; members: number; spaces: { id: string; name: string; private: boolean }[] };
type Job = { id: string; status: 'running' | 'done' | 'failed'; counts: Record<string, number>; log: string[]; error: string | null };

export function ImportView() {
  const s = useStore();
  const [token, setToken] = useState('');
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [teamId, setTeamId] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [closed, setClosed] = useState(true);
  const [comments, setComments] = useState(true);
  const [job, setJob] = useState<Job | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const logRef = useRef<HTMLPreElement>(null);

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
    try {
      const r = await post<{ id: string }>('/api/import/clickup', { token: token.trim(), teamId, spaceIds: chosen, includeClosed: closed, includeComments: comments });
      setJob({ id: r.id, status: 'running', counts: {}, log: [], error: null });
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  useEffect(() => {
    if (!job || job.status !== 'running') return;
    const t = setInterval(async () => {
      try {
        const j = await get<Job>(`/api/import/clickup/jobs/${job.id}`);
        setJob(j);
        if (j.status !== 'running') void s.resync();
      } catch {
        /* keep polling */
      }
    }, 2000);
    return () => clearInterval(t);
  }, [job?.id, job?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [job?.log.length]);

  const team = teams?.find((t) => t.id === teamId);
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));

  return (
    <>
      <TopShell route={{ kind: 'import' }} title="Import from ClickUp" />
      <div className="content">
        <div className="importer">
          <ol className="steps">
            <li className={teams ? 'done' : 'on'}>
              <h2>Connect ClickUp</h2>
              <p>In ClickUp, open your avatar menu, then Settings, then Apps, and copy your personal API token. It starts with pk_. K-OS uses it only for this import and does not store it.</p>
              <div className="importer__row">
                <input type="password" className="importer__in" value={token} onChange={(e) => setToken(e.target.value)} placeholder="pk_…" aria-label="ClickUp API token" />
                <button className="btn btn--primary" onClick={connect} disabled={busy || !token.trim()}>{busy ? 'Checking…' : 'Connect'}</button>
              </div>
            </li>
            {teams && (
              <li className={job ? 'done' : 'on'}>
                <h2>Choose what to bring over</h2>
                {teams.length > 1 && (
                  <label className="fl" style={{ maxWidth: 360, marginBottom: 12 }}>
                    <span>ClickUp workspace</span>
                    <select value={teamId} onChange={(e) => { setTeamId(e.target.value); setChosen([]); }}>
                      {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                  </label>
                )}
                <p>{team?.name}: {team?.spaces.length} spaces, {team?.members} people. Pick the spaces to import. Archives can stay in ClickUp.</p>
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
                </div>
                <p className="muted" style={{ fontSize: 12.5 }}>People are matched by email. Anyone not in K-OS yet is added as invited, so their assignments carry over; send them an invitation from People. Running the import again updates what was imported before, without duplicates.</p>
                <button className="btn btn--primary" onClick={start} disabled={!chosen.length || job?.status === 'running'}><Download className="ic" /> Import {chosen.length || ''} space{chosen.length === 1 ? '' : 's'}</button>
              </li>
            )}
            {job && (
              <li className={job.status === 'running' ? 'on' : 'done'}>
                <h2>{job.status === 'running' ? 'Importing…' : job.status === 'done' ? 'Import finished' : 'Import stopped'}</h2>
                {job.status === 'failed' && <p className="auth__err">{job.error}</p>}
                <p>{job.counts.tasks ?? 0} tasks, {job.counts.lists ?? 0} lists, {job.counts.comments ?? 0} comments{job.counts.requests ? `, ${job.counts.requests} ClickUp requests` : ''}. ClickUp allows about 100 requests a minute, so large spaces take a while.</p>
                <pre className="importer__log" ref={logRef}>{job.log.join('\n') || 'Starting…'}</pre>
              </li>
            )}
          </ol>
          {err && <p className="auth__err" role="alert">{err}</p>}
        </div>
      </div>
    </>
  );
}
