import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { ApiError } from './api/errors';
import { clearSession, refresh, getSessionExpired, subscribeAuth } from './api/auth';
import { AdminDenied, PageNotFound, SessionExpired } from './app/RiskManagerStates';
import { API_CONFIGURED } from './api/config';
import { portalHome } from './api/portal';
import { MapRoot } from './map/MapRoot';
import { canAdmin, SessionProvider, useAuthStatus, useSession } from './app/Session';
import { ToastProvider } from './app/Toast';
import { useWorkspaceState } from './app/TopBar';
import { JumpTo } from './app/JumpTo';
import { DASHBOARD_PATH, executivePath, match, navigate, useLocation } from './lib/router';
import { NoWorkspace } from './screens/NoWorkspace';
import { AuthPortal } from './screens/AuthPortal';
import { Empty } from './screens/Empty';
import { Main } from './screens/Main';
import { Home } from './screens/Home';
import { Agent } from './screens/agent/Agent';
import { EmbeddedPage } from './screens/agent/Embedded';
import { embedded } from './lib/embed';
import { ExecutiveFrame } from './screens/exec/Frame';
import { Overview, Register, SetUp } from './screens/exec/Overview.tsx';
import { Brief } from './screens/exec/Brief';
import { Compliance } from './screens/Compliance';
import { Admin } from './screens/Admin';
import { InterestsSheet } from './assistant/Interests.tsx';
import { RiskView } from './screens/RiskView';
import { Scenario, ScenarioLoading } from './screens/Scenario';
import { Connect } from './screens/Connect';
import { Confirm } from './screens/Confirm';
import { ErrorState } from './ui/parts';
import { motionOff } from './lib/motion';

export function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: (n, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 1,
        retryDelay: (_, e) => (e instanceof ApiError && e.retryAfter ? e.retryAfter * 1000 : 1000) + Math.random() * 500,
        refetchOnWindowFocus: false,
        staleTime: 30_000,
      },
      mutations: { retry: false },
    },
  });
}

export function App({ client }: { client?: QueryClient }) {
  const [qc] = useState(() => client ?? makeQueryClient());
  return (
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <div className="app">
          <Root />
        </div>
      </ToastProvider>
    </QueryClientProvider>
  );
}

function Card({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <section className="card glass" aria-label={title}>
      <h1 className="h2">{title}</h1>
      {children}
    </section>
  );
}

const isAuthRoute = (p: string) => p === '/sign-in' || p === '/sign-up' || p === '/forgot-password';

function Root() {
  const status = useAuthStatus();
  const expired = useSyncExternalStore(subscribeAuth, getSessionExpired, getSessionExpired);
  const client = useQueryClient();
  const { path, query } = useLocation();
  const authPath = isAuthRoute(path);
  const agent = path === '/agent';
  const loading = agent ? <div className="hx ag-opening" role="status"><span className="vh">Opening the Agent</span></div>
    : path === '/scenarios' ? <ScenarioLoading executive={executivePath(path, query)} /> : null;
  // The Agent has no map: it never loads one, but it keeps the one that is there, so going back to it is instant.
  const mapped = useRef(false);
  if (!agent) mapped.current = true;
  const overMap = (page: ReactNode) => (mapped.current ? <MapRoot>{page}</MapRoot> : page);

  useEffect(() => {
    if (expired) client.clear();
    if (status === 'signed-out' && !expired && !authPath) navigate('/sign-in', { replace: true });
  }, [status, expired, authPath, client]);

  if (!API_CONFIGURED)
    return (
      <MapRoot veil>
        <Card title="The API address is missing">
          <span className="body15">Build the dashboard with VITE_API_URL set to the API’s base URL.</span>
        </Card>
      </MapRoot>
    );
  if (expired) return <SessionExpired onContinue={() => { clearSession(); navigate('/sign-in', { replace: true }); }} />;
  if (status === 'unavailable') return (
    <MapRoot>
      <Card title="Your session could not be restored">
        <button type="button" className="b" onClick={() => void refresh()}>Try again</button>
      </Card>
    </MapRoot>
  );
  if (status === 'unknown') return authPath ? null : overMap(loading);
  if (status === 'signed-out') {
    const mode = path === '/sign-up' ? 'sign-up' : path === '/forgot-password' ? 'forgot-password' : 'sign-in';
    return <AuthPortal mode={mode} />;
  }
  return overMap(
    <SessionProvider
      loading={loading}
      error={(retry, err) => (
        <Card title="Your workspace did not load">
          <ErrorState error={err} retry={retry} title="" />
        </Card>
      )}
      noWorkspace={<NoWorkspace />}
    >
      <Shell />
    </SessionProvider>,
  );
}

