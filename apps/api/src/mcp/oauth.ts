import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { and, eq, gt, lt } from 'drizzle-orm';
import type express from 'express';
import { schema, type DB } from '../db';
import { DB_TOKEN, config, type MemberRow } from '../core/base';
import { AuthService, COOKIE } from '../core/auth.service';
import { uid } from '../domain/logic';

const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const ACCESS_MS = 60 * 60_000; // 1 hour
const REFRESH_MS = 90 * 24 * 3600_000; // 90 days
const CODE_MS = 5 * 60_000;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** A redirect address an app may use: https anywhere, or http on this computer (Claude Code). */
function okRedirect(u: string) {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' || (x.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(x.hostname));
  } catch {
    return false;
  }
}

/**
 * OAuth 2.1 for apps like Claude: they register themselves (RFC 7591), send the person to K-OS to sign in
 * and approve (with PKCE), then get a short-lived access token and a refresh token. Every token acts as
 * exactly one person, with that person's access.
 */
@Injectable()
export class OAuthService {
  constructor(
    @Inject(DB_TOKEN) private db: DB,
    private auth: AuthService,
  ) {}

  get base() {
    return config().appUrl;
  }

  protectedResource() {
    return { resource: `${this.base}/mcp`, authorization_servers: [this.base], bearer_methods_supported: ['header'], resource_name: 'K-OS by Krona' };
  }

