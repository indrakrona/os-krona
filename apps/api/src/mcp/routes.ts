import type { INestApplication } from '@nestjs/common';
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { OAuthService } from './oauth';
import { buildServer } from './tools';
import { DataService } from '../core/data.service';
import { TasksService } from '../core/tasks.service';
import { TimeService } from '../core/time.service';
import { DashboardService } from '../core/dashboard.service';

/** Mount the OAuth endpoints and the MCP endpoint. Must run before the static files and SPA fallback. */
export function mountMcp(app: INestApplication, ex: express.Express) {
  const oauth = app.get(OAuthService);
  const services = { data: app.get(DataService), tasks: app.get(TasksService), time: app.get(TimeService), dash: app.get(DashboardService) };
  const json = express.json({ limit: '2mb' });
  const form = express.urlencoded({ extended: false, limit: '64kb' });
  const cors: express.RequestHandler = (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id');
    res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') return void res.status(204).end();
    next();
  };
  const wrap = (fn: (req: express.Request, res: express.Response) => Promise<unknown>): express.RequestHandler => (req, res) => {
    fn(req, res).catch((e) => {
      console.error('[mcp]', e);
      if (!res.headersSent) res.status(500).json({ error: 'server_error' });
    });
  };

  // Discovery (RFC 9728 and RFC 8414), including the path-suffixed forms some clients ask for.
  ex.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], cors, (_req, res) => void res.json(oauth.protectedResource()));
  ex.get(['/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/mcp', '/.well-known/openid-configuration'], cors, (_req, res) => void res.json(oauth.authServer()));

  ex.options(['/oauth/register', '/oauth/token', '/oauth/revoke', '/mcp'], cors);
  ex.post('/oauth/register', cors, json, wrap(async (req, res) => {
    const r = await oauth.register(req.body ?? {});
    res.status(r.status).json(r.body);
  }));
  ex.get('/oauth/authorize', wrap((req, res) => oauth.authorizePage(req, res)));
  ex.post('/oauth/authorize', form, wrap((req, res) => oauth.authorizePost(req, res)));
  ex.post('/oauth/token', cors, form, json, wrap(async (req, res) => {
    const r = await oauth.tokenEndpoint(req.body ?? {});
    res.setHeader('Cache-Control', 'no-store');
    res.status(r.status).json(r.body);
  }));
  ex.post('/oauth/revoke', cors, form, json, wrap(async (req, res) => {
    await oauth.revoke(req.body ?? {});
    res.status(200).end();
  }));

  const challenge = (res: express.Response) =>
    res
      .status(401)
      .setHeader('WWW-Authenticate', `Bearer resource_metadata="${oauth.base}/.well-known/oauth-protected-resource"`)
      .json({ error: 'invalid_token', error_description: 'Sign in to K-OS to use this connector.' });

  ex.post('/mcp', cors, json, wrap(async (req, res) => {
    const me = await oauth.memberForAccess(req.headers.authorization);
    if (!me) return challenge(res);
    const server = buildServer(me, services);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }));
  ex.all('/mcp', cors, async (req, res) => {
    if (!(await oauth.memberForAccess(req.headers.authorization))) return void challenge(res);
    res.status(405).setHeader('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
  });
}
