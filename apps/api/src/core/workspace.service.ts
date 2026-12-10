import { Inject, Injectable } from '@nestjs/common';
import { and, eq, ne } from 'drizzle-orm';
import { schema, type DB } from '../db';
import { DB_TOKEN, bad, config, fail, forbidden, notFound, str, type MemberRow } from './base';
import { AccessService } from './access.service';
import { AuthService, newToken, tokenHash } from './auth.service';
import { MailService, emailHtml, escapeHtml } from './mail.service';
import { RealtimeGateway } from './realtime.gateway';
import { MEMBER_COLORS, defaultStatuses, initialsOf, uid } from '../domain/logic';
import { memberEvent, roleName } from './events';

const ROLES = ['owner', 'admin', 'member', 'guest'] as const;
type Role = (typeof ROLES)[number];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Injectable()
export class WorkspaceService {
  constructor(
    @Inject(DB_TOKEN) private db: DB,
    private access: AccessService,
    private auth: AuthService,
    private mail: MailService,
    private rt: RealtimeGateway,
  ) {}

  async needsSetup() {
    return (await this.db.select({ id: schema.workspaces.id }).from(schema.workspaces).limit(1)).length === 0;
  }

  /** First run: create the workspace, its owner and a starter space. */
  async setup(raw: Record<string, unknown>) {
    if (!(await this.needsSetup())) throw forbidden('This K-OS is already set up');
    const code = process.env.SETUP_CODE;
    if (code && str(raw.setupCode, 200).trim() !== code) throw forbidden('That setup code is not right');
    const email = str(raw.email, 200).trim().toLowerCase();
    const name = str(raw.name, 80).trim();
    if (!EMAIL.test(email)) throw bad('Enter a valid email address');
    if (!name) throw bad('Enter your name');
    const password = this.auth.checkPasswordRules(raw.password);
    const wsId = uid('ws-');
    await this.db.insert(schema.workspaces).values({ id: wsId, name: str(raw.workspaceName, 80).trim() || 'Krona' });
    const id = uid('m-');
    await this.db.insert(schema.members).values({ id, workspaceId: wsId, email, name, initials: initialsOf(name), color: '#EC5051', role: 'owner', passwordHash: await this.auth.hashPassword(password) });
    await this.db.insert(schema.spaces).values({ id: uid('sp-'), workspaceId: wsId, name: 'HQ', color: '#16171D', statuses: defaultStatuses(), position: 1 });
    const [m] = await this.db.select().from(schema.members).where(eq(schema.members.id, id));
    return m;
  }

  async invite(me: MemberRow, raw: Record<string, unknown>) {
    this.access.requireAdmin(me);
    const email = str(raw.email, 200).trim().toLowerCase();
    if (!EMAIL.test(email)) throw bad('Enter a valid email address');
    const role = (ROLES.includes(raw.role as Role) ? raw.role : 'member') as Role;
    if (role === 'owner' && me.role !== 'owner') throw forbidden('Only owners can invite owners');
    const name = str(raw.name, 80).trim() || email.split('@')[0];
    let [m] = await this.db.select().from(schema.members).where(and(eq(schema.members.workspaceId, me.workspaceId), eq(schema.members.email, email)));
    if (m && m.status === 'active') throw bad('That person is already in the workspace');
    if (m?.mergedInto) throw bad('That email belongs to a record that was merged into someone else. Change that person\'s email instead.');
    if (!m) {
      const count = (await this.db.select({ id: schema.members.id }).from(schema.members).where(eq(schema.members.workspaceId, me.workspaceId))).length;
      const id = uid('m-');
      await this.db.insert(schema.members).values({ id, workspaceId: me.workspaceId, email, name, initials: initialsOf(name), color: MEMBER_COLORS[count % MEMBER_COLORS.length], role, status: 'invited' });
      [m] = await this.db.select().from(schema.members).where(eq(schema.members.id, id));
    } else {
      await this.db.update(schema.members).set({ role, status: 'invited' }).where(eq(schema.members.id, m.id));
    }
    await this.db.update(schema.members).set({ invitedAt: new Date().toISOString() }).where(eq(schema.members.id, m.id));
    await memberEvent(this.db, me.workspaceId, m.id, me.id, `Invited as ${roleName(role)}`);
    const token = newToken();
    await this.db.insert(schema.invitations).values({ tokenHash: tokenHash(token), workspaceId: me.workspaceId, memberId: m.id, invitedBy: me.id, expiresAt: new Date(Date.now() + 14 * 864e5).toISOString() });
    const link = `${config().appUrl}/invite/${token}`;
    const [ws] = await this.db.select().from(schema.workspaces).where(eq(schema.workspaces.id, me.workspaceId));
    await this.mail.send({
      to: email,
      subject: `${me.name} invited you to ${ws.name} on K-OS`,
      text: `${me.name} invited you to work in ${ws.name} on K-OS.\n\nSet your password and join: ${link}\n\nThe link works for 14 days.`,
      html: emailHtml({ heading: `Join ${ws.name} on K-OS`, lines: [`<b>${escapeHtml(me.name)}</b> invited you to work with the team in K-OS, Krona's project workspace.`, 'Set your password to join. The link works for 14 days.'], button: { label: 'Accept the invitation', url: link } }),
    });
    this.rt.emitStructure(me.workspaceId);
    return { memberId: m.id, link };
  }

