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

test('people with nothing to do with a project cannot find it, guests included', async () => {
  assert.equal((await outsider.get('/api/projects')).body.projects.length, 0);
  assert.equal((await outsider.get(`/api/projects/${ids.p}`)).status, 404);
  const g = await guest.get('/api/projects');
  assert.equal(g.status, 200);
  assert.equal(g.body.projects.length, 0);
  assert.equal(g.body.canCreate, false);
  assert.equal((await guest.get(`/api/projects/${ids.p}`)).status, 404);
  assert.equal((await guest.post('/api/projects', { client: 'X', name: 'Y' })).status, 403);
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
});

/* ---------- guests as leads, divisions, admin edits, COS import ---------- */

test('a guest who leads a kickoff team sees that project, never its price', async () => {
  const p = (await bd.get(`/api/projects/${ids.et}`)).body;
  assert.equal((await bd.put(`/api/projects/${ids.et}/teams`, { teams: [{ team: 'Creative', leadId: ids.guest }] })).status, 200);
  const seen = await guest.get(`/api/projects/${ids.et}`);
  assert.equal(seen.status, 200);
  assert.equal(seen.body.quote, undefined);
  assert.equal(seen.body.can.seeMoney, false);
  assert.equal(seen.body.can.editBrief, false);
  assert.equal((await guest.get('/api/projects')).body.projects.length, 1);
  assert.deepEqual((await guest.get('/api/projects')).body.divisions, {}, 'guests do not get the division list');
  assert.equal((await guest.patch(`/api/projects/${ids.et}`, { brief: { scope: 'x' } })).status, 403);
  assert.ok(p);
});

