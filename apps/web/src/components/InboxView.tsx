import { useState } from 'react';
import { CheckCheck } from 'lucide-react';
import { useStore } from '../store';
import { TopShell } from './LocationView';
import { Avatar } from './ui';
import { cx, timeAgo } from '../lib/util';

export function InboxView() {
  const s = useStore();
  const [tab, setTab] = useState<'unread' | 'all'>('unread');
  const notes = [...s.notices].sort((a, b) => b.at.localeCompare(a.at)).filter((n) => tab === 'all' || !n.read);
  const unread = s.notices.filter((n) => !n.read).length;
  return (
    <>
      <TopShell
        route={{ kind: 'inbox' }}
        title="Inbox"
        actions={
          unread > 0 ? (
            <button className="btn btn--ghost" onClick={() => s.markAllNotices()}>
              <CheckCheck className="ic" /> Mark all as read
            </button>
          ) : undefined
        }
      >
        <div className="top__bar">
          <div className="tabs" role="tablist">
            <button role="tab" aria-selected={tab === 'unread'} className={cx('tab', tab === 'unread' && 'is-on')} onClick={() => setTab('unread')}>Unread {unread > 0 && <span className="muted">{unread}</span>}</button>
            <button role="tab" aria-selected={tab === 'all'} className={cx('tab', tab === 'all' && 'is-on')} onClick={() => setTab('all')}>All</button>
          </div>
        </div>
      </TopShell>
      <div className="content">
        <div className="inbox">
          {notes.map((n) => {
            const t = s.tasks.find((x) => x.id === n.taskId);
            const m = s.members.find((x) => x.id === n.actorId);
            const l = s.lists.find((x) => x.id === t?.listId);
            return (
              <button key={n.id} className={cx('note-row', !n.read && 'unread')} onClick={() => { s.markNotice(n.id, true); if (t) s.openTask(t.id); }}>
                <Avatar m={m} size="lg" />
                <span className="txt">
                  <b>{m?.name}</b> {n.text}
                  <span className="task">{t ? `${t.name} · ${l?.name ?? ''}` : 'This task was deleted'}</span>
                </span>
                <span className="when">{timeAgo(n.at)}</span>
              </button>
            );
          })}
          {!notes.length && (
            <div className="empty">
              <h3>You're all caught up</h3>
              <p>When someone mentions you, assigns you or changes a task you watch, it shows up here.</p>
              {tab === 'unread' && s.notices.length > 0 && <button className="btn btn--ghost" onClick={() => setTab('all')}>Show earlier updates</button>}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
