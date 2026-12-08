import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CalendarClock, CalendarDays, CircleDot, Flag, FolderInput, MoreHorizontal, Plus, Tag, Trash2, Users, X, ArrowUpRight, ListChecks, Hash, Type, Link2, ToggleLeft, CornerLeftUp } from 'lucide-react';
import { useStore, levelOf, can } from '../store';
import type { FieldDef, Task, FieldType } from '../types';
import { Attachments } from './Attachments';
import { SERVER } from '../lib/api';
import { AssigneeControl, DueControl, FieldControl, PriorityControl, StatusControl } from './cells';
import { Avatar, MenuItem, Popover, usePopover } from './ui';
import { statusOf } from '../lib/view';
import { cx, timeAgo, uid } from '../lib/util';

const FIELD_ICON: Record<FieldType, ReactNode> = {
  dropdown: <CircleDot />,
  text: <Type />,
  number: <Hash />,
  money: <Hash />,
  date: <CalendarDays />,
  checkbox: <ToggleLeft />,
  url: <Link2 />,
};

export function TaskPanel() {
  const s = useStore();
  const t = s.tasks.find((x) => x.id === s.openTaskId);

  const close = () => {
    const cur = useStore.getState().tasks.find((x) => x.id === useStore.getState().openTaskId);
    if (cur && !cur.name.trim()) {
      // A task closed before it got a name is discarded.
      useStore.setState((st) => ({ tasks: st.tasks.filter((x) => x.id !== cur.id && x.parentId !== cur.id) }));
    }
    s.openTask(null);
  };

  useEffect(() => {
    if (!t) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const el = document.activeElement as HTMLElement | null;
        if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT')) {
          el.blur();
          return;
        }
        close();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [t?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!t) return null;
  return createPortal(
    <>
      <div className="overlay-bg" onClick={close} />
      <aside className="tp" role="dialog" aria-modal="true" aria-label={`Task ${t.name}`}>
        <PanelBody key={t.id} t={t} close={close} />
      </aside>
    </>,
    document.body,
  );
}

function PanelBody({ t, close }: { t: Task; close: () => void }) {
  const s = useStore();
  const list = s.lists.find((l) => l.id === t.listId);
  const folder = s.folders.find((f) => f.id === list?.folderId);
  const space = s.spaces.find((x) => x.id === list?.spaceId);
  const parent = t.parentId ? s.tasks.find((x) => x.id === t.parentId) : undefined;
  const more = usePopover();
  const move = usePopover();
  const level = levelOf(s, t.listId);
  const readOnly = !can(level, 'edit');

  const goto = (r: Parameters<typeof s.navigate>[0]) => {
    close();
    s.navigate(r);
  };

  return (
    <>
      <div className="tp__h">
        <div className="crumbs">
          {space && <button onClick={() => goto({ kind: 'space', id: space.id })}>{space.name}</button>}
          {folder && (<><span aria-hidden>/</span><button onClick={() => goto({ kind: 'folder', id: folder.id })}>{folder.name}</button></>)}
          {list && (<><span aria-hidden>/</span><button onClick={() => goto({ kind: 'list', id: list.id })}>{list.name}</button></>)}
        </div>
        <span className="tp__key" title="Task ID">KR-{t.key}</span>
        {!readOnly && <button className="icon-btn" onClick={(e) => more.toggle(e.currentTarget)} aria-label="Task actions"><MoreHorizontal className="ic" /></button>}
        <button className="icon-btn" onClick={close} aria-label="Close task"><X className="ic" /></button>
      </div>
      <div className="tp__body">
        <div className={cx('tp__main', readOnly && 'ro')}>
          {readOnly && <p className="ro-note">You can {can(level, 'comment') ? 'view and comment on' : 'view'} this task. Ask an admin for edit access.</p>}
          {parent && (
            <button className="crumbs" style={{ marginBottom: 6, display: 'flex' }} onClick={() => s.openTask(parent.id)}>
              <CornerLeftUp className="ic" style={{ width: 14 }} /> Subtask of {parent.name}
            </button>
          )}
          <TitleInput t={t} />
          <dl className="props">
            <dt><CircleDot /> Status</dt>
            <dd><StatusControl t={t} variant="pill" /></dd>
            <dt><Users /> Assignees</dt>
            <dd><AssigneeControl t={t} /></dd>
            <dt><CalendarClock /> Start date</dt>
            <dd><DueControl t={t} field="startDate" /></dd>
            <dt><CalendarDays /> Due date</dt>
            <dd><DueControl t={t} /></dd>
            <dt><Flag /> Priority</dt>
            <dd><PriorityControl t={t} /></dd>
            <dt><Tag /> Tags</dt>
            <dd><Tags t={t} /></dd>
            {list?.fields.map((f: FieldDef) => (
              <FieldRow key={f.id} t={t} f={f} />
            ))}
          </dl>

          <div className="sec-h"><h3>Description</h3></div>
          <Description t={t} />

          {SERVER && <Attachments t={t} level={level} />}
          {!t.parentId && <Subtasks t={t} />}
          <Checklist t={t} />
        </div>
        <Feed t={t} canComment={can(level, 'comment')} />
      </div>

      {more.open && more.rect && (
        <Popover rect={more.rect} onClose={more.close} align="end" width={230}>
          <MenuItem onClick={() => { more.close(); move.show(document.querySelector('.tp__key') as HTMLElement); }}>
            <FolderInput className="ic" /> Move to another list
          </MenuItem>
          {list && (
            <MenuItem onClick={() => goto({ kind: 'list', id: list.id })}>
              <ArrowUpRight className="ic" /> Open {list.name}
            </MenuItem>
          )}
          <div className="sep" />
          <MenuItem danger onClick={() => { more.close(); s.deleteTask(t.id); }}>
            <Trash2 className="ic" /> Delete task
          </MenuItem>
        </Popover>
      )}
      {move.open && move.rect && (
        <Popover rect={move.rect} onClose={move.close} align="end" width={300}>
          <div className="pop__title">Move "{t.name}" to</div>
          {s.lists.filter((l) => can(levelOf(s, l.id), 'edit')).map((l) => {
            const fo = s.folders.find((f) => f.id === l.folderId);
            const sp = s.spaces.find((x) => x.id === l.spaceId);
            return (
              <MenuItem key={l.id} checked={l.id === t.listId} onClick={() => { s.moveTask(t.id, l.id); move.close(); s.toast(`Moved to ${l.name}`); }}>
                <span className="sq" style={{ background: sp?.color, width: 16, height: 16, fontSize: 9 }}>{sp?.name[0]}</span>
                {fo ? `${fo.name} / ` : ''}{l.name}
              </MenuItem>
            );
          })}
        </Popover>
      )}
    </>
  );
}

function TitleInput({ t }: { t: Task }) {
  const s = useStore();
  const [v, setV] = useState(t.name);
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }, [v]);
  useEffect(() => {
    if (!t.name) ref.current?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setV(t.name), [t.name]);
  const commit = () => {
    const nv = v.replace(/\s+/g, ' ').trim();
    if (nv && nv !== t.name) {
      s.updateTask(t.id, { name: nv });
    } else if (!nv) setV(t.name);
  };
  return (
    <textarea
      ref={ref}
      className="tp__title"
      rows={1}
      value={v}
      placeholder="Task name"
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          (e.target as HTMLTextAreaElement).blur();
        }
      }}
      aria-label="Task name"
    />
  );
}

