import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Query, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage, memoryStorage } from 'multer';
import type { Request, Response } from 'express';
import { Me, Public, bad, fail, str, type MemberRow } from './core/base';
import { AuthService, COOKIE, tokenHash } from './core/auth.service';
import { PeopleService } from './core/people.service';
import { DataService, toMember } from './core/data.service';
import { WorkspaceService } from './core/workspace.service';
import { StructureService } from './core/structure.service';
import { TasksService } from './core/tasks.service';
import { NotifyService } from './core/notify.service';
import { DigestService } from './core/digest.service';
import { MailService } from './core/mail.service';
import { ImportService } from './importer/import.service';
import { AttachmentsService, MAX_UPLOAD, type Uploaded } from './core/attachments.service';
import { DriveService, uploadDir } from './drive/drive.service';
import { TimeService } from './core/time.service';
import { AccessAdminService } from './core/access-admin.service';
import { DashboardService } from './core/dashboard.service';
import { config } from './core/base';
import { uid } from './domain/logic';
import type { LocType } from './core/access.service';
import { OAuthService } from './mcp/oauth';
import { CleanupService } from './core/cleanup.service';
import { ProjectsService } from './core/projects.service';

type B = Record<string, unknown>;

@Controller('api')
export class AuthController {
  constructor(
    private auth: AuthService,
    private ws: WorkspaceService,
    private people: PeopleService,
  ) {}

  @Public()
  @Post('auth/forgot')
  @HttpCode(200)
  forgot(@Body() b: B) {
    return this.people.forgot(b.email);
  }

  @Public()
  @Get('reset/:token')
  async resetInfo(@Param('token') token: string) {
    const { m } = await this.people.findReset(token);
    return { email: m.email, name: m.name };
  }

  @Public()
  @Post('reset/:token')
  async reset(@Param('token') token: string, @Body() b: B, @Res({ passthrough: true }) res: Response) {
    const id = await this.people.resetPassword(token, b);
    await this.auth.startSession(res, id);
    return { ok: true };
  }

  @Public()
  @Get('health')
  health() {
    return { ok: true };
  }

  @Public()
  @Get('auth/state')
  async state(@Req() req: Request) {
    const m = await this.auth.memberFromToken(req.cookies?.kos_session);
    return { needsSetup: await this.ws.needsSetup(), setupCodeRequired: !!process.env.SETUP_CODE, member: m ? { ...toMember(m), mustChangePassword: m.mustChangePassword } : null };
  }

  @Public()
  @Post('setup')
  async setup(@Body() b: B, @Res({ passthrough: true }) res: Response) {
    const m = await this.ws.setup(b);
    await this.auth.startSession(res, m.id);
    return { member: toMember(m) };
  }

  @Public()
  @Post('auth/login')
  @HttpCode(200)
  async login(@Body() b: B, @Res({ passthrough: true }) res: Response) {
    const email = str(b.email, 200).trim();
    const password = str(b.password, 200);
    if (!email || !password) throw bad('Enter your email and password');
    const m = await this.auth.login(email, password);
    await this.auth.startSession(res, m.id);
    return { member: toMember(m) };
  }

  @Post('auth/logout')
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.endSession(req, res);
    return { ok: true };
  }

  @Public()
  @Get('invites/:token')
  async invite(@Param('token') token: string) {
    const f = await this.auth.findInvite(token);
    if (!f) throw fail(410, 'This invitation has expired or was already used. Ask for a new one.');
    return { email: f.m.email, name: f.m.name, workspace: f.ws.name, role: f.m.role };
  }

  @Public()
  @Post('invites/:token/accept')
  async accept(@Param('token') token: string, @Body() b: B, @Res({ passthrough: true }) res: Response) {
    const id = await this.ws.acceptInvite(token, b);
    await this.auth.startSession(res, id);
    return { ok: true };
  }
}

@Controller('api')
export class WorkspaceController {
  constructor(
    private data: DataService,
    private ws: WorkspaceService,
    private notify: NotifyService,
    private digest: DigestService,
    private mail: MailService,
    private people: PeopleService,
  ) {}

  @Get('bootstrap')
  bootstrap(@Me() me: MemberRow, @Query('since') since?: string) {
    const t = since && !Number.isNaN(Date.parse(since)) ? new Date(since).toISOString() : null;
    return this.data.bootstrap(me, t ? { kind: 'since', since: t } : { kind: 'start' });
  }

