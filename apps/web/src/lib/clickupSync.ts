import { useEffect } from 'react';
import { create } from 'zustand';
import { get, post, SERVER } from './api';
import { useStore } from '../store';

export type JobStatus = 'running' | 'done' | 'failed' | 'interrupted';
export interface JobBrief {
  id: string;
  status: JobStatus;
  kind: 'import' | 'sync' | 'full';
  startedBy: string | null;
  startedAt: string;
  finishedAt: string | null;
  counts: Record<string, number>;
  error: string | null;
}
export interface SyncStatus {
  canSave: boolean;
  connection: {
    teamName: string;
    spaceNames: string[];
    spaceCount: number;
    includeClosed: boolean;
    includeComments: boolean;
    auto: 'off' | 'hourly' | '3h' | 'daily';
    lastSyncedAt: string | null;
    savedBy: string;
  } | null;
  latest: (JobBrief & { progress: { listsDone: number; listsTotal: number; tasks: number; step: string }; heartbeatAt: string | null; log: string[] }) | null;
  recent: JobBrief[];
}

interface S {
  status: SyncStatus | null;
  error: string;
  refresh: () => Promise<void>;
  syncNow: (full?: boolean) => Promise<void>;
}

export const useSync = create<S>((set, getS) => ({
  status: null,
  error: '',
  refresh: async () => {
    try {
      const prev = getS().status?.latest;
      const status = await get<SyncStatus>('/api/import/clickup/status');
      set({ status, error: '' });
      // A job just finished: load what it brought in.
      if (prev?.status === 'running' && status.latest?.id === prev.id && status.latest.status !== 'running') void useStore.getState().resync();
    } catch (e) {
      set({ error: (e as Error).message });
    }
  },
  syncNow: async (full = false) => {
    try {
      await post('/api/import/clickup/sync', { full });
      await getS().refresh();
    } catch (e) {
      useStore.getState().toast((e as Error).message);
    }
  },
}));

/** One poller for the whole app (admins only): every 3 seconds while a job runs, else every minute. */
export function useSyncPoller(enabled: boolean) {
  const running = useSync((s) => s.status?.latest?.status === 'running');
  useEffect(() => {
    if (!enabled || !SERVER) return;
    void useSync.getState().refresh();
    const t = setInterval(() => void useSync.getState().refresh(), running ? 3000 : 60_000);
    return () => clearInterval(t);
  }, [enabled, running]);
}

export const KIND_LABEL = { import: 'Import', sync: 'Sync', full: 'Full sync' } as const;
export const AUTO_LABEL = { off: 'Off: only when someone presses Sync', hourly: 'Every hour', '3h': 'Every 3 hours', daily: 'Once a day' } as const;

export function pct(p?: { listsDone: number; listsTotal: number }) {
  if (!p || !p.listsTotal) return 0;
  return Math.min(100, Math.round((p.listsDone / p.listsTotal) * 100));
}
