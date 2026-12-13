import { useMemo, useState, type CSSProperties } from 'react';
import { ChevronDown, ChevronRight, CheckSquare, MessageSquare, Plus, GitBranch, Trash2, Flag, CircleDot } from 'lucide-react';
import { useStore, statusesForList } from '../../store';
import type { Route, Task, FieldDef, Priority } from '../../types';
import { groupTasks, patchForGroup, sortTasks, statusOf, PRIORITIES, type Group } from '../../lib/view';
import { AssigneeControl, DueControl, FieldControl, PriorityControl, StatusControl } from '../cells';
import { MenuItem, Popover, usePopover } from '../ui';
import type { useScope } from '../LocationView';
import { cx } from '../../lib/util';

type Scope = ReturnType<typeof useScope>;

export function ListView({ route, scope }: { route: Route; scope: Scope }) {
  const s = useStore();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [openSubs, setOpenSubs] = useState<Record<string, boolean>>({});
  const [adding, setAdding] = useState<string | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());

  const fields: FieldDef[] = route.kind === 'list' ? s.lists.find((l) => l.id === route.id)?.fields ?? [] : [];
  const groups = useMemo(() => {
    const sorted = sortTasks(scope.tasks, scope.sortBy);
    const gs = groupTasks(s, sorted, scope.groupBy, scope.listIds, s.members);
    const keepEmpty = route.kind === 'list' && scope.groupBy === 'status';
    return gs.filter((g) => g.tasks.length || keepEmpty);
  }, [scope.tasks, scope.sortBy, scope.groupBy, scope.listIds, s.members, route.kind, s.lists, s.spaces, s.folders]); // eslint-disable-line react-hooks/exhaustive-deps

  const cols = ['22px', 'minmax(280px, 1fr)', '120px', '116px', '112px', ...fields.map(() => '150px')].join(' ');
  const subsOf = (id: string) => sortTasks(s.tasks.filter((t) => t.parentId === id), 'manual');

  const toggleSel = (id: string) =>
    setSel((x) => {
      const n = new Set(x);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const listForGroup = (g: Group): string => {
    if (route.kind === 'list') return route.id;
    if (g.kind === 'status') return scope.listIds.find((id) => statusesForList(s, id).some((st) => st.name.toLowerCase() === g.key)) ?? scope.listIds[0];
    return scope.listIds[0];
  };

  const createInGroup = (g: Group, name: string) => {
    const listId = listForGroup(g);
    const base = { listId, statusId: statusesForList(s, listId)[0].id, assignees: [], priority: null } as unknown as Task;
    const patch = patchForGroup(s, base, g, null) ?? {};
    s.addTask(listId, { name, ...patch });
  };

  const row = (t: Task, sub = false) => {
    const subs = subsOf(t.id);
    const subOpen = !!openSubs[t.id];
    const st = statusOf(s, t);
    const done = st.group === 'done' || st.group === 'closed';
    const ckDone = t.checklist.filter((c) => c.done).length;
    const list = s.lists.find((l) => l.id === t.listId);
    const folder = s.folders.find((f) => f.id === list?.folderId);
    return (
      <div key={t.id + (sub ? '-s' : '')}>
        <div className={cx('lv-row', sub && 'lv-sub', sel.has(t.id) && 'is-sel', s.openTaskId === t.id && 'is-open')}>
          <div className="lv-check" style={{ padding: 0 }}>
            {!sub && <input type="checkbox" checked={sel.has(t.id)} onChange={() => toggleSel(t.id)} aria-label={`Select ${t.name}`} />}
          </div>
          <div className="namecell">
            {!sub ? (
              <button className={cx('subcaret', subOpen && 'open', !subs.length && 'none')} onClick={() => setOpenSubs((o) => ({ ...o, [t.id]: !subOpen }))} aria-label={subOpen ? 'Hide subtasks' : 'Show subtasks'} tabIndex={subs.length ? 0 : -1}>
                <ChevronRight className="ic" style={{ width: 14 }} />
              </button>
            ) : null}
            <StatusControl t={t} />
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: '0 1 auto' }} className="namebox">
              <button className={cx('tname', done && 'done')} onClick={() => s.openTask(t.id)}>
                {t.name || 'Untitled task'}
              </button>
              {scope.multi && !sub && <span className="tpath">{folder ? `${folder.name} / ` : ''}{list?.name}</span>}
            </div>
            <span className="rowmeta">
              {subs.length > 0 && (
                <span className="meta" title={`${subs.length} subtasks`}><GitBranch />{subs.length}</span>
              )}
              {t.checklist.length > 0 && (
                <span className="meta" title="Checklist"><CheckSquare />{ckDone}/{t.checklist.length}</span>
              )}
              {(t.commentCount ?? t.comments.length) > 0 && (
                <span className="meta" title="Comments"><MessageSquare />{t.comments.length || t.commentCount}</span>
              )}
              {t.tags.slice(0, 2).map((tag) => (
                <span key={tag} className="chip">{tag}</span>
              ))}
            </span>
          </div>
          <div><AssigneeControl t={t} compact /></div>
          <div><DueControl t={t} compact /></div>
          <div><PriorityControl t={t} compact /></div>
          {fields.map((f) => (
            <div key={f.id}><FieldControl t={t} f={f} compact /></div>
          ))}
        </div>
        {subOpen && subs.map((x) => row(x, true))}
      </div>
    );
  };

  return (
    <div className="pad" style={{ paddingTop: 12 }}>
      <div className={cx('lv', sel.size > 0 && 'has-sel')} style={{ '--cols': cols } as CSSProperties}>
        {groups.map((g) => {
          const isCol = !!collapsed[g.key];
          return (
            <section className="lv-group" key={g.key} aria-label={g.label}>
              <div className="lv-gh">
                <button className={cx('lv-gh__toggle', isCol && 'closed')} onClick={() => setCollapsed((c) => ({ ...c, [g.key]: !isCol }))} aria-expanded={!isCol}>
                  <ChevronDown className="ic car" style={{ width: 15 }} />
                  {g.kind === 'assignee' && g.value ? (
                    <span className="av av--sm" style={{ background: g.color }}>{s.members.find((m) => m.id === g.value)?.initials}</span>
                  ) : (
                    <span className="sdot" style={{ background: g.color }} />
                  )}
                  <span className="lv-gh__name">{g.label}</span>
                  <span className="lv-gh__n">{g.tasks.length}</span>
                </button>
                <button className="lv-gh__add" onClick={() => { setCollapsed((c) => ({ ...c, [g.key]: false })); setAdding(g.key); }} aria-label={`Add a task to ${g.label}`}>
                  <Plus className="ic" />
                </button>
              </div>
              {!isCol && (
                <>
                  <div className="lv-cols" role="row">
                    <div />
                    <div>Name</div>
                    <div>Assignee</div>
                    <div>Due date</div>
                    <div>Priority</div>
                    {fields.map((f) => (
                      <div key={f.id}>{f.name}</div>
                    ))}
                  </div>
                  {g.tasks.map((t) => row(t))}
                  {adding === g.key ? (
                    <AddRow onDone={() => setAdding(null)} onCreate={(name) => createInGroup(g, name)} />
                  ) : (
                    <button className="lv-add" onClick={() => setAdding(g.key)}>
                      <Plus className="ic" style={{ width: 14 }} /> Add task
                    </button>
                  )}
                </>
              )}
            </section>
          );
        })}
        {!groups.some((g) => g.tasks.length) && (
          <div className="empty">
            <h3>No tasks match</h3>
            <p>Nothing in this view fits the current filters. Clear them to see every open task.</p>
            <button className="btn btn--ghost" onClick={() => { s.clearFilters(); s.setShowClosed(true); }}>Clear filters and show closed</button>
          </div>
        )}
        {sel.size > 0 && <BulkBar ids={[...sel]} clear={() => setSel(new Set())} singleList={route.kind === 'list' ? route.id : null} />}
      </div>
    </div>
  );
}

