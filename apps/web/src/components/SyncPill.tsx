import { RefreshCw, TriangleAlert } from 'lucide-react';
import { useStore } from '../store';
import { pct, useSync } from '../lib/clickupSync';
import { cx, timeAgo } from '../lib/util';

/** ClickUp sync state in the sidebar, for admins: running with progress, last synced, or stopped. */
export function SyncPill() {
  const s = useStore();
  const st = useSync((x) => x.status);
  const syncNow = useSync((x) => x.syncNow);
  if (!st || (!st.connection && !st.latest)) return null;
  const j = st.latest;
  const go = () => s.navigate({ kind: 'import' });
  if (j?.status === 'running') {
    const p = pct(j.progress);
    return (
      <div className="syncpill is-running" role="status">
        <RefreshCw className="ic spin" aria-hidden />
        <button className="syncpill__txt" onClick={go} title={j.progress.step}>
          <b>{j.kind === 'import' ? 'Importing from ClickUp' : 'Syncing ClickUp'}</b>
          <span>{j.progress.listsTotal ? `${j.progress.listsDone} of ${j.progress.listsTotal} lists · ${j.progress.tasks} tasks` : j.progress.step || 'Starting…'}</span>
        </button>
        <span className="syncpill__bar"><i style={{ width: `${Math.max(4, p)}%` }} /></span>
      </div>
    );
  }
  const bad = j && (j.status === 'failed' || j.status === 'interrupted');
  return (
    <div className={cx('syncpill', bad && 'is-bad')}>
      {bad ? <TriangleAlert className="ic" aria-hidden /> : <RefreshCw className="ic" aria-hidden />}
      <button className="syncpill__txt" onClick={go}>
        <b>{bad ? (j!.status === 'interrupted' ? 'ClickUp sync interrupted' : 'ClickUp sync failed') : 'ClickUp synced'}</b>
        <span>{bad ? 'Open to see why' : st.connection?.lastSyncedAt ? timeAgo(st.connection.lastSyncedAt) : j?.finishedAt ? timeAgo(j.finishedAt) : 'Not yet'}</span>
      </button>
      {st.connection && (
        <button className="syncpill__go" onClick={() => void syncNow()} title="Sync now" aria-label="Sync now with ClickUp">
          {bad ? 'Retry' : 'Sync'}
        </button>
      )}
    </div>
  );
}
