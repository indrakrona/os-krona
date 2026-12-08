import { Inject, Injectable } from '@nestjs/common';
import { createReadStream, existsSync, unlinkSync } from 'fs';
import { join } from 'path';
import { Readable } from 'stream';
import type { Response } from 'express';
import { and, eq, isNull, lt } from 'drizzle-orm';
import { schema, type DB } from '../db';
import { DB_TOKEN, bad, fail, forbidden, notFound, type MemberRow } from './base';
import { AccessService } from './access.service';
import { DataService } from './data.service';
import { TasksService } from './tasks.service';
import { DriveService, uploadDir } from '../drive/drive.service';
import { uid } from '../domain/logic';

export interface Uploaded {
  path: string;
  filename: string;
  originalname: string;
  mimetype: string;
  size: number;
}

export const MAX_UPLOAD = 100 * 1024 * 1024;

/** Multer reads non-ASCII file names as latin1. */
const fixName = (n: string) => {
  const utf = Buffer.from(n, 'latin1').toString('utf8');
  return (utf.includes('�') ? n : utf).replace(/[\\/\u0000-\u001f]/g, '_').slice(0, 200) || 'file';
};

@Injectable()
export class AttachmentsService {
  constructor(
    @Inject(DB_TOKEN) private db: DB,
    private access: AccessService,
    private data: DataService,
    private tasks: TasksService,
    private drive: DriveService,
  ) {}

  private async log(ws: string, taskId: string, actorId: string, text: string) {
    await this.db.insert(schema.activity).values({ id: uid('a-'), workspaceId: ws, taskId, actorId, text, at: new Date().toISOString() });
  }

  /** People who can comment on a task can attach files to it (clients often send material this way). */
  async add(me: MemberRow, taskId: string, file: Uploaded | undefined, draft = false) {
    if (!file) throw bad('Choose a file to upload');
    const drop = () => {
      try {
        unlinkSync(file.path);
      } catch {
        /* already gone */
      }
    };
    const row = await this.data.taskRow(taskId);
    if (!row || row.workspaceId !== me.workspaceId) {
      drop();
      throw notFound('Task not found');
    }
    try {
      this.access.require(await this.access.load(me), 'list', row.listId, 'comment');
    } catch (e) {
      drop();
      throw e;
    }
    const id = uid('at-');
    const name = fixName(file.originalname);
    const mime = file.mimetype || 'application/octet-stream';
    await this.db.insert(schema.attachments).values({ id, workspaceId: me.workspaceId, taskId, name, mime, size: file.size, uploadedBy: me.id, localPath: file.filename, draft });
    if (draft) {
      await this.dropOldDrafts(me);
      return { id, name, size: file.size, mime };
    }
    await this.log(me.workspaceId, taskId, me.id, `attached ${name}`);
    this.drive.kick(me.workspaceId);
    await this.tasks.broadcast(taskId);
    return { id };
  }

  /** Files from comments that were never sent, older than a day. */
  private async dropOldDrafts(me: MemberRow) {
    const old = await this.db.select().from(schema.attachments).where(and(eq(schema.attachments.uploadedBy, me.id), eq(schema.attachments.draft, true), lt(schema.attachments.createdAt, new Date(Date.now() - 864e5).toISOString())));
    for (const a of old) {
      if (a.localPath)
        try {
          unlinkSync(join(uploadDir(), a.localPath));
        } catch {
          /* already gone */
        }
      await this.db.delete(schema.attachments).where(eq(schema.attachments.id, a.id));
    }
  }

  private async find(me: MemberRow, id: string) {
    const [a] = await this.db.select().from(schema.attachments).where(and(eq(schema.attachments.id, id), eq(schema.attachments.workspaceId, me.workspaceId), isNull(schema.attachments.deletedAt)));
    if (!a) throw notFound('File not found');
    const row = await this.data.taskRow(a.taskId, true);
    if (!row) throw notFound('File not found');
    return { a, row, ctx: await this.access.load(me) };
  }

  async download(me: MemberRow, id: string, res: Response, inline: boolean) {
    const { a, row, ctx } = await this.find(me, id);
    this.access.require(ctx, 'list', row.listId, 'view');
    const disposition = `${inline ? 'inline' : 'attachment'}; filename="${a.name.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(a.name)}`;
    res.setHeader('content-type', a.mime);
    res.setHeader('content-disposition', disposition);
    res.setHeader('x-content-type-options', 'nosniff');
    if (a.localPath && existsSync(join(uploadDir(), a.localPath))) {
      res.setHeader('content-length', String(a.size));
      createReadStream(join(uploadDir(), a.localPath)).pipe(res);
      return;
    }
    const remote = await this.drive.downloadFromDrive(me.workspaceId, a.id).catch((e: Error) => {
      throw fail(502, `Google Drive did not send the file: ${e.message}`);
    });
    if (!remote?.body) throw fail(404, 'This file is not on the server or in Google Drive any more');
    Readable.fromWeb(remote.body as never).pipe(res);
  }

  async remove(me: MemberRow, id: string) {
    const { a, row, ctx } = await this.find(me, id);
    const level = this.access.level(ctx, 'list', row.listId);
    if (a.uploadedBy !== me.id && level !== 'edit' && level !== 'full') throw forbidden('You can remove files you added, or any file with edit access');
    if (a.draft) {
      // Removed before the comment was sent: it was never shared, so delete it outright.
      if (a.localPath)
        try {
          unlinkSync(join(uploadDir(), a.localPath));
        } catch {
          /* already gone */
        }
      await this.db.delete(schema.attachments).where(eq(schema.attachments.id, id));
      return { ok: true };
    }
    await this.db.update(schema.attachments).set({ deletedAt: new Date().toISOString() }).where(eq(schema.attachments.id, id));
    if (a.localPath) {
      // Never reached Drive: nothing to keep there, so free the disk.
      const linked = await this.db.select({ id: schema.driveLinks.id }).from(schema.driveLinks).where(and(eq(schema.driveLinks.entityType, 'file'), eq(schema.driveLinks.entityId, id)));
      if (!linked.length) {
        try {
          unlinkSync(join(uploadDir(), a.localPath));
        } catch {
          /* already gone */
        }
      }
    }
    await this.log(me.workspaceId, a.taskId, me.id, `removed ${a.name}`);
    this.drive.kick(me.workspaceId);
    await this.tasks.broadcast(a.taskId);
    return { ok: true };
  }
}