  async acceptInvite(token: string, raw: Record<string, unknown>) {
    const found = await this.auth.findInvite(token);
    if (!found) throw fail(410, 'This invitation has expired or was already used. Ask for a new one.');
    const password = this.auth.checkPasswordRules(raw.password);
    const name = str(raw.name, 80).trim() || found.m.name;
    await this.db.update(schema.members).set({ name, initials: initialsOf(name), status: 'active', passwordHash: await this.auth.hashPassword(password) }).where(eq(schema.members.id, found.m.id));
    await this.db.update(schema.invitations).set({ acceptedAt: new Date().toISOString() }).where(eq(schema.invitations.tokenHash, tokenHash(token)));
    await memberEvent(this.db, found.m.workspaceId, found.m.id, found.m.id, 'Joined');
    this.rt.emitStructure(found.m.workspaceId);
    return found.m.id;
  }

  async setRole(me: MemberRow, id: string, role: unknown) {
    this.access.requireAdmin(me);
    if (!ROLES.includes(role as Role)) throw bad('Unknown role');
    const [m] = await this.db.select().from(schema.members).where(and(eq(schema.members.id, id), eq(schema.members.workspaceId, me.workspaceId)));
    if (!m) throw notFound('Person not found');
    if ((role === 'owner' || m.role === 'owner') && me.role !== 'owner') throw forbidden('Only owners can change owners');
    if (m.role === 'owner' && role !== 'owner') await this.keepAnOwner(me.workspaceId, id);
    await this.db.update(schema.members).set({ role: role as Role }).where(eq(schema.members.id, id));
    if (role !== m.role) await memberEvent(this.db, me.workspaceId, id, me.id, `Role changed from ${roleName(m.role)} to ${roleName(role as string)}`);
    this.rt.emitStructure(me.workspaceId);
    return { ok: true };
  }

  private async keepAnOwner(ws: string, leaving: string) {
    const others = await this.db.select({ id: schema.members.id }).from(schema.members).where(and(eq(schema.members.workspaceId, ws), eq(schema.members.role, 'owner'), eq(schema.members.status, 'active'), ne(schema.members.id, leaving)));
    if (!others.length) throw bad('The workspace needs at least one owner');
  }

  async remove(me: MemberRow, id: string) {
    this.access.requireAdmin(me);
    if (id === me.id) throw bad('You cannot remove yourself');
    const [m] = await this.db.select().from(schema.members).where(and(eq(schema.members.id, id), eq(schema.members.workspaceId, me.workspaceId)));
    if (!m) throw notFound('Person not found');
    if (m.role === 'owner') {
      if (me.role !== 'owner') throw forbidden('Only owners can remove owners');
      await this.keepAnOwner(me.workspaceId, id);
    }
    await this.db.update(schema.members).set({ status: 'removed', passwordHash: null }).where(eq(schema.members.id, id));
    await this.db.delete(schema.sessions).where(eq(schema.sessions.memberId, id));
    await this.db.delete(schema.grants).where(eq(schema.grants.memberId, id));
    this.rt.disconnectMember(id);
    this.rt.emitStructure(me.workspaceId);
    return { ok: true };
  }

  /** Favourites, sidebar space order and tray: each list replaced as sent. */
  async updatePrefs(me: MemberRow, raw: Record<string, unknown>) {
    const [row] = await this.db.select({ prefs: schema.members.prefs }).from(schema.members).where(eq(schema.members.id, me.id));
    const prefs = { ...(row?.prefs ?? {}) };
    const clean = (v: unknown, max: number, re: RegExp) => {
      if (!Array.isArray(v)) throw bad('Send a list');
      return [...new Set(v.map((x) => String(x).slice(0, 80)).filter((x) => re.test(x)))].slice(0, max);
    };
    if ('favorites' in raw) prefs.favorites = clean(raw.favorites, 100, /^(space|folder|list):[\w-]+$/);
    if ('spaceOrder' in raw) prefs.spaceOrder = clean(raw.spaceOrder, 500, /^[\w-]+$/);
    if ('tray' in raw) prefs.tray = clean(raw.tray, 20, /^[\w-]+$/);
    await this.db.update(schema.members).set({ prefs }).where(eq(schema.members.id, me.id));
    return { favorites: prefs.favorites ?? [], spaceOrder: prefs.spaceOrder ?? [], tray: prefs.tray ?? [] };
  }

  async updateMe(me: MemberRow, raw: Record<string, unknown>) {
    const set: Partial<typeof schema.members.$inferInsert> = {};
    if ('name' in raw) {
      const name = str(raw.name, 80).trim();
      if (name) Object.assign(set, { name, initials: initialsOf(name) });
    }
    if ('title' in raw) set.title = str(raw.title, 80).trim();
    if ('notifyEmail' in raw) set.notifyEmail = !!raw.notifyEmail;
    if ('notifyDigest' in raw) set.notifyDigest = !!raw.notifyDigest;
    if ('password' in raw) {
      const ok = await this.auth.login(me.email, str(raw.currentPassword, 200)).catch(() => null);
      if (!ok) throw bad('Your current password is not right');
      set.passwordHash = await this.auth.hashPassword(this.auth.checkPasswordRules(raw.password));
      await memberEvent(this.db, me.workspaceId, me.id, me.id, 'Changed their password');
    }
    await this.db.update(schema.members).set(set).where(eq(schema.members.id, me.id));
    if (set.name || 'title' in set) this.rt.emitStructure(me.workspaceId);
    return { ok: true };
  }
}
