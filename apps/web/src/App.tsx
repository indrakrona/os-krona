import { useEffect, useState } from 'react';
import { useStore, loadFullTask, loadOlder, type Bootstrap } from './store';
import { SERVER, get } from './lib/api';
import { connectRealtime } from './lib/realtime';
import { LoginScreen, SetupScreen, InviteScreen, ResetScreen, ChoosePasswordScreen } from './components/AuthScreens';
import { PeopleView } from './components/PeopleView';
import { ImportView } from './components/ImportView';
import { DriveView } from './components/DriveView';
import type { Route } from './types';
import { Sidebar } from './components/Sidebar';
import { LocationView } from './components/LocationView';
import { MyTasksView } from './components/HomeView';
import { PersonalDashboard } from './components/PersonalDashboard';
import { CompanyDashboard } from './components/CompanyDashboard';
import { SettingsView } from './components/SettingsView';
import { PreviewBar } from './components/AccessViews';
import { Tray } from './components/Tray';
import { UpdateBar } from './components/UpdateBar';
import { useSyncPoller } from './lib/clickupSync';
import { InboxView } from './components/InboxView';
import { TaskPanel } from './components/TaskPanel';
import { SearchPalette } from './components/SearchPalette';
import { Dialogs } from './components/Dialogs';
import { ProjectsView, ProjectView } from './components/ProjectsView';

function routeToHash(r: Route): string {
  return 'id' in r ? `${r.kind}-${r.id}` : r.kind;
}

