import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, Layers, MapPin, ShieldCheck } from 'lucide-react';
import { createClient, DEFAULT_EMAIL } from './api/client';
import { cn } from './components/ui';
import { useWorkspace } from './hooks/useWorkspace';
import { navigateInventoryTab, navigateSite, navigateWorkspace, useWorkspaceLocation } from './hooks/workspaceLocation';
import { ROLE_NAV_CONFIG, type NavItem } from './hooks/roleNavigation';
import Dashboard from './views/Dashboard';
import { useGuardedRoute } from './hooks/useWorkflowGuard';
import History from './views/History';
import { roleLabels } from './types/workflow';
import Requisition from './views/Requisition';
import type { IssuePrefill } from './views/Requisition';
import Purchasing from './views/Purchasing';
import Receiving from './views/Receiving';
import Inventory from './views/Inventory';

export default function App() {
  const location = new URLSearchParams(useWorkspaceLocation());
  const [issuePrefill, setIssuePrefill] = useState<IssuePrefill>();
  const [email, setEmail] = useState(() => localStorage.getItem('sai-role-email') || DEFAULT_EMAIL);
  const [initialSiteId] = useState(() => localStorage.getItem('sai-site') || '');
  const siteId = location.get('site_id') ?? initialSiteId;
  const [revision, setRevision] = useState(0);
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const invalidate = useCallback(() => setRevision((old) => old + 1), []);
  const api = useMemo(() => createClient(email, invalidate), [email, invalidate]);
  const { workspace, catalog, error } = useWorkspace(api, revision, connectionAttempt);
  const user = workspace?.users.find((item) => item.email === email);
  const site = workspace?.sites.find((item) => item.site_id === siteId) ?? workspace?.sites[0];
  const navigation = user && ROLE_NAV_CONFIG[user.role];
  const current = useGuardedRoute(user, site?.site_id, api);
  const section = current?.tab;
  const view = workspace && user && site && {
    workspace, user, site, api, revision, catalog: catalog.filter((item) => item.site_id === site.site_id),
  };

  useEffect(() => {
    const restore = () => setIssuePrefill(undefined);
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);

  function showWorkspace(item: NavItem | null) {
    setIssuePrefill(undefined);
    navigateWorkspace(item);
  }

  function changeEmail(next: string) {
    localStorage.setItem('sai-role-email', next);
    navigateWorkspace(null, true);
    setEmail(next);
    setIssuePrefill(undefined);
  }

  return <div className="shell">
    <a className="skip-link" href="#main-content">Skip to content</a>
    <aside className="sidebar">
      <button className="wordmark" aria-label="SAI Operations home" onClick={() => showWorkspace(null)}>
        <span className="brand-symbol"><Layers size={22} strokeWidth={2.1} /></span>
        <span><strong>SIA Platform</strong><small>Operations workspace</small></span>
      </button>
      {navigation && <div className="sidebar-content">
        <p className="sidebar-label">{navigation.label}</p>
        <nav aria-label={navigation.label}>
          {navigation.items.map((item) => {
            const active = item === current || (item.tab === 'overview' && current && section !== 'history');
            const Icon = item.icon;
            return <button key={item.name} type="button" className={cn('nav-link', active && 'nav-active')}
              aria-current={active ? 'page' : undefined} onClick={() => showWorkspace(item)}>
              <Icon size={18} strokeWidth={1.8} /><span>{item.name}</span>
            </button>;
          })}
        </nav>
      </div>}
      <div className="sidebar-footer">
        <div className="site-tile"><span><MapPin size={17} /></span>
          <div><small>Current site</small><strong>{site?.site_code ?? 'Select a site'}</strong></div>
        </div>
      </div>
    </aside>
    <div className="content-shell">
      <header className="context-bar">
        <span className="context-brand">Operations <span>/</span> {current?.name ?? 'Workspace'}</span>
        <div className="context-controls">
          <span className="sap-label"><span aria-hidden="true" />Phase 2 SAP Sync: On Hold</span>
          <label className="context-select"><MapPin size={15} /><span className="sr-only">Site context</span>
            <select aria-label="Site context" value={site?.site_id ?? ''} disabled={!site} onChange={(event) => {
              localStorage.setItem('sai-site', event.target.value);
              navigateSite(event.target.value);
              setIssuePrefill(undefined);
            }}>{workspace?.sites.map((item) => <option key={item.site_id} value={item.site_id}>{item.site_code}</option>)}</select>
            <ChevronDown aria-hidden="true" size={14} />
          </label>
          <label className="context-select role-select"><span className="role-avatar"><ShieldCheck size={16} /></span>
            <span className="sr-only">Role switcher</span>
            <select aria-label="Role switcher" value={email} onChange={(event) => changeEmail(event.target.value)}>
              {!user && <option value={email}>{email}</option>}
              {workspace?.users.map((item) => <option key={item.user_id} value={item.email}>{roleLabels[item.role]}</option>)}
            </select><ChevronDown aria-hidden="true" size={14} />
          </label>
        </div>
      </header>
      <main id="main-content" className="page">
        {current && <div className="page-heading">
          <div><h1>{section === 'overview' ? 'System Administrator Dashboard' : current.name}</h1><p>{current.summary}</p></div>
        </div>}
        {error && <div className="notice danger" role="alert">
          <span>{error}</span>
          {!view && <button className="btn secondary" onClick={() => {
            if (!user) changeEmail(DEFAULT_EMAIL);
            setConnectionAttempt((attempt) => attempt + 1);
            invalidate();
          }}>Retry connection</button>}
        </div>}
        {(!view || !current) && !error && <div className="loading-stack" role="status" aria-label="Loading workspace"><div /><div /><div /></div>}
        {view && current && <div key={`${section}:${email}:${section === 'requisition' ? '' : view.site.site_id}`}>
          {view.user.role === 'ADMIN' && section !== 'history' && <div className="notice info mb-5">
            <ShieldCheck size={18} /> System Administrator — Read-Only Oversight
          </div>}
          {section === navigation?.landing.tab && <Dashboard {...view} />}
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
