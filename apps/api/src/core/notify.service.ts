import { Inject, Injectable } from '@nestjs/common';
import { eq, inArray } from 'drizzle-orm';
import { schema, type DB } from '../db';
import { DB_TOKEN, config } from './base';
import { MailService, emailHtml, escapeHtml } from './mail.service';
import { RealtimeGateway } from './realtime.gateway';
import { uid } from '../domain/logic';

export type NoticeKind = 'assigned' | 'mention' | 'comment' | 'status' | 'due';
const EMAIL_NOW: NoticeKind[] = ['assigned', 'mention'];

@Injectable()
export class NotifyService {
  constructor(
    @Inject(DB_TOKEN) private db: DB,
    private mail: MailService,
    private rt: RealtimeGateway,
  ) {}

  /**
   * Record one inbox item per recipient (never the actor), push it live,
   * and email right away for assignments and mentions.
   */
  async notify(opts: { workspaceId: string; taskId: string; taskName: string; actorId: string; recipients: string[]; kind: NoticeKind; text: string }) {
    const to = [...new Set(opts.recipients)].filter((r) => r && r !== opts.actorId);
    if (!to.length) return;
    const people = await this.db.select().from(schema.members).where(inArray(schema.members.id, [...to, opts.actorId]));
    const actor = people.find((p) => p.id === opts.actorId);
    const now = new Date().toISOString();
    for (const id of to) {
      const m = people.find((p) => p.id === id);
      if (!m || m.status !== 'active') continue;
      const row = { id: uid('n-'), workspaceId: opts.workspaceId, memberId: id, taskId: opts.taskId, actorId: opts.actorId, kind: opts.kind, text: opts.text, at: now, read: false };
      await this.db.insert(schema.notices).values(row);
      this.rt.emitToMember(id, 'notice', { id: row.id, taskId: row.taskId, actorId: row.actorId, text: row.text, at: row.at, read: false });
      if (EMAIL_NOW.includes(opts.kind) && m.notifyEmail) {
        const who = actor?.name ?? 'Someone';
        const url = `${config().appUrl}/?task=${opts.taskId}`;
        await this.mail.send({
          to: m.email,
          subject: opts.kind === 'assigned' ? `${who} assigned you: ${opts.taskName}` : `${who} mentioned you in ${opts.taskName}`,
          text: `${who} ${opts.text}\n\n${opts.taskName}\n${url}`,
          html: emailHtml({ heading: opts.taskName, lines: [`<b>${escapeHtml(who)}</b> ${escapeHtml(opts.text)}`], button: { label: 'Open the task', url } }),
        });
      }
    }
  }

  async markRead(memberId: string, id: string, read: boolean) {
    const [n] = await this.db.select().from(schema.notices).where(eq(schema.notices.id, id));
    if (!n || n.memberId !== memberId) return;
    await this.db.update(schema.notices).set({ read }).where(eq(schema.notices.id, id));
  }

  async markAll(memberId: string) {
    await this.db.update(schema.notices).set({ read: true }).where(eq(schema.notices.memberId, memberId));
  }
}
