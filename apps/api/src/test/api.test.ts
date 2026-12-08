import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'net';
import { io, type Socket } from 'socket.io-client';
import { createApp } from '../app';
import { MailService } from '../core/mail.service';
import { ImportService } from '../importer/import.service';
import { fakeClickUp } from './fake-clickup';

process.env.DISABLE_DIGEST = '1';
let base = '';
let app: Awaited<ReturnType<typeof createApp>>['app'];
let close: () => Promise<void>;
let mail: MailService;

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

const owner = new Client();
const member = new Client();
const guest = new Client();
const ids: Record<string, string> = {};
const PW = 'correct horse battery';

before(async () => {
  const made = await createApp({ databaseUrl: process.env.TEST_DATABASE_URL ?? 'pglite:memory', logger: false });
  app = made.app;
  close = made.close;
  await app.listen(0);
  base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  mail = app.get(MailService);
});

after(async () => {
  await app.close();
  await close();
});

const lastMailTo = (email: string) => [...mail.sent].reverse().find((m) => m.to === email);

test('first run: setup creates the owner, then setup is closed', async () => {
  assert.equal((await owner.get('/api/auth/state')).body.needsSetup, true);
  assert.equal((await owner.get('/api/bootstrap')).status, 401);
  const r = await owner.post('/api/setup', { workspaceName: 'Krona', name: 'Indra Jaya', email: 'Indra@Krona.co.id', password: PW });
  assert.equal(r.status, 201);
  assert.equal(r.body.member.role, 'owner');
  assert.equal((await new Client().post('/api/setup', { name: 'X', email: 'x@y.co', password: PW })).status, 403);
  const short = await new Client().post('/api/setup', { name: 'X', email: 'x@y.co', password: 'short' });
  assert.equal(short.status, 403);
});

test('login rejects a wrong password and accepts the right one', async () => {
  const c = new Client();
  assert.equal((await c.post('/api/auth/login', { email: 'indra@krona.co.id', password: 'nope nope nope' })).status, 401);
  const ok = await c.post('/api/auth/login', { email: 'indra@krona.co.id', password: PW });
  assert.equal(ok.status, 200);
  assert.equal((await c.get('/api/bootstrap')).status, 200);
  await c.post('/api/auth/logout');
  assert.equal((await c.get('/api/bootstrap')).status, 401);
});

test('owner builds structure and creates tasks with keys', async () => {
  const sp = await owner.post('/api/spaces', { id: 'sp-clients-1', name: 'Clients', color: '#EC5051' });
  assert.equal(sp.body.id, 'sp-clients-1');
  ids.space = sp.body.id;
  const f = await owner.post('/api/folders', { folder: { id: 'f-plus500-1', spaceId: ids.space, name: 'Plus 500' }, lists: [{ id: 'l-cal-1', name: 'Content Calendar', fields: [{ id: 'fd-ch', name: 'Channel', type: 'dropdown', options: [{ id: 'o-ig', name: 'Instagram', color: '#7b5cd6' }] }] }, { id: 'l-todo-1', name: 'To-Dos' }] });
  assert.equal(f.status, 201);
  ids.list = 'l-cal-1';
  ids.todo = 'l-todo-1';
  const t = await owner.post('/api/tasks', { id: 't-reels-1', listId: ids.list, name: 'Reels: market recap', fields: { 'fd-ch': 'o-ig' } });
  assert.equal(t.status, 201);
  assert.equal(t.body.key, 1001);
  assert.equal(t.body.activity[0].text, 'created this task');
  ids.task = t.body.id;
  const t2 = await owner.post('/api/tasks', { listId: ids.list, name: 'Carousel: CFD basics' });
  assert.equal(t2.body.key, 1002);
  const sub = await owner.post('/api/tasks', { listId: ids.list, parentId: ids.task, name: 'Write caption' });
  assert.equal(sub.body.parentId, ids.task);
  const b = await owner.get('/api/bootstrap');
  assert.equal(b.body.tasks.length, 3);
  assert.equal(b.body.lists.find((l: { id: string }) => l.id === ids.list).fields[0].name, 'Channel');
});