  @Patch('me/prefs')
  prefs(@Me() me: MemberRow, @Body() b: B) {
    return this.ws.updatePrefs(me, b);
  }

  @Patch('me')
  updateMe(@Me() me: MemberRow, @Body() b: B) {
    return this.ws.updateMe(me, b);
  }

  @Post('members/invite')
  invite(@Me() me: MemberRow, @Body() b: B) {
    return this.ws.invite(me, b);
  }

  @Post('members/accounts')
  createAccount(@Me() me: MemberRow, @Body() b: B) {
    return this.people.createAccount(me, b);
  }

  @Post('members/:id/password')
  @HttpCode(200)
  setPassword(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) {
    return this.people.setPassword(me, id, b);
  }

  @Post('me/first-password')
  @HttpCode(200)
  firstPassword(@Me() me: MemberRow, @Body() b: B) {
    return this.people.firstPassword(me, b);
  }

  @Post('members/bulk')
  @HttpCode(200)
  bulk(@Me() me: MemberRow, @Body() b: B) {
    return this.people.bulk(me, b);
  }

  @Get('members/:id/detail')
  detail(@Me() me: MemberRow, @Param('id') id: string) {
    return this.people.detail(me, id);
  }

  @Patch('members/:id')
  update(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) {
    return this.people.update(me, id, b);
  }

  /** Deactivate: the person can no longer sign in; their tasks and comments keep their name. */
  @Delete('members/:id')
  remove(@Me() me: MemberRow, @Param('id') id: string) {
    return this.people.deactivate(me, id);
  }

  @Post('members/:id/reactivate')
  reactivate(@Me() me: MemberRow, @Param('id') id: string) {
    return this.people.reactivate(me, id);
  }

  @Delete('members/:id/invite')
  cancelInvite(@Me() me: MemberRow, @Param('id') id: string) {
    return this.people.cancelInvite(me, id);
  }

  @Post('members/:id/merge')
  @HttpCode(200)
  merge(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) {
    return this.people.merge(me, id, b.into);
  }

  @Post('members/:id/reset-link')
  @HttpCode(200)
  resetLink(@Me() me: MemberRow, @Param('id') id: string) {
    return this.people.resetLink(me, id);
  }

  @Post('members/:id/sign-out')
  @HttpCode(200)
  signOut(@Me() me: MemberRow, @Param('id') id: string, @Req() req: Request) {
    const t = req.cookies?.[COOKIE];
    return this.people.signOut(me, id, t ? tokenHash(t) : undefined);
  }

  @Post('teams')
  createTeam(@Me() me: MemberRow, @Body() b: B) {
    return this.people.createTeam(me, b);
  }

  @Patch('teams/:id')
  updateTeam(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) {
    return this.people.updateTeam(me, id, b);
  }

  @Delete('teams/:id')
  deleteTeam(@Me() me: MemberRow, @Param('id') id: string) {
    return this.people.deleteTeam(me, id);
  }

  @Patch('notices/:id')
  notice(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) {
    return this.notify.markRead(me.id, id, !!b.read);
  }

  @Post('notices/read-all')
  @HttpCode(200)
  readAll(@Me() me: MemberRow) {
    return this.notify.markAll(me.id);
  }

  /** Owners can send today's digest now, to check what it looks like. */
  @Post('digest/send-now')
  @HttpCode(200)
  async digestNow(@Me() me: MemberRow) {
    if (me.role !== 'owner') throw fail(403, 'Only owners can do this');
    return this.digest.run(me.workspaceId);
  }

  @Get('mail/recent')
  recent(@Me() me: MemberRow) {
    if (me.role !== 'owner') throw fail(403, 'Only owners can do this');
    return this.mail.sent.slice(-20).map((m) => ({ to: m.to, subject: m.subject }));
  }
}

@Controller('api')
export class StructureController {
  constructor(private s: StructureService, private accessAdmin: AccessAdminService) {}