  authServer() {
    return {
      issuer: this.base,
      authorization_endpoint: `${this.base}/oauth/authorize`,
      token_endpoint: `${this.base}/oauth/token`,
      registration_endpoint: `${this.base}/oauth/register`,
      revocation_endpoint: `${this.base}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['kos'],
    };
  }

  async register(body: Record<string, unknown>) {
    const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String).slice(0, 10) : [];
    if (!uris.length || !uris.every(okRedirect)) return { status: 400, body: { error: 'invalid_redirect_uri', error_description: 'Give https redirect addresses (or http on localhost).' } };
    const clientId = `kos-${token().slice(0, 24)}`;
    const name = String(body.client_name ?? 'App').slice(0, 100);
    await this.db.insert(schema.oauthClients).values({ clientId, name, redirectUris: uris });
    return {
      status: 201,
      body: { client_id: clientId, client_name: name, redirect_uris: uris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', client_id_issued_at: Math.floor(Date.now() / 1000) },
    };
  }

  private async client(id: string) {
    const [c] = await this.db.select().from(schema.oauthClients).where(eq(schema.oauthClients.clientId, id));
    return c ?? null;
  }

  /** Check an authorize request; returns the problem in plain words, or the client. */
  private async checkRequest(q: Record<string, string>) {
    const c = await this.client(q.client_id ?? '');
    if (!c) return { error: 'This app is not registered with K-OS. Remove the connector and add it again.' };
    if (!q.redirect_uri || !c.redirectUris.includes(q.redirect_uri)) return { error: 'The app sent an unexpected return address.' };
    if (q.response_type !== 'code') return { error: 'Unsupported request.', back: true, c };
    if (!q.code_challenge || (q.code_challenge_method ?? 'S256') !== 'S256') return { error: 'The app must use PKCE (S256).', back: true, c };
    return { c };
  }

  /** GET /oauth/authorize: the approval page (with a sign-in form when not signed in). */
  async authorizePage(req: express.Request, res: express.Response) {
    const q = req.query as Record<string, string>;
    const chk = await this.checkRequest(q);
    if (chk.error || !chk.c) return this.page(res, 400, 'Cannot connect', `<p>${esc(chk.error ?? 'Unknown app.')}</p>`);
    const me = await this.auth.memberFromToken(req.cookies?.[COOKIE]);
    return this.consent(res, chk.c.name, q, me, '');
  }

  /** POST /oauth/authorize: approve (signing in first if needed), or cancel. */
  async authorizePost(req: express.Request, res: express.Response) {
    const b = req.body as Record<string, string>;
    const q = { client_id: b.client_id, redirect_uri: b.redirect_uri, response_type: b.response_type, state: b.state, code_challenge: b.code_challenge, code_challenge_method: b.code_challenge_method, scope: b.scope, resource: b.resource };
    const chk = await this.checkRequest(q);
    if (chk.error || !chk.c) return this.page(res, 400, 'Cannot connect', `<p>${esc(chk.error ?? 'Unknown app.')}</p>`);
    const back = new URL(q.redirect_uri);
    if (q.state) back.searchParams.set('state', q.state);
    if (b.decision !== 'allow') {
      back.searchParams.set('error', 'access_denied');
      return res.redirect(302, back.toString());
    }
    let me: MemberRow | null = await this.auth.memberFromToken(req.cookies?.[COOKIE]);
    if (!me) {
      try {
        me = await this.auth.login(String(b.email ?? ''), String(b.password ?? ''));
      } catch (e) {
        return this.consent(res, chk.c.name, q, null, (e as Error).message || 'That email and password do not match');
      }
    }
    const code = token();
    await this.db.insert(schema.oauthCodes).values({ codeHash: sha(code), clientId: chk.c.clientId, memberId: me.id, redirectUri: q.redirect_uri, codeChallenge: q.code_challenge, expiresAt: new Date(Date.now() + CODE_MS).toISOString() });
    back.searchParams.set('code', code);
    back.searchParams.set('iss', this.base);
    return res.redirect(302, back.toString());
  }

  /** POST /oauth/token */
  async tokenEndpoint(body: Record<string, string>) {
    const bad = (error: string, error_description: string) => ({ status: 400, body: { error, error_description } });
    await this.db.delete(schema.oauthCodes).where(lt(schema.oauthCodes.expiresAt, new Date().toISOString())).catch(() => undefined);
    if (body.grant_type === 'authorization_code') {
      const [c] = await this.db.select().from(schema.oauthCodes).where(eq(schema.oauthCodes.codeHash, sha(String(body.code ?? ''))));
      if (!c) return bad('invalid_grant', 'The code is unknown or used.');
      await this.db.delete(schema.oauthCodes).where(eq(schema.oauthCodes.codeHash, c.codeHash));
      if (Date.parse(c.expiresAt) < Date.now()) return bad('invalid_grant', 'The code has expired.');
      if (body.client_id && body.client_id !== c.clientId) return bad('invalid_grant', 'The code belongs to another app.');
      if (body.redirect_uri && body.redirect_uri !== c.redirectUri) return bad('invalid_grant', 'The return address does not match.');
      const verifier = String(body.code_verifier ?? '');
      if (createHash('sha256').update(verifier).digest('base64url') !== c.codeChallenge) return bad('invalid_grant', 'PKCE check failed.');
      const [m] = await this.db.select().from(schema.members).where(eq(schema.members.id, c.memberId));
      if (!m || m.status !== 'active') return bad('invalid_grant', 'This K-OS account is not active.');
      return { status: 200, body: await this.issue(c.clientId, m) };
    }
    if (body.grant_type === 'refresh_token') {
      const [t] = await this.db.select().from(schema.oauthTokens).where(eq(schema.oauthTokens.refreshHash, sha(String(body.refresh_token ?? ''))));
      if (!t || Date.parse(t.refreshExpiresAt) < Date.now()) return bad('invalid_grant', 'Sign in to K-OS again.');
      const [m] = await this.db.select().from(schema.members).where(eq(schema.members.id, t.memberId));
      await this.db.delete(schema.oauthTokens).where(eq(schema.oauthTokens.id, t.id));
      if (!m || m.status !== 'active') return bad('invalid_grant', 'This K-OS account is not active.');
      return { status: 200, body: await this.issue(t.clientId, m) };
    }
    return bad('unsupported_grant_type', 'Use authorization_code or refresh_token.');
  }

  private async issue(clientId: string, m: MemberRow) {
    const access = `kos_at_${token()}`;
    const refresh = `kos_rt_${token()}`;
    const now = Date.now();
    await this.db.insert(schema.oauthTokens).values({
      id: uid('ot-'),
      clientId,
      memberId: m.id,
      workspaceId: m.workspaceId,
      accessHash: sha(access),
      refreshHash: sha(refresh),
      accessExpiresAt: new Date(now + ACCESS_MS).toISOString(),
      refreshExpiresAt: new Date(now + REFRESH_MS).toISOString(),
    });
    return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_MS / 1000, refresh_token: refresh, scope: 'kos' };
  }

  async revoke(body: Record<string, string>) {
    const h = sha(String(body.token ?? ''));
    await this.db.delete(schema.oauthTokens).where(eq(schema.oauthTokens.accessHash, h));
    await this.db.delete(schema.oauthTokens).where(eq(schema.oauthTokens.refreshHash, h));
  }

  /** The person behind a Bearer token, or null. */
  async memberForAccess(header: string | undefined): Promise<MemberRow | null> {
    const t = header?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!t) return null;
    const [row] = await this.db
      .select({ m: schema.members, id: schema.oauthTokens.id, last: schema.oauthTokens.lastUsedAt })
      .from(schema.oauthTokens)
      .innerJoin(schema.members, eq(schema.members.id, schema.oauthTokens.memberId))
      .where(and(eq(schema.oauthTokens.accessHash, sha(t)), gt(schema.oauthTokens.accessExpiresAt, new Date().toISOString()), eq(schema.members.status, 'active')));
    if (!row) return null;
    if (!row.last || Date.now() - Date.parse(row.last) > 5 * 60_000) void this.db.update(schema.oauthTokens).set({ lastUsedAt: new Date().toISOString() }).where(eq(schema.oauthTokens.id, row.id)).catch(() => undefined);
    return row.m;
  }

  /** Connected apps for the profile page. */
  async listFor(me: MemberRow) {
    const rows = await this.db
      .select({ clientId: schema.oauthTokens.clientId, name: schema.oauthClients.name, createdAt: schema.oauthTokens.createdAt, lastUsedAt: schema.oauthTokens.lastUsedAt })
      .from(schema.oauthTokens)
      .leftJoin(schema.oauthClients, eq(schema.oauthClients.clientId, schema.oauthTokens.clientId))
      .where(eq(schema.oauthTokens.memberId, me.id));
    const by = new Map<string, { clientId: string; name: string; since: string; lastUsedAt: string | null }>();
    for (const r of rows) {
      const cur = by.get(r.clientId);
      const last = [cur?.lastUsedAt, r.lastUsedAt].filter(Boolean).sort().pop() ?? null;
      by.set(r.clientId, { clientId: r.clientId, name: r.name ?? 'App', since: cur && cur.since < r.createdAt ? cur.since : r.createdAt, lastUsedAt: last });
    }
    return [...by.values()];
  }

  async disconnect(me: MemberRow, clientId: string) {
    await this.db.delete(schema.oauthTokens).where(and(eq(schema.oauthTokens.memberId, me.id), eq(schema.oauthTokens.clientId, clientId)));
    return { ok: true };
  }

  // ---------------------------------------------------------------- pages

  private consent(res: express.Response, appName: string, q: Record<string, string | undefined>, me: MemberRow | null, error: string) {
    const hidden = Object.entries(q)
      .filter(([, v]) => v)
      .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(String(v))}">`)
      .join('');
    const who = me
      ? `<p class="who">Signed in as <b>${esc(me.name)}</b> · ${esc(me.email)}</p>`
      : `<label>Email<input name="email" type="email" autocomplete="username" required autofocus></label>
         <label>Password<input name="password" type="password" autocomplete="current-password" required></label>`;
    const body = `
      <p class="lead"><b>${esc(appName)}</b> wants to use K-OS as you.</p>
      <ul>
        <li>See the spaces, lists and tasks you can open</li>
        <li>Create and update tasks, add comments and log time, as you</li>
        <li>Nothing more than your own K-OS access allows</li>
      </ul>
      <form method="post" action="/oauth/authorize">
        ${hidden}
        ${who}
        ${error ? `<p class="err">${esc(error)}</p>` : ''}
        <div class="act">
          <button name="decision" value="allow" class="primary">Allow</button>
          <button name="decision" value="deny" formnovalidate>Cancel</button>
        </div>
      </form>
      <p class="fine">You can disconnect at any time from your profile in K-OS.</p>`;
    return this.page(res, 200, `Connect ${appName} to K-OS`, body);
  }