test('invitations: member and guest join with a link', async () => {
  const inv = await owner.post('/api/members/invite', { email: 'sekar@krona.co.id', name: 'Sekar Ayu', role: 'member' });
  assert.equal(inv.status, 201);
  assert.match(lastMailTo('sekar@krona.co.id')!.html, /Accept the invitation/);
  const token = inv.body.link.split('/invite/')[1];
  assert.equal((await member.get(`/api/invites/${token}`)).body.workspace, 'Krona');
  assert.equal((await member.post(`/api/invites/${token}/accept`, { name: 'Sekar Ayu', password: PW })).status, 201);
  assert.equal((await member.post(`/api/invites/${token}/accept`, { password: PW })).status, 410);
  ids.member = inv.body.memberId;

  const g = await owner.post('/api/members/invite', { email: 'amelia@client.com', name: 'Amelia', role: 'guest' });
  await guest.post(`/api/invites/${g.body.link.split('/invite/')[1]}/accept`, { name: 'Amelia', password: PW });
  ids.guest = g.body.memberId;
  assert.equal((await member.get('/api/bootstrap')).body.me.role, 'member');
});

test('permissions: members see public work, guests only what is shared, private stays private', async () => {
  let mb = (await member.get('/api/bootstrap')).body;
  assert.ok(mb.lists.some((l: { id: string }) => l.id === ids.list));
  let gb = (await guest.get('/api/bootstrap')).body;
  assert.equal(gb.lists.length, 0);
  assert.equal(gb.tasks.length, 0);

  // Private space: hidden from the member until granted.
  const priv = await owner.post('/api/spaces', { name: 'CEO Space', isPrivate: true });
  await owner.post('/api/lists', { id: 'l-notes-1', spaceId: priv.body.id, name: 'Notes' });
  await owner.post('/api/tasks', { listId: 'l-notes-1', name: 'Singapore entity documents' });
  mb = (await member.get('/api/bootstrap')).body;
  assert.ok(!mb.spaces.some((s: { id: string }) => s.id === priv.body.id));
  assert.equal((await member.post('/api/tasks', { listId: 'l-notes-1', name: 'sneaky' })).status, 403);

  // Guest gets comment access to one list.
  assert.equal((await owner.put(`/api/grants/list/${ids.list}`, { grants: [{ memberId: ids.guest, level: 'comment' }] })).status, 200);
  gb = (await guest.get('/api/bootstrap')).body;
  assert.deepEqual(gb.lists.map((l: { id: string }) => l.id), [ids.list]);
  assert.ok(gb.spaces.some((s: { id: string }) => s.id === ids.space), 'path to the list is visible');
  assert.ok(!gb.lists.some((l: { id: string }) => l.id === ids.todo));
  assert.equal((await guest.patch(`/api/tasks/${ids.task}`, { name: 'hacked' })).status, 403);
  assert.equal((await guest.del(`/api/tasks/${ids.task}`)).status, 403);
  assert.equal((await guest.post(`/api/tasks/${ids.task}/comments`, { body: 'Looks good from our side' })).status, 201);

  // A private list inside a public space needs its own grant, even for members.
  await owner.patch(`/api/lists/${ids.todo}`, { isPrivate: true });
  mb = (await member.get('/api/bootstrap')).body;
  assert.ok(!mb.lists.some((l: { id: string }) => l.id === ids.todo));
  await owner.patch(`/api/lists/${ids.todo}`, { isPrivate: false });

  // Members cannot manage people.
  assert.equal((await member.post('/api/members/invite', { email: 'x@y.co' })).status, 403);
  assert.equal((await member.post('/api/spaces', { name: 'Nope' })).status, 403);
});

test('updates write activity, notify watchers and email assignments and mentions', async () => {
  const sts = (await owner.get('/api/bootstrap')).body.spaces.find((s: { id: string }) => s.id === ids.space).statuses;
  const review = sts.find((s: { name: string }) => s.name === 'Review').id;
  const r = await owner.patch(`/api/tasks/${ids.task}`, { assignees: [ids.member], statusId: review, dueDate: '2026-12-20', priority: 'high' });
  assert.equal(r.status, 200);
  const texts = r.body.activity.map((a: { text: string }) => a.text);
  assert.ok(texts.includes('assigned Sekar Ayu'));
  assert.ok(texts.includes('changed status from To do to Review'));
  assert.ok(texts.includes('set the due date to 20 Dec 2026'));
  assert.match(lastMailTo('sekar@krona.co.id')!.subject, /assigned you: Reels: market recap/);
  const mb = (await member.get('/api/bootstrap')).body;
  assert.ok(mb.notices.some((n: { text: string }) => n.text === 'assigned you'));

  await member.post(`/api/tasks/${ids.task}/comments`, { body: '@Indra the client approved the second cut' });
  assert.match(lastMailTo('indra@krona.co.id')!.subject, /Sekar Ayu mentioned you/);
  const ob = (await owner.get('/api/bootstrap')).body;
  assert.ok(ob.notices.some((n: { text: string }) => n.text.startsWith('mentioned you')));
  const n = ob.notices[0];
  await owner.patch(`/api/notices/${n.id}`, { read: true });
  assert.equal((await owner.get('/api/bootstrap')).body.notices.find((x: { id: string }) => x.id === n.id).read, true);

  assert.equal((await owner.patch(`/api/tasks/${ids.task}`, { statusId: 'st-nope' })).status, 400);
  assert.equal((await owner.patch(`/api/tasks/${ids.task}`, { dueDate: '20/12/2026' })).status, 400);
  assert.equal((await owner.patch(`/api/tasks/${ids.task}`, { assignees: ['m-stranger'] })).status, 400);
});

