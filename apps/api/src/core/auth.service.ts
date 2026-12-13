import { ApiKeysService, type KeyAuth } from '../api/keys.service';
import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash, randomBytes } from 'crypto';
import bcrypt from 'bcryptjs';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { schema, type DB } from '../db';
import { DB_TOKEN, IS_PUBLIC, config, fail, type MemberRow } from './base';

export const COOKIE = 'kos_session';
const DAY = 864e5;
const hash = (t: string) => createHash('sha256').update(t).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');
export const tokenHash = hash;

@Injectable()
export class AuthService {
  private attempts = new Map<string, { n: number; until: number }>();

  constructor(@Inject(DB_TOKEN) private db: DB) {}

  hashPassword(p: string) {
    return bcrypt.hash(p, 10);
  }

  checkPasswordRules(p: unknown): string {
    if (typeof p !== 'string' || p.length < 10) throw fail(400, 'Use a password of at least 10 characters');
    if (p.length > 200) throw fail(400, 'That password is too long');
    return p;
  }

  async login(email: string, password: string): Promise<MemberRow> {
    const key = email.toLowerCase();
    const a = this.attempts.get(key);
    if (a && a.n >= 8 && a.until > Date.now()) throw fail(429, 'Too many attempts. Try again in 15 minutes.');
    const [m] = await this.db.select().from(schema.members).where(and(eq(schema.members.email, key), eq(schema.members.status, 'active')));
    const ok = !!m?.passwordHash && (await bcrypt.compare(password, m.passwordHash));
    if (!ok) {
      const cur = a && a.until > Date.now() ? a : { n: 0, until: Date.now() + 15 * 60e3 };
      this.attempts.set(key, { n: cur.n + 1, until: cur.until });
      throw fail(401, 'That email and password do not match');
    }
    this.attempts.delete(key);
    return m;
  }

  async startSession(res: Response, memberId: string) {
    const token = newToken();
    await this.db.insert(schema.sessions).values({ tokenHash: hash(token), memberId, expiresAt: new Date(Date.now() + 30 * DAY).toISOString() });
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: config().secureCookies, maxAge: 30 * DAY, path: '/' });
  }

  async endSession(req: Request, res: Response) {
    const t = req.cookies?.[COOKIE];
    if (t) await this.db.delete(schema.sessions).where(eq(schema.sessions.tokenHash, hash(t)));
    res.clearCookie(COOKIE, { path: '/' });
  }

  async memberFromToken(token: string | undefined): Promise<MemberRow | null> {
    if (!token) return null;
    const rows = await this.db
      .select({ m: schema.members })
      .from(schema.sessions)
      .innerJoin(schema.members, eq(schema.members.id, schema.sessions.memberId))
      .where(and(eq(schema.sessions.tokenHash, hash(token)), gt(schema.sessions.expiresAt, new Date().toISOString()), eq(schema.members.status, 'active')));
    return rows[0]?.m ?? null;
  }

  /** Remember when someone last used K-OS (at most one write every five minutes). */
  touch(m: MemberRow) {
    if (m.lastActiveAt && Date.now() - Date.parse(m.lastActiveAt) < 5 * 60e3) return;
    void this.db.update(schema.members).set({ lastActiveAt: new Date().toISOString() }).where(eq(schema.members.id, m.id)).catch(() => undefined);
  }

  async findInvite(token: string) {
    const rows = await this.db
      .select({ inv: schema.invitations, m: schema.members, ws: schema.workspaces })
      .from(schema.invitations)
      .innerJoin(schema.members, eq(schema.members.id, schema.invitations.memberId))
      .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.invitations.workspaceId))
      .where(and(eq(schema.invitations.tokenHash, hash(token)), isNull(schema.invitations.acceptedAt), gt(schema.invitations.expiresAt, new Date().toISOString())));
    return rows[0] ?? null;
  }
}

/** Global guard: every route needs a signed-in member unless marked @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private auth: AuthService,
    private keys: ApiKeysService,
  ) {}

  async canActivate(ctx: ExecutionContext) {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<Request & { member?: MemberRow; apiKey?: KeyAuth }>();
    // API keys open the public API (/api/v1) only, never the app's own routes.
    const header = req.headers?.authorization;
    if (typeof header === 'string' && /^Bearer\s+kos_/i.test(header)) {
      if (!String(req.path ?? req.url).startsWith('/api/v1/')) throw fail(403, 'API keys work on /api/v1 only');
      const k = (await this.keys.authenticate(header))!;
      if (k.scope === 'read' && !['GET', 'HEAD'].includes(req.method)) throw fail(403, 'This API key can only read. Make a key with write access to change things.');
      req.member = k.member;
      req.apiKey = k;
      return true;
    }
    const m = await this.auth.memberFromToken(req.cookies?.[COOKIE]);
    if (!m) throw fail(401, 'Sign in to continue');
    req.member = m;
    this.auth.touch(m);
    return true;
  }
}