  @Post('spaces') createSpace(@Me() me: MemberRow, @Body() b: B) { return this.s.createSpace(me, b); }
  @Patch('spaces/:id') updateSpace(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) { return this.s.updateSpace(me, id, b); }
  @Delete('spaces/:id') deleteSpace(@Me() me: MemberRow, @Param('id') id: string) { return this.s.deleteSpace(me, id); }
  @Post('folders') createFolder(@Me() me: MemberRow, @Body() b: B) { return this.s.createFolder(me, b); }
  @Patch('folders/:id') updateFolder(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) { return this.s.updateFolder(me, id, b); }
  @Delete('folders/:id') deleteFolder(@Me() me: MemberRow, @Param('id') id: string) { return this.s.deleteFolder(me, id); }
  @Post('lists') createList(@Me() me: MemberRow, @Body() b: B) { return this.s.createList(me, b); }
  @Patch('lists/:id') updateList(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) { return this.s.updateList(me, id, b); }
  @Delete('lists/:id') deleteList(@Me() me: MemberRow, @Param('id') id: string) { return this.s.deleteList(me, id); }
  @Put('grants/:type/:id') grants(@Me() me: MemberRow, @Param('type') type: string, @Param('id') id: string, @Body() b: B) { return this.accessAdmin.replace(me, type as LocType, id, b.grants); }
}

@Controller('api/tasks')
export class TasksController {
  constructor(
    private t: TasksService,
    private data: DataService,
  ) {}

  @Get('search') search(@Me() me: MemberRow, @Query('q') q: string) { return this.data.searchTasks(me, str(q, 100)); }
  @Get('older') older(@Me() me: MemberRow, @Query('lists') lists: string, @Query('all') all?: string) { return this.data.olderTasks(me, str(lists, 60000).split(',').filter(Boolean), all === '1'); }
  @Get(':id') async one(@Me() me: MemberRow, @Param('id') id: string) {
    const t = await this.data.taskFor(me, str(id, 64));
    if (!t) throw new NotFoundException('Task not found');
    return t;
  }
  @Post() create(@Me() me: MemberRow, @Body() b: B) { return this.t.create(me, b); }
  @Patch(':id') update(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) { return this.t.update(me, id, b); }
  @Post(':id/move') move(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) { return this.t.move(me, id, str(b.listId, 64)); }
  @Delete(':id') remove(@Me() me: MemberRow, @Param('id') id: string) { return this.t.remove(me, id); }
  @Post(':id/restore') restore(@Me() me: MemberRow, @Param('id') id: string) { return this.t.restore(me, id); }
  @Post(':id/comments') comment(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) { return this.t.comment(me, id, b.body, b.attachmentIds); }
}

@Controller('api/import/clickup')
export class ImportController {
  constructor(private i: ImportService) {}

  @Post('preview') @HttpCode(200) preview(@Me() me: MemberRow, @Body() b: B) { return this.i.preview(me, b.token); }
  @Post() start(@Me() me: MemberRow, @Body() b: B) { return this.i.start(me, b); }
  @Get('jobs/:id') job(@Me() me: MemberRow, @Param('id') id: string) { return this.i.job(me, id); }
  @Get('status') status(@Me() me: MemberRow) { return this.i.status(me); }
  @Post('sync') @HttpCode(200) sync(@Me() me: MemberRow, @Body() b: B) { return this.i.sync(me, b?.full === true); }
  @Post('audit') @HttpCode(200) audit(@Me() me: MemberRow) { return this.i.audit(me); }
  @Post('docs') @HttpCode(200) docs(@Me() me: MemberRow) { return this.i.docs(me); }
  @Patch('settings') settings(@Me() me: MemberRow, @Body() b: B) { return this.i.settings(me, b); }
  @Delete('settings') disconnect(@Me() me: MemberRow) { return this.i.disconnect(me); }
}

const uploads = diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir()),
  filename: (_req, _file, cb) => cb(null, uid('up-')),
});

@Controller('api')
export class AttachmentsController {
  constructor(private a: AttachmentsService) {}

  @Post('tasks/:id/attachments')
  @UseInterceptors(FileInterceptor('file', { storage: uploads, limits: { fileSize: MAX_UPLOAD } }))
  upload(@Me() me: MemberRow, @Param('id') id: string, @UploadedFile() file: Uploaded | undefined, @Body() b: B) {
    return this.a.add(me, id, file, b?.draft === '1');
  }