function FieldRow({ t, f }: { t: Task; f: FieldDef }) {
  return (
    <>
      <dt>{FIELD_ICON[f.type]} {f.name}</dt>
      <dd><FieldControl t={t} f={f} /></dd>
    </>
  );
}

function Tags({ t }: { t: Task }) {
  const s = useStore();
  const [v, setV] = useState('');
  const add = () => {
    const tag = v.trim();
    if (tag && !t.tags.includes(tag)) s.updateTask(t.id, { tags: [...t.tags, tag] });
    setV('');
  };
  return (
    <>
      {t.tags.map((tag) => (
        <span key={tag} className="chip">
          {tag}
          <button onClick={() => s.updateTask(t.id, { tags: t.tags.filter((x) => x !== tag) })} aria-label={`Remove tag ${tag}`} style={{ display: 'grid', color: 'var(--muted)' }}>
            <X className="ic" style={{ width: 12, height: 12 }} />
          </button>
        </span>
      ))}
      <input className="tag-in" value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} onBlur={add} placeholder="Add a tag" aria-label="Add a tag" />
    </>
  );
}

function Description({ t }: { t: Task }) {
  const s = useStore();
  const [v, setV] = useState(t.description);
  useEffect(() => setV(t.description), [t.description]);
  return (
    <textarea
      className="desc"
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== t.description && s.updateTask(t.id, { description: v })}
      placeholder="What needs to happen, why it matters, and what done looks like."
      aria-label="Description"
    />
  );
}

