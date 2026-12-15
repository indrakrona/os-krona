import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'net';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createApp } from '../app';

process.env.DISABLE_DIGEST = '1';
process.env.DISABLE_DRIVE_TIMER = '1';
process.env.UPLOAD_DIR = mkdtempSync(join(tmpdir(), 'kos-pj-'));
let base = '';
let app: Awaited<ReturnType<typeof createApp>>['app'];
let close: () => Promise<void>;

class Client {
  cookie = '';
  async req(method: string, path: string, body?: unknown) {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(this.cookie ? { cookie: this.cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }
  get = (p: string) => this.req('GET', p);
  post = (p: string, b?: unknown) => this.req('POST', p, b ?? {});
  patch = (p: string, b: unknown) => this.req('PATCH', p, b);
  put = (p: string, b: unknown) => this.req('PUT', p, b);
  del = (p: string) => this.req('DELETE', p);
}

const PW = 'correct horse battery';
const owner = new Client(); // management
const bd = new Client(); // BD, on the money list
const exec = new Client(); // executing lead
const lead = new Client(); // KOL team lead
const outsider = new Client(); // a member with nothing to do with the project
const guest = new Client();
const ids: Record<string, string> = {};

async function join_(c: Client, email: string, name: string, role: 'member' | 'guest') {
  const inv = await owner.post('/api/members/invite', { email, name, role });
  assert.equal(inv.status, 201);
  assert.equal((await c.post(`/api/invites/${inv.body.link.split('/invite/')[1]}/accept`, { name, password: PW })).status, 201);
  return inv.body.memberId as string;
}

before(async () => {
  const made = await createApp({ databaseUrl: process.env.TEST_DATABASE_URL ?? 'pglite:memory', logger: false });
  app = made.app;
  close = made.close;
  await app.listen(0);
  base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  assert.equal((await owner.post('/api/setup', { workspaceName: 'Krona', name: 'Owner', email: 'owner@example.com', password: PW })).status, 201);
  ids.bd = await join_(bd, 'bd@example.com', 'Bea', 'member');
  ids.exec = await join_(exec, 'lead@example.com', 'Lia', 'member');
  ids.lead = await join_(lead, 'kol@example.com', 'Kay', 'member');
  ids.outsider = await join_(outsider, 'other@example.com', 'Other', 'member');
  ids.guest = await join_(guest, 'client@example.com', 'Client', 'guest');
});

after(async () => {
  await app.close();
  await close();
});

test('only owners and admins choose who sees money; members on the list can start projects', async () => {
  assert.equal((await bd.post('/api/projects', { client: 'X', name: 'Y' })).status, 403, 'not on the money list yet');
  assert.equal((await bd.put('/api/projects/settings', { moneyViewers: [ids.bd] })).status, 403);
  assert.equal((await owner.put('/api/projects/settings', { moneyViewers: [ids.guest] })).status, 400, 'guests never see money');
  const r = await owner.put('/api/projects/settings', { moneyViewers: [ids.bd] });
  assert.deepEqual(r.body.moneyViewers, [ids.bd]);
  assert.equal((await bd.get('/api/projects')).body.canCreate, true);
  assert.equal((await exec.get('/api/projects')).body.canCreate, false);
});

test('BD starts a project with the signed quotation', async () => {
  const r = await bd.post('/api/projects', {
    client: 'Client Group A',
    name: 'Brand One',
    kind: 'retainer',
    startMonth: '2026-12',
    months: 6,
    kickoffDate: '2026-12-18',
    execLeadId: ids.exec,
    quote: { number: 'Q-TEST-001', version: 'EG', date: '2026-12-02', amount: 100000000, vatRate: 11 },
  });
  assert.equal(r.status, 201);
  ids.p = r.body.id;
  const p = (await bd.get(`/api/projects/${ids.p}`)).body;
  assert.equal(p.quote.amount, 100000000);
  assert.equal(p.bdLeadId, ids.bd, 'whoever starts it is the BD lead by default');
  assert.equal(p.stage, 'brief');
  assert.equal(p.can.seeMoney, true);
  // The same quotation number and version cannot be used twice; another version can.
  assert.equal((await bd.post('/api/projects', { client: 'C', name: 'Dup', quote: { number: 'Q-TEST-001', version: 'EG' } })).status, 409);
  const et = await bd.post('/api/projects', { client: 'Client Group A', name: 'Brand Two', quote: { number: 'Q-TEST-001', version: 'ET', amount: 50000000 } });
  assert.equal(et.status, 201);
  ids.et = et.body.id;
});

test('the executing lead sees the project but never the quotation price', async () => {
  const p = (await exec.get(`/api/projects/${ids.p}`)).body;
  assert.equal(p.name, 'Brand One');
  assert.equal(p.quote, undefined);
  assert.equal(p.can.seeMoney, false);
  assert.equal(JSON.stringify(p).includes('100000000'), false);
  assert.equal((await exec.patch(`/api/projects/${ids.p}`, { quote: { amount: 1 } })).status, 403);
  assert.equal((await exec.patch(`/api/projects/${ids.p}`, { brief: { scope: 'x' } })).status, 403, 'scope belongs to BD');
  assert.equal((await exec.get('/api/projects')).body.projects.length, 1, 'only the project they lead');
});

test('people with nothing to do with a project cannot find it; guests cannot open projects at all', async () => {
  assert.equal((await outsider.get('/api/projects')).body.projects.length, 0);
  assert.equal((await outsider.get(`/api/projects/${ids.p}`)).status, 404);
  assert.equal((await guest.get('/api/projects')).status, 403);
  assert.equal((await guest.get(`/api/projects/${ids.p}`)).status, 403);
});

test('handover needs deliverables and teams; then team leads confirm, nobody rejects', async () => {
  assert.equal((await bd.post(`/api/projects/${ids.p}/ready`)).status, 400, 'no deliverables yet');
  const brief = {
    scope: 'Social media and video for 6 months.',
    deliverables: [{ item: 'Instagram feed posts', perMonth: '8', total: '48' }, { item: '', perMonth: '1' }],
    kpis: [{ metric: 'Instagram followers', now: '800', target: '5,000' }],
    roles: [{ role: 'Account manager', person: 'Lia' }],
    checklist: [{ item: 'Instagram access', done: false }],
    links: [{ label: 'Quotation', url: 'https://drive.google.com/x' }, { label: 'Bad', url: 'javascript:alert(1)' }],
  };
  assert.equal((await bd.patch(`/api/projects/${ids.p}`, { brief })).status, 200);
  const saved = (await bd.get(`/api/projects/${ids.p}`)).body.brief;
  assert.equal(saved.deliverables.length, 1, 'empty rows are dropped');
  assert.equal(saved.links.length, 1, 'only http and https links are kept');
  assert.equal((await bd.post(`/api/projects/${ids.p}/ready`)).status, 400, 'no teams yet');
  assert.equal((await bd.put(`/api/projects/${ids.p}/teams`, { teams: [{ team: 'Account Management', leadId: ids.exec }, { team: 'KOL', leadId: ids.lead }, { team: 'Ads', status: 'na' }] })).status, 200);
  // The team lead can now see the project, without money.
  const seen = (await lead.get(`/api/projects/${ids.p}`)).body;
  assert.equal(seen.quote, undefined);
  const kol = seen.kickoff.find((t: { team: string }) => t.team === 'KOL');
  const am = seen.kickoff.find((t: { team: string }) => t.team === 'Account Management');
  assert.deepEqual(seen.can.confirmFor, [kol.id]);
  assert.equal((await lead.post(`/api/projects/${ids.p}/teams/${kol.id}/confirm`)).status, 400, 'not handed over yet');
  assert.equal((await bd.post(`/api/projects/${ids.p}/ready`)).status, 200);
  assert.equal((await lead.post(`/api/projects/${ids.p}/teams/${am.id}/confirm`)).status, 403, 'not their team');
  assert.equal((await outsider.post(`/api/projects/${ids.p}/teams/${kol.id}/confirm`)).status, 404);
  assert.equal((await lead.post(`/api/projects/${ids.p}/teams/${kol.id}/confirm`)).status, 200);
  assert.equal((await lead.get(`/api/projects/${ids.p}`)).body.stage, 'kickoff');
  assert.equal((await exec.post(`/api/projects/${ids.p}/teams/${am.id}/confirm`)).status, 200);
  const done = (await bd.get(`/api/projects/${ids.p}`)).body;
  assert.equal(done.stage, 'running', 'every team confirmed or not needed');
  assert.equal((await bd.put(`/api/projects/${ids.p}/teams`, { teams: [] })).status, 400, 'teams are set after kickoff');
});

test('anyone on the project can raise a resource gap; the lead closes it', async () => {
  const g = await lead.post(`/api/projects/${ids.p}/gaps`, { role: 'Videographer and editor', plan: 'Freelance' });
  assert.equal(g.status, 201);
  assert.equal((await outsider.patch(`/api/projects/${ids.p}/gaps/${g.body.id}`, { status: 'closed' })).status, 404);
  assert.equal((await exec.patch(`/api/projects/${ids.p}/gaps/${g.body.id}`, { status: 'closed' })).status, 200);
  const p = (await exec.get(`/api/projects/${ids.p}`)).body;
  assert.equal(p.gaps[0].status, 'closed');
  assert.equal(p.openGaps, 0);
});

test('budget: draft, submit, only management approves, then it is locked', async () => {
  const lines = [
    { block: 'variable', team: 'Production', item: 'Videographer and editor', unitCost: 7500000, qty: 6, unit: 'month' },
    { block: 'variable', team: 'Production', item: 'Photographer', unitCost: '4.500.000', qty: 3, unit: 'shoot' },
    { block: 'mystery', item: 'Bad line' },
  ];
  assert.equal((await exec.put(`/api/projects/${ids.p}/lines`, { lines })).status, 400, 'unknown block');
  assert.equal((await lead.put(`/api/projects/${ids.p}/lines`, { lines: lines.slice(0, 2) })).status, 403, 'a team lead does not draft the budget');
  assert.equal((await exec.put(`/api/projects/${ids.p}/lines`, { lines: lines.slice(0, 2) })).status, 200);
  let p = (await exec.get(`/api/projects/${ids.p}`)).body;
  assert.equal(p.budgetSource, 'exec');
  assert.deepEqual(p.lines.map((l: { planned: number }) => l.planned), [45000000, 13500000]);
  assert.equal(p.lines[1].remaining, 13500000);
  assert.equal((await exec.post(`/api/projects/${ids.p}/budget/submit`, { note: 'Caps until the revised COS' })).status, 200);
  assert.equal((await exec.put(`/api/projects/${ids.p}/lines`, { lines: [] })).status, 400, 'waiting for approval');
  assert.equal((await bd.post(`/api/projects/${ids.p}/budget/approve`)).status, 403, 'the money list is not management');
  assert.equal((await owner.post(`/api/projects/${ids.p}/budget/return`, { note: 'Add talent' })).status, 200);
  p = (await exec.get(`/api/projects/${ids.p}`)).body;
  assert.equal(p.budgetStatus, 'draft');
  assert.equal(p.budgetNote, 'Add talent');
  assert.equal((await exec.post(`/api/projects/${ids.p}/budget/submit`)).status, 200);
  assert.equal((await owner.post(`/api/projects/${ids.p}/budget/approve`)).status, 200);
  p = (await bd.get(`/api/projects/${ids.p}`)).body;
  assert.equal(p.budgetStatus, 'locked');
  assert.equal(p.budgetApprovedBy, (await owner.get('/api/bootstrap')).body.me.id);
  assert.equal((await bd.put(`/api/projects/${ids.p}/lines`, { lines: [] })).status, 400, 'locked');
  assert.ok(p.events.some((e: { action: string }) => e.action === 'approved and locked the budget'));
});

test('a budget cannot be submitted before BD enters the signed quotation', async () => {
  const r = await bd.post('/api/projects', { client: 'Brand Two', name: 'Soft launch', kind: 'oneoff', execLeadId: ids.exec });
  await exec.put(`/api/projects/${r.body.id}/lines`, { lines: [{ block: 'variable', item: 'KOL', unitCost: 7000000 }] });
  const s = await exec.post(`/api/projects/${r.body.id}/budget/submit`);
  assert.equal(s.status, 400);
  assert.match(s.body.message, /signed quotation/);
  assert.equal((await bd.del(`/api/projects/${r.body.id}`)).status, 403, 'only owners and admins delete');
  assert.equal((await owner.del(`/api/projects/${r.body.id}`)).status, 200);
  assert.equal((await owner.del(`/api/projects/${ids.p}`)).status, 400, 'past kickoff');
});
