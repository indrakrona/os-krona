import { useMemo, useState } from 'react';
import { DndContext, DragOverlay, PointerSensor, KeyboardSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core';
import { CheckSquare, GitBranch, MessageSquare, Plus } from 'lucide-react';
import { useStore, statusesForList } from '../../store';
import type { Task } from '../../types';
import { groupTasks, patchForGroup, sortTasks, statusOf, type Group } from '../../lib/view';
import { AvatarStack, PriorityFlag } from '../ui';
import { DueText } from '../cells';
import type { useScope } from '../LocationView';
import { cx } from '../../lib/util';

type Scope = ReturnType<typeof useScope>;

export function BoardView({ scope }: { scope: Scope }) {
  const s = useStore();
  const by = scope.groupBy === 'none' ? 'status' : scope.groupBy;
  const groups = useMemo(() => {
    const gs = groupTasks(s, sortTasks(scope.tasks, 'manual'), by, scope.listIds, s.members);
    return gs.filter((g) => g.tasks.length || by === 'status' || g.value === null);
  }, [scope.tasks, by, scope.listIds, s.members, s.lists, s.spaces, s.folders]); // eslint-disable-line react-hooks/exhaustive-deps

  const [active, setActive] = useState<Task | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor));

  const onStart = (e: DragStartEvent) => setActive(s.tasks.find((t) => t.id === String(e.active.id).split('|')[0]) ?? null);
  const onEnd = (e: DragEndEvent) => {
    setActive(null);
    if (!e.over) return;
    const [taskId, fromKey] = String(e.active.id).split('|');
    const g = groups.find((x) => x.key === e.over!.id);
    const t = s.tasks.find((x) => x.id === taskId);
    if (!g || !t || g.key === fromKey) return;
    const from = groups.find((x) => x.key === fromKey);
    const patch = patchForGroup(s, t, g, from?.value ?? null);
    if (!patch) {
      if (g.kind === 'status') s.toast(`"${g.label}" isn't a status in ${s.lists.find((l) => l.id === t.listId)?.name}`);
      return;
    }
    const maxPos = Math.max(0, ...g.tasks.map((x) => x.position));
    s.updateTask(t.id, { ...patch, position: maxPos + 1024 });
  };

  return (
    <DndContext sensors={sensors} onDragStart={onStart} onDragEnd={onEnd} onDragCancel={() => setActive(null)}>
      <div className="bv">
        {groups.map((g) => (
          <Column key={g.key} g={g} scope={scope} />
        ))}
      </div>
      <DragOverlay dropAnimation={null}>{active ? <CardBody t={active} multi={scope.multi} overlay /> : null}</DragOverlay>
    </DndContext>
  );
}

function Column({ g, scope }: { g: Group; scope: Scope }) {
  const s = useStore();
  const { setNodeRef, isOver } = useDroppable({ id: g.key });
  const [adding, setAdding] = useState(false);
  const [v, setV] = useState('');

  const create = () => {
    if (!v.trim()) return;
    const listId =
      scope.listIds.length === 1
        ? scope.listIds[0]
        : g.kind === 'status'
          ? scope.listIds.find((id) => statusesForList(s, id).some((st) => st.name.toLowerCase() === g.key)) ?? scope.listIds[0]
          : scope.listIds[0];
    const base = { listId, statusId: statusesForList(s, listId)[0].id, assignees: [], priority: null } as unknown as Task;
    s.addTask(listId, { name: v.trim(), ...(patchForGroup(s, base, g, null) ?? {}) });
    setV('');
  };

  return (
    <section ref={setNodeRef} className={cx('col', isOver && 'is-over')} style={{ ['--c' as string]: g.color }} aria-label={g.label}>
      <div className="col__h">
        {g.kind === 'assignee' && g.value ? <span className="av av--sm" style={{ background: g.color }}>{s.members.find((m) => m.id === g.value)?.initials}</span> : <span className="sdot" style={{ background: g.color }} />}
        <b>{g.label}</b>
        <span>{g.tasks.length}</span>
        <button className="icon-btn" onClick={() => setAdding(true)} aria-label={`Add a task to ${g.label}`}>
          <Plus className="ic" />
        </button>
      </div>
      <div className="col__body">
        {g.tasks.map((t) => (
          <DraggableCard key={t.id + g.key} t={t} gkey={g.key} multi={scope.multi} />
        ))}
      </div>
      {adding ? (
        <div className="col__addbox">
          <textarea
            autoFocus
            rows={2}
            value={v}
            placeholder="Task name, then Enter"
            onChange={(e) => setV(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                create();
              }
              if (e.key === 'Escape') setAdding(false);
            }}
            onBlur={() => { if (!v.trim()) setAdding(false); }}
            aria-label="New task name"
          />
        </div>
      ) : (
        <button className="col__add" onClick={() => setAdding(true)}>
          <Plus className="ic" style={{ width: 14 }} /> Add task
        </button>
      )}
    </section>
  );
}

function DraggableCard({ t, gkey, multi }: { t: Task; gkey: string; multi: boolean }) {
  const s = useStore();
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `${t.id}|${gkey}` });
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      className={cx('card', isDragging && 'is-drag')}
      onClick={() => s.openTask(t.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') s.openTask(t.id);
      }}
      aria-label={`${t.name}. Press space to pick up and move.`}
    >
      <CardInner t={t} multi={multi} />
    </div>
  );
}

function CardBody({ t, multi, overlay }: { t: Task; multi: boolean; overlay?: boolean }) {
  return (
    <div className={cx('card', overlay && 'overlay')}>
      <CardInner t={t} multi={multi} />
    </div>
  );
}

function CardInner({ t, multi }: { t: Task; multi: boolean }) {
  const s = useStore();
  const list = s.lists.find((l) => l.id === t.listId);
  const folder = s.folders.find((f) => f.id === list?.folderId);
  const subs = s.tasks.filter((x) => x.parentId === t.id).length;
  const ck = t.checklist;
  const st = statusOf(s, t);
  const done = st.group === 'done' || st.group === 'closed';
  return (
    <>
      {multi && <span className="card__path">{folder ? `${folder.name} / ` : ''}{list?.name}</span>}
      <span className="card__name" style={done ? { color: 'var(--muted)' } : undefined}>{t.name || 'Untitled task'}</span>
      <div className="card__row">
        <DueText t={t} />
        {t.priority && <PriorityFlag p={t.priority} showLabel={false} />}
        {subs > 0 && <span className="meta"><GitBranch />{subs}</span>}
        {ck.length > 0 && <span className="meta"><CheckSquare />{ck.filter((c) => c.done).length}/{ck.length}</span>}
        {(t.commentCount ?? t.comments.length) > 0 && <span className="meta"><MessageSquare />{t.comments.length || t.commentCount}</span>}
        {t.assignees.length > 0 && <AvatarStack ids={t.assignees} members={s.members} size="sm" />}
      </div>
    </>
  );
}