function Subtasks({ t }: { t: Task }) {
  const s = useStore();
  const subs = s.tasks.filter((x) => x.parentId === t.id).sort((a, b) => a.position - b.position);
  const [v, setV] = useState('');
  const done = subs.filter((x) => ['done', 'closed'].includes(statusOf(s, x).group)).length;
  const add = () => {
    if (!v.trim()) return;
    s.addTask(t.listId, { name: v.trim(), parentId: t.id });
    s.updateTask(t.id, {}, `added subtask "${v.trim()}"`);
    setV('');
  };
  return (
    <>
      <div className="sec-h">
        <h3>Subtasks</h3>
        {subs.length > 0 && <span className="muted">{done} of {subs.length} done</span>}
      </div>
      <div>
        {subs.map((x) => (
          <div className="sub-row" key={x.id}>
            <StatusControl t={x} />
            <button className={cx('tname', ['done', 'closed'].includes(statusOf(s, x).group) && 'done')} onClick={() => s.openTask(x.id)}>{x.name || 'Untitled task'}</button>
            <AssigneeControl t={x} compact />
            <span style={{ width: 90 }}><DueControl t={x} compact /></span>
          </div>
        ))}
        <div className="add-line">
          <Plus className="ic" />
          <input value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} placeholder="Add a subtask, then Enter" aria-label="Add a subtask" />
        </div>
      </div>
    </>
  );
}

function Checklist({ t }: { t: Task }) {
  const s = useStore();
  const [v, setV] = useState('');
  const items = t.checklist;
  const done = items.filter((c) => c.done).length;
  const set = (checklist: Task['checklist'], note?: string) => s.updateTask(t.id, { checklist }, note);
  const add = () => {
    if (!v.trim()) return;
    set([...items, { id: uid('c-'), text: v.trim(), done: false }], `added checklist item "${v.trim()}"`);
    setV('');
  };
  return (
    <>
      <div className="sec-h">
        <h3>Checklist</h3>
        {items.length > 0 && (
          <>
            <span className="muted">{done}/{items.length}</span>
            <span className="progress" aria-hidden><i style={{ width: `${(done / items.length) * 100}%` }} /></span>
          </>
        )}
      </div>
      <div>
        {items.map((c) => (
          <div key={c.id} className={cx('ck-row', c.done && 'done')}>
            <input
              type="checkbox"
              checked={c.done}
              onChange={() => set(items.map((x) => (x.id === c.id ? { ...x, done: !x.done } : x)), `${c.done ? 'reopened' : 'completed'} checklist item "${c.text}"`)}
              aria-label={c.text}
            />
            <input
              className="txt"
              defaultValue={c.text}
              onBlur={(e) => {
                const nv = e.target.value.trim();
                if (nv && nv !== c.text) set(items.map((x) => (x.id === c.id ? { ...x, text: nv } : x)), `renamed checklist item to "${nv}"`);
              }}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              aria-label="Checklist item"
            />
            <button className="x" onClick={() => set(items.filter((x) => x.id !== c.id), `removed checklist item "${c.text}"`)} aria-label={`Remove ${c.text}`}>
              <X className="ic" style={{ width: 14 }} />
            </button>
          </div>
        ))}
        <div className="add-line" style={{ borderBottom: 0 }}>
          <ListChecks className="ic" />
          <input value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} placeholder="Add an item, then Enter" aria-label="Add a checklist item" />
        </div>
      </div>
    </>
  );
}

function renderBody(body: string, names: string[]) {
  if (!names.length) return body;
  const re = new RegExp(`(@(?:${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}))`, 'g');
  return body.split(re).map((part, i) => (re.test(part) ? <span key={i} className="mention">{part}</span> : part));
}

