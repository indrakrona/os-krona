import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { schema, type DB } from '../db';
import { DB_TOKEN, config } from './base';
import { MailService, emailHtml, escapeHtml } from './mail.service';
import { AccessService } from './access.service';
import { statusesForList } from '../domain/logic';

/** Local date (YYYY-MM-DD) and hour in the workspace time zone. */
export function localNow(tz: string, d = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

/** Sends each person one morning email: tasks due today or overdue, and unread updates from the last day. */
@Injectable()
export class DigestService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private log = new Logger('Digest');

  constructor(
    @Inject(DB_TOKEN) private db: DB,
    private mail: MailService,
    private access: AccessService,
  ) {}

  onModuleInit() {
    if (process.env.DISABLE_DIGEST === '1') return;
    this.timer = setInterval(() => this.tick().catch((e) => this.log.error(e.message)), 60_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick() {
    const { tz, digestHour } = config();
    const { date, hour } = localNow(tz);
    if (hour !== digestHour) return;
    const wss = await this.db.select().from(schema.workspaces);
    for (const ws of wss) if (ws.lastDigestOn !== date) await this.run(ws.id, date);
  }

  async run(workspaceId: string, date = localNow(config().tz).date) {
    await this.db.update(schema.workspaces).set({ lastDigestOn: date }).where(eq(schema.workspaces.id, workspaceId));
    const people = await this.db.select().from(schema.members).where(and(eq(schema.members.workspaceId, workspaceId), eq(schema.members.status, 'active'), eq(schema.members.notifyDigest, true)));
    const tasks = await this.db.select().from(schema.tasks).where(and(eq(schema.tasks.workspaceId, workspaceId), isNull(schema.tasks.deletedAt)));
    const since = new Date(Date.now() - 864e5).toISOString();
    let sent = 0;
    for (const m of people) {
      const ctx = await this.access.load(m);
      const open = tasks.filter((t) => {
        if (!t.assignees.includes(m.id) || !t.dueDate || t.dueDate > date) return false;
        if (!this.access.level(ctx, 'list', t.listId)) return false;
        const g = statusesForList(ctx, t.listId).find((s) => s.id === t.statusId)?.group;
        return g !== 'done' && g !== 'closed';
      });
      const unread = await this.db.select().from(schema.notices).where(and(eq(schema.notices.memberId, m.id), eq(schema.notices.read, false), gt(schema.notices.at, since)));
      if (!open.length && !unread.length) continue;
      const overdue = open.filter((t) => t.dueDate! < date);
      const today = open.filter((t) => t.dueDate === date);
      const line = (t: (typeof tasks)[number]) => `• ${escapeHtml(t.name)}${t.dueDate! < date ? ` <span style="color:#c93c3d">(due ${t.dueDate})</span>` : ''}`;
      const lines = [
        ...(overdue.length ? [`<b>Overdue (${overdue.length})</b><br>${overdue.map(line).join('<br>')}`] : []),
        ...(today.length ? [`<b>Due today (${today.length})</b><br>${today.map(line).join('<br>')}`] : []),
        ...(unread.length ? [`<b>${unread.length} unread update${unread.length > 1 ? 's' : ''}</b> in your inbox.`] : []),
      ];
      await this.mail.send({
        to: m.email,
        subject: `Your day in K-OS: ${today.length} due today${overdue.length ? `, ${overdue.length} overdue` : ''}`,
        text: [`Overdue: ${overdue.map((t) => t.name).join(', ') || 'none'}`, `Due today: ${today.map((t) => t.name).join(', ') || 'none'}`, `Unread updates: ${unread.length}`, config().appUrl].join('\n'),
        html: emailHtml({ heading: `Good morning, ${m.name.split(' ')[0]}`, lines, button: { label: 'Open My work', url: config().appUrl } }),
      });
      sent++;
    }
    return { sent };
  }
}
