import { useState } from 'react';
import { ChevronDown, ChevronUp, Pin, X } from 'lucide-react';
import { useStore } from '../store';
import { isClosedish, statusOf } from '../lib/view';
import { cx, daysBetween, dueLabel, today } from '../lib/util';

/**
 * The tray: priority tasks pinned along the bottom of every page, one click away.
 * Each person keeps their own; it follows them across devices.
 */
export function Tray() {
  const s = useStore();
  const [min, setMin] = useState(() => {
    try {
      return localStorage.getItem('kos-tray-min') === '1';
    } catch {
      return false;
    }
  });
  const tasks = s.tray.map((id) => s.tasks.find((t) => t.id === id)).filter(Boolean) as typeof s.tasks;
  if (!tasks.length || s.previewAs) return null;
  const T = today();
  const toggleMin = () => {
    setMin(!min);
    try {
      localStorage.setItem('kos-tray-min', min ? '0' : '1');
    } catch {
      /* fine */
    }
  };
  return (
    <div className={cx('tray', min && 'is-min')} role="region" aria-label="Tray">
      <button className="tray__label" onClick={toggleMin} aria-expanded={!min} title={min ? 'Show the tray' : 'Hide the tray'}>
        <Pin className="ic" /> Tray <span className="tray__n">{tasks.length}</span>
        {min ? <ChevronUp className="ic" /> : <ChevronDown className="ic" />}
      </button>
      {!min && (
        <div className="tray__items">
          {tasks.map((t) => {
            const st = statusOf(s, t);
            const done = isClosedish(s, t);
            const late = !done && t.dueDate && daysBetween(T, t.dueDate) < 0;
            return (
              <div key={t.id} className={cx('tray__chip', s.openTaskId === t.id && 'is-on', done && 'is-done')}>
                <button className="tray__open" onClick={() => s.openTask(t.id)} title={`${t.name} · ${st.name}`}>
                  <i className="tray__dot" style={{ background: st.color }} />
                  <span className="tray__name">{t.name}</span>
                  {t.dueDate && <span className={cx('tray__due', late && 'is-late')}>{dueLabel(t.dueDate)}</span>}
                </button>
                <button className="tray__x" onClick={() => s.toggleTray(t.id)} aria-label={`Take ${t.name} off the tray`} title="Take off the tray">
                  <X className="ic" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
