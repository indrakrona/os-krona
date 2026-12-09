import { useEffect, useState } from 'react';
import { Play, Square, Plus, Trash2 } from 'lucide-react';
import { useStore, useMe, isAdmin } from '../store';
import { del, get, post } from '../lib/api';
import type { Task } from '../types';
import { Avatar } from './ui';
import { today } from '../lib/util';

/** "2h 05m", "45m", "0m". */
export function fmtMinutes(m: number) {
  const h = Math.floor(m / 60);
  const r = Math.round(m % 60);
  return h ? `${h}h ${String(r).padStart(2, '0')}m` : `${r}m`;
}

/** Live "1:04:09" since a start time. */
export function useElapsed(startedAt?: string) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!startedAt) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [startedAt]);
  if (!startedAt) return '';
  const s = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000));
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** Parse "1h 30m", "1:30", "90", "1.5h" into minutes. */
function parseDuration(v: string): number | null {
  const x = v.trim().toLowerCase();
  if (!x) return null;
  let m = x.match(/^(\d+):(\d{1,2})$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = x.match(/^(?:(\d+(?:[.,]\d+)?)\s*h)?\s*(?:(\d+)\s*m?)?$/);
  if (m && (m[1] || m[2])) return Math.round(Number((m[1] ?? '0').replace(',', '.')) * 60 + Number(m[2] ?? 0));
  return null;
}

interface Entry {
  id: string;
  memberId: string;
  startedAt: string;
  minutes: number | null;
  note: string;
  running: boolean;
}

export function TimeTracker({ t }: { t: Task }) {
  const s = useStore();
  const me = useMe();
  const running = s.timer?.taskId === t.id ? s.timer : null;
  const elapsed = useElapsed(running?.startedAt);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [dur, setDur] = useState('');
  const [day, setDay] = useState(today());
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');

  const load = () => get<Entry[]>(`/api/tasks/${t.id}/time`).then(setEntries).catch(() => setEntries([]));
  useEffect(() => {
    setEntries(null);
    void load();
  }, [t.id, t.timeSpent, running?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (me.role === 'guest') return null;
  const mine = (entries ?? []).filter((e) => e.memberId === me.id && !e.running).reduce((n, e) => n + (e.minutes ?? 0), 0);

  const add = async () => {
    const m = parseDuration(dur);
    if (!m || m < 1 || m > 1440) return setErr('Write the time like 1h 30m, 45m or 1:30');
    try {
      await post(`/api/tasks/${t.id}/time`, { minutes: m, date: day, note });
      setDur('');
      setNote('');
      setErr('');
      setAdding(false);
      void load();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <section className="tt">
      <div className="sec-h">
        <h3>Time</h3>
        <span className="muted" style={{ fontSize: 12.5 }}>
          {fmtMinutes(t.timeSpent ?? 0)} in total{mine ? ` · ${fmtMinutes(mine)} by you` : ''}
        </span>
      </div>
      <div className="tt__bar">
        {running ? (
          <button className="btn tt__stop" onClick={() => void s.stopTimer()}>
            <Square className="ic" /> Stop <span className="tt__clock">{elapsed}</span>
          </button>
        ) : (
          <button className="btn btn--ghost" onClick={() => void s.startTimer(t.id)}>
            <Play className="ic" /> Start timer
          </button>
        )}
        <button className="btn btn--ghost" onClick={() => setAdding((v) => !v)}>
          <Plus className="ic" /> Add time
        </button>
      </div>
      {adding && (
        <div className="tt__add">
          <input autoFocus placeholder="1h 30m" value={dur} onChange={(e) => setDur(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void add()} aria-label="How long" />
          <input type="date" value={day} max={today()} onChange={(e) => setDay(e.target.value)} aria-label="Day" />
          <input placeholder="What you did (optional)" value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void add()} aria-label="Note" />
          <button className="btn btn--primary" onClick={() => void add()}>Add</button>
          {err && <p className="err">{err}</p>}
        </div>
      )}
      {!!entries?.length && (
        <ul className="tt__list">
          {entries.slice(0, 8).map((e) => {
            const m = s.members.find((x) => x.id === e.memberId);
            return (
              <li key={e.id}>
                <Avatar m={m} size="sm" />
                <span className="tt__who">{m?.name.split(' ')[0] ?? 'Someone'}</span>
                <span className="tt__note">{e.note || (e.running ? 'Timer running' : '')}</span>
                <span className="tt__day">{new Date(e.startedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>
                <span className="tt__min">{e.running ? 'now' : fmtMinutes(e.minutes ?? 0)}</span>
                {!e.running && (e.memberId === me.id || isAdmin(s)) ? (
                  <button className="tt__del" aria-label="Remove this time" onClick={() => del(`/api/time/${e.id}`).then(load).catch((x) => s.toast(x.message))}>
                    <Trash2 className="ic" />
                  </button>
                ) : (
                  <span />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Shown in the sidebar while my timer runs, from anywhere in K-OS. */
export function TimerPill() {
  const s = useStore();
  const elapsed = useElapsed(s.timer?.startedAt);
  if (!s.timer) return null;
  const t = s.tasks.find((x) => x.id === s.timer!.taskId);
  return (
    <div className="timer-pill">
      <span className="timer-pill__dot" aria-hidden />
      <button className="timer-pill__task" onClick={() => t && s.openTask(t.id)} title={t?.name}>
        <b>{elapsed}</b>
        <span>{t?.name ?? 'A task'}</span>
      </button>
      <button className="timer-pill__stop" onClick={() => void s.stopTimer()} aria-label="Stop timer">
        <Square className="ic" />
      </button>
    </div>
  );
}
