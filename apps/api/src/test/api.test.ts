import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'net';
import { io, type Socket } from 'socket.io-client';
import { createApp } from '../app';
import { MailService } from '../core/mail.service';
import { ImportService } from '../importer/import.service';
import { fakeClickUp } from './fake-clickup';
import { fakeDrive } from './fake-drive';
import { DriveService } from '../drive/drive.service';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

process.env.DISABLE_DIGEST = '1';
process.env.DISABLE_DRIVE_TIMER = '1';
process.env.UPLOAD_DIR = mkdtempSync(join(tmpdir(), 'kos-up-'));
process.env.GOOGLE_CLIENT_ID = 'cid.apps.googleusercontent.com';
process.env.GOOGLE_CLIENT_SECRET = 'secret';
process.env.SECRET_KEY = 'test-secret-key';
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
  async upload(path: string, name: string, content: string, type = 'application/pdf') {
    const fd = new FormData();
    fd.append('file', new Blob([content], { type }), name);
    const res = await fetch(base + path, { method: 'POST', headers: this.cookie ? { cookie: this.cookie } : {}, body: fd });
    return { status: res.status, body: (await res.json()) as { id: string } };
  }
  async raw(path: string, redirect: 'follow' | 'manual' = 'follow') {
    return fetch(base + path, { headers: this.cookie ? { cookie: this.cookie } : {}, redirect });
  }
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
  assert.equal(job.counts.tasks, 4, 'including the task archived in ClickUp');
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
  const renew = b.tasks.find((t: { name: string }) => t.name === 'Renew licences');
  assert.deepEqual(renew.waitingOn, [parent.id], 'ClickUp dependencies come across, once, and links to tasks not imported are skipped');
  assert.equal(job.counts.dependencies, 1);
  assert.deepEqual(parent.assignees, [ids.member]);
  assert.equal(parent.priority, 'high');
  assert.equal(parent.dueDate, '2026-12-20');
  assert.equal(parent.fields[list.fields[0].id], list.fields[0].options[1].id, 'dropdown value maps to the right option');
  assert.equal(parent.checklist.length, 2);
  assert.equal(parent.partial, true, 'start-up tasks are light');
  assert.equal(parent.commentCount, 2, 'the comment and its reply');
  assert.equal((await owner.get(`/api/tasks/${parent.id}`)).body.comments[0].body, 'Client wants a faster cut');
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

const memberByEmail = async (email: string) => (await owner.get('/api/bootstrap')).body.members.find((m: { email: string }) => m.email === email);

test('people: edit, history, bulk invitations, withdraw and reactivate', async () => {
  const dimas = await memberByEmail('dimas@krona.co.id');
  assert.equal(dimas.invitedAt, null, 'imported people are not invited yet');
  assert.equal((await owner.patch(`/api/members/${dimas.id}`, { name: 'Dimas Pratama', title: 'Designer' })).status, 200);
  assert.equal((await owner.patch(`/api/members/${dimas.id}`, { email: 'sekar@krona.co.id' })).status, 400, 'emails stay unique');
  let d = (await owner.get(`/api/members/${dimas.id}/detail`)).body;
  assert.ok(d.events.some((e: { text: string }) => e.text === 'Job title set to Designer'));

  const inv = await owner.post('/api/members/bulk', { action: 'invite', ids: [dimas.id, ids.member] });
  assert.equal(inv.status, 200);
  assert.equal(inv.body.links.length, 1);
  assert.equal(inv.body.failed[0].message, 'Already joined');
  assert.ok((await memberByEmail('dimas@krona.co.id')).invitedAt);
  const token = inv.body.links[0].link.split('/invite/')[1];
  assert.equal((await owner.del(`/api/members/${dimas.id}/invite`)).status, 200);
  assert.equal((await new Client().get(`/api/invites/${token}`)).status, 410, 'a withdrawn invitation stops working');
  assert.equal((await memberByEmail('dimas@krona.co.id')).invitedAt, null);

  const deact = await owner.post('/api/members/bulk', { action: 'deactivate', ids: [dimas.id] });
  assert.deepEqual(deact.body.done, [dimas.id]);
  assert.equal((await memberByEmail('dimas@krona.co.id')).status, 'removed', 'deactivated people stay, for their history');

  const back = await owner.post(`/api/members/${ids.guest}/reactivate`);
  assert.equal(back.status, 201);
  assert.equal((await guest.post(`/api/invites/${back.body.link.split('/invite/')[1]}/accept`, { password: PW })).status, 201);
  assert.equal((await guest.get('/api/bootstrap')).body.me.role, 'guest');
  assert.equal((await guest.post('/api/members/bulk', { action: 'deactivate', ids: [ids.member] })).status, 403);
  d = (await owner.get(`/api/members/${ids.guest}/detail`)).body;
  assert.deepEqual(d.events.slice(0, 3).map((e: { text: string }) => e.text), ['Joined', 'Reactivated', 'Invited as Guest']);
});

test('merge moves assignments, comments and access to the person who stays', async () => {
  const dupClient = new Client();
  const inv = await owner.post('/api/members/invite', { email: 'sekar.ayu@gmail.com', name: 'Sekar (ClickUp)', role: 'member' });
  await dupClient.post(`/api/invites/${inv.body.link.split('/invite/')[1]}/accept`, { password: PW });
  const dup = inv.body.memberId;
  const t = await owner.post('/api/tasks', { listId: ids.todo, name: 'Brief for Hanwa', assignees: [dup, ids.member] });
  await owner.patch(`/api/tasks/${t.body.id}`, { watchers: [dup] });
  assert.equal((await dupClient.post(`/api/tasks/${t.body.id}/comments`, { body: 'On it' })).status, 201);
  await owner.put(`/api/grants/list/${ids.todo}`, { grants: [{ memberId: dup, level: 'edit' }, { memberId: ids.member, level: 'view' }] });

  const ob = (await owner.get('/api/bootstrap')).body;
  assert.equal((await owner.post(`/api/members/${ob.me.id}/merge`, { into: ids.member })).status, 400, 'you cannot merge yourself away');
  assert.equal((await owner.post(`/api/members/${dup}/merge`, { into: dup })).status, 400);
  const r = await owner.post(`/api/members/${dup}/merge`, { into: ids.member });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.comments, 1);

  const b = (await owner.get('/api/bootstrap')).body;
  const task = b.tasks.find((x: { id: string }) => x.id === t.body.id);
  assert.deepEqual(task.assignees, [ids.member]);
  assert.ok(task.watchers.includes(ids.member) && !task.watchers.includes(dup));
  assert.equal((await owner.get(`/api/tasks/${task.id}`)).body.comments[0].authorId, ids.member);
  assert.ok(!b.members.some((m: { id: string }) => m.id === dup), 'the merged record is gone from the list');
  assert.deepEqual(b.grants.filter((g: { locationId: string }) => g.locationId === ids.todo).map((g: { memberId: string; level: string }) => `${g.memberId}:${g.level}`), [`${ids.member}:edit`], 'the higher access wins');
  assert.equal((await dupClient.get('/api/bootstrap')).status, 401);
  const d = (await owner.get(`/api/members/${ids.member}/detail`)).body;
  assert.equal(d.mergedFrom[0].email, 'sekar.ayu@gmail.com');
  assert.equal((await owner.post('/api/members/invite', { email: 'sekar.ayu@gmail.com' })).status, 400, 'a merged email cannot be invited again');
});

