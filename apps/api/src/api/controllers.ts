import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Me, Public, config, str, type MemberRow } from '../core/base';
import { ApiKeysService } from './keys.service';
import { WebhooksService, EVENTS } from './webhooks.service';
import { ApiV1Service } from './v1.service';
import { openapi } from './openapi';
import { docsPage } from './docs';

type B = Record<string, unknown>;
type Q = Record<string, string | undefined>;

/** The public API. API keys work here and nowhere else. */
@Controller('api/v1')
export class ApiV1Controller {
  constructor(
    private v1: ApiV1Service,
    private hooks: WebhooksService,
  ) {}

  @Public() @Get('openapi.json') spec() { return openapi(config().appUrl); }

  @Get('me') me(@Me() me: MemberRow) { return this.v1.me(me); }
  @Get('people') people(@Me() me: MemberRow) { return this.v1.people(me); }
  @Get('spaces') spaces(@Me() me: MemberRow, @Query() q: Q) { return this.v1.spaces(me, q.includeArchived === 'true'); }
  @Get('lists/:id') list(@Me() me: MemberRow, @Param('id') id: string) { return this.v1.list(me, str(id, 64)); }

  @Get('tasks') tasks(@Me() me: MemberRow, @Query() q: Q) { return this.v1.findTasks(me, q); }
  @Post('tasks') create(@Me() me: MemberRow, @Body() b: B) { return this.v1.createTask(me, b ?? {}); }
  @Get('tasks/:ref') task(@Me() me: MemberRow, @Param('ref') ref: string) { return this.v1.getTask(me, str(ref, 64)); }
  @Patch('tasks/:ref') update(@Me() me: MemberRow, @Param('ref') ref: string, @Body() b: B) { return this.v1.updateTask(me, str(ref, 64), b ?? {}); }
  @Delete('tasks/:ref') remove(@Me() me: MemberRow, @Param('ref') ref: string) { return this.v1.deleteTask(me, str(ref, 64)); }
  @Post('tasks/:ref/comments') comment(@Me() me: MemberRow, @Param('ref') ref: string, @Body() b: B) { return this.v1.comment(me, str(ref, 64), b ?? {}); }
  @Get('tasks/:ref/time') time(@Me() me: MemberRow, @Param('ref') ref: string) { return this.v1.timeEntries(me, str(ref, 64)); }
  @Post('tasks/:ref/time') addTime(@Me() me: MemberRow, @Param('ref') ref: string, @Body() b: B) { return this.v1.addTime(me, str(ref, 64), b ?? {}); }

  @Get('webhooks') webhooks(@Me() me: MemberRow) { return this.hooks.list(me); }
  @Get('webhooks/events') events() { return { events: EVENTS }; }
  @Post('webhooks') addHook(@Me() me: MemberRow, @Body() b: B) { return this.hooks.create(me, b ?? {}); }
  @Patch('webhooks/:id') editHook(@Me() me: MemberRow, @Param('id') id: string, @Body() b: B) { return this.hooks.update(me, str(id, 64), b ?? {}); }
  @Delete('webhooks/:id') delHook(@Me() me: MemberRow, @Param('id') id: string) { return this.hooks.remove(me, str(id, 64)); }
  @Post('webhooks/:id/ping') @HttpCode(200) ping(@Me() me: MemberRow, @Param('id') id: string) { return this.hooks.ping(me, str(id, 64)); }
  @Post('webhooks/:id/deliveries/:d/redeliver') @HttpCode(200) redeliver(@Me() me: MemberRow, @Param('id') id: string, @Param('d') d: string) { return this.hooks.redeliver(me, str(id, 64), str(d, 64)); }
}

/** Managing API keys: from the app only (signed in), never with a key. */
@Controller('api/api-keys')
export class ApiKeysController {
  constructor(private keys: ApiKeysService) {}
  @Get() list(@Me() me: MemberRow) { return this.keys.list(me); }
  @Post() create(@Me() me: MemberRow, @Body() b: B) { return this.keys.create(me, b ?? {}); }
  @Delete(':id') revoke(@Me() me: MemberRow, @Param('id') id: string) { return this.keys.revoke(me, str(id, 64)); }
}

@Controller('api/docs')
export class ApiDocsController {
  @Public() @Get() page(@Res() res: Response) {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.send(docsPage(openapi(config().appUrl)));
  }
}