  private page(res: express.Response, status: number, title: string, inner: string) {
    res.status(status).setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · K-OS</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@600;700&family=Open+Sans:wght@400;600&display=swap" rel="stylesheet">
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#16171D;color:#F6F6F5;font:15px/1.55 'Open Sans',system-ui,sans-serif;padding:24px}
.card{width:100%;max-width:420px}.logo{font:700 34px 'Montserrat',sans-serif;letter-spacing:-.03em;margin:0 0 28px}
h1{font:700 22px 'Montserrat',sans-serif;letter-spacing:-.02em;margin:0 0 10px}.lead{margin:0 0 12px;color:#d8d8dc}
ul{margin:0 0 20px;padding-left:18px;color:#b9babd;font-size:14px}li{margin:3px 0}
label{display:block;font:600 13px 'Montserrat',sans-serif;margin:0 0 12px}input{display:block;width:100%;margin-top:6px;height:42px;padding:0 12px;border:1px solid #3a3c45;background:#22242c;color:#fff;font:15px 'Open Sans',sans-serif;outline:0}input:focus{border-color:#F6F6F5}
.who{margin:0 0 16px;font-size:14px;color:#d8d8dc}.err{color:#ff8a8b;font-size:13.5px;margin:0 0 12px}
.act{display:flex;gap:10px;margin-top:6px}button{height:42px;padding:0 20px;border:1px solid #3a3c45;background:transparent;color:#F6F6F5;font:600 14px 'Montserrat',sans-serif;cursor:pointer}button.primary{background:#EC5051;border-color:#EC5051;color:#fff;flex:1}button:focus-visible{outline:2px solid #fff;outline-offset:2px}
.fine{margin-top:22px;font-size:12.5px;color:#8d8f93}
</style></head><body><main class="card"><p class="logo">Krona.</p><h1>${esc(title)}</h1>${inner}</main></body></html>`);
  }
}
