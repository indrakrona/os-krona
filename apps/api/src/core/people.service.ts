import { Inject, Injectable } from '@nestjs/common';
import { randomInt } from 'crypto';
import { and, desc, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import { schema, type DB } from '../db';
import { DB_TOKEN, bad, config, fail, forbidden, notFound, str, type MemberRow } from './base';
import { AccessService } from './access.service';
import { AuthService, newToken, tokenHash } from './auth.service';
import { MailService, emailHtml, escapeHtml } from './mail.service';
import { RealtimeGateway } from './realtime.gateway';
import { WorkspaceService } from './workspace.service';
import { memberEvent } from './events';
import { GRANT_LEVELS, MEMBER_COLORS, initialsOf, uid } from '../domain/logic';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HOUR = 36e5;
const BULK_ACTIONS = ['invite', 'createLogin', 'role', 'deactivate', 'reactivate', 'cancelInvite', 'addToTeam', 'removeFromTeam'] as const;
const ROLES = ['owner', 'admin', 'member', 'guest'] as const;
/** No 0/O, 1/l/I: easy to read out or type from a phone. */
const ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const generatePassword = () => Array.from({ length: 3 }, () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')).join('-');
type BulkAction = (typeof BULK_ACTIONS)[number];

/**
 * Managing people: profile edits, deactivation, invitations in bulk, password resets,
 * signing people out, merging duplicates (for example after a ClickUp import), teams and history.
 * Only owners and admins manage other people; anyone can manage their own profile and sessions.
 */
@Injectable()
export class PeopleService {
  private forgotAttempts = new Map<string, { n: number; until: number }>();

  constructor(
    @Inject(DB_TOKEN) private db: DB,
    private access: AccessService,
    private auth: AuthService,
    private mail: MailService,
    private rt: RealtimeGateway,
    private ws: WorkspaceService,
  ) {}

  private async person(me: MemberRow, id: string) {
    const [m] = await this.db.select().from(schema.members).where(and(eq(schema.members.id, id), eq(schema.members.workspaceId, me.workspaceId)));
    if (!m || m.mergedInto) throw notFound('Person not found');
    return m;
  }

  private canManage(me: MemberRow, m: MemberRow) {
    this.access.requireAdmin(me);
    if (m.role === 'owner' && me.role !== 'owner') throw forbidden('Only owners can change owners');
  }

  /** Edit someone's name, email, job title or role. */
  async update(me: MemberRow, id: string, raw: Record<string, unknown>) {
    const m = await this.person(me, id);
    this.canManage(me, m);
    const set: Partial<typeof schema.members.$inferInsert> = {};
    const notes: string[] = [];
    if ('name' in raw) {
      const name = str(raw.name, 80).trim();
      if (!name) throw bad('Enter a name');
      if (name !== m.name) {
        Object.assign(set, { name, initials: initialsOf(name) });
        notes.push(`Name changed from ${m.name} to ${name}`);
      }
    }
    if ('title' in raw) {
      const title = str(raw.title, 80).trim();
      if (title !== m.title) {
        set.title = title;
        notes.push(title ? `Job title set to ${title}` : 'Job title cleared');
      }
    }
    if ('email' in raw) {
      const email = str(raw.email, 200).trim().toLowerCase();
      if (!EMAIL.test(email)) throw bad('Enter a valid email address');
      if (email !== m.email) {
        const [taken] = await this.db.select({ id: schema.members.id }).from(schema.members).where(and(eq(schema.members.workspaceId, me.workspaceId), eq(schema.members.email, email)));
        if (taken) throw bad('Someone in this workspace already uses that email. Merge the two people instead.');
        set.email = email;
        notes.push(`Email changed from ${m.email} to ${email}`);
      }
    }
    if (Object.keys(set).length) await this.db.update(schema.members).set(set).where(eq(schema.members.id, id));
    for (const n of notes) await memberEvent(this.db, me.workspaceId, id, me.id, n);
    if ('role' in raw && raw.role !== m.role) await this.ws.setRole(me, id, raw.role);
    this.rt.emitStructure(me.workspaceId);
    return { ok: true };
  }

  /**
   * Create a ready-to-use account with a password the admin shares. If the email already belongs to someone
   * who has not joined (for example from the ClickUp import), that person gets the login, so their tasks stay theirs.
   */
  async createAccount(me: MemberRow, raw: Record<string, unknown>) {
    this.access.requireAdmin(me);
    const email = str(raw.email, 200).trim().toLowerCase();
    if (!EMAIL.test(email)) throw bad('Enter a valid email address');
    const role = (ROLES.includes(raw.role as (typeof ROLES)[number]) ? raw.role : 'member') as (typeof ROLES)[number];
    if (role === 'owner' && me.role !== 'owner') throw forbidden('Only owners can create owners');
    const [existing] = await this.db.select().from(schema.members).where(and(eq(schema.members.workspaceId, me.workspaceId), eq(schema.members.email, email)));
    if (existing?.status === 'active') throw bad(`${existing.name} already has an account. Set a new password for them instead.`);
    if (existing?.mergedInto) throw bad('That email belongs to a record that was merged into someone else.');
    const name = str(raw.name, 80).trim() || existing?.name || email.split('@')[0];
    let id = existing?.id;
    if (!id) {
      const count = (await this.db.select({ id: schema.members.id }).from(schema.members).where(eq(schema.members.workspaceId, me.workspaceId))).length;
      id = uid('m-');
      await this.db.insert(schema.members).values({ id, workspaceId: me.workspaceId, email, name, initials: initialsOf(name), color: MEMBER_COLORS[count % MEMBER_COLORS.length], role, status: 'invited', title: str(raw.title, 80).trim() });
    } else {
      if (existing!.role === 'owner' && me.role !== 'owner') throw forbidden('Only owners can change owners');
      await this.db.update(schema.members).set({ name, initials: initialsOf(name), role, ...('title' in raw ? { title: str(raw.title, 80).trim() } : {}) }).where(eq(schema.members.id, id));
    }
    const result = await this.applyPassword(me, id, raw, existing ? `Login created by ${me.name}` : `Account created by ${me.name}`);
    const teamId = str(raw.teamId, 64);
    if (teamId) await this.setTeamMember(me, teamId, id, true);
    this.rt.emitStructure(me.workspaceId);
    return { memberId: id, name, email, ...result };
  }

  /** Give someone a new password now, without a link. Signs them out everywhere. */
  async setPassword(me: MemberRow, id: string, raw: Record<string, unknown>) {
    const m = await this.person(me, id);
    this.canManage(me, m);
    if (m.id === me.id) throw bad('Change your own password from your profile');
    if (m.status === 'removed') throw bad(`${m.name} is deactivated. Reactivate them first.`);
    const result = await this.applyPassword(me, id, raw, m.status === 'active' ? 'Password set by an admin' : `Login created by ${me.name}`);
    this.rt.emitStructure(me.workspaceId);
    return { memberId: id, name: m.name, email: m.email, ...result };
  }

  private async applyPassword(me: MemberRow, id: string, raw: Record<string, unknown>, note: string) {
    const typed = str(raw.password, 200);
    const password = typed ? this.auth.checkPasswordRules(typed) : generatePassword();
    const mustChange = raw.mustChange !== false;
    await this.db.update(schema.members).set({ passwordHash: await this.auth.hashPassword(password), status: 'active', mustChangePassword: mustChange }).where(eq(schema.members.id, id));
    await this.closeLinks(id);
    await this.db.delete(schema.sessions).where(eq(schema.sessions.memberId, id));
    this.rt.disconnectMember(id);
    await memberEvent(this.db, me.workspaceId, id, me.id, mustChange ? `${note}; they choose their own at first sign-in` : note);
    return { password, mustChange, signInUrl: config().appUrl };
  }

  /** First sign-in after an admin chose the password: the person sets their own, no current password needed. */
  async firstPassword(me: MemberRow, raw: Record<string, unknown>) {
    if (!me.mustChangePassword) throw bad('Change your password from your profile');
    const password = this.auth.checkPasswordRules(raw.password);
    await this.db.update(schema.members).set({ passwordHash: await this.auth.hashPassword(password), mustChangePassword: false }).where(eq(schema.members.id, me.id));
    await memberEvent(this.db, me.workspaceId, me.id, me.id, 'Chose their own password');
    return { ok: true };
  }

  async deactivate(me: MemberRow, id: string) {
    await this.ws.remove(me, id);
    await this.closeLinks(id);
    await memberEvent(this.db, me.workspaceId, id, me.id, 'Deactivated');
    return { ok: true };
  }

  /** Bring a deactivated person back. They get a new invitation to set a password. */
  async reactivate(me: MemberRow, id: string) {
    const m = await this.person(me, id);
    this.canManage(me, m);
    if (m.status !== 'removed') throw bad(`${m.name} is not deactivated`);
    const r = await this.ws.invite(me, { email: m.email, name: m.name, role: m.role });
    await memberEvent(this.db, me.workspaceId, id, me.id, 'Reactivated');
    return r;
  }

  /** Withdraw an open invitation. The person stays, so their tasks and comments keep their name. */
  async cancelInvite(me: MemberRow, id: string) {
    const m = await this.person(me, id);
    this.canManage(me, m);
    if (m.status !== 'invited') throw bad(`${m.name} has already joined`);
    await this.db.delete(schema.invitations).where(and(eq(schema.invitations.memberId, id), isNull(schema.invitations.acceptedAt)));
    await this.db.update(schema.members).set({ invitedAt: null }).where(eq(schema.members.id, id));
    await memberEvent(this.db, me.workspaceId, id, me.id, 'Invitation withdrawn');
    this.rt.emitStructure(me.workspaceId);
    return { ok: true };
  }

  private async closeLinks(memberId: string) {
    await this.db.delete(schema.invitations).where(and(eq(schema.invitations.memberId, memberId), isNull(schema.invitations.acceptedAt)));
    await this.db.update(schema.passwordResets).set({ usedAt: new Date().toISOString() }).where(and(eq(schema.passwordResets.memberId, memberId), isNull(schema.passwordResets.usedAt)));
  }

  /** One action on many people. Each person succeeds or fails on their own. */
  async bulk(me: MemberRow, raw: Record<string, unknown>) {
    this.access.requireAdmin(me);
    const action = raw.action as BulkAction;
    if (!BULK_ACTIONS.includes(action)) throw bad('Unknown action');
    const ids = (Array.isArray(raw.ids) ? raw.ids : []).map((x) => str(x, 64)).filter(Boolean).slice(0, 500);
    if (!ids.length) throw bad('Choose at least one person');
    const teamId = str(raw.teamId, 64);
    if (action === 'addToTeam' || action === 'removeFromTeam') await this.team(me, teamId);
    const done: string[] = [];
    const failed: { id: string; name: string; message: string }[] = [];
    const links: { id: string; name: string; email: string; link: string }[] = [];
    const logins: { id: string; name: string; email: string; password: string }[] = [];
    for (const id of ids) {
      try {
        const m = await this.person(me, id);
        if (action === 'invite') {
          if (m.status === 'active') throw bad('Already joined');
          if (m.status === 'removed') throw bad('Deactivated. Reactivate them instead.');
          const r = await this.ws.invite(me, { email: m.email, name: m.name, role: m.role });
          links.push({ id, name: m.name, email: m.email, link: r.link });
        } else if (action === 'createLogin') {
          if (m.status === 'active') throw bad('Already has a login');
          if (m.status === 'removed') throw bad('Deactivated. Reactivate them first.');
          const r = await this.setPassword(me, id, { mustChange: raw.mustChange !== false });
          logins.push({ id, name: m.name, email: m.email, password: r.password });
        } else if (action === 'role') await this.ws.setRole(me, id, raw.role);
        else if (action === 'deactivate') {
          if (m.status === 'removed') throw bad('Already deactivated');
          await this.deactivate(me, id);
        } else if (action === 'reactivate') {
          const r = await this.reactivate(me, id);
          links.push({ id, name: m.name, email: m.email, link: r.link });
        } else if (action === 'cancelInvite') await this.cancelInvite(me, id);
        else if (action === 'addToTeam') await this.setTeamMember(me, teamId, id, true);
        else await this.setTeamMember(me, teamId, id, false);
        done.push(id);
      } catch (e) {
        const [m] = await this.db.select({ name: schema.members.name }).from(schema.members).where(eq(schema.members.id, id));
        failed.push({ id, name: m?.name ?? id, message: (e as { response?: { message?: string } }).response?.message ?? (e as Error).message });
      }
    }
    this.rt.emitStructure(me.workspaceId);
    return { done, failed, links, logins, signInUrl: config().appUrl, mustChange: raw.mustChange !== false };
  }

  /**
   * Merge a duplicate into the person who stays. Everything the duplicate did or was given moves over:
   * assignments, watching, tasks they created, comments, activity, notifications, access and teams.
   * The duplicate is deactivated and kept, so a later ClickUp import still maps to the person who stays.
   */
  async merge(me: MemberRow, fromId: string, intoId: unknown) {
    this.access.requireAdmin(me);
    const into = str(intoId, 64);
    if (!into || into === fromId) throw bad('Choose a different person to merge into');
    const from = await this.person(me, fromId);
    const keep = await this.person(me, into);
    if (from.id === me.id) throw bad('You cannot merge yourself away. Merge the other record into yours.');
    if (from.role === 'owner') throw bad('Owners cannot be merged away. Change their role first.');
    if (keep.status === 'removed') throw bad(`${keep.name} is deactivated. Reactivate them first.`);
    const ws = me.workspaceId;
    const swap = (arr: string[]) => [...new Set(arr.map((x) => (x === from.id ? keep.id : x)))];
    const counts = { tasks: 0, comments: 0 };

    await this.db.transaction(async (tx) => {
      const touched = await tx
        .select({ id: schema.tasks.id, assignees: schema.tasks.assignees, watchers: schema.tasks.watchers })
        .from(schema.tasks)
        .where(and(eq(schema.tasks.workspaceId, ws), sql`(jsonb_exists(${schema.tasks.assignees}, ${from.id}) or jsonb_exists(${schema.tasks.watchers}, ${from.id}))`));
      for (const t of touched) await tx.update(schema.tasks).set({ assignees: swap(t.assignees), watchers: swap(t.watchers) }).where(eq(schema.tasks.id, t.id));
      counts.tasks = touched.length;
      await tx.update(schema.tasks).set({ createdBy: keep.id }).where(and(eq(schema.tasks.workspaceId, ws), eq(schema.tasks.createdBy, from.id)));
      const moved = await tx.update(schema.comments).set({ authorId: keep.id }).where(and(eq(schema.comments.workspaceId, ws), eq(schema.comments.authorId, from.id))).returning({ id: schema.comments.id });
      counts.comments = moved.length;
      await tx.update(schema.activity).set({ actorId: keep.id }).where(and(eq(schema.activity.workspaceId, ws), eq(schema.activity.actorId, from.id)));
      await tx.update(schema.notices).set({ memberId: keep.id }).where(and(eq(schema.notices.workspaceId, ws), eq(schema.notices.memberId, from.id)));
      await tx.update(schema.notices).set({ actorId: keep.id }).where(and(eq(schema.notices.workspaceId, ws), eq(schema.notices.actorId, from.id)));

      // Access: where both had a grant, the higher level wins.
      const grants = await tx.select().from(schema.grants).where(and(eq(schema.grants.workspaceId, ws), eq(schema.grants.principal, 'member'), inArray(schema.grants.memberId, [from.id, keep.id])));
      for (const g of grants.filter((x) => x.memberId === from.id)) {
        const other = grants.find((x) => x.memberId === keep.id && x.locationType === g.locationType && x.locationId === g.locationId);
        if (!other) await tx.update(schema.grants).set({ memberId: keep.id }).where(eq(schema.grants.id, g.id));
        else {
          if (GRANT_LEVELS.indexOf(g.level) > GRANT_LEVELS.indexOf(other.level)) await tx.update(schema.grants).set({ level: g.level }).where(eq(schema.grants.id, other.id));
          await tx.delete(schema.grants).where(eq(schema.grants.id, g.id));
        }
      }
      const teamsOfKeep = (await tx.select().from(schema.teamMembers).where(eq(schema.teamMembers.memberId, keep.id))).map((t) => t.teamId);
      for (const t of await tx.select().from(schema.teamMembers).where(eq(schema.teamMembers.memberId, from.id))) {
        if (!teamsOfKeep.includes(t.teamId)) await tx.insert(schema.teamMembers).values({ teamId: t.teamId, memberId: keep.id });
      }
      await tx.delete(schema.teamMembers).where(eq(schema.teamMembers.memberId, from.id));

      await tx.update(schema.members).set({ externalId: keep.externalId ?? from.externalId, title: keep.title || from.title }).where(eq(schema.members.id, keep.id));
      await tx.update(schema.members).set({ status: 'removed', mergedInto: keep.id, passwordHash: null, externalId: null }).where(eq(schema.members.id, from.id));
      await tx.delete(schema.sessions).where(eq(schema.sessions.memberId, from.id));
      await tx.delete(schema.invitations).where(and(eq(schema.invitations.memberId, from.id), isNull(schema.invitations.acceptedAt)));
      await tx.update(schema.memberEvents).set({ memberId: keep.id }).where(eq(schema.memberEvents.memberId, from.id));
      await memberEvent(tx, ws, keep.id, me.id, `Merged ${from.name} (${from.email}) into this person: ${counts.tasks} tasks and ${counts.comments} comments moved`);
    });
    this.rt.disconnectMember(from.id);
    this.rt.emitStructure(ws);
    return { ok: true, ...counts };
  }

  /** An admin makes a password reset link for someone, for when email is not set up or did not arrive. */
  async resetLink(me: MemberRow, id: string) {
    const m = await this.person(me, id);
    this.canManage(me, m);
    if (m.status !== 'active') throw bad(m.status === 'invited' ? `${m.name} has not joined yet. Send them an invitation instead.` : `${m.name} is deactivated`);
    const link = await this.createReset(m, me.id, 72 * HOUR);
    await memberEvent(this.db, me.workspaceId, id, me.id, 'Password reset link created');
    return { link };
  }

  /** "Forgot password" on the sign-in screen. Always answers the same way, so it does not reveal who has an account. */
  async forgot(rawEmail: unknown) {
    const email = str(rawEmail, 200).trim().toLowerCase();
    if (!EMAIL.test(email)) throw bad('Enter a valid email address');
    const a = this.forgotAttempts.get(email);
    if (a && a.until > Date.now() && a.n >= 3) return { ok: true };
    this.forgotAttempts.set(email, a && a.until > Date.now() ? { n: a.n + 1, until: a.until } : { n: 1, until: Date.now() + HOUR });
    const [m] = await this.db.select().from(schema.members).where(and(eq(schema.members.email, email), eq(schema.members.status, 'active')));
    if (m) {
      await this.createReset(m, m.id, HOUR);
      await memberEvent(this.db, m.workspaceId, m.id, m.id, 'Asked for a password reset');
    }
    return { ok: true };
  }

  /**
   * Owner recovery for when email is not set up: with RECOVER_EMAIL set, the server writes a
   * one-hour, single-use reset link for that active person to its log at startup. Remove the variable afterwards.
   */
  async recoveryLink(rawEmail: string) {
    const email = rawEmail.trim().toLowerCase();
    const [m] = await this.db.select().from(schema.members).where(and(eq(schema.members.email, email), eq(schema.members.status, 'active')));
    if (!m) return null;
    const link = await this.createReset(m, m.id, HOUR);
    await memberEvent(this.db, m.workspaceId, m.id, m.id, 'Password reset link made from the server (RECOVER_EMAIL)');
    return link;
  }

  private async createReset(m: MemberRow, by: string, ttl: number) {
    const token = newToken();
    await this.db.insert(schema.passwordResets).values({ tokenHash: tokenHash(token), memberId: m.id, createdBy: by, expiresAt: new Date(Date.now() + ttl).toISOString() });
    const link = `${config().appUrl}/reset/${token}`;
    const hours = Math.round(ttl / HOUR);
    const valid = hours >= 24 ? `${hours / 24} days` : hours === 1 ? 'an hour' : `${hours} hours`;
    await this.mail.send({
      to: m.email,
      subject: 'Reset your K-OS password',
      text: `Set a new password for K-OS: ${link}\n\nThe link works for ${valid}. If you did not ask for this, ignore this email.`,
      html: emailHtml({ heading: 'Reset your password', lines: [`Hi ${escapeHtml(m.name.split(' ')[0])}, use the button to set a new password for K-OS.`, `The link works for ${valid}. If you did not ask for this, ignore this email.`], button: { label: 'Set a new password', url: link } }),
    });
    return link;
  }

  async findReset(token: string) {
    const rows = await this.db
      .select({ r: schema.passwordResets, m: schema.members })
      .from(schema.passwordResets)
      .innerJoin(schema.members, eq(schema.members.id, schema.passwordResets.memberId))
      .where(and(eq(schema.passwordResets.tokenHash, tokenHash(token)), isNull(schema.passwordResets.usedAt), gt(schema.passwordResets.expiresAt, new Date().toISOString()), eq(schema.members.status, 'active')));
    if (!rows[0]) throw fail(410, 'This reset link has expired or was already used. Ask for a new one.');
    return rows[0];
  }

  /** Set the new password and sign out every other device. */
  async resetPassword(token: string, raw: Record<string, unknown>) {
    const { m } = await this.findReset(token);
    const password = this.auth.checkPasswordRules(raw.password);
    await this.db.update(schema.members).set({ passwordHash: await this.auth.hashPassword(password) }).where(eq(schema.members.id, m.id));
    await this.db.update(schema.passwordResets).set({ usedAt: new Date().toISOString() }).where(and(eq(schema.passwordResets.memberId, m.id), isNull(schema.passwordResets.usedAt)));
    await this.db.delete(schema.sessions).where(eq(schema.sessions.memberId, m.id));
    this.rt.disconnectMember(m.id);
    await memberEvent(this.db, m.workspaceId, m.id, m.id, 'Password changed with a reset link');
    return m.id;
  }

  /** End every session of a person. On yourself, the session you are using stays. */
  async signOut(me: MemberRow, id: string, currentTokenHash?: string) {
    const m = await this.person(me, id);
    if (m.id !== me.id) this.canManage(me, m);
    const keep = m.id === me.id && currentTokenHash;
    await this.db.delete(schema.sessions).where(keep ? and(eq(schema.sessions.memberId, id), ne(schema.sessions.tokenHash, currentTokenHash)) : eq(schema.sessions.memberId, id));
    if (!keep) this.rt.disconnectMember(id);
    await memberEvent(this.db, me.workspaceId, id, me.id, m.id === me.id ? 'Signed out of other devices' : 'Signed out of every device');
    return { ok: true };
  }

  /** What the person page shows besides what bootstrap already has. */
  async detail(me: MemberRow, id: string) {
    const m = await this.person(me, id);
    if (m.id !== me.id) this.access.requireAdmin(me);
    const now = new Date().toISOString();
    const [events, sessions, invites, mergedFrom] = await Promise.all([
      this.db.select().from(schema.memberEvents).where(eq(schema.memberEvents.memberId, id)).orderBy(desc(schema.memberEvents.at)).limit(60),
      this.db.select({ createdAt: schema.sessions.createdAt }).from(schema.sessions).where(and(eq(schema.sessions.memberId, id), gt(schema.sessions.expiresAt, now))),
      this.db.select({ expiresAt: schema.invitations.expiresAt }).from(schema.invitations).where(and(eq(schema.invitations.memberId, id), isNull(schema.invitations.acceptedAt), gt(schema.invitations.expiresAt, now))),
      this.db.select({ name: schema.members.name, email: schema.members.email }).from(schema.members).where(eq(schema.members.mergedInto, id)),
    ]);
    return {
      events: events.map((e) => ({ id: e.id, actorId: e.actorId, text: e.text, at: e.at })),
      sessions: sessions.length,
      inviteExpiresAt: invites.map((i) => i.expiresAt).sort().pop() ?? null,
      mergedFrom,
    };
  }

  // Teams -----------------------------------------------------------------

  private async team(me: MemberRow, id: string) {
    const [t] = await this.db.select().from(schema.teams).where(and(eq(schema.teams.id, id), eq(schema.teams.workspaceId, me.workspaceId)));
    if (!t) throw notFound('Team not found');
    return t;
  }

  async createTeam(me: MemberRow, raw: Record<string, unknown>) {
    this.access.requireAdmin(me);
    const name = str(raw.name, 60).trim();
    if (!name) throw bad('Name the team');
    const count = (await this.db.select({ id: schema.teams.id }).from(schema.teams).where(eq(schema.teams.workspaceId, me.workspaceId))).length;
    const id = uid('t-');
    await this.db.insert(schema.teams).values({ id, workspaceId: me.workspaceId, name, color: str(raw.color, 20) || MEMBER_COLORS[count % MEMBER_COLORS.length] });
    const ids = Array.isArray(raw.memberIds) ? raw.memberIds.map((x) => str(x, 64)) : [];
    for (const m of ids) await this.setTeamMember(me, id, m, true);
    this.rt.emitStructure(me.workspaceId);
    return { id };
  }

  async updateTeam(me: MemberRow, id: string, raw: Record<string, unknown>) {
    this.access.requireAdmin(me);
    const t = await this.team(me, id);
    const set: Partial<typeof schema.teams.$inferInsert> = {};
    if ('name' in raw) {
      const name = str(raw.name, 60).trim();
      if (!name) throw bad('Name the team');
      set.name = name;
    }
    if ('color' in raw && str(raw.color, 20)) set.color = str(raw.color, 20);
    if (Object.keys(set).length) await this.db.update(schema.teams).set(set).where(eq(schema.teams.id, t.id));
    if (Array.isArray(raw.memberIds)) {
      const want = new Set(raw.memberIds.map((x) => str(x, 64)));
      const have = new Set((await this.db.select().from(schema.teamMembers).where(eq(schema.teamMembers.teamId, id))).map((x) => x.memberId));
      for (const m of want) if (!have.has(m)) await this.setTeamMember(me, id, m, true);
      for (const m of have) if (!want.has(m)) await this.setTeamMember(me, id, m, false);
    }
    this.rt.emitStructure(me.workspaceId);
    return { ok: true };
  }

  async deleteTeam(me: MemberRow, id: string) {
    this.access.requireAdmin(me);
    const t = await this.team(me, id);
    await this.db.delete(schema.teamMembers).where(eq(schema.teamMembers.teamId, t.id));
    await this.db.delete(schema.grants).where(and(eq(schema.grants.principal, 'team'), eq(schema.grants.memberId, t.id)));
    await this.db.delete(schema.teams).where(eq(schema.teams.id, t.id));
    this.rt.emitStructure(me.workspaceId);
    return { ok: true };
  }

  private async setTeamMember(me: MemberRow, teamId: string, memberId: string, on: boolean) {
    const t = await this.team(me, teamId);
    const m = await this.person(me, memberId);
    const [row] = await this.db.select().from(schema.teamMembers).where(and(eq(schema.teamMembers.teamId, teamId), eq(schema.teamMembers.memberId, memberId)));
    if (on && !row) {
      await this.db.insert(schema.teamMembers).values({ teamId, memberId: m.id });
      await memberEvent(this.db, me.workspaceId, m.id, me.id, `Added to the ${t.name} team`);
    }
    if (!on && row) {
      await this.db.delete(schema.teamMembers).where(and(eq(schema.teamMembers.teamId, teamId), eq(schema.teamMembers.memberId, memberId)));
      await memberEvent(this.db, me.workspaceId, m.id, me.id, `Removed from the ${t.name} team`);
    }
  }
}