test('changing a workflow remaps tasks to the closest status', async () => {
  const sts = (await owner.get('/api/bootstrap')).body.spaces.find((s: { id: string }) => s.id === ids.space).statuses;
  const custom = [
    { name: 'Brief', color: '#8a8d90', group: 'notstarted' },
    { name: 'Client review', color: '#d8912b', group: 'active' },
    { name: 'Published', color: '#2f9e6b', group: 'done' },
  ];
  assert.equal((await owner.patch(`/api/lists/${ids.list}`, { statuses: custom })).status, 200);
  const b = (await owner.get('/api/bootstrap')).body;
  const list = b.lists.find((l: { id: string }) => l.id === ids.list);
  const t = b.tasks.find((x: { id: string }) => x.id === ids.task);
  assert.equal(list.statuses.find((s: { id: string }) => s.id === t.statusId).name, 'Client review', 'Review (active) maps to the active status');
  assert.ok(sts.length === 5);
  assert.equal((await owner.patch(`/api/lists/${ids.list}`, { statuses: [{ name: 'Only open', group: 'active' }] })).status, 400);
});

test('move, delete and restore', async () => {
  const mv = await owner.post(`/api/tasks/${ids.task}/move`, { listId: ids.todo });
  assert.equal(mv.body.listId, ids.todo);
  const b = (await owner.get('/api/bootstrap')).body;
  assert.equal(b.tasks.find((t: { parentId: string }) => t.parentId === ids.task).listId, ids.todo, 'subtasks move with the parent');
  assert.equal((await member.del(`/api/tasks/${ids.task}`)).status, 200);
  assert.ok(!(await owner.get('/api/bootstrap')).body.tasks.some((t: { id: string }) => t.id === ids.task));
  assert.equal((await member.post(`/api/tasks/${ids.task}/restore`)).status, 201);
  assert.equal((await owner.get('/api/bootstrap')).body.tasks.filter((t: { id: string; parentId: string }) => t.id === ids.task || t.parentId === ids.task).length, 2);
});

function connect(c: Client): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = io(base, { path: '/socket.io', transports: ['websocket'], extraHeaders: { cookie: c.cookie }, forceNew: true });
    s.on('connect', () => setTimeout(() => resolve(s), 100));
    s.on('connect_error', reject);
  });
}

test('realtime: changes reach people who can see them, and only them', async () => {
  const ms = await connect(member);
  const gs = await connect(guest);
  const got = { m: [] as string[], g: [] as string[], notice: [] as string[] };
  ms.on('task:upsert', (t: { name: string }) => got.m.push(t.name));
  gs.on('task:upsert', (t: { name: string }) => got.g.push(t.name));
  ms.on('notice', (n: { text: string }) => got.notice.push(n.text));
  await owner.patch(`/api/tasks/${ids.task}`, { name: 'Reels: market recap v2' });
  await owner.post('/api/tasks', { listId: ids.list, name: 'Visible to the guest', assignees: [ids.member] });
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(got.m.includes('Reels: market recap v2'), 'member sees the To-Dos change');
  assert.ok(!got.g.includes('Reels: market recap v2'), 'guest does not: To-Dos is not shared with them');
  assert.ok(got.g.includes('Visible to the guest'), 'guest sees the shared list');
  assert.ok(got.notice.includes('assigned you'));
  ms.close();
  gs.close();
  const anon = io(base, { path: '/socket.io', transports: ['websocket'], forceNew: true });
  const kicked = await new Promise<boolean>((r) => {
    anon.on('auth:required', () => r(true));
    setTimeout(() => r(false), 1000);
  });
  assert.ok(kicked, 'a socket without a session is turned away');
  anon.close();
});

