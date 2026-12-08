import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Me, Public, bad, fail, str, type MemberRow } from './core/base';
import { AuthService } from './core/auth.service';
import { DataService, toMember } from './core/data.service';
import { WorkspaceService } from './core/workspace.service';
import { StructureService } from './core/structure.service';
import { TasksService } from './core/tasks.service';
import { NotifyService } from './core/notify.service';
import { DigestService } from './core/digest.service';
import { MailService } from './core/mail.service';
import { ImportService } from './importer/import.service';
import type { LocType } from './core/access.service';

type B = Record<string, unknown>;

@Controller('api')
export class AuthController {
  constructor(
    private auth: AuthService,
    private ws: WorkspaceService,
  ) {}

  @Public()
  @Get('health')
  health() {
    return { ok: true };
  }

  @Public()
  @Get('auth/state')
  async state(@Req() req: Request) {
    const m = await this.auth.memberFromToken(req.cookies?.kos_session);
    return { needsSetup: await this.ws.needsSetup(), setupCodeRequired: !!process.env.SETUP_CODE, member: m ? toMember(m) : null };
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
  ) {}

  @Get('bootstrap')
  bootstrap(@Me() me: MemberRow) {
    return this.data.bootstrap(me);
  }

  @Patch('me')
  updateMe(@Me() me: MemberRow, @Body() b: B) {
    return this.ws.updateMe(me, b);
  }

  @Post('members/invite')
  invite(@Me() me: MemberRow, @Body() b: B) {
    return this.ws.invite(me, b);
  }

  @Patch('members/:id')
  role(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) {
    return this.ws.setRole(me, id, b.role);
  }

  @Delete('members/:id')
  remove(@Me() me: MemberRow, @Param('id') id: string) {
    return this.ws.remove(me, id);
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
  constructor(private s: StructureService) {}

  @Post('spaces') createSpace(@Me() me: MemberRow, @Body() b: B) { return this.s.createSpace(me, b); }
  @Patch('spaces/:id') updateSpace(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) { return this.s.updateSpace(me, id, b); }
  @Delete('spaces/:id') deleteSpace(@Me() me: MemberRow, @Param('id') id: string) { return this.s.deleteSpace(me, id); }
  @Post('folders') createFolder(@Me() me: MemberRow, @Body() b: B) { return this.s.createFolder(me, b); }
  @Patch('folders/:id') updateFolder(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) { return this.s.updateFolder(me, id, b); }
  @Delete('folders/:id') deleteFolder(@Me() me: MemberRow, @Param('id') id: string) { return this.s.deleteFolder(me, id); }
  @Post('lists') createList(@Me() me: MemberRow, @Body() b: B) { return this.s.createList(me, b); }
  @Patch('lists/:id') updateList(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) { return this.s.updateList(me, id, b); }
  @Delete('lists/:id') deleteList(@Me() me: MemberRow, @Param('id') id: string) { return this.s.deleteList(me, id); }
  @Put('grants/:type/:id') grants(@Me() me: MemberRow, @Param('type') type: string, @Param('id') id: string, @Body() b: B) { return this.s.setGrants(me, type as LocType, id, b.grants); }
}

@Controller('api/tasks')
export class TasksController {
  constructor(private t: TasksService) {}

  @Post() create(@Me() me: MemberRow, @Body() b: B) { return this.t.create(me, b); }
  @Patch(':id') update(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) { return this.t.update(me, id, b); }
  @Post(':id/move') move(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) { return this.t.move(me, id, str(b.listId, 64)); }
  @Delete(':id') remove(@Me() me: MemberRow, @Param('id') id: string) { return this.t.remove(me, id); }
  @Post(':id/restore') restore(@Me() me: MemberRow, @Param('id') id: string) { return this.t.restore(me, id); }
  @Post(':id/comments') comment(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) { return this.t.comment(me, id, b.body); }
}

@Controller('api/import/clickup')
export class ImportController {
  constructor(private i: ImportService) {}

  @Post('preview') @HttpCode(200) preview(@Me() me: MemberRow, @Body() b: B) { return this.i.preview(me, b.token); }
  @Post() start(@Me() me: MemberRow, @Body() b: B) { return this.i.start(me, b); }
  @Get('jobs/:id') job(@Me() me: MemberRow, @Param('id') id: string) { return this.i.job(me, id); }
}
