import { useCallback, useEffect, useMemo, useState } from 'react';
import { Boxes, ChevronDown, ClipboardList, Layers, MapPin, PackageCheck, ShieldCheck, ShoppingCart } from 'lucide-react';
import { createClient, DEFAULT_EMAIL } from './api/client';
import { cn } from './components/ui';
import { useWorkspace } from './hooks/useWorkspace';
import { departmentOf, navigateDepartment, navigateSite, useWorkspaceLocation } from './hooks/workspaceLocation';
import { roleLabels } from './types/workflow';
import Requisition from './views/Requisition';
import type { IssuePrefill } from './views/Requisition';
import Purchasing from './views/Purchasing';
import Receiving from './views/Receiving';
import Inventory from './views/Inventory';

const sections = [
  { id: 'requisition', name: 'Requisition', title: 'Requisition', icon: ClipboardList,
    summary: 'Create purchase requests, check live stock, and review department approvals.' },
  { id: 'purchasing', name: 'Purchasing', title: 'Purchasing', icon: ShoppingCart,
    summary: 'Compare supplier quotations, award RFQs, and dispatch approved purchase orders.' },
  { id: 'receiving', name: 'Delivery & 3-Way Match', title: 'Delivery & 3-Way Match', icon: PackageCheck,
    summary: 'Inspect deliveries, match supplier invoices, and record payments.' },
  { id: 'inventory', name: 'Inventory & Replenishment', title: 'Inventory & Replenishment', icon: Boxes,
    summary: 'Review site stock, issue materials, and prepare replenishment drafts.' },
] as const;

export default function App() {
  const location = new URLSearchParams(useWorkspaceLocation());
  const section = departmentOf(location);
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
  const current = sections.find((item) => item.id === section)!;
  const view = workspace && user && site && {
    workspace, user, site, api, revision, catalog: catalog.filter((item) => item.site_id === site.site_id),
  };

  useEffect(() => {
    const restore = () => setIssuePrefill(undefined);
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);

  function showDepartment(next: typeof section) {
    if (section !== next) setIssuePrefill(undefined);
    navigateDepartment(next);
  }

  function changeEmail(next: string) {
    localStorage.setItem('sai-role-email', next);
    setEmail(next);
    setIssuePrefill(undefined);
  }

  return <div className="shell">
    <a className="skip-link" href="#main-content">Skip to content</a>
    <aside className="sidebar">
      <button className="wordmark" aria-label="SAI Operations home" onClick={() => showDepartment('requisition')}>
        <span className="brand-symbol"><Layers size={22} strokeWidth={2.1} /></span>
        <span><strong>SIA Platform</strong><small>Operations workspace</small></span>
      </button>
      <div className="sidebar-content">
        <p className="sidebar-label">Departments</p>
        <nav aria-label="Departments">
          {sections.map(({ id, icon: Icon, name }) =>
            <button key={id} type="button" className={cn('nav-link', section === id && 'nav-active')}
              aria-current={section === id ? 'page' : undefined} onClick={() => showDepartment(id)}>
              <Icon size={18} strokeWidth={1.8} /><span>{name}</span>
            </button>
          )}
        </nav>
      </div>
      <div className="sidebar-footer">
        <div className="site-tile"><span><MapPin size={17} /></span>
          <div><small>Current site</small><strong>{site?.site_code ?? 'Select a site'}</strong></div>
        </div>
      </div>
    </aside>
    <div className="content-shell">
      <header className="context-bar">
        <span className="context-brand">Operations <span>/</span> {current.name}</span>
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
        <div className="page-heading">
          <div><h1>{current.title}</h1><p>{current.summary}</p></div>
        </div>
        {error && <div className="notice danger" role="alert">
          <span>{error}</span>
          {!view && <button className="btn secondary" onClick={() => {
            if (!user) changeEmail(DEFAULT_EMAIL);
            setConnectionAttempt((attempt) => attempt + 1);
            invalidate();
          }}>Retry connection</button>}
        </div>}
        {!view && !error && <div className="loading-stack" role="status" aria-label="Loading workspace"><div /><div /><div /></div>}
        {view && <div key={`${section}:${email}:${section === 'requisition' ? '' : view.site.site_id}`}>
          {section === 'requisition' && <Requisition {...view}
            goToInventory={(prefill) => {
              setIssuePrefill(prefill);
              if (prefill.siteId !== view.site.site_id) navigateSite(prefill.siteId);
              navigateDepartment('inventory');
            }} />}
          {section === 'purchasing' && <Purchasing {...view} />}
          {section === 'receiving' && <Receiving {...view} />}
          {section === 'inventory' && <Inventory {...view} prefill={issuePrefill?.siteId === view.site.site_id ? issuePrefill : undefined} />}
        </div>}
      </main>
    </div>
  </div>;
}