function AddRow({ onCreate, onDone }: { onCreate: (name: string) => void; onDone: () => void }) {
  const [v, setV] = useState('');
  return (
    <div className="lv-addrow">
      <CircleDot className="ic" style={{ color: 'var(--muted)' }} />
      <input
        autoFocus
        value={v}
        onChange={(e) => setV(e.target.value)}
        placeholder="Task name, then Enter. Esc to stop."
        onKeyDown={(e) => {
          if (e.key === 'Enter' && v.trim()) {
            onCreate(v.trim());
            setV('');
          }
          if (e.key === 'Escape') onDone();
        }}
        onBlur={() => !v.trim() && onDone()}
        aria-label="New task name"
      />
      <button className="btn btn--primary" onMouseDown={(e) => e.preventDefault()} onClick={() => { if (v.trim()) { onCreate(v.trim()); setV(''); } }} disabled={!v.trim()}>
        Save
      </button>
    </div>
  );
}

function BulkBar({ ids, clear, singleList }: { ids: string[]; clear: () => void; singleList: string | null }) {
  const s = useStore();
  const stPop = usePopover();
  const prPop = usePopover();
  const apply = (patch: (t: Task) => Partial<Task>) => {
    ids.forEach((id) => {
      const t = s.tasks.find((x) => x.id === id);
      if (t) s.updateTask(id, patch(t));
    });
  };
  const statuses = singleList ? statusesForList(s, singleList) : null;
  return (
    <div className="bulk" role="toolbar" aria-label="Bulk actions">
      <b>{ids.length} selected</b>
      {statuses && (
        <button className="btn btn--quiet" onClick={(e) => stPop.toggle(e.currentTarget)}>
          <CircleDot className="ic" /> Status
        </button>
      )}
      <button className="btn btn--quiet" onClick={(e) => prPop.toggle(e.currentTarget)}>
        <Flag className="ic" /> Priority
      </button>
      <button
        className="btn btn--quiet"
        onClick={() => {
          s.deleteTasks(ids);
          clear();
        }}
      >
        <Trash2 className="ic" /> Delete
      </button>
      <button className="btn btn--quiet" onClick={clear}>Clear</button>
      {stPop.open && stPop.rect && statuses && (
        <Popover rect={stPop.rect} onClose={stPop.close} width={220}>
          {statuses.map((st) => (
            <MenuItem key={st.id} onClick={() => { apply(() => ({ statusId: st.id })); stPop.close(); s.toast(`Moved ${ids.length} to ${st.name}`); }}>
              <span className="sdot" style={{ background: st.color }} /> {st.name}
            </MenuItem>
          ))}
        </Popover>
      )}
      {prPop.open && prPop.rect && (
        <Popover rect={prPop.rect} onClose={prPop.close} width={200}>
          {[...PRIORITIES.map((p) => ({ id: p.id as Priority, name: p.name, color: p.color })), { id: null as Priority, name: 'No priority', color: '#c4c6c9' }].map((p) => (
            <MenuItem key={String(p.id)} onClick={() => { apply(() => ({ priority: p.id })); prPop.close(); }}>
              <span className="sdot" style={{ background: p.color }} /> {p.name}
            </MenuItem>
          ))}
        </Popover>
      )}
    </div>
  );
}