  @Get('attachments/:id')
  download(@Me() me: MemberRow, @Param('id') id: string, @Query('inline') inline: string | undefined, @Res() res: Response) {
    return this.a.download(me, id, res, inline === '1');
  }

  @Delete('attachments/:id')
  remove(@Me() me: MemberRow, @Param('id') id: string) {
    return this.a.remove(me, id);
  }
}

@Controller('api/drive')
export class DriveController {
  constructor(private d: DriveService) {}

  @Get('status')
  status(@Me() me: MemberRow) {
    return this.d.status(me);
  }

  @Post('connect')
  @HttpCode(200)
  connect(@Me() me: MemberRow) {
    return this.d.connectUrl(me);
  }

  /** Google sends the owner back here. The state value proves the sign-in started in K-OS. */
  @Public()
  @Get('callback')
  async callback(@Query('code') code: string | undefined, @Query('state') state: string | undefined, @Query('error') error: string | undefined, @Res() res: Response) {
    const back = (q: string) => res.redirect(`${config().appUrl}/?${q}#drive`);
    if (error || !code || !state) return back(`drive=error&message=${encodeURIComponent(error === 'access_denied' ? 'You did not allow access, so nothing changed.' : 'Google did not finish the sign-in.')}`);
    try {
      await this.d.finish(code, state);
      return back('drive=connected');
    } catch (e) {
      return back(`drive=error&message=${encodeURIComponent((e as Error).message)}`);
    }
  }

  @Put('app')
  setApp(@Me() me: MemberRow, @Body() b: B) {
    return this.d.setApp(me, b);
  }

  @Post('disconnect')
  @HttpCode(200)
  disconnect(@Me() me: MemberRow) {
    return this.d.disconnect(me);
  }

  @Post('sync')
  @HttpCode(200)
  sync(@Me() me: MemberRow) {
    if (me.role !== 'owner' && me.role !== 'admin') throw fail(403, 'Only owners and admins can do this');
    this.d.kick(me.workspaceId, 0);
    return { ok: true };
  }
}

@Controller('api')
export class TimeController {
  constructor(private t: TimeService) {}

  @Post('time/start')
  @HttpCode(200)
  start(@Me() me: MemberRow, @Body() b: B) {
    return this.t.start(me, str(b.taskId, 64));
  }

  @Post('time/stop')
  @HttpCode(200)
  stop(@Me() me: MemberRow) {
    return this.t.stop(me);
  }

  @Get('tasks/:id/time')
  list(@Me() me: MemberRow, @Param('id') id: string) {
    return this.t.list(me, id);
  }

  @Post('tasks/:id/time')
  add(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) {
    return this.t.add(me, id, b);
  }

  @Delete('time/:id')
  remove(@Me() me: MemberRow, @Param('id') id: string) {
    return this.t.remove(me, id);
  }
}

@Controller('api/dashboard')
export class DashboardController {
  constructor(private d: DashboardService) {}

  @Get('me')
  personal(@Me() me: MemberRow) {
    return this.d.personal(me);
  }

  @Get('company')
  company(@Me() me: MemberRow) {
    return this.d.company(me);
  }
}

@Controller('api/access')
export class AccessController {
  constructor(private a: AccessAdminService, private data: DataService) {}

  /** One or many cells: [{ locationType, locationId, principal, memberId, level | null }]. */
  @Post('set')
  @HttpCode(200)
  set(@Me() me: MemberRow, @Body() b: B) {
    return this.a.apply(me, this.a.cleanChanges(b.changes));
  }

  @Get('history')
  history(@Me() me: MemberRow, @Query('memberId') memberId?: string, @Query('locationId') locationId?: string) {
    return this.a.history(me, { memberId, locationId });
  }

  @Post('copy')
  @HttpCode(200)
  copy(@Me() me: MemberRow, @Body() b: B) {
    return this.a.copy(me, str(b.targetId, 64), str(b.fromId, 64), b.dryRun === true);
  }

  @Post('member-default')
  @HttpCode(200)
  memberDefault(@Me() me: MemberRow, @Body() b: B) {
    return this.a.setMemberAccess(me, b);
  }