test('owners and admins put people in divisions; the list carries them for the pickers', async () => {
  assert.equal((await bd.put('/api/projects/settings', { divisions: { [ids.bd]: 'Business Development' } })).status, 403);
  assert.equal((await owner.put('/api/projects/settings', { divisions: { [ids.bd]: 'Sales Wizards' } })).status, 400);
  const r = await owner.put('/api/projects/settings', { divisions: { [ids.bd]: 'Business Development', [ids.exec]: 'Project Management', [ids.guest]: 'Creative', nobody: 'Creative' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.divisions, { [ids.bd]: 'Business Development', [ids.exec]: 'Project Management', [ids.guest]: 'Creative' });
  assert.deepEqual(r.body.moneyViewers, [ids.bd], 'changing divisions keeps the money list');
  assert.equal((await exec.get('/api/projects')).body.divisions[ids.bd], 'Business Development');
  const more = await owner.put('/api/projects/settings', { divisions: { ...r.body.divisions, [ids.outsider]: 'Legal', [ids.lead]: 'Strategic' } });
  assert.equal(more.status, 200);
  assert.equal(more.body.divisions[ids.outsider], 'Legal');
});

test('owners and admins can still change a running project: teams, stage, budget, delete', async () => {
  const p = (await owner.get(`/api/projects/${ids.p}`)).body;
  assert.equal(p.stage, 'running');
  assert.equal((await bd.put(`/api/projects/${ids.p}/teams`, { teams: [] })).status, 400, 'BD cannot after kickoff');
  const teams = p.kickoff.map((t: { id: string; team: string; leadId: string | null; status: string }) => ({ id: t.id, team: t.team, leadId: t.leadId, status: t.status }));
  assert.equal((await owner.put(`/api/projects/${ids.p}/teams`, { teams: [...teams, { team: 'SEO', leadId: ids.outsider }] })).status, 200);
  const after = (await owner.get(`/api/projects/${ids.p}`)).body;
  assert.equal(after.kickoff.filter((t: { status: string }) => t.status === 'confirmed').length, 2, 'confirmations kept');
  assert.equal((await outsider.get(`/api/projects/${ids.p}`)).status, 200, 'the new lead can open it');
  assert.equal((await bd.patch(`/api/projects/${ids.p}`, { stage: 'closed' })).status, 403);
  assert.equal((await owner.patch(`/api/projects/${ids.p}`, { stage: 'closed' })).status, 200);
  assert.equal((await owner.get(`/api/projects/${ids.p}`)).body.stage, 'closed');
  assert.equal((await owner.patch(`/api/projects/${ids.p}`, { stage: 'running' })).status, 200);
  assert.equal((await bd.post(`/api/projects/${ids.p}/budget/unlock`, {})).status, 403);
  assert.equal((await owner.post(`/api/projects/${ids.p}/budget/unlock`, { note: 'Revised COS arrived' })).status, 200);
  const un = (await bd.get(`/api/projects/${ids.p}`)).body;
  assert.equal(un.budgetStatus, 'draft');
  assert.equal(un.budgetApprovedBy, null);
  assert.ok(un.events.some((e: { action: string }) => e.action === 'unlocked the budget: Revised COS arrived'));
});

async function cosFile(opts: { revenue: number; oldXls?: boolean } = { revenue: 1 }) {
  if (opts.oldXls) return Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.alloc(100)]);
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('QT I').getCell('B2').value = 'Quotation';
  const ws = wb.addWorksheet('COS (QT I)');
  const put = (r: number, vals: (string | number | null)[]) => vals.forEach((v, i) => { if (v !== null) ws.getRow(r).getCell(i + 2).value = v; });
  put(9, ['Quote No.:', 'Q-TEST-001']);
  put(14, ['Man Power Deployment']);
  ws.mergeCells('B14:I14');
  ws.getCell('K14').value = 'Total Project Revenue';
  put(15, ['No.', 'Team Involvement', 'Work Experience', 'Non Dedicated', null, 'Timeline', null, 'Total COS']);
  ws.getCell('K15').value = 'Project Revenue';
  ws.getCell('O15').value = opts.revenue;
  ws.mergeCells('E15:F15');
  put(16, ['SMM']);
  ws.mergeCells('B16:I16');
  put(17, [1, 'Copywriter', '< 2 years', 1500000, null, 6, 'months', { formula: 'E17*G17', result: 9000000 } as unknown as number]);
  put(18, [2, 'Motion graphic', '< 2 years', 0, null, 6, 'months', 0]);
  put(19, ['Total', null, null, null, null, null, null, 9000000]);
  put(21, ['Variable Cost']);
  put(22, ['No.', 'Item', 'Cost', 'Timeline', null, 'COS']);
  put(23, ['KOL']);
  put(24, [1, 'KOL Nano Budget', 12000000, 6, 'months', 72000000]);
  put(25, [2, 'KOL Micro Budget', null, 6, 'months', null]);
  ws.mergeCells('D24:D25');
  ws.mergeCells('G24:G25');
  put(26, [3, 'Freelance videographer', '4.000.000', 6, 'months', 24000000]);
  put(27, ['Total', null, null, null, null, 96000000]);
  put(29, ['Fixed/ Operational Cost']);
  put(30, ['No.', 'Item', 'Cost', 'Timeline', null, 'No.of people', null, 'COS']);
  put(31, ['SMM', 'Operation cost', 1000000, 6, 'months', 2, null, 12000000]);
  put(32, ['Total', null, null, null, null, null, null, 12000000]);
  put(34, ['Indirect Role']);
  put(35, ['No.', 'Indirect Position', 'Roles', 'Involvement Scale (1-5)', 'COS', 'Timeline', null, 'Total COS']);
  put(36, [1, 'Head of Creative', 'Quality Control', 0.5, 2500000, 6, 'months', 7500000]);
  put(37, ['Total', null, null, null, null, null, null, 7500000]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

async function upload(c: Client, path: string, buf: Buffer, name = 'cos.xlsx', fields: Record<string, string> = {}) {
  const fd = new FormData();
  fd.append('file', new Blob([buf]), name);
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  const res = await fetch(base + path, { method: 'POST', body: fd, headers: c.cookie ? { cookie: c.cookie } : {} });
  return { status: res.status, body: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

test('BD uploads the COS and gets the lines to check, nothing saved yet', async () => {
  // Brand Two: quotation 50,000,000 before VAT = 55,500,000 with VAT.
  const r = await upload(bd, `/api/projects/${ids.et}/cos`, await cosFile({ revenue: 55500000 }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.sheet, 'COS (QT I)');
  assert.equal(r.body.revenue, 55500000);
  assert.deepEqual(r.body.totals, { team: 9000000, variable: 96000000, fixed: 12000000, indirect: 7500000 });
  const items = r.body.lines.map((l: { item: string }) => l.item);
  assert.deepEqual(items, ['Copywriter', 'KOL Nano Budget + KOL Micro Budget', 'Freelance videographer', 'Operation cost', 'Head of Creative'], 'zero lines dropped, merged totals joined');
  const fixed = r.body.lines.find((l: { block: string }) => l.block === 'fixed');
  assert.deepEqual([fixed.team, fixed.unitCost, fixed.qty, fixed.unit], ['SMM', 1000000, 12, 'person-month']);
  const ind = r.body.lines.find((l: { block: string }) => l.block === 'indirect');
  assert.deepEqual([ind.unitCost, ind.qty, ind.planned], [1250000, 6, 7500000]);
  assert.deepEqual(r.body.warnings, []);
  assert.equal((await bd.get(`/api/projects/${ids.et}`)).body.lines.length, 0, 'preview only');
  // Saving them is the normal draft save, recorded as an import.
  assert.equal((await bd.put(`/api/projects/${ids.et}/lines`, { lines: r.body.lines, source: 'cos.xlsx' })).status, 200);
  const p = (await bd.get(`/api/projects/${ids.et}`)).body;
  assert.equal(p.lines.reduce((a: number, l: { planned: number }) => a + l.planned, 0), 124500000);
  assert.ok(p.events.some((e: { action: string }) => e.action === 'imported the COS from cos.xlsx (5 lines)'));
});

test('a COS made for another revenue is flagged; the price stays hidden from the executing lead', async () => {
  const stale = await cosFile({ revenue: 99900000 });
  const r = await upload(bd, `/api/projects/${ids.et}/cos`, stale);
  assert.match(r.body.warnings[0], /made for a revenue of Rp 99,900,000.*Rp 55,500,000 with VAT/);
  await bd.patch(`/api/projects/${ids.et}`, { execLeadId: ids.exec });
  const e = await upload(exec, `/api/projects/${ids.et}/cos`, stale);
  assert.equal(e.status, 200);
  assert.equal(e.body.revenue, null);
  assert.equal(e.body.warnings.length, 0);
  assert.equal((await upload(outsider, `/api/projects/${ids.et}/cos`, stale)).status, 404);
});

test('an old .xls, a non-spreadsheet and a Google link without Drive get clear answers', async () => {
  const xls = await upload(bd, `/api/projects/${ids.et}/cos`, await cosFile({ revenue: 0, oldXls: true }), 'cos.xls');
  assert.equal(xls.status, 400);
  assert.match(xls.body.message, /save it as \.xlsx/);
  const junk = await upload(bd, `/api/projects/${ids.et}/cos`, Buffer.from('hello'), 'cos.txt');
  assert.match(junk.body.message, /not an Excel/);
  const link = await bd.post(`/api/projects/${ids.et}/cos`, { url: 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdEf/edit' });
  assert.equal(link.status, 400);
  assert.match(link.body.message, /Google Drive is not connected/);
  assert.match((await bd.post(`/api/projects/${ids.et}/cos`, { url: 'not a link' })).body.message, /Google Sheets link/);
});

test('owners and admins can delete a project at any stage', async () => {
  assert.equal((await bd.del(`/api/projects/${ids.p}`)).status, 403);
  assert.equal((await owner.del(`/api/projects/${ids.p}`)).status, 200);
  assert.equal((await owner.get(`/api/projects/${ids.p}`)).status, 404);
});
