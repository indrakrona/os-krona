import { config, type MemberRow } from '../core/base';
import type { Ctx } from '../core/access.service';
import { statusesForList } from '../domain/logic';
import type { Comment, Task } from '../domain/types';

/** Turns K-OS records into the public API's JSON: stable names, people and statuses spelled out. */
export class Presenter {
  private people: Map<string, MemberRow>;
  constructor(
    private ctx: Ctx,
    members: MemberRow[],
  ) {
    this.people = new Map(members.map((m) => [m.id, m]));
  }

  person(id: string | null | undefined) {
    const m = id ? this.people.get(id) : undefined;
    return m ? { id: m.id, name: m.name, email: m.email } : id ? { id, name: 'Someone', email: null } : null;
  }

  statuses(listId: string) {
    return statusesForList(this.ctx, listId).map((s) => ({ id: s.id, name: s.name, group: s.group, color: s.color }));
  }

  location(listId: string) {
    const l = this.ctx.lists.find((x) => x.id === listId);
    const f = l?.folderId ? this.ctx.folders.find((x) => x.id === l.folderId) : undefined;
    const s = this.ctx.spaces.find((x) => x.id === l?.spaceId);
    return {
      list: l ? { id: l.id, name: l.name } : { id: listId, name: '' },
      folder: f ? { id: f.id, name: f.name } : null,
      space: s ? { id: s.id, name: s.name } : null,
      path: [s?.name, f?.name, l?.name].filter(Boolean).join(' / '),
    };
  }

  comment(c: Comment) {
    return { id: c.id, author: this.person(c.authorId), body: c.body, createdAt: c.createdAt };
  }

  task(t: Task, full = false) {
    const st = this.statuses(t.listId).find((s) => s.id === t.statusId) ?? null;
    return {
      id: t.id,
      ref: `KR-${t.key}`,
      name: t.name,
      ...(full || !t.partial ? { description: t.description } : {}),
      status: st,
      done: st ? st.group === 'done' || st.group === 'closed' : false,
      priority: t.priority,
      startDate: t.startDate,
      dueDate: t.dueDate,
      assignees: t.assignees.map((a) => this.person(a)),
      tags: t.tags,
      fields: t.fields,
      checklist: t.checklist.map((c) => ({ id: c.id, text: c.text, done: c.done })),
      parentId: t.parentId,
      waitingOn: t.waitingOn ?? [],
      timeSpentMinutes: t.timeSpent ?? 0,
      archived: !!t.archived,
      ...this.location(t.listId),
      createdBy: this.person(t.createdBy),
      createdAt: t.createdAt,
      url: `${config().appUrl}/#task-${t.id}`,
      ...(full
        ? {
            comments: t.comments.map((c) => this.comment(c)),
            attachments: (t.attachments ?? []).map((a) => ({ id: a.id, name: a.name, mime: a.mime, size: a.size, createdAt: a.createdAt })),
          }
        : { commentCount: t.commentCount ?? t.comments.length }),
    };
  }
}
