import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { existsSync, mkdirSync, unlinkSync } from 'fs';
import { join, resolve } from 'path';
import { and, eq } from 'drizzle-orm';
import { schema, type DB } from '../db';
import { DB_TOKEN, bad, config, forbidden, str, type MemberRow } from '../core/base';
import { hasSecretKey, open, seal } from '../core/secrets';
import { uid } from '../domain/logic';
import { DriveClient, DriveError, authUrl, envGoogleApp, exchangeCode, type FetchLike, type GoogleApp } from './google';

export const uploadDir = () => {
  const dir = resolve(process.env.UPLOAD_DIR ?? './data/uploads');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
};

const DELETED = ' - Deleted from K-OS';
/** "Brief.pdf" becomes "Brief - Deleted from K-OS.pdf"; folders just get the suffix. */
export function deletedName(name: string, isFile: boolean) {
  if (name.endsWith(DELETED) || /- Deleted from K-OS(\.[^.]+)?$/.test(name)) return name;
  const dot = name.lastIndexOf('.');
  return isFile && dot > 0 && dot > name.length - 9 ? `${name.slice(0, dot)}${DELETED}${name.slice(dot)}` : `${name}${DELETED}`;
}

export const driveFileName = (key: number, name: string) => `KR-${key} - ${name}`;

type LinkRow = typeof schema.driveLinks.$inferSelect;

/**
 * Mirrors the workspace into the connected Google Drive:
 *   K-OS / <space> / <folder> / <list> / KR-1042 - file.pdf
 * Sync compares K-OS with what Drive last received and fixes the differences, so it also covers
 * imports, renames, moves, deletes and anything missed while Google was unreachable.
 * Deleted things are renamed "… - Deleted from K-OS" and stay in Drive.
 */
@Injectable()
export class DriveService implements OnModuleInit, OnModuleDestroy {
  private log = new Logger('Drive');
  fetchImpl: FetchLike = (u, i) => fetch(u, i);
  /** Pause between Drive calls, to stay well inside Google's rate limits. */
  delayMs = 120;
  private states = new Map<string, { memberId: string; workspaceId: string; until: number }>();
  private clients = new Map<string, { token: string; client: DriveClient }>();
  private running = new Map<string, Promise<void>>();
  private again = new Set<string>();
  private timers = new Map<string, NodeJS.Timeout>();
  private interval?: NodeJS.Timeout;

  constructor(@Inject(DB_TOKEN) private db: DB) {}

  onModuleInit() {
    if (process.env.DISABLE_DRIVE_TIMER !== '1') this.interval = setInterval(() => void this.syncAll(), 60_000);
  }

  onModuleDestroy() {
    if (this.interval) clearInterval(this.interval);
    for (const t of this.timers.values()) clearTimeout(t);
  }

  private redirectUri() {
    return `${config().appUrl}/api/drive/callback`;
  }

  /** The Google client entered on the Drive page, or the server's GOOGLE_CLIENT_ID/SECRET. */
  async app(ws: string): Promise<GoogleApp | null> {
    if (!hasSecretKey()) return null;
    const [a] = await this.db.select().from(schema.googleApps).where(eq(schema.googleApps.workspaceId, ws));
    if (a) return { clientId: a.clientId, clientSecret: open(a.clientSecret) };
    return envGoogleApp();
  }