function hashToRoute(h: string): Route | null {
  const v = h.replace(/^#/, '');
  if (!v) return null;
  if (v === 'home' || v === 'mytasks' || v === 'company' || v === 'settings' || v === 'inbox' || v === 'everything' || v === 'people' || v === 'import' || v === 'drive' || v === 'projects') return { kind: v };
  const i = v.indexOf('-');
  if (i < 0) return null;
  const kind = v.slice(0, i);
  const id = v.slice(i + 1);
  if (kind === 'space' || kind === 'folder' || kind === 'list' || kind === 'project') return { kind, id };
  return null;
}

function exists(r: Route) {
  const s = useStore.getState();
  if (r.kind === 'list') return s.lists.some((l) => l.id === r.id);
  if (r.kind === 'folder') return s.folders.some((l) => l.id === r.id);
  if (r.kind === 'space') return s.spaces.some((l) => l.id === r.id);
  if (r.kind === 'company') return s.members.find((m) => m.id === s.meId)?.role === 'owner';
  return true;
}

type Gate = 'loading' | 'setup' | 'login' | 'invite' | 'reset' | 'choose' | 'ready' | 'offline';

/** Server mode: decide between first-run setup, an invitation, sign-in, or the app. */
export function Root() {
  const [gate, setGate] = useState<Gate>(SERVER ? 'loading' : 'ready');
  const [needsCode, setNeedsCode] = useState(false);
  const [meName, setMeName] = useState('');
  const invite = location.pathname.match(/^\/invite\/([A-Za-z0-9_-]+)/)?.[1];
  const reset = location.pathname.match(/^\/reset\/([A-Za-z0-9_-]+)/)?.[1];

  const boot = async () => {
    try {
      const st = await get<{ needsSetup: boolean; setupCodeRequired?: boolean; member: { name: string; mustChangePassword?: boolean } | null }>('/api/auth/state');
      setNeedsCode(!!st.setupCodeRequired);
      if (st.needsSetup) return setGate('setup');
      if (reset) return setGate('reset');
      if (!st.member) return setGate(invite ? 'invite' : 'login');
      if (st.member.mustChangePassword) {
        setMeName(st.member.name);
        return setGate('choose');
      }
      if (invite) history.replaceState(null, '', '/');
      useStore.getState().loadBootstrap(await get<Bootstrap>('/api/bootstrap'));
      const task = new URLSearchParams(location.search).get('task');
      if (task) {
        if (!useStore.getState().tasks.some((t) => t.id === task)) await loadFullTask(task).catch(() => null);
        useStore.getState().openTask(task);
        history.replaceState(null, '', location.pathname + location.hash);
      }
      connectRealtime();
      setGate('ready');
    } catch {
      setGate('offline');
    }
  };

  useEffect(() => {
    if (SERVER) void boot();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (gate === 'loading') return <div className="boot">Krona.</div>;
  if (gate === 'offline')
    return (
      <div className="boot boot--msg">
        <p>K-OS cannot reach its server right now.</p>
        <button className="btn btn--primary" onClick={() => { setGate('loading'); void boot(); }}>Try again</button>
      </div>
    );
  if (gate === 'setup') return <SetupScreen onDone={boot} needsCode={needsCode} />;
  if (gate === 'invite') return <InviteScreen token={invite!} onDone={boot} />;
  if (gate === 'reset') return <ResetScreen token={reset!} onDone={() => { history.replaceState(null, '', '/'); location.reload(); }} />;
  if (gate === 'login') return <LoginScreen onDone={boot} />;
  if (gate === 'choose') return <ChoosePasswordScreen name={meName} onDone={() => { setGate('loading'); void boot(); }} />;
  return <App />;
}

export function App() {
  const route = useStore((s) => s.route);
  // Finished tasks older than the start-up window load when you open the list, folder or space they are in.
  useEffect(() => {
    const st = useStore.getState();
    const ids =
      route.kind === 'list' ? [route.id] : route.kind === 'folder' ? st.lists.filter((l) => l.folderId === route.id).map((l) => l.id) : route.kind === 'space' ? st.lists.filter((l) => l.spaceId === route.id).map((l) => l.id) : [];
    if (ids.length) void loadOlder(ids);
  }, [route]);
  const searchOpen = useStore((s) => s.searchOpen);
  const toasts = useStore((s) => s.toasts);
  const previewing = useStore((s) => !!s.previewAs);
  const canSync = useStore((s) => SERVER && !s.previewAs && ['owner', 'admin'].includes(s.members.find((m) => m.id === s.meId)?.role ?? ''));
  useSyncPoller(canSync);
  const dismiss = useStore((s) => s.dismissToast);

  // Hash routing: read on load and on hashchange, write when the route changes.
  useEffect(() => {
    const apply = () => {
      // #task-<id>: open that task (links from Claude, emails and chat), on its list.
      const m = location.hash.match(/^#task-([\w-]+)$/);
      if (m) {
        const open = (t: { id: string; listId: string }) => {
          useStore.setState({ route: { kind: 'list', id: t.listId } });
          useStore.getState().openTask(t.id);
        };
        const t = useStore.getState().tasks.find((x) => x.id === m[1]);
        if (t) open(t);
        else if (SERVER) loadFullTask(m[1]).then((x) => x && open(x)).catch(() => useStore.getState().toast('That task is not available to you'));
        return;
      }
      const r = hashToRoute(location.hash);
      if (r && exists(r)) useStore.setState({ route: r });
    };
    apply();
    window.addEventListener('hashchange', apply);
    return () => window.removeEventListener('hashchange', apply);
  }, []);
  useEffect(() => {
    const h = routeToHash(route);
    if (location.hash.replace(/^#/, '') !== h) {
      try {
        history.replaceState(null, '', '#' + h);
      } catch {
        /* sandboxed: ignore */
      }
    }
  }, [route]);

  // Keyboard: Cmd/Ctrl+K opens search.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        useStore.getState().setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  return (
    <div className={previewing ? 'app app--preview' : 'app'}>
      <PreviewBar />
      <UpdateBar />
      <Sidebar />
      <main className="main">
        {route.kind === 'home' ? (SERVER && !previewing ? <PersonalDashboard /> : <MyTasksView />) : route.kind === 'mytasks' ? <MyTasksView /> : route.kind === 'company' ? <CompanyDashboard /> : route.kind === 'settings' ? <SettingsView /> : route.kind === 'inbox' ? <InboxView /> : route.kind === 'people' ? <PeopleView /> : route.kind === 'import' ? <ImportView /> : route.kind === 'drive' ? <DriveView /> : route.kind === 'projects' ? <ProjectsView /> : route.kind === 'project' ? <ProjectView key={route.id} id={route.id} /> : <LocationView route={route} />}
        <Tray />
      </main>
      <TaskPanel />
      {searchOpen && <SearchPalette />}
      <Dialogs />
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div className="toast" key={t.id}>
            {t.text}
            {t.undo && (
              <button onClick={() => { t.undo!(); dismiss(t.id); }}>Undo</button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
