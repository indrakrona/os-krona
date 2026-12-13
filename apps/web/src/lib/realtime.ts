import { io, type Socket } from 'socket.io-client';
import { useStore } from '../store';
import type { Notice, Task } from '../types';

let socket: Socket | null = null;
let structureTimer: ReturnType<typeof setTimeout> | undefined;

/** Live updates from the server: tasks, inbox items, and a nudge to reload when structure or people change. */
export function connectRealtime() {
  if (socket) return;
  socket = io({ path: '/socket.io', transports: ['websocket', 'polling'] });
  const st = () => useStore.getState();
  let first = true;
  socket.on('connect', () => {
    st().setOnline(true);
    // The app has just loaded everything; only a reconnect needs to catch up (on what changed meanwhile).
    if (first) first = false;
    else void st().resync();
  });
  socket.on('disconnect', () => st().setOnline(false));
  socket.on('auth:required', () => location.reload());
  socket.on('task:upsert', (t: Task) => st().upsertTask(t));
  socket.on('task:remove', (p: { id: string; subtaskIds?: string[] }) => st().removeTasksLocal([p.id, ...(p.subtaskIds ?? [])]));
  socket.on('notice', (n: Notice) => st().addNotice(n));
  socket.on('structure', () => {
    clearTimeout(structureTimer);
    structureTimer = setTimeout(() => void st().resync(), 250);
  });
}

export function disconnectRealtime() {
  socket?.close();
  socket = null;
}
