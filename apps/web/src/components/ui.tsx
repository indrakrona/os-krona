import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Check, Flag, X } from 'lucide-react';
import type { Member, Priority, Status } from '../types';
import { PRIORITIES } from '../lib/view';
import { cx } from '../lib/util';

export function Avatar({ m, size }: { m?: Member; size?: 'sm' | 'lg' }) {
  if (!m) return null;
  return (
    <span className={cx('av', size && `av--${size}`)} style={{ background: m.color }} title={m.name}>
      {m.initials}
    </span>
  );
}

export function AvatarStack({ ids, members, max = 3, size }: { ids: string[]; members: Member[]; max?: number; size?: 'sm' | 'lg' }) {
  const ms = ids.map((id) => members.find((m) => m.id === id)).filter(Boolean) as Member[];
  const extra = ms.length - max;
  return (
    <span className="av-stack">
      {ms.slice(0, max).map((m) => (
        <Avatar key={m.id} m={m} size={size} />
      ))}
      {extra > 0 && (
        <span className={cx('av', size && `av--${size}`)} style={{ background: 'var(--bg-3)', color: 'var(--text-2)' }}>
          +{extra}
        </span>
      )}
    </span>
  );
}

export function StatusPill({ s, large }: { s: Status; large?: boolean }) {
  return (
    <span className={cx('spill', large && 'spill--lg')} style={{ '--c': s.color } as CSSProperties}>
      <span className="sdot" style={{ background: s.color }} />
      {s.name}
    </span>
  );
}

/** The round status control at the start of a task row. */
export function StatusBox({ s }: { s: Status }) {
  const done = s.group === 'done' || s.group === 'closed';
  return (
    <span className={cx('sbox', done && 'done')} style={{ color: s.color, borderColor: s.color }}>
      {done && <Check />}
    </span>
  );
}

export function PriorityFlag({ p, showLabel = true }: { p: Priority; showLabel?: boolean }) {
  const def = PRIORITIES.find((x) => x.id === p);
  if (!def) return null;
  return (
    <span className="flag" title={`${def.name} priority`}>
      <Flag style={{ color: def.color, fill: def.color }} />
      {showLabel && def.name}
    </span>
  );
}

/* ------------------------------------------------------------------ popover */

export function usePopover() {
  const [rect, setRect] = useState<DOMRect | null>(null);
  return {
    open: !!rect,
    rect,
    toggle: (el: HTMLElement) => setRect((r) => (r ? null : el.getBoundingClientRect())),
    show: (el: HTMLElement) => setRect(el.getBoundingClientRect()),
    close: () => setRect(null),
  };
}

export function Popover({ rect, onClose, children, width, align = 'start' }: { rect: DOMRect; onClose: () => void; children: ReactNode; width?: number; align?: 'start' | 'end' }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: rect.bottom + 4, left: rect.left });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const h = el.offsetHeight;
    const w = el.offsetWidth;
    let top = rect.bottom + 4;
    if (top + h > window.innerHeight - 8 && rect.top - h - 4 > 8) top = rect.top - h - 4;
    top = Math.max(8, Math.min(top, window.innerHeight - h - 8));
    let left = align === 'end' ? rect.right - w : rect.left;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    setPos({ top, left });
  }, [rect, align]);

  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    const t = setTimeout(() => document.addEventListener('mousedown', down), 0);
    document.addEventListener('keydown', key, true);
    return () => {
      clearTimeout(t);
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key, true);
    };
  }, [onClose]);

  return createPortal(
    <div ref={ref} className="pop" style={{ top: pos.top, left: pos.left, width }} role="menu" onClick={(e) => e.stopPropagation()}>
      {children}
    </div>,
    document.body,
  );
}

export function MenuItem({ children, onClick, checked, danger, hint, active }: { children: ReactNode; onClick: () => void; checked?: boolean; danger?: boolean; hint?: string; active?: boolean }) {
  return (
    <button type="button" className={cx('mi', danger && 'danger', active && 'is-active')} onClick={onClick} role="menuitem">
      {children}
      {hint && <span className="hint">{hint}</span>}
      {checked && <Check className="ic check" />}
    </button>
  );
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="pop__search">
      <input autoFocus value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
    </div>
  );
}

/* --------------------------------------------------------------- pickers */

export function StatusMenu({ statuses, current, onPick }: { statuses: Status[]; current?: string; onPick: (id: string) => void }) {
  return (
    <>
      <div className="pop__title">Status</div>
      {statuses.map((s) => (
        <MenuItem key={s.id} onClick={() => onPick(s.id)} checked={s.id === current}>
          <span className="sdot" style={{ background: s.color }} />
          {s.name}
        </MenuItem>
      ))}
    </>
  );
}

export function PriorityMenu({ current, onPick }: { current: Priority; onPick: (p: Priority) => void }) {
  return (
    <>
      <div className="pop__title">Priority</div>
      {PRIORITIES.map((p) => (
        <MenuItem key={p.id} onClick={() => onPick(p.id)} checked={current === p.id}>
          <Flag className="ic" style={{ color: p.color, fill: p.color }} />
          {p.name}
        </MenuItem>
      ))}
      <div className="sep" />
      <MenuItem onClick={() => onPick(null)}>
        <X className="ic" />
        Clear
      </MenuItem>
    </>
  );
}

export function AssigneeMenu({ members, selected, onToggle }: { members: Member[]; selected: string[]; onToggle: (id: string) => void }) {
  const [q, setQ] = useState('');
  const shown = members.filter((m) => (m.status !== 'removed' || selected.includes(m.id)) && m.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <SearchBox value={q} onChange={setQ} placeholder="Search people" />
      {shown.map((m) => (
        <MenuItem key={m.id} onClick={() => onToggle(m.id)} checked={selected.includes(m.id)}>
          <Avatar m={m} size="sm" />
          {m.name}
          {m.role === 'guest' && <span className="hint">Guest</span>}
        </MenuItem>
      ))}
      {!shown.length && <div className="pop__title">No one matches "{q}"</div>}
    </>
  );
}

/* ----------------------------------------------------------------- modal */

export function Modal({ title, sub, children, footer, onClose, wide }: { title: string; sub?: string; children: ReactNode; footer: ReactNode; onClose: () => void; wide?: boolean }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, [onClose]);
  return createPortal(
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={cx('modal', wide && 'modal--wide')} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal__h">
          <h2>{title}</h2>
          {sub && <p>{sub}</p>}
        </div>
        <div className="modal__b">{children}</div>
        <div className="modal__f">{footer}</div>
      </div>
    </div>,
    document.body,
  );
}

/** Title with the Krona full stop, in the same colour as the title. */
export function PageTitle({ children }: { children: ReactNode }) {
  return (
    <h1 className="page-title">
      {children}
      <span className="stop">.</span>
    </h1>
  );
}
