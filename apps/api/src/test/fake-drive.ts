/** An in-memory Google OAuth + Drive good enough to test the sync. */
export interface FakeItem {
  id: string;
  name: string;
  parents: string[];
  folder: boolean;
  content?: string;
}

export function fakeDrive(email = 'indra@krona.co.id') {
  const items = new Map<string, FakeItem>();
  const sessions = new Map<string, { name: string; parents: string[] }>();
  let n = 0;
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const idToken = ['x', Buffer.from(JSON.stringify({ email })).toString('base64url'), 'y'].join('.');

  const fetchImpl = async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    if (u.hostname === 'oauth2.googleapis.com') {
      const p = new URLSearchParams(String(init.body));
      if (p.get('grant_type') === 'authorization_code') return p.get('code') === 'good' ? json({ refresh_token: 'rt-1', access_token: 'at-1', id_token: idToken, expires_in: 3600 }) : json({ error: 'invalid_grant', error_description: 'Bad code' }, 400);
      return p.get('refresh_token') === 'rt-1' ? json({ access_token: 'at-1', expires_in: 3600 }) : json({ error: 'invalid_grant' }, 400);
    }
    if (!String((init.headers as Record<string, string>)?.authorization ?? '').startsWith('Bearer ') && u.hostname !== 'upload.fake') return json({ error: { message: 'no auth' } }, 401);
    if (u.hostname === 'upload.fake') {
      const s = sessions.get(u.pathname)!;
      const id = `file${++n}`;
      items.set(id, { id, name: s.name, parents: s.parents, folder: false, content: await new Response(init.body as never).text() });
      return json({ id });
    }
    // Google Docs written from HTML (multipart: metadata, then the HTML).
    const doc = u.pathname.match(/^\/upload\/drive\/v3\/files(?:\/([^/]+))?$/);
    if (doc && u.searchParams.get('uploadType') === 'multipart') {
      const parts = String(init.body).split(/--kos[a-z0-9]+/);
      const meta = JSON.parse(parts[1].split('\r\n\r\n')[1]);
      const html = parts[2].split('\r\n\r\n').slice(1).join('\r\n\r\n');
      if (doc[1]) {
        const it = items.get(decodeURIComponent(doc[1]));
        if (!it) return json({ error: { message: 'File not found' } }, 404);
        it.name = meta.name ?? it.name;
        it.content = html;
        return json({ id: it.id });
      }
      const id = `doc${++n}`;
      items.set(id, { id, name: meta.name, parents: meta.parents ?? ['root'], folder: false, content: html });
      return json({ id });
    }
    if (u.pathname === '/upload/drive/v3/files' && method === 'POST') {
      const meta = JSON.parse(String(init.body));
      const path = `/session/${++n}`;
      sessions.set(path, meta);
      return new Response(null, { status: 200, headers: { location: `https://upload.fake${path}` } });
    }
    if (u.pathname === '/drive/v3/files' && method === 'POST') {
      const meta = JSON.parse(String(init.body));
      const id = `fold${++n}`;
      items.set(id, { id, name: meta.name, parents: meta.parents ?? ['root'], folder: true });
      return json({ id });
    }
    const m = u.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/);
    if (m) {
      const it = items.get(decodeURIComponent(m[1]));
      if (!it) return json({ error: { message: 'File not found' } }, 404);
      if (method === 'PATCH') {
        const body = JSON.parse(String(init.body || '{}'));
        if (body.name) it.name = body.name;
        const add = u.searchParams.get('addParents');
        const rem = u.searchParams.get('removeParents');
        if (add) it.parents = [...it.parents.filter((p) => p !== rem), add];
        return json({ id: it.id });
      }
      if (u.searchParams.get('alt') === 'media') return new Response(it.content ?? '');
    }
    return json({ error: { message: `unhandled ${method} ${url}` } }, 500);
  };

  const byName = (name: string) => [...items.values()].find((i) => i.name === name);
  const childrenOf = (id: string) => [...items.values()].filter((i) => i.parents.includes(id));
  return { fetchImpl, items, byName, childrenOf };
}