function Feed({ t, canComment }: { t: Task; canComment: boolean }) {
  const s = useStore();
  const [onlyComments, setOnlyComments] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const firstNames = s.members.map((m) => m.name.split(' ')[0]);
  const items = useMemo(() => {
    const a = onlyComments ? [] : t.activity.filter((x) => x.text.trim()).map((x) => ({ kind: 'act' as const, at: x.at, x }));
    const c = t.comments.map((x) => ({ kind: 'cmt' as const, at: x.createdAt, x }));
    return [...a, ...c].sort((p, q) => p.at.localeCompare(q.at));
  }, [t.activity, t.comments, onlyComments]);

  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [items.length]);

  return (
    <section className="tp__side" aria-label="Activity and comments">
      <div className="tp__side-h">
        <h3>Activity</h3>
        <label className="toggle" style={{ fontSize: 12.5 }}>
          <input type="checkbox" checked={onlyComments} onChange={(e) => setOnlyComments(e.target.checked)} /> Comments only
        </label>
      </div>
      <div className="feed" ref={ref}>
        {items.map((it) =>
          it.kind === 'act' ? (
            <div className="act" key={it.x.id}>
              <span><b>{it.x.actorId === s.meId ? 'You' : s.members.find((m) => m.id === it.x.actorId)?.name}</b> {it.x.text}</span>
              <span className="when">{timeAgo(it.at)}</span>
            </div>
          ) : (
            <div className="cmt" key={it.x.id}>
              <Avatar m={s.members.find((m) => m.id === it.x.authorId)} />
              <div className="cmt__card">
                <div className="cmt__h">
                  <b>{s.members.find((m) => m.id === it.x.authorId)?.name}</b>
                  <span>{timeAgo(it.at)}</span>
                </div>
                <div className="cmt__body">{renderBody(it.x.body, firstNames)}</div>
              </div>
            </div>
          ),
        )}
        {!items.length && <div className="muted" style={{ fontSize: 13 }}>No comments yet. Ask a question or share an update below.</div>}
      </div>
      {canComment && <Composer t={t} />}
    </section>
  );
}

function Composer({ t }: { t: Task }) {
  const s = useStore();
  const [v, setV] = useState('');
  const [mention, setMention] = useState<{ q: string; start: number } | null>(null);
  const [hi, setHi] = useState(0);
  const ref = useRef<HTMLTextAreaElement>(null);
  const matches = mention ? s.members.filter((m) => m.status !== 'removed' && m.name.toLowerCase().startsWith(mention.q.toLowerCase())).slice(0, 6) : [];

  const onChange = (val: string, caret: number) => {
    setV(val);
    const before = val.slice(0, caret);
    const m = /@([A-Za-z]*)$/.exec(before);
    if (m) {
      setMention({ q: m[1], start: caret - m[0].length });
      setHi(0);
    } else setMention(null);
  };
  const pick = (name: string) => {
    if (!mention) return;
    const first = name.split(' ')[0];
    const caret = ref.current?.selectionStart ?? v.length;
    const nv = v.slice(0, mention.start) + '@' + first + ' ' + v.slice(caret);
    setV(nv);
    setMention(null);
    requestAnimationFrame(() => ref.current?.focus());
  };
  const send = () => {
    if (!v.trim()) return;
    s.addComment(t.id, v.trim());
    setV('');
    setMention(null);
  };

  return (
    <div className="composer">
      {mention && matches.length > 0 && (
        <div className="pop" style={{ position: 'absolute', bottom: '100%', left: 16, marginBottom: -4, top: 'auto' }}>
          <div className="pop__title">Mention someone</div>
          {matches.map((m, i) => (
            <MenuItem key={m.id} onClick={() => pick(m.name)} active={i === hi}>
              <Avatar m={m} size="sm" /> {m.name}
            </MenuItem>
          ))}
        </div>
      )}
      <textarea
        ref={ref}
        value={v}
        onChange={(e) => onChange(e.target.value, e.target.selectionStart)}
        onKeyDown={(e) => {
          if (mention && matches.length) {
            if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => (h + 1) % matches.length); return; }
            if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => (h - 1 + matches.length) % matches.length); return; }
            if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(matches[hi].name); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setMention(null); return; }
          }
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            send();
          }
        }}
        placeholder="Write a comment. Type @ to mention someone."
        aria-label="Write a comment"
      />
      <div className="composer__row">
        <span>Enter to send, Shift+Enter for a new line</span>
        <button className="btn btn--primary" onClick={send} disabled={!v.trim()}>Comment</button>
      </div>
    </div>
  );
}
