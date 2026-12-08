import { Logger } from '@nestjs/common';
import { OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { AuthService, COOKIE } from './auth.service';
import { AccessService, type Ctx } from './access.service';
import type { MemberRow } from './base';

function readCookie(header: string | undefined, name: string) {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

/**
 * Live updates. Each socket joins its workspace room and a personal room.
 * Task events go only to people who can see the task's list.
 */
@WebSocketGateway({ path: '/socket.io' })
export class RealtimeGateway implements OnGatewayConnection {
  @WebSocketServer() server!: Server;
  private log = new Logger('Realtime');
  private ctxCache = new Map<string, { ctx: Ctx; at: number }>();

  constructor(
    private auth: AuthService,
    private access: AccessService,
  ) {}

  async handleConnection(socket: Socket) {
    const m = await this.auth.memberFromToken(readCookie(socket.handshake.headers.cookie, COOKIE));
    if (!m) {
      socket.emit('auth:required');
      socket.disconnect(true);
      return;
    }
    socket.data.member = m;
    await socket.join([`ws:${m.workspaceId}`, `m:${m.id}`]);
  }

  /** Call after any change to structure, grants or members, so cached permissions refresh. */
  invalidate() {
    this.ctxCache.clear();
  }

  private async ctxFor(m: MemberRow) {
    const hit = this.ctxCache.get(m.id);
    if (hit && Date.now() - hit.at < 10_000) return hit.ctx;
    const ctx = await this.access.load(m);
    this.ctxCache.set(m.id, { ctx, at: Date.now() });
    return ctx;
  }

  async emitForList(workspaceId: string, listId: string, event: string, payload: unknown) {
    if (!this.server) return;
    const sockets = await this.server.in(`ws:${workspaceId}`).fetchSockets();
    for (const s of sockets) {
      const m = s.data.member as MemberRow | undefined;
      if (!m) continue;
      try {
        if (this.access.level(await this.ctxFor(m), 'list', listId)) s.emit(event, payload);
      } catch (e) {
        this.log.warn((e as Error).message);
      }
    }
  }

  /** Tell everyone in the workspace that structure or people changed; clients reload what they can see. */
  emitStructure(workspaceId: string) {
    this.invalidate();
    this.server?.to(`ws:${workspaceId}`).emit('structure');
  }

  emitToMember(memberId: string, event: string, payload: unknown) {
    this.server?.to(`m:${memberId}`).emit(event, payload);
  }

  disconnectMember(memberId: string) {
    this.server?.in(`m:${memberId}`).disconnectSockets(true);
  }
}