  /** Owners and admins see K-OS exactly as someone else sees it (read-only in the app). */
  @Get('preview/:memberId')
  async preview(@Me() me: MemberRow, @Param('memberId') memberId: string) {
    if (me.role !== 'owner' && me.role !== 'admin') throw new ForbiddenException('Only owners and admins can preview');
    const target = await this.data.memberRow(me.workspaceId, memberId);
    if (!target) throw new NotFoundException('Person not found');
    const b = await this.data.bootstrap(target);
    return { ...b, notices: [], timer: null };
  }
}

/** Apps connected to K-OS through the Claude connector (OAuth), for the signed-in person. */
@Controller('api/connections')
export class ConnectionsController {
  constructor(private oauth: OAuthService) {}

  @Get()
  list(@Me() me: MemberRow) {
    return this.oauth.listFor(me);
  }

  @Delete(':clientId')
  remove(@Me() me: MemberRow, @Param('clientId') clientId: string) {
    return this.oauth.disconnect(me, str(clientId, 80));
  }
}

/** Close old open tasks in bulk (owners and admins), with undo. */
@Controller('api/cleanup')
export class CleanupController {
  constructor(private c: CleanupService) {}

  @Get() list(@Me() me: MemberRow) { return this.c.list(me); }
  @Post('preview') @HttpCode(200) preview(@Me() me: MemberRow, @Body() b: B) { return this.c.preview(me, b); }
  @Post('notes') @HttpCode(200) notes(@Me() me: MemberRow, @Body() b: B) { return this.c.notes(me, b); }
  @Post() run(@Me() me: MemberRow, @Body() b: B) { return this.c.run(me, b); }
  @Post(':id/undo') @HttpCode(200) undo(@Me() me: MemberRow, @Param('id') id: string) { return this.c.undo(me, str(id, 64)); }
}

@Controller('api/projects')
export class ProjectsController {
  constructor(private p: ProjectsService) {}
  @Get() list(@Me() me: MemberRow) { return this.p.list(me); }
  @Post() create(@Me() me: MemberRow, @Body() b: B) { return this.p.create(me, b); }
  @Get('settings') settings(@Me() me: MemberRow) { return this.p.settings(me); }
  @Put('settings') setSettings(@Me() me: MemberRow, @Body() b: B) { return this.p.setSettings(me, b); }
  @Get(':id') one(@Me() me: MemberRow, @Param('id') id: string) { return this.p.get(me, id); }
  @Patch(':id') update(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) { return this.p.update(me, id, b); }
  @Delete(':id') remove(@Me() me: MemberRow, @Param('id') id: string) { return this.p.remove(me, id); }
  @Post(':id/ready') @HttpCode(200) ready(@Me() me: MemberRow, @Param('id') id: string) { return this.p.ready(me, id); }
  @Put(':id/teams') teams(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) { return this.p.setTeams(me, id, b.teams); }
  @Post(':id/teams/:teamId/confirm') @HttpCode(200) confirm(@Me() me: MemberRow, @Param('id') id: string, @Param('teamId') teamId: string) { return this.p.confirm(me, id, teamId); }
  @Post(':id/gaps') addGap(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) { return this.p.addGap(me, id, b); }
  @Patch(':id/gaps/:gapId') updateGap(@Me() me: MemberRow, @Param('id') id: string, @Param('gapId') gapId: string, @Body() b: B) { return this.p.updateGap(me, id, gapId, b); }
  @Put(':id/lines') lines(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) { return this.p.setLines(me, id, b.lines, b.source); }
  /** Read a COS: an uploaded .xlsx (field "file") or { url } of a Google Sheet. Returns the lines to check; saves nothing. */
  @Post(':id/cos') @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 1 } }))
  cos(@Me() me: MemberRow, @Param('id') id: string, @UploadedFile() file: { buffer: Buffer; originalname: string } | undefined, @Body() b: B) { return this.p.previewCos(me, id, { file, url: b.url, sheet: b.sheet }); }
  @Post(':id/budget/unlock') @HttpCode(200) unlock(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) { return this.p.unlockBudget(me, id, b); }
  @Post(':id/budget/submit') @HttpCode(200) submit(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) { return this.p.submitBudget(me, id, b); }
  @Post(':id/budget/approve') @HttpCode(200) approve(@Me() me: MemberRow, @Param('id') id: string) { return this.p.approveBudget(me, id); }
  @Post(':id/budget/return') @HttpCode(200) giveBack(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) { return this.p.returnBudget(me, id, b); }
}
