import { EVENTS } from './webhooks.service';

/** The API reference page (/api/docs): a guide for people wiring K-OS to other platforms, then every endpoint. */
type Spec = ReturnType<typeof import('./openapi').openapi>;

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function docsPage(spec: Spec) {
  const base = spec.servers[0].url;
  const groups = new Map<string, string[]>();
  for (const [path, ops] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(ops as Record<string, { summary: string; description?: string; tags: string[]; parameters?: { name: string; in: string; description?: string; required?: boolean }[]; requestBody?: { content: { 'application/json': { schema: { properties?: Record<string, { description?: string; type?: unknown; enum?: unknown[] }>; required?: string[] } } } } }>)) {
      const params = (op.parameters ?? []).filter((p) => p.in === 'query');
      const props = op.requestBody?.content['application/json'].schema.properties ?? {};
      const req = op.requestBody?.content['application/json'].schema.required ?? [];
      const rows = [
        ...params.map((p) => `<tr><td><code>${esc(p.name)}</code></td><td>query</td><td>${esc(p.description ?? '')}</td></tr>`),
        ...Object.entries(props).map(([k, v]) => `<tr><td><code>${esc(k)}</code>${req.includes(k) ? ' <b class="req">required</b>' : ''}</td><td>body</td><td>${esc(v.description ?? (v.enum ? v.enum.filter(Boolean).join(', ') : ''))}</td></tr>`),
      ];
      const html = `<article class="op" id="${esc(method + path)}">
        <h3><span class="m m-${method}">${method.toUpperCase()}</span> <code>${esc(path)}</code></h3>
        <p>${esc(op.summary)}</p>${op.description ? `<p class="soft">${esc(op.description)}</p>` : ''}
        ${rows.length ? `<table><thead><tr><th>Name</th><th>In</th><th>About</th></tr></thead><tbody>${rows.join('')}</tbody></table>` : ''}
      </article>`;
      const tag = op.tags[0];
      groups.set(tag, [...(groups.get(tag) ?? []), html]);
    }
  }
  const nav = [...groups.keys()].map((g) => `<a href="#${esc(g)}">${esc(g)}</a>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>K-OS API</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@600;700;800&family=Open+Sans:wght@400;600&display=swap" rel="stylesheet">
<style>
:root{--ink:#16171D;--coral:#EC5051;--paper:#F6F6F5;--line:#E3E3E0;--soft:#6B6F72}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.6 "Open Sans",system-ui,sans-serif}
header{background:var(--ink);color:#fff;padding:28px 32px}header .logo{font:800 22px Montserrat,sans-serif}header .logo b{color:var(--coral)}
header p{margin:6px 0 0;color:#C9CACC;max-width:62ch}
.wrap{display:grid;grid-template-columns:200px minmax(0,1fr);gap:40px;max-width:1080px;margin:0 auto;padding:32px}
nav{position:sticky;top:24px;align-self:start;display:flex;flex-direction:column;gap:6px}nav a{color:var(--ink);text-decoration:none;font:600 14px Montserrat,sans-serif}nav a:hover{color:var(--coral)}
nav .sep{height:1px;background:var(--line);margin:8px 0}
h2{font:700 22px Montserrat,sans-serif;margin:40px 0 12px}h2:first-child{margin-top:0}h3{font:600 16px Montserrat,sans-serif;margin:0 0 4px;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
main>section>p,main li{max-width:70ch}
code{font:13px ui-monospace,SFMono-Regular,Menlo,monospace;background:#fff;border:1px solid var(--line);border-radius:4px;padding:1px 5px}
pre{background:var(--ink);color:#F0F0EE;border-radius:8px;padding:14px 16px;overflow:auto;font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}pre code{background:none;border:0;padding:0;color:inherit}
.op{background:#fff;border:1px solid var(--line);border-radius:8px;padding:16px 18px;margin:0 0 12px}.op p{margin:4px 0}.soft{color:var(--soft)}
.m{font:700 11px Montserrat,sans-serif;letter-spacing:.04em;border-radius:4px;padding:3px 7px;color:#fff;background:var(--ink)}.m-post{background:#2F8F5B}.m-patch{background:#B7791F}.m-delete{background:var(--coral)}
table{border-collapse:collapse;width:100%;margin-top:10px;font-size:14px}th,td{text-align:left;padding:6px 8px;border-top:1px solid var(--line);vertical-align:top}th{font:600 12px Montserrat,sans-serif;color:var(--soft)}
.req{font:600 11px Montserrat,sans-serif;color:var(--coral)}
.note{border-left:3px solid var(--coral);background:#fff;padding:10px 14px;border-radius:0 6px 6px 0}
@media (max-width:760px){.wrap{grid-template-columns:1fr;padding:20px}nav{position:static;flex-direction:row;flex-wrap:wrap;gap:14px}}
</style></head><body>
<header><div class="logo">Krona<b>.</b> K-OS API</div><p>${esc(spec.info.description)}</p></header>
<div class="wrap"><nav><a href="#start">Getting started</a><a href="#sync">Keeping in step</a><a href="#webhooks">Webhooks</a><div class="sep"></div>${nav}<div class="sep"></div><a href="${esc(base)}/openapi.json">OpenAPI file</a></nav>
<main>
<section id="start"><h2>Getting started</h2>
<p>Make a key in K-OS: open your profile (bottom left), then <b>API keys</b>. A <b>read</b> key can only look; a <b>write</b> key can also create and change tasks, comment and log time. The key is shown once; keep it in the other platform's secret settings, never in code or a shared document.</p>
<p>Send it with every request:</p>
<pre><code>curl ${esc(base)}/tasks?assignee=me&amp;status=open \\
  -H "Authorization: Bearer kos_your_key"</code></pre>
<p>Create a task:</p>
<pre><code>curl -X POST ${esc(base)}/tasks \\
  -H "Authorization: Bearer kos_your_key" -H "content-type: application/json" \\
  -d '{"list":"l-abc123","name":"Brief from website form","assignees":["dimas@krona.co.id"],"dueDate":"2026-12-20"}'</code></pre>
<p class="note">The key acts as you: it sees only what you can open, and what it does appears in task history under your name. For a platform the whole team relies on, consider a dedicated K-OS account (for example "Zapier bot") with access to just the lists it needs.</p>
<p>Tasks are named by number (<code>KR-123</code>) or id. Find list ids with <code>GET /spaces</code>. Up to 120 requests a minute per key. Errors come back with a <code>message</code> saying what to fix.</p>
</section>
<section id="sync"><h2>Keeping another system in step</h2>
<p>Call <code>GET /tasks?updatedSince=…</code> with the time of your last call. You get every task that changed since, oldest change first, including ones finished or reopened. Follow <code>nextCursor</code> until it is empty. Deleted tasks do not appear: use the <code>task.deleted</code> webhook for those.</p>
</section>
<section id="webhooks"><h2>Webhooks</h2>
<p>Owners and admins add webhooks in K-OS under <b>Settings → API &amp; webhooks</b> (or with <code>POST /webhooks</code>). When something happens, K-OS posts JSON to the address within seconds:</p>
<pre><code>{ "id": "whd-…", "event": "task.completed", "createdAt": "2026-12-13T07:00:00Z",
  "workspaceId": "…", "data": { "task": { "ref": "KR-123", "name": "…", "status": {…}, … } } }</code></pre>
<p>Events: ${EVENTS.map((e) => `<code>${esc(e)}</code>`).join(', ')} (<code>*</code> for all). A webhook sends only tasks its maker can open, and can be limited to one space, folder or list. Changes brought in from ClickUp by the sync are not sent.</p>
<p>Each delivery carries <code>X-KOS-Event</code>, <code>X-KOS-Delivery</code>, <code>X-KOS-Timestamp</code> and <code>X-KOS-Signature</code>. Check the signature with the webhook's secret before trusting a delivery:</p>
<pre><code>// Node.js
const crypto = require('crypto');
const expected = 'sha256=' + crypto.createHmac('sha256', SECRET)
  .update(req.headers['x-kos-timestamp'] + '.' + rawBody).digest('hex');
const ok = crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(req.headers['x-kos-signature']));</code></pre>
<pre><code># Python
import hmac, hashlib
expected = 'sha256=' + hmac.new(SECRET.encode(), f"{ts}.{raw_body}".encode(), hashlib.sha256).hexdigest()
ok = hmac.compare_digest(expected, request.headers['X-KOS-Signature'])</code></pre>
<p>Answer with any 2xx within 10 seconds. Otherwise K-OS tries again after 1, 5, 30, 120 and 360 minutes. After 50 failures in a row the webhook is switched off; switch it back on in K-OS once the receiving end is fixed. Use the delivery <code>id</code> to ignore repeats.</p>
</section>
${[...groups.entries()].map(([g, ops]) => `<section id="${esc(g)}"><h2>${esc(g)}</h2>${ops.join('')}</section>`).join('')}
</main></div></body></html>`;
}
