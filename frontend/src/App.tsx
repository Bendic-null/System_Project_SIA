import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { MapPin } from 'lucide-react';
import { createClient, SESSION_KEY, type ApiClient } from './api/client';
import { BrandSymbol, cn } from './components/ui';
import UserMenu from './components/UserMenu';
import { useWorkspace } from './hooks/useWorkspace';
import { navigateInventoryTab, navigateWorkspace, useWorkspaceLocation } from './hooks/workspaceLocation';
import { dashboard, profile, ROLE_NAV_CONFIG, type NavItem } from './hooks/roleNavigation';
import Dashboard from './views/Dashboard';
import Login from './views/Login';
import ExistingUsersRoles from './views/ExistingUsersRoles';
import { useGuardedRoute } from './hooks/useWorkflowGuard';
import History from './views/History';
import type { User } from './types/workflow';
import Profile from './views/Profile';
import Requisition from './views/Requisition';
import type { IssuePrefill } from './views/Requisition';
import Purchasing from './views/Purchasing';
import Receiving from './views/Receiving';
import Inventory from './views/Inventory';

export default function App() {
  const [token, setToken] = useState(() => sessionStorage.getItem(SESSION_KEY));
  const [user, setUser] = useState<User>();
  const [revision, setRevision] = useState(0);
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const invalidate = useCallback(() => setRevision(old => old + 1), []);
  const endSession = useCallback(() => {
    if (sessionStorage.getItem(SESSION_KEY) !== token) return;
    sessionStorage.removeItem(SESSION_KEY);
    setUser(undefined);
    setToken(null);
    setFailed(false);
    window.history.replaceState(null, '', '/login');
  }, [token]);
  const api = useMemo(() => token ? createClient(token, invalidate, endSession) : null, [token, invalidate, endSession]);

  useLayoutEffect(() => {
    const syncPath = () => {
      if (!token) window.history.replaceState(null, '', '/login');
      else if (window.location.pathname === '/login') window.history.replaceState(null, '', '/?tab=dashboard');
    };
    syncPath();
    window.addEventListener('popstate', syncPath);
    return () => window.removeEventListener('popstate', syncPath);
  }, [token]);

  useEffect(() => {
    if (!api || user) return;
    const controller = new AbortController();
    setFailed(false);
    api.get<User>('/auth/me', controller.signal).then(profile => {
      if (!controller.signal.aborted) setUser(profile);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [api, user, retry]);

  if (!api) return <Login onSuccess={session => {
    sessionStorage.setItem(SESSION_KEY, session.access_token);
    window.history.replaceState(null, '', '/?tab=dashboard');
    setToken(session.access_token);
    setUser(session.user);
  }} />;
  if (!user) return <main className="grid min-h-dvh place-items-center" role="status">
    {failed ? <div className="panel grid gap-4 p-6">
      Unable to verify your session.
      <button className="btn primary" onClick={() => setRetry(n => n + 1)}>Retry</button>
      <button className="btn secondary" onClick={endSession}>Return to sign in</button>
    </div> : 'Checking your session…'}
  </main>;
  return <SignedInWorkspace key={user.user_id} user={user} api={api} revision={revision} endSession={endSession}
    refreshProfile={() => setUser(undefined)} />;
}

function SignedInWorkspace({ user, api, revision, endSession, refreshProfile }: {
  user: User; api: ApiClient; revision: number; endSession: () => void; refreshProfile: () => void;
}) {
  const [signingOut, setSigningOut] = useState(false);
  async function signOut() {
    setSigningOut(true);
    try {
      await api.post('/auth/logout');
    } catch {
      // Clear this tab even if the server is unavailable.
    } finally {
      endSession();
    }
  }

  const location = new URLSearchParams(useWorkspaceLocation());
  const [issuePrefill, setIssuePrefill] = useState<IssuePrefill>();
  const siteId = location.get('site_id');
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const { workspace, catalog, error } = useWorkspace(api, revision, connectionAttempt, user.role);
  const site = workspace?.sites.find(item => item.site_id === siteId)
    ?? workspace?.sites.find(item => item.site_code === 'CEB-MAIN') ?? workspace?.sites[0];
  const navigation = ROLE_NAV_CONFIG[user.role];
  const current = useGuardedRoute(user);
  const section = current?.tab;
  const view = workspace && site && {
    workspace, user, site, api, revision, catalog: catalog.filter((item) => item.site_id === site.site_id),
  };

  useEffect(() => {
    const restore = () => setIssuePrefill(undefined);
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);

  function showWorkspace(item: NavItem) {
    setIssuePrefill(undefined);
    navigateWorkspace(item);
  }

  return <div className="shell">
    <a className="skip-link" href="#main-content">Skip to content</a>
    <aside className="sidebar">
      <button className="wordmark" aria-label="SIA Operations home" onClick={() => showWorkspace(dashboard)}>
        <BrandSymbol />
        <span><strong>SIA Platform</strong><small>Operations workspace</small></span>
      </button>
      {navigation && <div className="sidebar-content">
        <p className="sidebar-label">{navigation.label}</p>
        <nav aria-label={navigation.label}>
          {navigation.items.map((item) => {
            const active = item === current;
            const Icon = item.icon;
            return <button key={item.name} type="button" className={cn('nav-link', active && 'nav-active')}
              aria-current={active ? 'page' : undefined} onClick={() => showWorkspace(item)}>
              <Icon size={18} strokeWidth={1.8} /><span>{item.name}</span>
            </button>;
          })}
        </nav>
      </div>}
      <UserMenu user={user} signingOut={signingOut} onSignOut={signOut} onProfile={() => showWorkspace(profile)} />
    </aside>
    <div className="content-shell">
      <header className="context-bar">
        <span className="context-brand">Operations <span>/</span> {current?.name ?? 'Workspace'}</span>
        <div className="context-controls">
          <span className="sap-label"><span aria-hidden="true" />Phase 2 SAP Sync: On Hold</span>
          <div className="site-tile cursor-default select-none">
            <MapPin size={17} aria-hidden="true" />
            <span>Current site</span>
            <strong>{site?.site_code ?? '—'}</strong>
          </div>
        </div>
      </header>
      <main id="main-content" className="page">
        {current && section !== 'dashboard' && <div className="page-heading">
          <div><h1>{current.name}</h1><p>{current.summary}</p></div>
        </div>}
        {error && <div className="notice danger" role="alert">
          <span>{error}</span>
          {!view && <button className="btn secondary" onClick={() => {
            setConnectionAttempt((attempt) => attempt + 1);
          }}>Retry connection</button>}
        </div>}
        {section === 'profile' && <Profile api={api} user={user} />}
        {section !== 'profile' && (!view || !current) && !error && <div className="loading-stack" role="status" aria-label="Loading workspace"><div /><div /><div /></div>}
        {view && current && <div key={`${section}:${section === 'requisition' ? '' : view.site.site_id}`}>
          {section === 'dashboard' && <Dashboard {...view} />}
          {section === 'users' && <ExistingUsersRoles {...view} refreshProfile={refreshProfile} />}
          {section === 'history' && <History {...view} />}
          {section === 'requisition' && <Requisition {...view}
            goToInventory={(prefill) => {
              setIssuePrefill(prefill);
              navigateInventoryTab('issues', prefill.siteId);
            }} />}
          {section === 'purchasing' && <Purchasing {...view} />}
          {section === 'receiving' && <Receiving {...view} />}
          {section === 'inventory' && <Inventory {...view} prefill={issuePrefill?.siteId === view.site.site_id ? issuePrefill : undefined} />}
        </div>}
      </main>
    </div>
  </div>;
}