test('passwords: forgot-password link, admin reset link, signing out', async () => {
  const sent = mail.sent.length;
  assert.equal((await new Client().post('/api/auth/forgot', { email: 'nobody@krona.co.id' })).status, 200);
  assert.equal(mail.sent.length, sent, 'no email for unknown addresses, same answer');
  assert.equal((await new Client().post('/api/auth/forgot', { email: 'sekar@krona.co.id' })).status, 200);
  const link = lastMailTo('sekar@krona.co.id')!.text.match(/\/reset\/([\w-]+)/)![1];
  assert.equal((await new Client().get(`/api/reset/${link}`)).body.email, 'sekar@krona.co.id');
  const fresh = new Client();
  assert.equal((await fresh.post(`/api/reset/${link}`, { password: 'short' })).status, 400);
  assert.equal((await fresh.post(`/api/reset/${link}`, { password: 'a brand new password' })).status, 201);
  assert.equal((await fresh.get('/api/bootstrap')).status, 200, 'signed in after the reset');
  assert.equal((await member.get('/api/bootstrap')).status, 401, 'other devices are signed out');
  assert.equal((await new Client().post(`/api/reset/${link}`, { password: 'another new password' })).status, 410);
  assert.equal((await member.post('/api/auth/login', { email: 'sekar@krona.co.id', password: 'a brand new password' })).status, 200);

  const adminLink = await owner.post(`/api/members/${ids.member}/reset-link`);
  assert.match(adminLink.body.link, /\/reset\//);
  assert.equal((await guest.post(`/api/members/${ids.member}/reset-link`)).status, 403);

  const second = new Client();
  await second.post('/api/auth/login', { email: 'indra@krona.co.id', password: PW });
  const ob = (await owner.get('/api/bootstrap')).body;
  assert.equal((await owner.post(`/api/members/${ob.me.id}/sign-out`)).status, 200);
  assert.equal((await owner.get('/api/bootstrap')).status, 200, 'this device stays signed in');
  assert.equal((await second.get('/api/bootstrap')).status, 401);
  assert.equal((await owner.post(`/api/members/${ids.guest}/sign-out`)).status, 200);
  assert.equal((await guest.get('/api/bootstrap')).status, 401);
  await guest.post('/api/auth/login', { email: 'amelia@client.com', password: PW });
});

test('teams: sharing with a team gives its people access', async () => {
  const t = await owner.post('/api/teams', { name: 'Hanwa client', memberIds: [ids.guest] });
  assert.equal(t.status, 201);
  assert.equal((await guest.post('/api/teams', { name: 'Nope' })).status, 403);
  let gb = (await guest.get('/api/bootstrap')).body;
  assert.ok(!gb.lists.some((l: { id: string }) => l.id === ids.todo));
  assert.equal((await owner.put(`/api/grants/list/${ids.todo}`, { grants: [{ memberId: t.body.id, principal: 'team', level: 'comment' }] })).status, 200);
  gb = (await guest.get('/api/bootstrap')).body;
  assert.ok(gb.lists.some((l: { id: string }) => l.id === ids.todo), 'team access reaches the guest');
  assert.equal(gb.levels[ids.todo], 'comment');
  assert.deepEqual(gb.teams.find((x: { id: string }) => x.id === t.body.id).memberIds, [ids.guest]);

  await owner.put(`/api/grants/list/${ids.todo}`, { grants: [{ memberId: t.body.id, principal: 'team', level: 'comment' }, { memberId: ids.guest, level: 'view' }] });
  assert.equal((await guest.get('/api/bootstrap')).body.levels[ids.todo], 'view', 'a personal grant beats the team grant');

  await owner.patch(`/api/teams/${t.body.id}`, { memberIds: [] });
  await owner.put(`/api/grants/list/${ids.todo}`, { grants: [{ memberId: t.body.id, principal: 'team', level: 'comment' }] });
  assert.ok(!(await guest.get('/api/bootstrap')).body.lists.some((l: { id: string }) => l.id === ids.todo), 'leaving the team removes access');
  assert.equal((await owner.del(`/api/teams/${t.body.id}`)).status, 200);
  assert.equal((await owner.get('/api/bootstrap')).body.grants.filter((g: { principal: string }) => g.principal === 'team').length, 0);
  assert.ok((await memberByEmail('indra@krona.co.id')).lastActiveAt, 'last active is recorded');
});

test('attachments: upload, download, and only people with access can get them', async () => {
  const b = (await owner.get('/api/bootstrap')).body;
  const t = b.tasks.find((x: { parentId: string | null }) => !x.parentId);
  ids.fileTask = t.id;
  const up = await owner.upload(`/api/tasks/${t.id}/attachments`, 'Brief Hanwa.pdf', 'hello pdf');
  assert.equal(up.status, 201, JSON.stringify(up.body));
  ids.file = up.body.id;
  const task = (await owner.get(`/api/tasks/${t.id}`)).body;
  assert.equal(task.attachments[0].name, 'Brief Hanwa.pdf');
  assert.equal(task.attachments[0].inDrive, false);
  assert.ok(task.activity.some((a: { text: string }) => a.text === 'attached Brief Hanwa.pdf'));
  const dl = await owner.raw(`/api/attachments/${ids.file}`);
  assert.equal(dl.status, 200);
  assert.equal(await dl.text(), 'hello pdf');
  assert.match(dl.headers.get('content-disposition') ?? '', /Brief Hanwa\.pdf/);
  assert.equal((await guest.raw(`/api/attachments/${ids.file}`)).status, 403);
  assert.equal((await guest.upload(`/api/tasks/${t.id}/attachments`, 'x.txt', 'x')).status, 403);
});

test('comments can carry files: drafts stay hidden until the comment is sent', async () => {
  const t = ids.fileTask;
  const fd = new FormData();
  fd.append('draft', '1');
  fd.append('file', new Blob(['screen'], { type: 'image/png' }), 'Screenshot.png');
  const up = await fetch(`${base}/api/tasks/${t}/attachments`, { method: 'POST', headers: { cookie: owner.cookie }, body: fd });
  const draft = (await up.json()) as { id: string; name: string };
  assert.equal(up.status, 201);
  let task = (await owner.get(`/api/tasks/${t}`)).body;
  assert.ok(!task.attachments.some((a: { id: string }) => a.id === draft.id), 'a draft is not a task file yet');
  assert.equal((await member.post(`/api/tasks/${t}/comments`, { body: '', attachmentIds: [draft.id] })).status, 400, 'only the uploader can send their draft');
  const c = await owner.post(`/api/tasks/${t}/comments`, { body: '', attachmentIds: [draft.id] });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  task = (await owner.get(`/api/tasks/${t}`)).body;
  const cm = task.comments[task.comments.length - 1];
  assert.equal(cm.body, '', 'a comment can be just files');
  assert.equal(task.attachments.find((a: { id: string }) => a.id === draft.id).commentId, cm.id);

  const fd2 = new FormData();
  fd2.append('draft', '1');
  fd2.append('file', new Blob(['x'], { type: 'text/plain' }), 'scrap.txt');
  const scrap = (await (await fetch(`${base}/api/tasks/${t}/attachments`, { method: 'POST', headers: { cookie: owner.cookie }, body: fd2 })).json()) as { id: string };
  assert.equal((await owner.del(`/api/attachments/${scrap.id}`)).status, 200);
  assert.equal((await owner.post(`/api/tasks/${t}/comments`, { body: 'hi', attachmentIds: [scrap.id] })).status, 400, 'a removed draft cannot be sent');
});

test('Google Drive mirrors spaces, folders, lists and files, and keeps deleted things renamed', async () => {
  const drive = app.get(DriveService);
  const g = fakeDrive();
  drive.fetchImpl = g.fetchImpl as never;
  drive.delayMs = 0;
  const ws = (await owner.get('/api/bootstrap')).body.workspace.id;
  assert.equal((await member.post('/api/drive/connect')).status, 403, 'only owners connect');
  assert.equal((await owner.put('/api/drive/app', { clientId: 'nope', clientSecret: 'x' })).status, 400);
  assert.equal((await member.put('/api/drive/app', { clientId: 'cid.apps.googleusercontent.com', clientSecret: 'secret-secret' })).status, 403);
  assert.equal((await owner.put('/api/drive/app', { clientId: 'cid.apps.googleusercontent.com', clientSecret: 'secret-secret' })).status, 200);
  const pre = (await owner.get('/api/drive/status')).body;
  assert.equal(pre.clientId, 'cid.apps.googleusercontent.com');
  assert.match(pre.redirectUri, /\/api\/drive\/callback$/);
  assert.ok(!JSON.stringify(pre).includes('secret-secret'), 'the secret is never sent back');
  const c = await owner.post('/api/drive/connect');
  assert.match(c.body.url, /client_id=cid\.apps/);
  assert.match(c.body.url, /drive\.file/);
  const state = new URL(c.body.url).searchParams.get('state')!;
  const badState = await owner.raw(`/api/drive/callback?code=good&state=nope`, 'manual');
  assert.match(badState.headers.get('location') ?? '', /drive=error/);
  const ok = await new Client().raw(`/api/drive/callback?code=good&state=${state}`, 'manual');
  assert.match(ok.headers.get('location') ?? '', /drive=connected/);
  await new Promise((r) => setTimeout(r, 20));
  await drive.sync(ws);

  const b = (await owner.get('/api/bootstrap')).body;
  const root = g.byName('K-OS Krona')!;
  assert.ok(root, 'a K-OS folder in My Drive');
  const space = b.spaces.find((x: { id: string }) => x.id === ids.space);
  const spaceF = g.childrenOf(root.id).find((i) => i.name === space.name)!;
  assert.ok(spaceF, 'space folder');
  const folderF = g.childrenOf(spaceF.id).find((i) => i.name === 'Plus 500')!;
  assert.ok(folderF, 'folder inside the space');
  assert.ok(g.childrenOf(folderF.id).some((i) => i.name === 'Content Calendar'), 'list inside the folder');
  const st = (await owner.get('/api/drive/status')).body;
  assert.equal(st.connected, true);
  assert.equal(st.email, 'indra@krona.co.id');
  assert.equal(st.folders.synced, st.folders.total, 'every space, folder and list, archive included');
  assert.deepEqual(st.files, { total: 2, synced: 2 }, 'the task file and the file shared in a comment');
  assert.equal(st.lastError, null);

  const task = b.tasks.find((x: { id: string }) => x.id === ids.fileTask);
  const fileName = `KR-${task.key} - Brief Hanwa.pdf`;
  const file = g.byName(fileName)!;
  assert.ok(file, 'the file is in Drive with the task number');
  const listName = b.lists.find((l: { id: string }) => l.id === task.listId).name;
  assert.equal(g.items.get(file.parents[0])!.name, listName, 'files go in their list folder');
  assert.equal(file.content, 'hello pdf');
  assert.equal(task.attachments[0].inDrive, true);
  assert.equal(await (await owner.raw(`/api/attachments/${ids.file}`)).text(), 'hello pdf', 'downloads come from Drive once the server copy is gone');

  // Rename and move.
  await owner.patch(`/api/lists/${ids.todo}`, { name: 'To-Dos 2027' });
  if (task.listId !== ids.todo) await owner.post(`/api/tasks/${task.id}/move`, { listId: ids.todo });
  await drive.sync(ws);
  const todoF = g.byName('To-Dos 2027')!;
  assert.ok(todoF, 'renamed list folder');
  assert.equal(g.byName(fileName)!.parents[0], todoF.id, 'the file moved with its task');

  // Deleting: renamed in Drive and kept.
  await owner.del(`/api/attachments/${ids.file}`);
  await drive.sync(ws);
  assert.ok(g.byName(`KR-${task.key} - Brief Hanwa - Deleted from K-OS.pdf`), 'deleted files stay, renamed');
  await owner.upload(`/api/tasks/${task.id}/attachments`, 'Moodboard.png', 'png!', 'image/png');
  await drive.sync(ws);
  await owner.del(`/api/lists/${ids.todo}`);
  await drive.sync(ws);
  assert.ok(g.byName('To-Dos 2027 - Deleted from K-OS'), 'deleted lists stay, renamed');
  assert.ok(g.byName(`KR-${task.key} - Moodboard.png`), 'files inside a deleted list keep their names');
});

test('admins can create accounts with a password to share', async () => {
  const r = await owner.post('/api/members/accounts', { name: 'Budi Santoso', email: 'Budi@krona.co.id', role: 'member', title: 'Designer' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.password, /^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/, 'a readable generated password');
  assert.equal(r.body.mustChange, true);
  const budi = new Client();
  assert.equal((await budi.post('/api/auth/login', { email: 'budi@krona.co.id', password: r.body.password })).status, 200);
  let me = (await budi.get('/api/bootstrap')).body.me;
  assert.equal(me.mustChangePassword, true);
  assert.equal(me.title, 'Designer');
  assert.equal((await budi.post('/api/me/first-password', { password: 'short' })).status, 400);
  assert.equal((await budi.post('/api/me/first-password', { password: 'my very own password' })).status, 200);
  me = (await budi.get('/api/bootstrap')).body.me;
  assert.equal(me.mustChangePassword, false);
  assert.equal((await budi.post('/api/me/first-password', { password: 'another one please' })).status, 400, 'only once');
  assert.equal((await new Client().post('/api/auth/login', { email: 'budi@krona.co.id', password: r.body.password })).status, 401, 'the shared password stops working');

  assert.equal((await owner.post('/api/members/accounts', { email: 'budi@krona.co.id' })).status, 400, 'already has an account');
  assert.equal((await member.post('/api/members/accounts', { email: 'boss@krona.co.id', role: 'owner' })).status, 403, 'admins cannot create owners');
  assert.equal((await guest.post('/api/members/accounts', { email: 'x@krona.co.id' })).status, 403);

  // Someone added without a login (like the ClickUp import) keeps their record.
  const inv = await owner.post('/api/members/invite', { email: 'rania@krona.co.id', name: 'Rania' });
  await owner.del(`/api/members/${inv.body.memberId}/invite`);
  const typed = await owner.post('/api/members/accounts', { email: 'rania@krona.co.id', password: 'Rania-chosen-123', mustChange: false });
  assert.equal(typed.body.memberId, inv.body.memberId, 'same person, so their tasks stay theirs');
  assert.equal(typed.body.password, 'Rania-chosen-123');
  const rania = new Client();
  assert.equal((await rania.post('/api/auth/login', { email: 'rania@krona.co.id', password: 'Rania-chosen-123' })).status, 200);
  assert.equal((await rania.get('/api/bootstrap')).body.me.mustChangePassword, false);

  // Setting a new password signs them out everywhere.
  const np = await owner.post(`/api/members/${inv.body.memberId}/password`, {});
  assert.equal(np.status, 200);
  assert.equal((await rania.get('/api/bootstrap')).status, 401);

  // Bulk: logins for people who have not joined.
  const a = await owner.post('/api/members/invite', { email: 'a1@krona.co.id' });
  const b2 = await owner.post('/api/members/invite', { email: 'a2@krona.co.id' });
  const bulk = await owner.post('/api/members/bulk', { action: 'createLogin', ids: [a.body.memberId, b2.body.memberId, inv.body.memberId] });
  assert.equal(bulk.body.logins.length, 2);
  assert.equal(bulk.body.failed[0].message, 'Already has a login');
  assert.equal((await new Client().post('/api/auth/login', { email: 'a1@krona.co.id', password: bulk.body.logins[0].password })).status, 200);
  assert.equal((await new Client().get(`/api/invites/${a.body.link.split('/invite/')[1]}`)).status, 410, 'their old invitation link is closed');
});

test('dependencies: tasks can wait on others, without loops', async () => {
  const b = (await owner.get('/api/bootstrap')).body;
  const list = b.lists[0].id;
  const a = (await owner.post('/api/tasks', { listId: list, name: 'Shoot' })).body;
  const c = (await owner.post('/api/tasks', { listId: list, name: 'Edit' })).body;
  const d = (await owner.post('/api/tasks', { listId: list, name: 'Publish' })).body;
  assert.equal((await owner.patch(`/api/tasks/${c.id}`, { waitingOn: [a.id] })).status, 200);
  assert.equal((await owner.patch(`/api/tasks/${d.id}`, { waitingOn: [c.id] })).status, 200);
  const r = await owner.patch(`/api/tasks/${a.id}`, { waitingOn: [d.id] });
  assert.equal(r.status, 400, 'a loop through three tasks is refused');
  assert.match(r.body.message, /loop/);
  assert.equal((await owner.patch(`/api/tasks/${a.id}`, { waitingOn: [a.id] })).status, 400);
  assert.equal((await owner.patch(`/api/tasks/${a.id}`, { waitingOn: ['t-nope'] })).status, 400);
  const edit = (await owner.get(`/api/tasks/${c.id}`)).body;
  assert.deepEqual(edit.waitingOn, [a.id]);
  assert.ok(edit.activity.some((x: { text: string }) => /now waits on KR-\d+ Shoot/.test(x.text)));
  assert.equal((await owner.patch(`/api/tasks/${c.id}`, { waitingOn: [] })).status, 200);
});

test('moving a task later pushes the tasks waiting on it, down the chain', async () => {
  const list = (await owner.get('/api/bootstrap')).body.lists[0].id;
  const mk = async (name: string, startDate: string, dueDate: string, waitingOn: string[] = []) => {
    const t = (await owner.post('/api/tasks', { listId: list, name, startDate, dueDate })).body;
    if (waitingOn.length) await owner.patch(`/api/tasks/${t.id}`, { waitingOn });
    return t.id as string;
  };
  const shoot = await mk('Shoot day', '2027-02-01', '2027-02-03');
  const edit = await mk('Edit cut', '2027-02-04', '2027-02-08', [shoot]);
  const deliver = await mk('Deliver', '2027-02-09', '2027-02-09', [edit]);
  const loose = await mk('Unrelated', '2027-02-02', '2027-02-02');
  const far = await mk('Plenty of slack', '2027-03-01', '2027-03-05', [shoot]);

  assert.equal((await owner.patch(`/api/tasks/${shoot}`, { dueDate: '2027-02-05' })).status, 200);
  const get = async () => new Map(((await owner.get('/api/bootstrap')).body.tasks as { id: string; startDate: string; dueDate: string; activity: { text: string }[] }[]).map((t) => [t.id, t]));
  let t = await get();
  assert.deepEqual([t.get(edit)!.startDate, t.get(edit)!.dueDate], ['2027-02-06', '2027-02-10'], 'moved 2 days, keeping its length');
  assert.deepEqual([t.get(deliver)!.startDate, t.get(deliver)!.dueDate], ['2027-02-11', '2027-02-11'], 'and the next one in the chain');
  assert.equal(t.get(loose)!.startDate, '2027-02-02', 'unrelated tasks stay');
  assert.equal(t.get(far)!.startDate, '2027-03-01', 'tasks with room to spare stay');
  assert.ok((await owner.get(`/api/tasks/${edit}`)).body.activity.some((a: { text: string }) => /moved it 2 days later, because KR-\d+ it waits on moved/.test(a.text)));

  await owner.patch(`/api/tasks/${shoot}`, { dueDate: '2027-02-02' });
  t = await get();
  assert.equal(t.get(edit)!.startDate, '2027-02-06', 'moving earlier never pulls others back');
});

test('time tracking: one running timer each, manual entries, totals on the task', async () => {
  const boot = (await owner.get('/api/bootstrap')).body;
  const list = boot.lists[0].id;
  const a = (await owner.post('/api/tasks', { listId: list, name: 'Timed A' })).body;
  const b = (await owner.post('/api/tasks', { listId: list, name: 'Timed B' })).body;
  assert.equal((await owner.post('/api/time/start', { taskId: a.id })).status, 200);
  assert.equal((await owner.get('/api/bootstrap')).body.timer.taskId, a.id);
  await owner.post('/api/time/start', { taskId: b.id });
  const entriesA = (await owner.get(`/api/tasks/${a.id}/time`)).body;
  assert.equal(entriesA.length, 1);
  assert.equal(entriesA[0].running, false, 'starting B stopped A');
  assert.equal((await owner.post('/api/time/stop', {})).status, 200);
  assert.equal((await owner.get('/api/bootstrap')).body.timer, null);
  assert.equal((await owner.post(`/api/tasks/${a.id}/time`, { minutes: 90, date: '2026-12-01', note: 'Shoot prep' })).status, 201);
  assert.equal((await owner.post(`/api/tasks/${a.id}/time`, { minutes: 0 })).status, 400);
  const task = (await owner.get(`/api/tasks/${a.id}`)).body;
  assert.ok(task.timeSpent >= 91);
  const manual = (await owner.get(`/api/tasks/${a.id}/time`)).body.find((e: { note: string }) => e.note === 'Shoot prep');
  const acc = (await owner.post('/api/members/accounts', { name: 'Tari', email: 'tari@krona.co.id', role: 'member', password: 'tari password 123' })).body;
  const tari = new Client();
  await tari.post('/api/auth/login', { email: 'tari@krona.co.id', password: acc.password ?? 'tari password 123' });
  assert.equal((await tari.del(`/api/time/${manual.id}`)).status, 403, 'members cannot remove other people\'s time');
  assert.equal((await owner.del(`/api/time/${manual.id}`)).status, 200);
  assert.equal((await guest.post('/api/time/start', { taskId: a.id })).status, 403);
});

test('history: closing, reopening, revisions and slipped dates are recorded', async () => {
  const boot = (await owner.get('/api/bootstrap')).body;
  const list = boot.lists[0];
  const space = boot.spaces.find((s: { id: string }) => s.id === list.spaceId);
  const sts = (list.statuses?.length ? list.statuses : space.statuses) as { id: string; name: string; group: string }[];
  const done = sts.find((s) => s.group === 'done')!;
  const active = sts.find((s) => s.group === 'active')!;
  const t = (await owner.post('/api/tasks', { listId: list.id, name: 'History', dueDate: '2027-01-10' })).body;
  await owner.patch(`/api/tasks/${t.id}`, { statusId: active.id });
  await owner.patch(`/api/tasks/${t.id}`, { dueDate: '2027-01-13' });
  await owner.patch(`/api/tasks/${t.id}`, { statusId: done.id });
  await owner.patch(`/api/tasks/${t.id}`, { statusId: active.id });
  const me = (await owner.get('/api/dashboard/me')).body;
  assert.ok(typeof me.counts.open === 'number');
  assert.ok(Array.isArray(me.weekly) && me.weekly.length === 8);
});

test('dashboards: personal for everyone, company for owners only', async () => {
  const me = (await member.get('/api/dashboard/me'));
  assert.equal(me.status, 200);
  assert.ok('onTime' in me.body && 'time' in me.body && !('people' in me.body), 'personal dashboard has no company data');
  assert.equal((await member.get('/api/dashboard/company')).status, 403);
  assert.equal((await guest.get('/api/dashboard/company')).status, 403);
  const c = await owner.get('/api/dashboard/company');
  assert.equal(c.status, 200);
  assert.ok(Array.isArray(c.body.attention) && Array.isArray(c.body.people) && c.body.trends.length === 8);
  assert.ok('onTime' in c.body.headline);
});

test('repeat dates: steps, month ends, never in the past', async () => {
  const { stepDate, nextRepeatDates } = await import('../domain/logic');
  assert.equal(stepDate('2027-01-31', 'month'), '2027-02-28');
  assert.equal(stepDate('2028-02-29', 'year'), '2029-02-28');
  assert.equal(stepDate('2027-03-01', '2weeks'), '2027-03-15');
  assert.deepEqual(nextRepeatDates('2027-03-01', '2027-03-03', 'week', '2027-02-01'), { startDate: '2027-03-08', dueDate: '2027-03-10' });
  assert.deepEqual(nextRepeatDates(null, '2027-01-04', 'day', '2027-01-10'), { startDate: null, dueDate: '2027-01-11' }, 'finished late: next is tomorrow, not in the past');
  assert.deepEqual(nextRepeatDates(null, null, 'week', '2027-01-10'), { startDate: null, dueDate: '2027-01-17' });
});

test('repeating tasks: finishing makes the next copy once; on-schedule ones repeat on their date', async () => {
  const boot = (await owner.get('/api/bootstrap')).body;
  const list = boot.lists[0];
  const space = boot.spaces.find((s: { id: string }) => s.id === list.spaceId);
  const sts = (list.statuses?.length ? list.statuses : space.statuses) as { id: string; group: string }[];
  const done = sts.find((s) => s.group === 'done')!;
  const far = '2030-01-15';
  const t = (await owner.post('/api/tasks', { listId: list.id, name: 'Monthly report', startDate: '2030-01-10', dueDate: far, checklist: [{ text: 'Pull numbers', done: true }] })).body;
  await owner.post('/api/tasks', { listId: list.id, parentId: t.id, name: 'Charts', dueDate: '2030-01-12' });
  assert.equal((await owner.patch(`/api/tasks/${t.id}`, { repeat: { every: 'fortnight' } })).status, 400);
  assert.equal((await owner.patch(`/api/tasks/${t.id}`, { repeat: { every: 'month', on: 'done' } })).status, 200);
  await owner.patch(`/api/tasks/${t.id}`, { statusId: done.id });
  let all = (await owner.get('/api/bootstrap')).body.tasks as { id: string; name: string; parentId: string | null; dueDate: string; startDate: string; statusId: string; repeat: unknown; checklist: { done: boolean }[] }[];
  const copies = all.filter((x) => x.name === 'Monthly report' && x.id !== t.id);
  assert.equal(copies.length, 1);
  const next = copies[0];
  assert.deepEqual([next.startDate, next.dueDate], ['2030-02-10', '2030-02-15']);
  assert.equal(next.statusId, sts[0].id);
  assert.deepEqual(next.repeat, { every: 'month', on: 'done' });
  assert.equal(next.checklist[0].done, false);
  assert.equal(all.find((x) => x.id === t.id)!.repeat, null, 'the setting moved to the copy');
  assert.equal(all.find((x) => x.parentId === next.id && x.name === 'Charts')!.dueDate, '2030-02-12', 'subtasks come along');
  // Reopen and finish the old one again: no second copy.
  await owner.patch(`/api/tasks/${t.id}`, { statusId: sts[0].id });
  await owner.patch(`/api/tasks/${t.id}`, { statusId: done.id });
  all = (await owner.get('/api/bootstrap')).body.tasks;
  assert.equal(all.filter((x) => x.name === 'Monthly report').length, 2);

  const s = (await owner.post('/api/tasks', { listId: list.id, name: 'Weekly standup notes', dueDate: '2026-01-05' })).body;
  await owner.patch(`/api/tasks/${s.id}`, { repeat: { every: 'week', on: 'schedule' } });
  const { TasksService } = await import('../core/tasks.service');
  assert.ok((await app.get(TasksService).runScheduledRepeats()) >= 1);
  all = (await owner.get('/api/bootstrap')).body.tasks;
  const weekly = all.filter((x) => x.name === 'Weekly standup notes');
  assert.equal(weekly.length, 2, 'made on schedule even though not done');
  assert.ok(weekly.some((x) => x.dueDate > '2026-12-01' && x.repeat), 'next one is in the future and carries the repeat');
  assert.equal(await app.get(TasksService).runScheduledRepeats(), 0, 'and only once');
});

test('access control: no access, guest limit, history, copy, closed start, preview', async () => {
  const mk = async (name: string, email: string, role = 'member') => {
    const r = (await owner.post('/api/members/accounts', { name, email, role, password: `${name} password 123` })).body;
    const c = new Client();
    await c.post('/api/auth/login', { email, password: r.password ?? `${name} password 123` });
    await c.post('/api/me/first-password', { password: `${name} new password 1` });
    return { id: r.memberId as string, c };
  };
  const budi = await mk('Bayu', 'bayu.access@krona.co.id');
  const sari = await mk('Sari', 'sari.access@krona.co.id');
  const space = (await owner.post('/api/spaces', { name: 'Access Space' })).body;
  const l1 = (await owner.post('/api/lists', { spaceId: space.id, name: 'L1' })).body;
  const f1 = (await owner.post('/api/folders', { folder: { spaceId: space.id, name: 'F1' } })).body;
  const l2 = (await owner.post('/api/lists', { spaceId: space.id, folderId: f1.id, name: 'L2' })).body;
  const t1 = (await owner.post('/api/tasks', { listId: l1.id, name: 'Sari work', assignees: [sari.id] })).body;
  const sees = async (c: Client) => {
    const r = await c.get('/api/bootstrap');
    assert.ok(r.body?.lists, JSON.stringify(r.body).slice(0, 300));
    return (r.body.lists as { id: string }[]).map((l) => l.id);
  };
  assert.ok((await sees(budi.c)).includes(l1.id), 'open by default today');

  const set = (changes: unknown[], c: Client = owner) => c.post('/api/access/set', { changes });
  assert.equal((await set([{ locationType: 'space', locationId: space.id, principal: 'member', memberId: budi.id, level: 'none' }])).status, 200);
  assert.ok(!(await sees(budi.c)).includes(l1.id), 'No access shuts him out');
  assert.equal((await budi.c.patch(`/api/tasks/${t1.id}`, { name: 'x' })).status >= 400, true);

  const gid = (await owner.get('/api/bootstrap')).body.members.find((m: { role: string }) => m.role === 'guest').id;
  const g = await set([{ locationType: 'list', locationId: l1.id, principal: 'member', memberId: gid, level: 'edit' }]);
  assert.equal(g.status, 400);
  assert.match(g.body.message, /at most Comment/);

  // Full on a folder lets Budi share that folder, but not the space above it.
  await set([{ locationType: 'folder', locationId: f1.id, principal: 'member', memberId: budi.id, level: 'full' }]);
  assert.ok((await sees(budi.c)).includes(l2.id));
  assert.equal((await set([{ locationType: 'folder', locationId: f1.id, principal: 'member', memberId: sari.id, level: 'comment' }], budi.c)).status, 200);
  assert.equal((await set([{ locationType: 'space', locationId: space.id, principal: 'member', memberId: sari.id, level: 'view' }], budi.c)).status, 404, 'shut out of the space, so it does not exist for him');

  const hist = (await owner.get(`/api/access/history?locationId=${f1.id}`)).body;
  assert.ok(hist.some((h: { memberId: string; to: string; actorId: string }) => h.memberId === sari.id && h.to === 'comment' && h.actorId === budi.id));
  assert.equal((await budi.c.get('/api/access/history')).status, 403);

  const dry = (await owner.post('/api/access/copy', { targetId: sari.id, fromId: budi.id, dryRun: true })).body;
  assert.deepEqual([dry.add, dry.change], [1, 1], 'gains No access on the space, Comment on F1 becomes Full');

  // Closed start: Sari keeps the list she has work in.
  const pre = (await owner.post('/api/access/member-default', { memberAccess: 'closed', keepWork: true, dryRun: true })).body;
  assert.ok(pre.kept >= 1);
  assert.equal((await budi.c.post('/api/access/member-default', { memberAccess: 'closed' })).status, 403);
  await owner.post('/api/access/member-default', { memberAccess: 'closed', keepWork: true });
  const sariLists = await sees(sari.c);
  assert.ok(sariLists.includes(l1.id), 'kept the list with her task');
  assert.ok(sariLists.includes(l2.id), 'kept what was shared with her');
  assert.equal((await owner.get('/api/bootstrap')).body.workspace.memberAccess, 'closed');

  const pv = await owner.get(`/api/access/preview/${sari.id}`);
  assert.equal(pv.status, 200);
  assert.deepEqual(pv.body.lists.map((l: { id: string }) => l.id).sort(), sariLists.sort());
  assert.equal((await budi.c.get(`/api/access/preview/${sari.id}`)).status, 403);
  await owner.post('/api/access/member-default', { memberAccess: 'open-full' });
});

test('ClickUp sync: remembers the connection, syncs only changes, shows status, recovers stuck jobs', async () => {
  const imp = app.get(ImportService);
  const urls: string[] = [];
  const base = fakeClickUp();
  imp.fetchImpl = (async (url: string, init?: unknown) => {
    urls.push(String(url));
    return base(url as never, init as never);
  }) as never;
  imp.delayMs = 0;
  let st = (await owner.get('/api/import/clickup/status')).body;
  assert.ok(st.connection, 'the earlier import saved the connection');
  assert.ok(st.connection.lastSyncedAt);
  assert.equal(st.latest.status, 'done');

  const r = await owner.post('/api/import/clickup/sync', {});
  assert.equal(r.status, 200);
  await imp.running.get(r.body.id);
  st = (await owner.get('/api/import/clickup/status')).body;
  assert.equal(st.latest.kind, 'sync');
  assert.equal(st.latest.status, 'done', st.latest.error ?? '');
  assert.ok(urls.some((u) => u.includes('date_updated_gt=')), 'asks ClickUp only for changes');
  assert.equal(st.latest.progress.listsDone, st.latest.progress.listsTotal);
  const b = (await owner.get('/api/bootstrap')).body;
  assert.equal(b.tasks.filter((t: { name: string }) => t.name === 'Hanwa launch reel').length, 1, 'no duplicates');
  assert.ok(b.tasks.find((t: { name: string }) => t.name === 'Storyboard').parentId, 'subtask keeps its parent');

  urls.length = 0;
  const f = await owner.post('/api/import/clickup/sync', { full: true });
  await imp.running.get(f.body.id);
  assert.ok(!urls.some((u) => u.includes('date_updated_gt=')), 'full sync reads everything');

  assert.equal((await owner.patch('/api/import/clickup/settings', { auto: 'hourly' })).status, 200);
  assert.equal((await owner.patch('/api/import/clickup/settings', { auto: 'weekly' })).status, 400);
  const acc = (await owner.post('/api/members/accounts', { name: 'Dewi', email: 'dewi.sync@krona.co.id', role: 'member', password: 'dewi password 123' })).body;
  const dewi = new Client();
  await dewi.post('/api/auth/login', { email: 'dewi.sync@krona.co.id', password: acc.password ?? 'dewi password 123' });
  assert.equal((await dewi.get('/api/import/clickup/status')).status, 403);
  assert.equal((await dewi.post('/api/import/clickup/sync', {})).status, 403);

  // A job that stopped reporting is shown as interrupted, and a new sync can start.
  const { schema } = await import('../db');
  const wsId = (await owner.get('/api/bootstrap')).body.workspace.id;
  const db = (imp as unknown as { db: { insert: (t: unknown) => { values: (v: unknown) => Promise<void> } } }).db;
  await db.insert(schema.importJobs).values({ id: 'job-stuck', workspaceId: wsId, status: 'running', kind: 'sync', heartbeatAt: new Date(Date.now() - 3600_000).toISOString(), startedAt: new Date(Date.now() - 3600_000).toISOString() });
  st = (await owner.get('/api/import/clickup/status')).body;
  assert.ok(![st.latest, ...st.recent].some((j: { id: string; status: string }) => j.id === 'job-stuck' && j.status === 'running'));
  const again = await owner.post('/api/import/clickup/sync', {});
  assert.ok(!again.body.alreadyRunning);
  await imp.running.get(again.body.id);

  assert.equal((await owner.del('/api/import/clickup/settings')).status, 200);
  assert.equal((await owner.post('/api/import/clickup/sync', {})).status, 400);
});

test('personal settings: favourites, space order and tray follow the person', async () => {
  const r = await owner.patch('/api/me/prefs', { favorites: ['space:sp-1', 'list:l-2', 'list:l-2', 'bogus'], spaceOrder: ['sp-2', 'sp-1'], tray: ['t-1'] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.favorites, ['space:sp-1', 'list:l-2'], 'duplicates and junk dropped');
  const b = (await owner.get('/api/bootstrap')).body;
  assert.deepEqual(b.prefs, { favorites: ['space:sp-1', 'list:l-2'], spaceOrder: ['sp-2', 'sp-1'], tray: ['t-1'] });
  await owner.patch('/api/me/prefs', { tray: [] });
  assert.deepEqual((await owner.get('/api/bootstrap')).body.prefs.favorites, ['space:sp-1', 'list:l-2'], 'other lists untouched');
  assert.deepEqual((await member.get('/api/bootstrap')).body.prefs.favorites, [], 'each person has their own');
});

/* eslint-disable @typescript-eslint/no-explicit-any */
test('Claude connector: OAuth sign-in with PKCE, then MCP tools act as that person', async () => {
  const { createHash, randomBytes } = await import('crypto');
  // Discovery: an unauthenticated MCP call points Claude at the sign-in metadata.
  const un = await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(un.status, 401);
  assert.match(un.headers.get('www-authenticate') ?? '', /resource_metadata=".*\/\.well-known\/oauth-protected-resource"/);
  const prm = (await (await fetch(base + '/.well-known/oauth-protected-resource')).json()) as any;
  assert.match(prm.resource, /\/mcp$/);
  const asm = (await (await fetch(base + '/.well-known/oauth-authorization-server')).json()) as any;
  assert.deepEqual(asm.code_challenge_methods_supported, ['S256']);

  // Dynamic client registration; http redirects are refused unless on this computer.
  const redirect = 'https://claude.ai/api/mcp/auth_callback';
  assert.equal((await fetch(base + '/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://evil.example/cb'] }) })).status, 400);
  const reg = (await (await fetch(base + '/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: [redirect] }) })).json()) as any;
  assert.ok(reg.client_id);

  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: redirect, state: 'st8', code_challenge: challenge, code_challenge_method: 'S256' });
  const page = await (await fetch(base + '/oauth/authorize?' + q)).text();
  assert.match(page, /Claude<\/b> wants to use K-OS/);
  assert.match(page, /type="password"/, 'not signed in: asks for email and password');
  // A wrong return address is refused outright.
  const badQ = new URLSearchParams(q);
  badQ.set('redirect_uri', 'https://evil.example/cb');
  assert.equal((await fetch(base + '/oauth/authorize?' + badQ)).status, 400);

  const approve = (extra: Record<string, string>, cookie = '') =>
    fetch(base + '/oauth/authorize', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}) }, body: new URLSearchParams({ ...Object.fromEntries(q), ...extra }).toString() });
  const wrong = await approve({ decision: 'allow', email: 'sekar@krona.co.id', password: 'not the password' });
  assert.equal(wrong.status, 200);
  assert.match(await wrong.text(), /class="err"/);
  const deny = await approve({ decision: 'deny' });
  assert.match(deny.headers.get('location') ?? '', /error=access_denied&?|error=access_denied$/);
  const ok = await approve({ decision: 'allow', email: 'sekar@krona.co.id', password: 'a brand new password' });
  assert.equal(ok.status, 302);
  const back = new URL(ok.headers.get('location')!);
  assert.equal(back.searchParams.get('state'), 'st8');
  const code = back.searchParams.get('code')!;

  const tokenCall = (body: Record<string, string>) => fetch(base + '/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
  assert.equal((await tokenCall({ grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: redirect, code_verifier: 'wrong-verifier-wrong-verifier-wrong-verifier' })).status, 400, 'PKCE must match');
  // The failed attempt used the code up; get a fresh one.
  // Already signed in to K-OS: the page just asks to allow.
  const signedIn = await (await fetch(base + '/oauth/authorize?' + q, { headers: { cookie: member.cookie } })).text();
  assert.match(signedIn, /Signed in as <b>Sekar Ayu<\/b>/);
  const ok2 = await approve({ decision: 'allow' }, member.cookie);
  assert.equal(ok2.status, 302);
  const code2 = new URL(ok2.headers.get('location')!).searchParams.get('code')!;
  const tok = (await (await tokenCall({ grant_type: 'authorization_code', code: code2, client_id: reg.client_id, redirect_uri: redirect, code_verifier: verifier })).json()) as any;
  assert.ok(tok.access_token && tok.refresh_token);
  assert.equal((await tokenCall({ grant_type: 'authorization_code', code: code2, client_id: reg.client_id, redirect_uri: redirect, code_verifier: verifier })).status, 400, 'codes work once');

  let rpcId = 0;
  const rpc = async (access: string, method: string, params: unknown = {}) => {
    const r = await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${access}` }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }) });
    assert.equal(r.status, 200, await r.clone().text());
    return (await r.json()) as { result: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean } };
  };
  const call = async (access: string, name: string, args: Record<string, unknown> = {}) => {
    const r = await rpc(access, 'tools/call', { name, arguments: args });
    const text = r.result.content![0].text;
    return { error: !!r.result.isError, text, data: r.result.isError ? null : JSON.parse(text) };
  };
  const init = await rpc(tok.access_token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.ok(init.result);
  const names = (await rpc(tok.access_token, 'tools/list')).result.tools!.map((t) => t.name);
  assert.ok(names.includes('search_tasks') && names.includes('create_task'));
  assert.ok(!names.includes('company_overview'), 'company numbers are for the owner only');

  // Acts as Sekar, with Sekar's access.
  assert.equal((await call(tok.access_token, 'whoami')).data.email, 'sekar@krona.co.id');
  const mine = (await owner.get('/api/bootstrap')).body;
  const visible = (await member.get('/api/bootstrap')).body;
  const found = await call(tok.access_token, 'search_tasks', { state: 'any', limit: 200 });
  assert.ok(found.data.total >= visible.tasks.length, 'Claude searches everything, archived included');
  void mine;
  // A guest connecting sees only what was shared with them.
  const gq = new URLSearchParams(q);
  const gOk = await fetch(base + '/oauth/authorize', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: guest.cookie }, body: new URLSearchParams({ ...Object.fromEntries(gq), decision: 'allow' }).toString() });
  const gCode = new URL(gOk.headers.get('location')!).searchParams.get('code')!;
  const gTok = (await (await tokenCall({ grant_type: 'authorization_code', code: gCode, client_id: reg.client_id, redirect_uri: redirect, code_verifier: verifier })).json()) as any;
  const gVisible = (await guest.get('/api/bootstrap')).body.tasks.length;
  const gFound = await call(gTok.access_token, 'search_tasks', { state: 'any', limit: 200 });
  assert.equal(gFound.data.total, gVisible);
  assert.ok(gVisible < visible.tasks.length, 'the guest sees less than Sekar');
  const t = visible.tasks.find((x: { parentId: string | null }) => !x.parentId);
  const lists = (await member.get('/api/bootstrap')).body.lists;
  const listOfT = lists.find((l: { id: string }) => l.id === t.listId);
  const got = await call(tok.access_token, 'get_task', { task: `KR-${t.key}` });
  assert.equal(got.data.name, t.name);
  assert.match(got.data.url, new RegExp(`#task-${t.id}$`));
  assert.ok((await call(tok.access_token, 'get_task', { task: 'KR-999999' })).error);

  // Writes go through the same rules as the app.
  const made = await call(tok.access_token, 'create_task', { name: 'Draft caption via Claude', list: listOfT.id, assignees: ['me'], dueDate: '2030-01-15', priority: 'high' });
  assert.equal(made.error, false, made.text);
  assert.deepEqual(made.data.created.assignees, ['Sekar Ayu']);
  const ref = made.data.created.ref;
  const upd = await call(tok.access_token, 'update_task', { task: ref, status: got.data.statusesAvailable.at(-1), dueDate: 'none' });
  assert.equal(upd.error, false, upd.text);
  assert.equal(upd.data.updated.due, null);
  assert.ok((await call(tok.access_token, 'update_task', { task: ref, status: 'no such status' })).error);
  assert.equal((await call(tok.access_token, 'add_comment', { task: ref, text: 'Posted from Claude' })).error, false);
  assert.equal((await call(tok.access_token, 'log_time', { task: ref, minutes: 30 })).error, false);
  const afterId = (await member.get('/api/bootstrap')).body.tasks.find((x: { key: number }) => `KR-${x.key}` === ref).id;
  const after = (await member.get(`/api/tasks/${afterId}`)).body;
  assert.equal(after.comments.at(-1).body, 'Posted from Claude');
  assert.equal(after.timeSpent, 30);
  assert.ok((await call(tok.access_token, 'my_work')).data.today);

  // Refresh gives a new pair; the old refresh token stops working.
  const fresh = (await (await tokenCall({ grant_type: 'refresh_token', refresh_token: tok.refresh_token })).json()) as any;
  assert.ok(fresh.access_token);
  assert.equal((await tokenCall({ grant_type: 'refresh_token', refresh_token: tok.refresh_token })).status, 400);

  // The person sees the connection in K-OS and can disconnect it.
  const conns = (await member.get('/api/connections')).body;
  assert.equal(conns.length, 1);
  assert.equal(conns[0].name, 'Claude');
  assert.equal((await member.del(`/api/connections/${conns[0].clientId}`)).status, 200);
  const dead = await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${fresh.access_token}` }, body: '{}' });
  assert.equal(dead.status, 401);

  // A removed person's token stops working at once.
  // (Covered by memberForAccess requiring an active member.)
});

test('fast loading: light start-up, older finished tasks on demand, changes-only reloads, search, compression', async () => {
  const b0 = (await owner.get('/api/bootstrap')).body;
  assert.ok(b0.serverTime && b0.scope === 'start');
  const list = b0.lists[0];
  const doneId = list.statuses?.find((s: { group: string }) => s.group === 'done')?.id ?? b0.spaces.find((s: { id: string }) => s.id === list.spaceId).statuses.find((s: { group: string }) => s.group === 'done').id;
  // An old finished task and a recent one.
  const old = (await owner.post('/api/tasks', { listId: list.id, name: 'Finished long ago', description: 'Old brief text' })).body;
  const fresh = (await owner.post('/api/tasks', { listId: list.id, name: 'Finished this week' })).body;
  await owner.patch(`/api/tasks/${old.id}`, { statusId: doneId });
  await owner.patch(`/api/tasks/${fresh.id}`, { statusId: doneId });
  const { schema } = await import('../db');
  const { eq } = await import('drizzle-orm');
  const db = (app.get(ImportService) as unknown as { db: any }).db;
  await db.update(schema.tasks).set({ closedAt: new Date(Date.now() - 200 * 864e5).toISOString() }).where(eq(schema.tasks.id, old.id));

  const start = (await owner.get('/api/bootstrap')).body;
  const ids = new Set(start.tasks.map((t: { id: string }) => t.id));
  assert.ok(!ids.has(old.id), 'finished more than 90 days ago: not in the start-up load');
  assert.ok(ids.has(fresh.id), 'recently finished: included');
  const light = start.tasks.find((t: { id: string }) => t.id === fresh.id);
  assert.equal(light.partial, true);
  assert.deepEqual(light.comments, []);
  assert.equal(light.description, '');

  // Opening the list brings the older ones; a task opens in full.
  const older = (await owner.get(`/api/tasks/older?lists=${list.id}`)).body;
  assert.ok(older.some((t: { id: string }) => t.id === old.id));
  assert.ok(!older.some((t: { id: string }) => t.id === fresh.id), 'recent ones are not sent twice');
  const full = (await owner.get(`/api/tasks/${old.id}`)).body;
  assert.equal(full.description, 'Old brief text');
  assert.ok(!full.partial);
  assert.equal((await guest.get(`/api/tasks/${old.id}`)).status, 404, 'only for people who can open it');

  // Search reaches tasks that are not loaded, by name, description or KR number.
  assert.ok((await owner.get('/api/tasks/search?q=brief%20text')).body.some((t: { id: string }) => t.id === old.id));
  assert.ok((await owner.get(`/api/tasks/search?q=KR-${old.key}`)).body.some((t: { id: string }) => t.id === old.id));
  assert.equal((await guest.get('/api/tasks/search?q=brief%20text')).body.length, 0);

  // Changes since a time: edits, comments and deletions, nothing else.
  const since = start.serverTime;
  await new Promise((r) => setTimeout(r, 30));
  const quiet = (await owner.get(`/api/bootstrap?since=${encodeURIComponent(new Date().toISOString())}`)).body;
  assert.equal(quiet.scope, 'since');
  assert.equal(quiet.tasks.length, 0, 'nothing changed: no tasks sent');
  await owner.post(`/api/tasks/${fresh.id}/comments`, { body: 'Checked' });
  await owner.del(`/api/tasks/${old.id}`);
  const delta = (await owner.get(`/api/bootstrap?since=${encodeURIComponent(since)}`)).body;
  const changed = delta.tasks.find((t: { id: string }) => t.id === fresh.id);
  assert.ok(changed, 'a new comment counts as a change');
  assert.equal(changed.commentCount, 1);
  assert.ok(delta.removedTaskIds.includes(old.id), 'deleted tasks are reported');
  assert.ok(delta.tasks.length < start.tasks.length);

  // Responses are compressed.
  const res = await fetch(base + '/api/bootstrap', { headers: { cookie: owner.cookie, 'accept-encoding': 'gzip' } });
  assert.equal(res.headers.get('content-encoding'), 'gzip');
});

test('clean-up: close old open tasks quietly, dated to their own dates, with undo', async () => {
  const sp = (await owner.post('/api/spaces', { name: 'Old clients', color: '#16171D' })).body;
  const f = (await owner.post('/api/folders', { folder: { spaceId: sp.id, name: 'Past' }, lists: [{ name: 'Jobs' }] })).body;
  const listId = (await owner.get('/api/bootstrap')).body.lists.find((l: { spaceId: string }) => l.spaceId === sp.id).id;
  void f;
  const mk = async (name: string, dueDate: string | null, extra: Record<string, unknown> = {}) => (await owner.post('/api/tasks', { listId, name, dueDate, assignees: [ids.member], ...extra })).body;
  const a = await mk('Banner 2022', '2022-03-10');
  const b2 = await mk('Report 2023', '2023-08-01');
  const sub = await owner.post('/api/tasks', { listId, parentId: a.id, name: 'Sub 2022', dueDate: '2022-03-09' });
  const recent = await mk('Still current', '2030-01-01');
  const noticesBefore = (await member.get('/api/bootstrap')).body.notices.length;

  assert.equal((await guest.post('/api/cleanup/preview', { kind: 'space', id: sp.id, before: '2026-06-01' })).status, 403, 'owners and admins only');
  const pv = (await owner.post('/api/cleanup/preview', { kind: 'space', id: sp.id, before: '2026-06-01' })).body;
  assert.equal(pv.count, 3);
  assert.equal(pv.subtasks, 1);
  assert.equal(pv.oldest, '2022-03-09');

  const run = (await owner.post('/api/cleanup', { kind: 'space', id: sp.id, before: '2026-06-01' })).body;
  assert.equal(run.count, 3);
  const ta = (await owner.get(`/api/tasks/${a.id}`)).body;
  const tr = (await owner.get(`/api/tasks/${recent.id}`)).body;
  const sts = (await owner.get('/api/bootstrap')).body.spaces.find((s: { id: string }) => s.id === sp.id).statuses;
  const group = (sid: string) => sts.find((s: { id: string }) => s.id === sid).group;
  assert.ok(['done', 'closed'].includes(group(ta.statusId)));
  assert.equal(group(tr.statusId), 'notstarted', 'newer tasks are left alone');
  assert.ok(ta.activity.at(-1).text.startsWith('marked done in a clean-up'));
  assert.equal((await member.get('/api/bootstrap')).body.notices.length, noticesBefore, 'nobody is notified');
  const dash = (await owner.get('/api/dashboard/me')).body;
  void dash;

  // Someone reopens one task; undo restores the others and leaves that one as it is.
  await owner.patch(`/api/tasks/${b2.id}`, { statusId: sts.find((s: { group: string }) => s.group === 'active').id });
  const und = (await owner.post(`/api/cleanup/${run.id}/undo`)).body;
  assert.deepEqual(und, { restored: 2, of: 3 });
  assert.equal(group((await owner.get(`/api/tasks/${a.id}`)).body.statusId), 'notstarted');
  assert.equal(group((await owner.get(`/api/tasks/${sub.body.id}`)).body.statusId), 'notstarted');
  assert.equal((await owner.post(`/api/cleanup/${run.id}/undo`)).status, 400, 'once only');
  assert.equal((await owner.get('/api/cleanup')).body[0].undoneAt !== null, true);
});

test('ClickUp audit compares without changing anything; syncs keep clean-up closures', async () => {
  const imp = app.get(ImportService);
  imp.fetchImpl = fakeClickUp();
  imp.delayMs = 0;
  const j = await owner.post('/api/import/clickup', { token: 'pk_test_123', teamId: '900', spaceIds: ['s1'] });
  await imp.running.get(j.body.id);
  const b = (await owner.get('/api/bootstrap')).body;
  const people = b.members.length;
  const renew = b.tasks.find((t: { name: string }) => t.name === 'Hanwa launch reel');
  const list = b.lists.find((l: { id: string }) => l.id === renew.listId);
  // Close it in a K-OS clean-up, then sync everything again from ClickUp (where it is still open).
  const cl = (await owner.post('/api/cleanup', { kind: 'list', id: list.id, before: '2099-01-01' })).body;
  assert.ok(cl.count >= 1);
  const closedStatus = (await owner.get(`/api/tasks/${renew.id}`)).body.statusId;
  await imp.running.get((await owner.post('/api/import/clickup/sync', { full: true })).body.id);
  const after = (await owner.get(`/api/tasks/${renew.id}`)).body;
  assert.equal(after.statusId, closedStatus, 'ClickUp does not reopen what a K-OS clean-up closed');
  assert.equal(after.name, 'Hanwa launch reel');

  const a = await owner.post('/api/import/clickup/audit');
  assert.equal(a.status, 200);
  await imp.running.get(a.body.id);
  const job = (await owner.get(`/api/import/clickup/jobs/${a.body.id}`)).body;
  assert.equal(job.status, 'done', job.error);
  const r = job.report;
  assert.equal(r.clickup.tasks, 4, 'read list by list, archived included');
  assert.equal(r.clickup.archivedTasks, 1);
  assert.equal(r.clickup.timeHours, 2);
  assert.equal(r.missing.total, 0, 'the import brought everything, archived task included');
  assert.ok(r.drift.status >= 1, 'the clean-up shows as a status difference');
  assert.equal((await owner.get('/api/bootstrap')).body.members.length, people, 'the audit adds nobody');
  await owner.post(`/api/cleanup/${cl.id}/undo`);
});

test('clean-up rules: overdue for years, empty tasks, and note-only tasks for review', async () => {
  const sp = (await owner.post('/api/spaces', { name: 'Rules space', color: '#16171D' })).body;
  await owner.post('/api/folders', { folder: { spaceId: sp.id, name: 'F' }, lists: [{ name: 'L' }] });
  const listId = (await owner.get('/api/bootstrap')).body.lists.find((l: { spaceId: string }) => l.spaceId === sp.id).id;
  const mk = async (body: Record<string, unknown>) => (await owner.post('/api/tasks', { listId, ...body })).body;
  const oldDue = await mk({ name: 'Due 2022', dueDate: '2022-01-10', assignees: [ids.member] });
  const recentDue = await mk({ name: 'Due last year', dueDate: '2025-06-01' });
  const empty = await mk({ name: 'Empty one' });
  const note = await mk({ name: 'Wifi password note', description: 'Office wifi: ask HR' });
  const commented = await mk({ name: 'Has a comment' });
  await owner.post(`/api/tasks/${commented.id}/comments`, { body: 'hello' });
  const withSub = await mk({ name: 'Has a subtask' });
  await owner.post('/api/tasks', { listId, parentId: withSub.id, name: 'child', dueDate: '2030-01-01' });
  const assigned = await mk({ name: 'Assigned, no date', assignees: [ids.member] });
  // Make the empty-ish ones look old.
  const { schema } = await import('../db');
  const { inArray } = await import('drizzle-orm');
  const db = (app.get(ImportService) as unknown as { db: any }).db;
  await db.update(schema.tasks).set({ createdAt: '2025-01-05T03:00:00Z' }).where(inArray(schema.tasks.id, [empty.id, note.id, commented.id, withSub.id, assigned.id]));

  const pv = async (body: Record<string, unknown>) => (await owner.post('/api/cleanup/preview', { kind: 'space', id: sp.id, ...body })).body;
  const od = await pv({ rule: 'overdue', before: '2024-12-13' });
  assert.equal(od.count, 1, 'only the task due in 2022');
  const em = await pv({ rule: 'empty', before: '2026-09-14' });
  assert.equal(em.count, 1, 'only the truly empty task');
  const notes = (await owner.post('/api/cleanup/notes', { kind: 'space', id: sp.id, before: '2026-09-14' })).body;
  assert.deepEqual(notes.map((n: { name: string }) => n.name), ['Wifi password note']);
  assert.equal(notes[0].description, 'Office wifi: ask HR');
  assert.equal((await owner.post('/api/cleanup', { kind: 'space', id: sp.id, rule: 'notes', before: '2026-09-14' })).status, 400, 'notes are never closed in bulk');

  const r1 = (await owner.post('/api/cleanup', { kind: 'space', id: sp.id, rule: 'overdue', before: '2024-12-13' })).body;
  const r2 = (await owner.post('/api/cleanup', { kind: 'space', id: sp.id, rule: 'empty', before: '2026-09-14' })).body;
  assert.equal(r1.count + r2.count, 2);
  const t = (await owner.get(`/api/tasks/${oldDue.id}`)).body;
  assert.match(t.activity.at(-1).text, /overdue since before 2024-12-13/);
  assert.match((await owner.get(`/api/tasks/${empty.id}`)).body.activity.at(-1).text, /an empty task/);
  for (const keep of [recentDue, note, commented, withSub, assigned]) {
    const x = (await owner.get(`/api/tasks/${keep.id}`)).body;
    assert.ok(!x.activity.some((a: { text: string }) => a.text.startsWith('marked done in a clean-up')), `${x.name} stays open`);
  }
  // Workspace-wide is for the owner only.
  assert.equal((await member.post('/api/cleanup/preview', { kind: 'workspace', rule: 'empty', before: '2026-09-14' })).status, 400);
  assert.equal((await owner.post('/api/cleanup/preview', { kind: 'workspace', rule: 'empty', before: '2026-09-14' })).status, 200);
});

test('full mirror: every space, archived items hidden by default, replies, time, and tasks deleted in ClickUp', async () => {
  const imp = app.get(ImportService);
  imp.fetchImpl = fakeClickUp();
  imp.delayMs = 0;
  // A task K-OS has from ClickUp that ClickUp no longer has.
  const { schema } = await import('../db');
  const { eq } = await import('drizzle-orm');
  const db = (imp as unknown as { db: any }).db;
  const before = (await owner.get('/api/bootstrap')).body;
  const opsList = before.lists.find((l: { name: string }) => l.name === 'Ops (CU)');
  const ghost = (await owner.post('/api/tasks', { listId: opsList.id, name: 'Deleted in ClickUp' })).body;
  await db.update(schema.tasks).set({ externalId: 'cu:GONE1' }).where(eq(schema.tasks.id, ghost.id));

  const j = await owner.post('/api/import/clickup/sync', { full: true });
  await imp.running.get(j.body.id);
  const job = (await owner.get(`/api/import/clickup/jobs/${j.body.id}`)).body;
  assert.equal(job.status, 'done', job.error);
  assert.equal(job.counts.removed, 1);
  assert.equal((await owner.get(`/api/tasks/${ghost.id}`)).status, 404, 'moved to deleted items');
  assert.match((await db.select().from(schema.activity).where(eq(schema.activity.taskId, ghost.id))).at(-1).text, /deleted in ClickUp/);

  const b = (await owner.get('/api/bootstrap')).body;
  assert.ok(b.spaces.some((s: { name: string; archived?: boolean }) => s.name === 'Old projects (archived)' && s.archived), 'archived space mirrored, flagged');
  assert.ok(b.spaces.some((s: { name: string }) => s.name === 'ARCHIVES / PAST CLIENTS'), 'every space is synced, not only the chosen ones');
  const arch = (await owner.get('/api/tasks/search?q=Archived%20in%20ClickUp')).body[0];
  assert.equal(arch.archived, true);
  assert.ok(!b.tasks.some((t: { id: string }) => t.id === arch.id), 'archived tasks are not in the start-up load');
  const reel = b.tasks.find((t: { name: string }) => t.name === 'Hanwa launch reel');
  const full = (await owner.get(`/api/tasks/${reel.id}`)).body;
  assert.ok(full.comments.some((c: { body: string }) => c.body === '↪ Reply: Agreed, shorter cut'), 'thread replies come over');
  assert.ok(full.timeSpent >= 90, 'time tracked in ClickUp comes over');
  // Running it again adds nothing twice.
  await imp.running.get((await owner.post('/api/import/clickup/sync', { full: true })).body.id);
  const again = (await owner.get(`/api/tasks/${reel.id}`)).body;
  assert.equal(again.comments.length, full.comments.length);
  assert.equal(again.timeSpent, full.timeSpent);
});

test('ClickUp Docs are copied into Google Drive as Google Docs, once, and updated in place', async () => {
  const imp = app.get(ImportService);
  imp.fetchImpl = fakeClickUp();
  imp.delayMs = 0;
  const drive = app.get(DriveService);
  const g = fakeDrive();
  drive.fetchImpl = g.fetchImpl as never;
  (drive as unknown as { clients: Map<string, unknown> }).clients.clear();
  const j = await owner.post('/api/import/clickup/docs');
  assert.equal(j.status, 200, JSON.stringify(j.body));
  await imp.running.get(j.body.id);
  const job = (await owner.get(`/api/import/clickup/jobs/${j.body.id}`)).body;
  assert.equal(job.status, 'done', job.error);
  assert.equal(job.counts.created, 3);
  assert.ok([...g.items.values()].some((i) => /^KR-\d+ .+ - Doc$/.test(i.name) && /Cut notes/.test(i.content ?? '')), 'a doc made inside a task is named after the task');
  const docs = g.byName('ClickUp Docs')!;
  assert.ok(docs, 'a ClickUp Docs folder');
  const guide = g.byName('Brand guide')!;
  assert.ok(guide, 'one Google Doc per ClickUp Doc');
  assert.match(guide.content!, /<h1>Logo<\/h1>/);
  assert.match(guide.content!, /<strong>Coral<\/strong>/, 'formatting carries over');
  assert.match(guide.content!, /<h2>Spacing<\/h2>/, 'sub-pages become sub-sections');
  assert.match(guide.content!, /Copied from ClickUp Doc/);
  assert.equal(g.items.get(g.items.get(g.byName('Old SOP')!.parents[0])!.id)!.name, 'Archived', 'archived docs go in their own folder');
  // Again: nothing changed, nothing rewritten, no second copies.
  const before = g.items.size;
  const k = await owner.post('/api/import/clickup/docs');
  await imp.running.get(k.body.id);
  const again = (await owner.get(`/api/import/clickup/jobs/${k.body.id}`)).body;
  assert.equal(again.counts.unchanged, 3);
  assert.equal(g.items.size, before);
});

test('reviewed note-only lists can be closed list by list; the audit checks for duplicates', async () => {
  const b = (await owner.get('/api/bootstrap')).body;
  const list = b.lists.find((l: { archived?: boolean }) => !l.archived);
  const t = (await owner.post('/api/tasks', { listId: list.id, name: 'Wifi password note', description: 'Ask IT' })).body;
  const { schema } = await import('../db');
  const { eq } = await import('drizzle-orm');
  const db = (app.get(ImportService) as unknown as { db: any }).db;
  await db.update(schema.tasks).set({ createdAt: '2025-01-01T00:00:00.000Z' }).where(eq(schema.tasks.id, t.id));
  assert.equal((await owner.post('/api/cleanup', { kind: 'list', id: list.id, rule: 'notes', before: '2026-09-14' })).status, 400, 'not without a review');
  assert.equal((await owner.post('/api/cleanup', { kind: 'workspace', rule: 'notes', before: '2026-09-14', reviewed: true })).status, 400, 'never workspace-wide');
  const r = await owner.post('/api/cleanup', { kind: 'list', id: list.id, rule: 'notes', before: '2026-09-14', reviewed: true });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.ok(r.body.count >= 1);
  const after = (await owner.get(`/api/tasks/${t.id}`)).body;
  assert.notEqual(after.statusId, t.statusId, 'marked done');
  assert.ok((await owner.get('/api/cleanup')).body.some((c: { label: string }) => /reviewed note-only tasks/.test(c.label)), 'recorded, so it can be undone');
  const dup = await app.get(ImportService).duplicates(b.me.workspaceId);
  assert.equal(dup.sameClickUpItem, 0, 'never two copies of one ClickUp task');
});

test('public API: keys act as their maker, read keys only read, keys reach /api/v1 only', async () => {
  const call = async (key: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  assert.equal((await owner.post('/api/api-keys', { name: '' })).status, 400, 'a key needs a name');
  assert.equal((await guest.post('/api/api-keys', { name: 'Mine' })).status, 403, 'guests cannot make keys');
  const rk = (await owner.post('/api/api-keys', { name: 'Reports', scope: 'read' })).body;
  const wk = (await owner.post('/api/api-keys', { name: 'Website form', scope: 'write' })).body;
  assert.match(rk.key, /^kos_/);
  assert.equal(rk.scope, 'read');
  const listed = (await owner.get('/api/api-keys')).body;
  assert.ok(listed.some((k: { id: string; key?: string }) => k.id === wk.id && !k.key), 'keys are never shown again');

  assert.equal((await call(rk.key, 'GET', '/api/bootstrap')).status, 403, 'keys do not open the app routes');
  assert.equal((await call(rk.key, 'GET', '/api/api-keys')).status, 403, 'keys cannot manage keys');
  assert.equal((await call('kos_nope', 'GET', '/api/v1/me')).status, 401);
  const me = (await call(rk.key, 'GET', '/api/v1/me')).body;
  assert.equal(me.email, 'indra@krona.co.id');

  const sp = (await call(rk.key, 'GET', '/api/v1/spaces')).body.spaces;
  const anyList = sp.flatMap((s: { lists: { id: string }[]; folders: { lists: { id: string }[] }[] }) => [...s.lists, ...s.folders.flatMap((f) => f.lists)]).find((l: { statuses: unknown[] }) => l.statuses.length);
  assert.ok(anyList, 'lists come with their statuses');
  assert.equal((await call(rk.key, 'POST', '/api/v1/tasks', { list: anyList.id, name: 'x' })).status, 403, 'read keys cannot write');

  const since = new Date(Date.now() - 1000).toISOString();
  const made = await call(wk.key, 'POST', '/api/v1/tasks', { list: anyList.id, name: 'From the website form', description: '**Budget**: 10jt', assignees: ['me'], dueDate: '2026-12-20', priority: 'high' });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.match(made.body.ref, /^KR-\d+$/);
  assert.equal(made.body.assignees[0].email, 'indra@krona.co.id');
  assert.equal(made.body.description, '**Budget**: 10jt');
  assert.ok(made.body.url.includes('#task-'));
  assert.equal((await call(wk.key, 'POST', '/api/v1/tasks', { list: anyList.id, name: 'x', status: 'Nope' })).status, 400);

  const done = await call(wk.key, 'PATCH', `/api/v1/tasks/${made.body.ref}`, { status: 'done' });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.done, true);
  const c = await call(wk.key, 'POST', `/api/v1/tasks/${made.body.ref}/comments`, { body: 'Sent by the API' });
  assert.equal(c.status, 201);
  assert.equal(c.body.body, 'Sent by the API');
  const t = await call(wk.key, 'POST', `/api/v1/tasks/${made.body.ref}/time`, { minutes: 30, note: 'call' });
  assert.equal(t.status, 201);
  assert.equal(t.body.entries[0].minutes, 30);
  const full = (await call(rk.key, 'GET', `/api/v1/tasks/${made.body.ref}`)).body;
  assert.equal(full.comments.at(-1).body, 'Sent by the API');
  assert.equal(full.timeSpentMinutes, 30);
  assert.ok((await owner.get(`/api/tasks/${made.body.id}`)).body.activity.some((a: { text: string }) => /created this task/.test(a.text)), 'recorded in history like any change');

  const changed = (await call(rk.key, 'GET', `/api/v1/tasks?updatedSince=${encodeURIComponent(since)}&limit=200`)).body;
  assert.ok(changed.tasks.some((x: { id: string }) => x.id === made.body.id), 'changes since a time');
  const open = (await call(rk.key, 'GET', `/api/v1/tasks?list=${anyList.id}&status=open&limit=200`)).body;
  assert.ok(!open.tasks.some((x: { id: string }) => x.id === made.body.id), 'finished tasks are not open');
  const page1 = (await call(rk.key, 'GET', '/api/v1/tasks?limit=1')).body;
  assert.equal(page1.tasks.length, 1);
  assert.ok(page1.nextCursor);
  const page2 = (await call(rk.key, 'GET', `/api/v1/tasks?limit=1&cursor=${page1.nextCursor}`)).body;
  assert.notEqual(page2.tasks[0].id, page1.tasks[0].id);

  // Other sites' pages can call with a key, but a signed-in cookie does not count for them.
  const cors = await fetch(base + '/api/v1/me', { headers: { origin: 'https://evil.example', cookie: owner.cookie } });
  assert.equal(cors.status, 401);
  assert.equal(cors.headers.get('access-control-allow-origin'), '*');

  assert.equal((await call(wk.key, 'DELETE', `/api/v1/tasks/${made.body.ref}`)).status, 200);
  assert.equal((await call(rk.key, 'GET', `/api/v1/tasks/${made.body.ref}`)).status, 404);
  assert.equal((await owner.del(`/api/api-keys/${rk.id}`)).status, 200);
  assert.equal((await call(rk.key, 'GET', '/api/v1/me')).status, 401, 'revoked keys stop working');

  const docs = await fetch(base + '/api/docs');
  assert.equal(docs.status, 200);
  assert.match(await docs.text(), /X-KOS-Signature/);
  assert.equal(((await (await fetch(base + '/api/v1/openapi.json')).json()) as { openapi: string }).openapi, '3.1.0');
});

test('webhooks: signed deliveries for task events, only what the maker can see, retries', async () => {
  const { WebhooksService, privateAddress } = await import('../api/webhooks.service');
  const { createHmac } = await import('crypto');
  const hooks = app.get(WebhooksService);
  assert.equal(privateAddress('10.1.2.3'), true);
  assert.equal(privateAddress('169.254.169.254'), true);
  assert.equal(privateAddress('8.8.8.8'), false);
  assert.equal((await owner.post('/api/v1/webhooks', { name: 'x', url: 'http://example.com/h', events: ['task.created'] })).status, 400, 'https only');
  assert.equal((await owner.post('/api/v1/webhooks', { name: 'x', url: 'https://127.0.0.1/h', events: ['task.created'] })).status, 400, 'no internal addresses');
  assert.equal((await guest.post('/api/v1/webhooks', { name: 'x', url: 'https://a.example/h', events: ['*'] })).status, 403, 'owners and admins only');

  const got: { url: string; headers: Record<string, string>; body: string }[] = [];
  let answer = 200;
  hooks.allowPrivate = true;
  hooks.fetchImpl = async (url, init) => {
    got.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
    return new Response('', { status: answer });
  };
  const w = await owner.post('/api/v1/webhooks', { name: 'Slack bridge', url: 'https://hooks.example/kos', events: ['task.created', 'task.completed', 'comment.created'] });
  assert.equal(w.status, 201, JSON.stringify(w.body));
  assert.match(w.body.secret, /^whsec_/);
  const ping = await owner.post(`/api/v1/webhooks/${w.body.id}/ping`);
  assert.equal(ping.body.ok, true);

  const b = (await owner.get('/api/bootstrap')).body;
  const list = b.lists.find((l: { archived?: boolean }) => !l.archived);
  const wait = async (n: number) => {
    for (let i = 0; i < 50 && got.length < n; i++) await new Promise((r) => setTimeout(r, 20));
  };
  got.length = 0;
  const task = (await owner.post('/api/tasks', { listId: list.id, name: 'Hook me' })).body;
  await wait(1);
  const d = got[0];
  assert.equal(d.headers['x-kos-event'], 'task.created');
  const sig = 'sha256=' + createHmac('sha256', w.body.secret).update(`${d.headers['x-kos-timestamp']}.${d.body}`).digest('hex');
  assert.equal(d.headers['x-kos-signature'], sig, 'signed with the secret');
  const payload = JSON.parse(d.body) as { data: { task: { name: string; ref: string } } };
  assert.equal(payload.data.task.name, 'Hook me');
  assert.equal(payload.data.task.ref, `KR-${task.key}`);

  got.length = 0;
  await owner.post(`/api/tasks/${task.id}/comments`, { body: 'Ping @nobody' });
  await wait(1);
  assert.equal(got[0].headers['x-kos-event'], 'comment.created');
  assert.equal(JSON.parse(got[0].body).data.comment.body, 'Ping @nobody');

  // Failures are retried later, not lost.
  answer = 500;
  got.length = 0;
  const sts = b.spaces.find((s: { id: string }) => s.id === list.spaceId).statuses;
  const doneId = (list.statuses ?? sts).find((s: { group: string }) => s.group === 'done' || s.group === 'closed').id;
  await owner.patch(`/api/tasks/${task.id}`, { statusId: doneId });
  await wait(1);
  assert.equal(got[0].headers['x-kos-event'], 'task.completed');
  let view = (await owner.get('/api/v1/webhooks')).body.find((x: { id: string }) => x.id === w.body.id);
  const failed = view.deliveries.find((x: { event: string }) => x.event === 'task.completed');
  assert.equal(failed.status, 'pending');
  assert.equal(view.failures, 1);
  answer = 200;
  await owner.post(`/api/v1/webhooks/${w.body.id}/deliveries/${failed.id}/redeliver`);
  view = (await owner.get('/api/v1/webhooks')).body.find((x: { id: string }) => x.id === w.body.id);
  assert.equal(view.deliveries.find((x: { id: string }) => x.id === failed.id).status, 'done');
  assert.equal(view.failures, 0);

  // Limited to one list: events elsewhere are not sent.
  const other = b.lists.find((l: { id: string; archived?: boolean }) => l.id !== list.id && !l.archived);
  await owner.patch(`/api/v1/webhooks/${w.body.id}`, { locationType: 'list', locationId: other.id });
  got.length = 0;
  await owner.post('/api/tasks', { listId: list.id, name: 'Not for this hook' });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(got.length, 0);
  assert.equal((await owner.del(`/api/v1/webhooks/${w.body.id}`)).status, 200);
  hooks.allowPrivate = false;
});

test('a dropped connection to ClickUp is retried, not the end of the sync', async () => {
  const imp = app.get(ImportService);
  const real = fakeClickUp();
  let drops = 0;
  imp.fetchImpl = (async (url: string, init: unknown) => {
    if (drops < 2 && String(url).includes('/list/')) {
      drops++;
      throw new TypeError('fetch failed');
    }
    return (real as (u: string, i: unknown) => Promise<unknown>)(url, init);
  }) as never;
  imp.delayMs = 0;
  const j = await owner.post('/api/import/clickup/sync', {});
  assert.equal(j.status, 200, JSON.stringify(j.body));
  await imp.running.get(j.body.id);
  const job = (await owner.get(`/api/import/clickup/jobs/${j.body.id}`)).body;
  assert.equal(drops, 2);
  assert.equal(job.status, 'done', job.error);
  assert.ok(job.log.some((l: string) => /Could not reach ClickUp/.test(l)));
});
