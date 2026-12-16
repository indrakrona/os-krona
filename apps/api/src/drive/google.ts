import { createReadStream, statSync } from 'fs';
import { Readable } from 'stream';

/** Files and folders K-OS creates: K-OS writes only to these. */
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
/** Read-only access to the rest of the Drive, so a COS Google Sheet can be read from its link. K-OS never changes those files. */
export const READ_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';

export type FetchLike = (url: string, init?: RequestInit & { duplex?: 'half' }) => Promise<Response>;

export class DriveError extends Error {
  constructor(
    message: string,
    public status = 0,
    /** The Google account must be connected again (access was revoked or expired). */
    public reconnect = false,
  ) {
    super(message);
  }
}

export interface GoogleApp {
  clientId: string;
  clientSecret: string;
}

/** Fallback when no owner has entered a Google client on the Drive page. */
export const envGoogleApp = (): GoogleApp | null =>
  process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET ? { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET } : null;

export function authUrl(app: GoogleApp, redirectUri: string, state: string) {
  const q = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: `${DRIVE_SCOPE} ${READ_SCOPE} openid email`,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  });
  return `${AUTH}?${q}`;
}

/** Trade the code from Google's consent screen for a refresh token and the account's email. */
export async function exchangeCode(fetchImpl: FetchLike, app: GoogleApp, code: string, redirectUri: string) {
  const { clientId, clientSecret } = app;
  const res = await fetchImpl(TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' }),
  });
  const data = (await res.json().catch(() => ({}))) as { refresh_token?: string; access_token?: string; id_token?: string; error_description?: string };
  if (!res.ok || !data.refresh_token) throw new DriveError(data.error_description || 'Google did not give K-OS access. Try connecting again.', res.status);
  let email = '';
  try {
    email = JSON.parse(Buffer.from((data.id_token ?? '').split('.')[1] ?? '', 'base64url').toString()).email ?? '';
  } catch {
    /* no id token: email stays blank */
  }
  return { refreshToken: data.refresh_token, accessToken: data.access_token ?? '', email };
}

/** A small Google Drive client that acts for one connected account. */
export class DriveClient {
  private access = '';
  private expires = 0;

  constructor(
    private app: GoogleApp,
    private refreshToken: string,
    private fetchImpl: FetchLike = fetch,
  ) {}

  private async token() {
    if (this.access && Date.now() < this.expires - 60_000) return this.access;
    const { clientId, clientSecret } = this.app;
    const res = await this.fetchImpl(TOKEN, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ refresh_token: this.refreshToken, client_id: clientId, client_secret: clientSecret, grant_type: 'refresh_token' }),
    });
    const data = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
    if (!res.ok || !data.access_token) {
      const revoked = data.error === 'invalid_grant';
      throw new DriveError(revoked ? 'Google access was withdrawn or expired. Connect Google Drive again.' : 'K-OS could not sign in to Google Drive.', res.status, revoked);
    }
    this.access = data.access_token;
    this.expires = Date.now() + (data.expires_in ?? 3600) * 1000;
    return this.access;
  }

  private async call(url: string, init: RequestInit & { duplex?: 'half' } = {}, retry = true): Promise<Response> {
    const res = await this.fetchImpl(url, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${await this.token()}` } });
    if (res.status === 401 && retry) {
      this.access = '';
      return this.call(url, init, false);
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      throw new DriveError(body.error?.message ?? `Google Drive answered ${res.status}`, res.status);
    }
    return res;
  }

  async createFolder(name: string, parent?: string): Promise<string> {
    const res = await this.call(`${API}/files?fields=id&supportsAllDrives=true`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER, ...(parent ? { parents: [parent] } : {}) }),
    });
    return ((await res.json()) as { id: string }).id;
  }

  /** Rename and/or move a file or folder. */
  async update(id: string, change: { name?: string; from?: string; to?: string }) {
    const q = new URLSearchParams({ fields: 'id', supportsAllDrives: 'true' });
    if (change.to && change.from !== change.to) {
      q.set('addParents', change.to);
      if (change.from) q.set('removeParents', change.from);
    }
    await this.call(`${API}/files/${encodeURIComponent(id)}?${q}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(change.name ? { name: change.name } : {}),
    });
  }

  /**
   * Create or replace a Google Doc from HTML: Drive converts it, so headings, lists, links and tables carry over.
   * With an id, the existing doc's content (and name) is replaced in place, keeping its link.
   */
  async writeDoc(id: string | null, name: string, html: string, parent: string): Promise<string> {
    const boundary = `kos${Date.now().toString(36)}`;
    const meta = id ? { name } : { name, parents: [parent], mimeType: 'application/vnd.google-apps.document' };
    const body =
      `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
      `--${boundary}\r\ncontent-type: text/html; charset=UTF-8\r\n\r\n${html}\r\n--${boundary}--`;
    const url = id ? `${UPLOAD}/files/${encodeURIComponent(id)}?uploadType=multipart&fields=id&supportsAllDrives=true` : `${UPLOAD}/files?uploadType=multipart&fields=id&supportsAllDrives=true`;
    const res = await this.call(url, { method: id ? 'PATCH' : 'POST', headers: { 'content-type': `multipart/related; boundary=${boundary}` }, body });
    return ((await res.json()) as { id: string }).id;
  }

  /** Upload a file from disk with a resumable upload (works for large files). */
  async upload(name: string, mime: string, parent: string, path: string): Promise<string> {
    const size = statSync(path).size;
    const start = await this.call(`${UPLOAD}/files?uploadType=resumable&fields=id&supportsAllDrives=true`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': mime, 'x-upload-content-length': String(size) },
      body: JSON.stringify({ name, parents: [parent] }),
    });
    const location = start.headers.get('location');
    if (!location) throw new DriveError('Google Drive did not accept the upload');
    const res = await this.fetchImpl(location, {
      method: 'PUT',
      headers: { 'content-type': mime, 'content-length': String(size) },
      body: Readable.toWeb(createReadStream(path)) as unknown as RequestInit["body"],
      duplex: 'half',
    });
    if (!res.ok) throw new DriveError(`Uploading to Google Drive failed (${res.status})`, res.status);
    return ((await res.json()) as { id: string }).id;
  }

  async download(id: string): Promise<Response> {
    return this.call(`${API}/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`);
  }

  /** A spreadsheet as .xlsx bytes: a Google Sheet is exported, an uploaded Excel file is downloaded. Read only. */
  async spreadsheet(id: string): Promise<{ name: string; buf: Buffer }> {
    const f = encodeURIComponent(id);
    const meta = (await (await this.call(`${API}/files/${f}?fields=name,mimeType,size&supportsAllDrives=true`)).json()) as { name: string; mimeType: string; size?: string };
    let res: Response;
    if (meta.mimeType === 'application/vnd.google-apps.spreadsheet') res = await this.call(`${API}/files/${f}/export?mimeType=${encodeURIComponent('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')}`);
    else if (/spreadsheetml|ms-excel/.test(meta.mimeType)) {
      if (Number(meta.size ?? 0) > 15 * 1024 * 1024) throw new DriveError('That file is larger than 15 MB.');
      res = await this.call(`${API}/files/${f}?alt=media&supportsAllDrives=true`);
    } else throw new DriveError('That link is not a spreadsheet.');
    return { name: meta.name, buf: Buffer.from(await res.arrayBuffer()) };
  }
}