test('daily digest emails what is due', async () => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
  await owner.post('/api/tasks', { listId: ids.list, name: 'Publish the Ramadan teaser', assignees: [ids.member], dueDate: today });
  const r = await owner.post('/api/digest/send-now');
  assert.ok(r.body.sent >= 1);
  const m = lastMailTo('sekar@krona.co.id')!;
  assert.match(m.subject, /Your day in K-OS: 1 due today/);
  assert.match(m.html, /Publish the Ramadan teaser/);
  assert.equal((await member.post('/api/digest/send-now')).status, 403);
});

test('ClickUp import brings spaces, statuses, fields, tasks, subtasks and comments, and can run again', async () => {
  const imp = app.get(ImportService);
  imp.fetchImpl = fakeClickUp();
  imp.delayMs = 0;
  assert.equal((await owner.post('/api/import/clickup/preview', { token: 'bad' })).status, 400);
  const pv = await owner.post('/api/import/clickup/preview', { token: 'pk_test_123' });
  assert.equal(pv.body[0].name, 'Krona Workspace');
  assert.equal(pv.body[0].spaces.length, 2);
  assert.equal((await member.post('/api/import/clickup/preview', { token: 'pk_test_123' })).status, 403);

  const run = async () => {
    const j = await owner.post('/api/import/clickup', { token: 'pk_test_123', teamId: '900', spaceIds: ['s1'] });
    await imp.running.get(j.body.id);
    return (await owner.get(`/api/import/clickup/jobs/${j.body.id}`)).body;
  };
  const job = await run();
  assert.equal(job.status, 'done', job.error ?? '');
  assert.equal(job.counts.tasks, 3);
  assert.equal(job.counts.comments, 1);
  assert.equal(job.counts.members, 1, 'one new person; Sekar is matched by email');

  const b = (await owner.get('/api/bootstrap')).body;
  const space = b.spaces.find((s: { name: string }) => s.name === 'CLIENTS');
  assert.ok(space);
  const list = b.lists.find((l: { name: string }) => l.name === 'Content Calendar (CU)');
  assert.ok(list.statuses, 'list overrides statuses');
  assert.deepEqual(list.statuses.map((s: { name: string; group: string }) => `${s.name}:${s.group}`), ['Open:notstarted', 'Designing:active', 'Complete:closed']);
  const parent = b.tasks.find((t: { name: string }) => t.name === 'Hanwa launch reel');
  const child = b.tasks.find((t: { name: string }) => t.name === 'Storyboard');
  assert.equal(child.parentId, parent.id);
  assert.equal(list.statuses.find((s: { id: string }) => s.id === parent.statusId).name, 'Designing');
  assert.deepEqual(parent.assignees, [ids.member]);
  assert.equal(parent.priority, 'high');
  assert.equal(parent.dueDate, '2026-12-20');
  assert.equal(parent.fields[list.fields[0].id], list.fields[0].options[1].id, 'dropdown value maps to the right option');
  assert.equal(parent.checklist.length, 2);
  assert.equal(parent.comments[0].body, 'Client wants a faster cut');
  assert.equal(b.members.find((m: { email: string }) => m.email === 'dimas@krona.co.id').status, 'invited');

  const again = await run();
  assert.equal(again.status, 'done');
  assert.equal(again.counts.tasks, 0, 'nothing is duplicated on a second run');
  const b2 = (await owner.get('/api/bootstrap')).body;
  assert.equal(b2.tasks.filter((t: { name: string }) => t.name === 'Hanwa launch reel').length, 1);
  assert.equal(b2.tasks.find((t: { name: string }) => t.name === 'Hanwa launch reel').statusId, parent.statusId, 'status ids are kept');
});

test('roles: owners stay, removed people lose access at once', async () => {
  const ob = (await owner.get('/api/bootstrap')).body;
  assert.equal((await owner.patch(`/api/members/${ob.me.id}`, { role: 'member' })).status, 400, 'the last owner cannot step down');
  assert.equal((await owner.patch(`/api/members/${ids.member}`, { role: 'admin' })).status, 200);
  assert.equal((await member.post('/api/spaces', { name: 'Admin can' })).status, 201);
  assert.equal((await member.patch(`/api/members/${ob.me.id}`, { role: 'member' })).status, 403, 'admins cannot change owners');
  assert.equal((await owner.del(`/api/members/${ids.guest}`)).status, 200);
  assert.equal((await guest.get('/api/bootstrap')).status, 401);
  assert.equal((await guest.post('/api/auth/login', { email: 'amelia@client.com', password: PW })).status, 401);
});