/** How long <html> keeps .rp-arrive: long enough for a slow first map load (live.css). */
const ARRIVE_MS = 5000;

/** The arrival sequence, once per page load, after sign-in; never under reduced motion. */
function useArrival() {
  useEffect(() => {
    if (motionOff()) return;
    const root = document.documentElement;
    root.classList.add('rp-arrive');
    const t = setTimeout(() => root.classList.remove('rp-arrive'), ARRIVE_MS);
    return () => {
      clearTimeout(t);
      root.classList.remove('rp-arrive');
    };
  }, []);
}

function Shell() {
  const [jump, setJump] = useState(false);
  const { user, workspace, portalRole, profileReady } = useSession();
  const { path, query } = useLocation();
  const authPath = isAuthRoute(path);
  const agent = path === '/agent';

  const executive = executivePath(path, query);
  useArrival();

  useEffect(() => {
    if (authPath && profileReady) navigate(portalHome(portalRole), { replace: true });
  }, [authPath, profileReady, portalRole]);

  useEffect(() => {
    if (agent) return; // there it searches the chats
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !document.querySelector('.rm-key-scrim')) {
        e.preventDefault();
        setJump((j) => !j);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [agent]);

  if (authPath) return null;
  if (embedded()) return <EmbeddedPage executive={executive}><Screen /></EmbeddedPage>;
  if (agent) return <><Agent key={`${user.id}:${workspace.id}`} /><InterestsSheet /></>;

  return (
    <>
      {executive
        ? <ExecutiveFrame onJump={() => setJump(true)}><Screen /></ExecutiveFrame>
        : <ExecutiveFrame mode="manager" onJump={() => setJump(true)}><Screen /></ExecutiveFrame>}
      {jump && <JumpTo onClose={() => setJump(false)} />}
      <InterestsSheet />
    </>
  );
}

function Screen() {
  const { path, query } = useLocation();
  const { workspace, role, portalRole } = useSession();
  const { ready, sources, connections } = useWorkspaceState();

  let m: Record<string, string> | null;
  if ((m = match('/risks/:id', path))) return <RiskView key={m.id} id={m.id} />;
  if ((m = match('/sources/:id/confirm', path))) return <Confirm key={m.id} id={m.id} />;
  if (path === '/connect') return <Connect />;
  // Compliance & Admin work even before a supply-chain source is connected.
  if (path === '/compliance') return <Compliance key={workspace.id} />;
  if (path === '/admin') return !executivePath(path, query) && !canAdmin(role, portalRole)
    ? <AdminDenied role={role} executive={portalRole === 'executive'} /> : <Admin key={workspace.id} />;

  if (path === DASHBOARD_PATH || path === '/register' || path === '/risks' || path === '/scenarios' || path === '/executive') {
    if (sources.isPending || connections.isPending) {
      return path === '/scenarios' ? <ScenarioLoading executive={executivePath(path, query)} /> : null;
    }
    if ((sources.isError && !sources.data) || (connections.isError && !connections.data))
      return (
        <Card title="Your sources did not load">
          <ErrorState error={sources.error ?? connections.error} retry={() => { void sources.refetch(); void connections.refetch(); }} title="" />
        </Card>
      );
    if (!ready) {
      const pending = sources.data.items.find((s) => s.status === 'new' || s.status === 'mapping_suggested') ?? null;
      if (executivePath(path,query)) return <SetUp pending={pending?.id} />;
      return (
        <>
          <div className="veil" aria-hidden="true" />
          <Empty key={workspace.id} pending={pending} hasConnection={connections.data.items.some((c) => c.status === 'active')} />
        </>
      );
    }
    if (path === '/scenarios') return <Scenario key={workspace.id} />;
    if (path === '/executive') return query.get('panel') === 'brief'
      ? <Brief key={workspace.id} /> : <Overview key={workspace.id} />;
    if (executivePath(path, query) && (path === '/register' || path === '/risks')) return <Register key={workspace.id} />;
    // The Risks list answers at /register and /risks. The dashboard is the assistant
    // beside the globe.
    if (path === DASHBOARD_PATH) return <Home key={workspace.id} />;
    return <Main key={`${workspace.id}:risks`} />;
  }
  return <PageNotFound />;
}
