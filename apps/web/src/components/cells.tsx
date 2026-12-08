import { useState } from 'react';
import { CalendarDays, Plus, X } from 'lucide-react';
import { useStore, statusesForList } from '../store';
import { AssigneeMenu, AvatarStack, MenuItem, Popover, PriorityFlag, PriorityMenu, StatusBox, StatusMenu, StatusPill, usePopover } from './ui';
import type { FieldDef, Task } from '../types';
import { addDays, cx, dueLabel, formatMoney, today, longDate, daysBetween } from '../lib/util';
import { isClosedish, statusOf } from '../lib/view';

export function StatusControl({ t, variant = 'box' }: { t: Task; variant?: 'box' | 'pill' }) {
  const s = useStore();
  const pop = usePopover();
  const st = statusOf(s, t);
  return (
    <>
      <button
        className={variant === 'pill' ? 'prop-btn' : undefined}
        style={variant === 'box' ? { display: 'grid', placeItems: 'center', width: 22, height: 22, flex: 'none' } : undefined}
        onClick={(e) => { e.stopPropagation(); pop.toggle(e.currentTarget); }}
        aria-label={`Status: ${st.name}. Change status`}
        title={st.name}
      >
        {variant === 'box' ? <StatusBox s={st} /> : <StatusPill s={st} large />}
      </button>
      {pop.open && pop.rect && (
        <Popover rect={pop.rect} onClose={pop.close} width={220}>
          <StatusMenu statuses={statusesForList(s, t.listId)} current={t.statusId} onPick={(id) => { s.updateTask(t.id, { statusId: id }); pop.close(); }} />
        </Popover>
      )}
    </>
  );
}

export function AssigneeControl({ t, compact }: { t: Task; compact?: boolean }) {
  const s = useStore();
  const pop = usePopover();
  return (
    <>
      <button className={compact ? 'cell-btn' : 'prop-btn'} onClick={(e) => { e.stopPropagation(); pop.toggle(e.currentTarget); }} aria-label="Assignees">
        {t.assignees.length ? (
          <AvatarStack ids={t.assignees} members={s.members} max={compact ? 3 : 6} />
        ) : compact ? (
          <span className="cell-empty"><Plus className="ic" style={{ width: 14 }} /></span>
        ) : (
          <span className="ph">Add people</span>
        )}
      </button>
      {pop.open && pop.rect && (
        <Popover rect={pop.rect} onClose={pop.close} width={260}>
          <AssigneeMenu
            members={s.members}
            selected={t.assignees}
            onToggle={(id) => s.updateTask(t.id, { assignees: t.assignees.includes(id) ? t.assignees.filter((x) => x !== id) : [...t.assignees, id] })}
          />
        </Popover>
      )}
    </>
  );
}

export function DueText({ t }: { t: Task }) {
  const s = useStore();
  if (!t.dueDate) return null;
  const diff = daysBetween(today(), t.dueDate);
  const closed = isClosedish(s, t);
  return <span className={cx('due', !closed && diff < 0 && 'over', !closed && diff >= 0 && diff <= 1 && 'soon')} title={longDate(t.dueDate)}>{dueLabel(t.dueDate)}</span>;
}

export function DateMenu({ value, onPick }: { value: string | null; onPick: (v: string | null) => void }) {
  const t = today();
  const nextMon = (() => {
    const d = new Date();
    const add = ((8 - d.getDay()) % 7) || 7;
    return addDays(t, add);
  })();
  return (
    <>
      <div className="pop__title">Due date</div>
      <MenuItem onClick={() => onPick(t)}>Today</MenuItem>
      <MenuItem onClick={() => onPick(addDays(t, 1))}>Tomorrow</MenuItem>
      <MenuItem onClick={() => onPick(nextMon)} hint={dueLabel(nextMon)}>Next week</MenuItem>
      <MenuItem onClick={() => onPick(addDays(t, 14))} hint={dueLabel(addDays(t, 14))}>In 2 weeks</MenuItem>
      <div className="sep" />
      <div style={{ padding: '4px 14px 8px' }}>
        <input type="date" className="date-in" style={{ margin: 0, width: '100%', border: '1px solid var(--line-2)' }} value={value ?? ''} onChange={(e) => e.target.value && onPick(e.target.value)} aria-label="Pick a date" />
      </div>
      {value && (
        <MenuItem onClick={() => onPick(null)}>
          <X className="ic" /> Remove date
        </MenuItem>
      )}
    </>
  );
}

export function DueControl({ t, compact, field = 'dueDate' }: { t: Task; compact?: boolean; field?: 'dueDate' | 'startDate' }) {
  const s = useStore();
  const pop = usePopover();
  const val = t[field];
  return (
    <>
      <button className={compact ? 'cell-btn' : 'prop-btn'} onClick={(e) => { e.stopPropagation(); pop.toggle(e.currentTarget); }} aria-label={field === 'dueDate' ? 'Due date' : 'Start date'}>
        {val ? (
          field === 'dueDate' ? <DueText t={t} /> : <span className="due">{dueLabel(val)}</span>
        ) : compact ? (
          <span className="cell-empty"><CalendarDays className="ic" style={{ width: 14 }} /></span>
        ) : (
          <span className="ph">{field === 'dueDate' ? 'Set due date' : 'Set start date'}</span>
        )}
      </button>
      {pop.open && pop.rect && (
        <Popover rect={pop.rect} onClose={pop.close} width={240}>
          <DateMenu value={val} onPick={(v) => { s.updateTask(t.id, { [field]: v } as Partial<Task>); pop.close(); }} />
        </Popover>
      )}
    </>
  );
}

