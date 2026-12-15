import { config } from './core/base';
import { ApiKeysService } from './api/keys.service';
import { ApiV1Controller, ApiKeysController, ApiDocsController } from './api/controllers';
import { WebhooksService } from './api/webhooks.service';
import { ApiV1Service } from './api/v1.service';
import 'reflect-metadata';
import { existsSync } from 'fs';
import { join } from 'path';
import { Module, type DynamicModule } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import compression from 'compression';
import express from 'express';
import { createDb, type DB } from './db';
import { DB_TOKEN } from './core/base';
import { AccessService } from './core/access.service';
import { AuthGuard, AuthService } from './core/auth.service';
import { MailService } from './core/mail.service';
import { RealtimeGateway } from './core/realtime.gateway';
import { DataService } from './core/data.service';
import { NotifyService } from './core/notify.service';
import { TasksService } from './core/tasks.service';
import { StructureService } from './core/structure.service';
import { WorkspaceService } from './core/workspace.service';
import { PeopleService } from './core/people.service';
import { DigestService } from './core/digest.service';
import { ImportService } from './importer/import.service';
import { AttachmentsController, AuthController, DashboardController, DriveController, TimeController, AccessController, ImportController, StructureController, TasksController, WorkspaceController, ConnectionsController, CleanupController, ProjectsController } from './controllers';
import { AttachmentsService } from './core/attachments.service';
import { TimeService } from './core/time.service';
import { AccessAdminService } from './core/access-admin.service';
import { RepeatService } from './core/repeat.service';
import { DashboardService } from './core/dashboard.service';
import { DriveService } from './drive/drive.service';
import { OAuthService } from './mcp/oauth';
import { CleanupService } from './core/cleanup.service';
import { ProjectsService } from './core/projects.service';
import { mountMcp } from './mcp/routes';

@Module({})
class AppModule {
  static with(db: DB): DynamicModule {
    return {
      module: AppModule,
      controllers: [AuthController, WorkspaceController, StructureController, TasksController, ImportController, AttachmentsController, DriveController, TimeController, DashboardController, AccessController, ConnectionsController, CleanupController, ProjectsController, ApiV1Controller, ApiKeysController, ApiDocsController],
      providers: [
        { provide: DB_TOKEN, useFactory: () => db },
        { provide: APP_GUARD, useClass: AuthGuard },
        AccessService,
        AuthService,
        MailService,
        RealtimeGateway,
        DataService,
        NotifyService,
        TasksService,
        StructureService,
        WorkspaceService,
        PeopleService,
        DigestService,
        ImportService,
        DriveService,
        AttachmentsService,
        TimeService,
        AccessAdminService,
        RepeatService,
        DashboardService,
        OAuthService,
        CleanupService,
        ProjectsService,
        ApiKeysService,
        WebhooksService,
        ApiV1Service,
      ],
    };
  }
}

/** Build the app. The web build in WEB_DIR (default ../web/dist) is served from the same origin. */
export async function createApp(opts: { databaseUrl?: string; logger?: boolean } = {}) {
  const { db, close } = await createDb(opts.databaseUrl);
  const app = await NestFactory.create<NestExpressApplication>(AppModule.with(db), { logger: opts.logger === false ? false : ['log', 'warn', 'error'] });
  // Compress responses: the task data is text and shrinks to a fraction of its size.
  app.use(compression({ threshold: 1024 }));
  app.use(cookieParser());
  app.set('trust proxy', 1);
  app.use((_req: express.Request, res: express.Response, next: express.NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });
  // The public API can be called from other sites' pages with an API key. Cookies never count there for
  // another site's request, so a page elsewhere cannot act as a signed-in person.
  app.use('/api/v1', (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const origin = req.headers.origin;
    if (origin && origin !== config().appUrl) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE');
      res.setHeader('Access-Control-Max-Age', '600');
      if (req.method === 'OPTIONS') return void res.status(204).end();
      (req as express.Request & { cookies: Record<string, string> }).cookies = {};
    }
    next();
  });
  // Claude connector: OAuth + MCP. Before the static files, whose fallback would answer every GET.
  mountMcp(app, app.getHttpAdapter().getInstance());
  const webDir = process.env.WEB_DIR ?? join(__dirname, '..', '..', 'web', 'dist-server');
  if (existsSync(webDir)) {
    // Built files have their content hash in the name, so they can be kept for a year.
    // The page itself must always be fetched fresh, or a browser keeps running an old version.
    app.use('/assets', express.static(join(webDir, 'assets'), { index: false, maxAge: '365d', immutable: true }));
    app.use(express.static(webDir, { index: false, maxAge: '1h' }));
    app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/socket.io')) return next();
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(join(webDir, 'index.html'));
    });
  }
  app.enableShutdownHooks();
  return { app, db, close };
}