  async setApp(me: MemberRow, raw: Record<string, unknown>) {
    if (me.role !== 'owner') throw forbidden('Only owners can change the Google sign-in settings');
    if (!hasSecretKey()) throw bad('The server needs SECRET_KEY set before it can store Google settings.');
    const clientId = str(raw.clientId, 300).trim();
    const clientSecret = str(raw.clientSecret, 300).trim();
    if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId)) throw bad('The client ID ends with .apps.googleusercontent.com. Copy it from Google Cloud.');
    if (clientSecret.length < 10) throw bad('Paste the client secret from Google Cloud.');
    const values = { workspaceId: me.workspaceId, clientId, clientSecret: seal(clientSecret), updatedBy: me.id, updatedAt: new Date().toISOString() };
    const [had] = await this.db.select({ id: schema.googleApps.workspaceId }).from(schema.googleApps).where(eq(schema.googleApps.workspaceId, me.workspaceId));
    if (had) await this.db.update(schema.googleApps).set(values).where(eq(schema.googleApps.workspaceId, me.workspaceId));
    else await this.db.insert(schema.googleApps).values(values);
    this.clients.delete(me.workspaceId);
    return { ok: true };
  }

  async account(ws: string) {
    const [a] = await this.db.select().from(schema.driveAccounts).where(eq(schema.driveAccounts.workspaceId, ws));
    return a ?? null;
  }

  async client(a: typeof schema.driveAccounts.$inferSelect) {
    const c = this.clients.get(a.workspaceId);
    if (c && c.token === a.refreshToken) return c.client;
    const app = await this.app(a.workspaceId);
    if (!app) throw new DriveError('Google sign-in settings are missing. Enter them on the Google Drive page.', 0, true);
    const client = new DriveClient(app, open(a.refreshToken), this.fetchImpl);
    this.clients.set(a.workspaceId, { token: a.refreshToken, client });
    return client;
  }

  /** Read a spreadsheet from a Google link with the connected account (read only). */
  async readSpreadsheet(ws: string, id: string) {
    const a = await this.account(ws);
    if (!a) throw new DriveError('Google Drive is not connected. An owner connects it on the Google Drive page, or upload the .xlsx file instead.');
    const client = await this.client(a);
    try {
      return await client.spreadsheet(id);
    } catch (e) {
      const err = e as DriveError;
      if (err.status === 404 || err.status === 403)
        throw new DriveError(`K-OS cannot open that sheet. Make sure it is shared with ${a.email}. If it is, an owner needs to press Reconnect once on the Google Drive page, with the same Google account, so K-OS may read sheets.`, err.status);
      throw err;
    }
  }

  // Connecting ---------------------------------------------------------------

  async connectUrl(me: MemberRow) {
    if (me.role !== 'owner') throw forbidden('Only owners can connect Google Drive');
    const app = await this.app(me.workspaceId);
    if (!app) throw bad('Enter the Google client ID and secret first.');
    const state = uid('st-') + uid('');
    this.states.set(state, { memberId: me.id, workspaceId: me.workspaceId, until: Date.now() + 15 * 60e3 });
    return { url: authUrl(app, this.redirectUri(), state) };
  }

  /** Google sends the owner back here after they allow access. */
  async finish(code: string, state: string) {
    const st = this.states.get(state);
    this.states.delete(state);
    if (!st || st.until < Date.now()) throw new DriveError('That sign-in took too long or was already used. Connect again.');
    const ws = st.workspaceId;
    const app = await this.app(ws);
    if (!app) throw new DriveError('Google sign-in settings are missing.');
    const { refreshToken, email } = await exchangeCode(this.fetchImpl, app, code, this.redirectUri());
    const before = await this.account(ws);
    const client = new DriveClient(app, refreshToken, this.fetchImpl);
    let root = before && before.email === email ? before.rootFolderId : '';
    if (!root) {
      // A different account cannot reach folders made for the previous one, so start a fresh mirror.
      await this.db.delete(schema.driveLinks).where(eq(schema.driveLinks.workspaceId, ws));
      const [w] = await this.db.select().from(schema.workspaces).where(eq(schema.workspaces.id, ws));
      root = await client.createFolder(`K-OS ${w?.name ?? ''}`.trim());
    }
    const values = { workspaceId: ws, email, refreshToken: seal(refreshToken), rootFolderId: root, connectedBy: st.memberId, connectedAt: new Date().toISOString(), lastError: null };
    if (before) await this.db.update(schema.driveAccounts).set(values).where(eq(schema.driveAccounts.workspaceId, ws));
    else await this.db.insert(schema.driveAccounts).values(values);
    this.clients.delete(ws);
    this.kick(ws, 0);
    return { email };
  }

  async disconnect(me: MemberRow) {
    if (me.role !== 'owner') throw forbidden('Only owners can disconnect Google Drive');
    await this.db.delete(schema.driveAccounts).where(eq(schema.driveAccounts.workspaceId, me.workspaceId));
    this.clients.delete(me.workspaceId);
    return { ok: true };
  }

  async status(me: MemberRow) {
    if (me.role !== 'owner' && me.role !== 'admin') throw forbidden('Only owners and admins can see this');
    const ws = me.workspaceId;
    const a = await this.account(ws);
    const [spaces, folders, lists, files, links] = await Promise.all([
      this.db.select({ id: schema.spaces.id }).from(schema.spaces).where(eq(schema.spaces.workspaceId, ws)),
      this.db.select({ id: schema.folders.id }).from(schema.folders).where(eq(schema.folders.workspaceId, ws)),
      this.db.select({ id: schema.lists.id }).from(schema.lists).where(eq(schema.lists.workspaceId, ws)),
      this.liveFiles(ws),
      this.db.select().from(schema.driveLinks).where(eq(schema.driveLinks.workspaceId, ws)),
    ]);
    const has = new Set(links.filter((l) => !l.deletedAt).map((l) => `${l.entityType}:${l.entityId}`));
    const folderKeys = [...spaces.map((x) => `space:${x.id}`), ...folders.map((x) => `folder:${x.id}`), ...lists.map((x) => `list:${x.id}`)];
    const app = await this.app(ws);
    return {
      configured: !!app,
      canStoreSettings: hasSecretKey(),
      clientId: app?.clientId ?? null,
      redirectUri: this.redirectUri(),
      origin: config().appUrl,
      connected: !!a,
      email: a?.email ?? null,
      rootUrl: a ? `https://drive.google.com/drive/folders/${a.rootFolderId}` : null,
      folders: { total: folderKeys.length, synced: folderKeys.filter((k) => has.has(k)).length },
      files: { total: files.filter((f) => !f.deletedAt).length, synced: files.filter((f) => !f.deletedAt && has.has(`file:${f.id}`)).length },
      running: this.running.has(ws),
      lastSyncAt: a?.lastSyncAt ?? null,
      lastError: a?.lastError ?? null,
    };
  }

  // Syncing -------------------------------------------------------------------

  /** Ask for a sync soon. Many quick changes become one sync. */
  kick(ws: string, wait = 1500) {
    const t = this.timers.get(ws);
    if (t) clearTimeout(t);
    this.timers.set(
      ws,
      setTimeout(() => {
        this.timers.delete(ws);
        void this.sync(ws);
      }, wait),
    );
  }

  private async syncAll() {
    const all = await this.db.select({ ws: schema.driveAccounts.workspaceId }).from(schema.driveAccounts);
    for (const { ws } of all) await this.sync(ws);
  }

  /** Run a sync now (or wait for the running one, then run again). Resolves when Drive matches K-OS. */
  async sync(ws: string): Promise<void> {
    const cur = this.running.get(ws);
    if (cur) {
      this.again.add(ws);
      return cur;
    }
    const run = (async () => {
      try {
        do {
          this.again.delete(ws);
          await this.reconcile(ws);
        } while (this.again.has(ws));
      } finally {
        this.running.delete(ws);
      }
    })();
    this.running.set(ws, run);
    return run;
  }

  private liveFiles(ws: string) {
    return this.db
      .select({ id: schema.attachments.id, name: schema.attachments.name, mime: schema.attachments.mime, localPath: schema.attachments.localPath, deletedAt: schema.attachments.deletedAt, listId: schema.tasks.listId, key: schema.tasks.key })
      .from(schema.attachments)
      .innerJoin(schema.tasks, eq(schema.tasks.id, schema.attachments.taskId))
      .where(and(eq(schema.attachments.workspaceId, ws), eq(schema.attachments.draft, false)));
  }

  private pause() {
    return this.delayMs ? new Promise((r) => setTimeout(r, this.delayMs)) : Promise.resolve();
  }

  private async reconcile(ws: string) {
    const acct = await this.account(ws);
    if (!acct) return;
    const drive = await this.client(acct);
    const [spaces, folders, lists, files, links] = await Promise.all([
      this.db.select().from(schema.spaces).where(eq(schema.spaces.workspaceId, ws)),
      this.db.select().from(schema.folders).where(eq(schema.folders.workspaceId, ws)),
      this.db.select().from(schema.lists).where(eq(schema.lists.workspaceId, ws)),
      this.liveFiles(ws),
      this.db.select().from(schema.driveLinks).where(eq(schema.driveLinks.workspaceId, ws)),
    ]);
    const byKey = new Map(links.map((l) => [`${l.entityType}:${l.entityId}`, l]));
    let failures = 0;
    let lastError = '';

    const ensure = async (type: LinkRow['entityType'], id: string, name: string, parent: string | undefined, upload?: { mime: string; path: string | null }) => {
      if (!parent) return undefined;
      const key = `${type}:${id}`;
      const l = byKey.get(key);
      try {
        if (l) {
          if (l.name !== name || l.parentDriveId !== parent || l.deletedAt) {
            await drive.update(l.driveId, { name: l.name !== name ? name : undefined, from: l.parentDriveId, to: parent });
            await this.pause();
            const next = { name, parentDriveId: parent, deletedAt: null };
            await this.db.update(schema.driveLinks).set(next).where(eq(schema.driveLinks.id, l.id));
            Object.assign(l, next);
          }
          return l.driveId;
        }
        let driveId: string;
        if (upload) {
          const path = upload.path ? join(uploadDir(), upload.path) : '';
          if (!path || !existsSync(path)) throw new DriveError(`The file ${name} is no longer on the server, so it cannot go to Drive`);
          driveId = await drive.upload(name, upload.mime, parent, path);
        } else driveId = await drive.createFolder(name, parent);
        await this.pause();
        const row = { id: uid('dl-'), workspaceId: ws, entityType: type, entityId: id, driveId, name, parentDriveId: parent, deletedAt: null };
        await this.db.insert(schema.driveLinks).values(row);
        byKey.set(key, row);
        if (upload?.path) {
          // Drive has it now: free the server's disk.
          await this.db.update(schema.attachments).set({ localPath: null }).where(eq(schema.attachments.id, id));
          try {
            unlinkSync(join(uploadDir(), upload.path));
          } catch {
            /* already gone */
          }
        }
        return driveId;
      } catch (e) {
        if (e instanceof DriveError && e.reconnect) throw e;
        failures++;
        lastError = (e as Error).message;
        this.log.warn(`${type} ${id}: ${lastError}`);
        return undefined;
      }
    };

    try {
      const spaceDrive = new Map<string, string | undefined>();
      const folderDrive = new Map<string, string | undefined>();
      const listDrive = new Map<string, string | undefined>();
      for (const s of [...spaces].sort((a, b) => a.position - b.position)) spaceDrive.set(s.id, await ensure('space', s.id, s.name, acct.rootFolderId));
      for (const f of [...folders].sort((a, b) => a.position - b.position)) folderDrive.set(f.id, await ensure('folder', f.id, f.name, spaceDrive.get(f.spaceId)));
      for (const l of [...lists].sort((a, b) => a.position - b.position)) listDrive.set(l.id, await ensure('list', l.id, l.name, l.folderId ? folderDrive.get(l.folderId) : spaceDrive.get(l.spaceId)));
      for (const f of files.filter((x) => !x.deletedAt)) await ensure('file', f.id, driveFileName(f.key, f.name), listDrive.get(f.listId), { mime: f.mime, path: f.localPath });

      // Deleted in K-OS: rename in Drive and keep. Only the top item is renamed; what was inside it stays as it was.
      const live = new Set([...spaces.map((x) => `space:${x.id}`), ...folders.map((x) => `folder:${x.id}`), ...lists.map((x) => `list:${x.id}`), ...files.filter((x) => !x.deletedAt).map((x) => `file:${x.id}`)]);
      const gone = [...byKey.entries()].filter(([k, l]) => !l.deletedAt && !live.has(k)).map(([, l]) => l);
      const goneIds = new Set(gone.map((l) => l.driveId));
      const deletedIds = new Set([...byKey.values()].filter((l) => l.deletedAt).map((l) => l.driveId));
      for (const l of gone) {
        const insideDeleted = goneIds.has(l.parentDriveId) || deletedIds.has(l.parentDriveId);
        const name = insideDeleted ? l.name : deletedName(l.name, l.entityType === 'file');
        try {
          if (!insideDeleted) {
            await drive.update(l.driveId, { name });
            await this.pause();
          }
          await this.db.update(schema.driveLinks).set({ deletedAt: new Date().toISOString(), name }).where(eq(schema.driveLinks.id, l.id));
        } catch (e) {
          if (e instanceof DriveError && e.reconnect) throw e;
          failures++;
          lastError = (e as Error).message;
        }
      }
      await this.db
        .update(schema.driveAccounts)
        .set({ lastSyncAt: new Date().toISOString(), lastError: failures ? `${failures} ${failures === 1 ? 'item' : 'items'} could not sync. Last problem: ${lastError}` : null })
        .where(eq(schema.driveAccounts.workspaceId, ws));
    } catch (e) {
      await this.db.update(schema.driveAccounts).set({ lastError: (e as Error).message }).where(eq(schema.driveAccounts.workspaceId, ws));
      this.log.error(`Sync stopped: ${(e as Error).message}`);
    }
  }

  /** Stream a file that only Drive has. */
  async downloadFromDrive(ws: string, attachmentId: string) {
    const a = await this.account(ws);
    const [l] = await this.db.select().from(schema.driveLinks).where(and(eq(schema.driveLinks.workspaceId, ws), eq(schema.driveLinks.entityType, 'file'), eq(schema.driveLinks.entityId, attachmentId)));
    if (!a || !l) return null;
    return (await this.client(a)).download(l.driveId);
  }
}