export function PriorityControl({ t, compact }: { t: Task; compact?: boolean }) {
  const s = useStore();
  const pop = usePopover();
  return (
    <>
      <button className={compact ? 'cell-btn' : 'prop-btn'} onClick={(e) => { e.stopPropagation(); pop.toggle(e.currentTarget); }} aria-label="Priority">
        {t.priority ? <PriorityFlag p={t.priority} /> : compact ? <span className="cell-empty">–</span> : <span className="ph">Set priority</span>}
      </button>
      {pop.open && pop.rect && (
        <Popover rect={pop.rect} onClose={pop.close} width={200}>
          <PriorityMenu current={t.priority} onPick={(p) => { s.updateTask(t.id, { priority: p }); pop.close(); }} />
        </Popover>
      )}
    </>
  );
}

export function FieldValueView({ f, v }: { f: FieldDef; v: Task['fields'][string] }) {
  if (v === undefined || v === null || v === '') return null;
  if (f.type === 'dropdown') {
    const o = f.options?.find((x) => x.id === v);
    if (!o) return null;
    return <span className="chip chip--opt" style={{ '--c': o.color } as React.CSSProperties}>{o.name}</span>;
  }
  if (f.type === 'money') return <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatMoney(Number(v))}</span>;
  if (f.type === 'checkbox') return v ? <span>Yes</span> : null;
  if (f.type === 'date') return <span className="due">{dueLabel(String(v))}</span>;
  if (f.type === 'url')
    return (
      <a href={String(v)} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} style={{ color: 'var(--text)', textDecoration: 'underline', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {String(v).replace(/^https?:\/\//, '')}
      </a>
    );
  return <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{String(v)}</span>;
}

/** Inline editor for one custom field value. */
export function FieldControl({ t, f, compact }: { t: Task; f: FieldDef; compact?: boolean }) {
  const s = useStore();
  const pop = usePopover();
  const v = t.fields[f.id];
  const [draft, setDraft] = useState(v == null ? '' : String(v));
  const set = (val: Task['fields'][string]) => s.updateTask(t.id, { fields: { ...t.fields, [f.id]: val } }, `set ${f.name}`);

  if (!compact && (f.type === 'text' || f.type === 'number' || f.type === 'money' || f.type === 'url')) {
    return (
      <input
        className="field-in"
        type={f.type === 'text' || f.type === 'url' ? 'text' : 'number'}
        value={draft}
        placeholder={f.type === 'money' ? 'Amount in rupiah' : f.type === 'url' ? 'https://' : 'Empty'}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          const nv = draft.trim() === '' ? null : f.type === 'number' || f.type === 'money' ? Number(draft) : draft.trim();
          if (nv !== (v ?? null)) set(nv);
        }}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        aria-label={f.name}
      />
    );
  }
  if (f.type === 'checkbox') {
    return (
      <label className="toggle" onClick={(e) => e.stopPropagation()}>
        <input type="checkbox" checked={!!v} onChange={(e) => set(e.target.checked)} aria-label={f.name} />
      </label>
    );
  }
  return (
    <>
      <button className={compact ? 'cell-btn' : 'prop-btn'} onClick={(e) => { e.stopPropagation(); pop.toggle(e.currentTarget); }} aria-label={f.name}>
        {v != null && v !== '' ? <FieldValueView f={f} v={v} /> : <span className={compact ? 'cell-empty' : 'ph'}>{compact ? '–' : 'Empty'}</span>}
      </button>
      {pop.open && pop.rect && (
        <Popover rect={pop.rect} onClose={pop.close} width={240}>
          {f.type === 'dropdown' ? (
            <>
              <div className="pop__title">{f.name}</div>
              {f.options?.map((o) => (
                <MenuItem key={o.id} onClick={() => { set(o.id); pop.close(); }} checked={v === o.id}>
                  <span className="sdot" style={{ background: o.color }} /> {o.name}
                </MenuItem>
              ))}
              {v != null && (
                <>
                  <div className="sep" />
                  <MenuItem onClick={() => { set(null); pop.close(); }}><X className="ic" /> Clear</MenuItem>
                </>
              )}
            </>
          ) : f.type === 'date' ? (
            <DateMenu value={v ? String(v) : null} onPick={(d) => { set(d); pop.close(); }} />
          ) : (
            <div style={{ padding: 10 }}>
              <input
                autoFocus
                className="field-in"
                style={{ margin: 0, width: '100%', border: '1px solid var(--line-2)' }}
                type={f.type === 'text' || f.type === 'url' ? 'text' : 'number'}
                defaultValue={v == null ? '' : String(v)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    const raw = (e.target as HTMLInputElement).value.trim();
                    set(raw === '' ? null : f.type === 'number' || f.type === 'money' ? Number(raw) : raw);
                    pop.close();
                  }
                }}
                aria-label={f.name}
              />
              <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>Press Enter to save</div>
            </div>
          )}
        </Popover>
      )}
    </>
  );
}
