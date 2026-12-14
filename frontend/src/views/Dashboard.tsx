import { useEffect, useState } from 'react';
import {
  AlarmClock, ArrowRight, Boxes, CheckCheck, ChevronRight, CircleAlert, CircleCheck, ClipboardCheck,
  ClipboardList, FileCheck2, FilePenLine, FileWarning, PackageCheck, PackageMinus, ReceiptText,
  RefreshCw, RotateCcw, ShoppingCart, Truck, Wallet, type LucideIcon,
} from 'lucide-react';
import { Empty, Panel, Status, Table, qty, type ViewProps } from '../components/ui';
import { adminWorkspaces } from '../hooks/roleNavigation';
import { useWorkspaceResource } from '../hooks/useWorkspace';
import { navigateWorkspace } from '../hooks/workspaceLocation';
import { roleLabels, type Role } from '../types/workflow';
import { formatAuditTimestamp } from '../utils/formatters';

type Metric = readonly [string, string, LucideIcon, 'amber' | 'green' | 'slate', string?];
const urgent = ['urgent_prs_count', 'Urgent PRs', AlarmClock, 'amber'] as const;
const openRfqs = ['open_rfqs_count', 'Open RFQs', FileCheck2, 'slate'] as const;
const lowStock = ['low_stock_alerts_count', 'Low-Stock Alerts', PackageMinus, 'amber'] as const;
const purchasing = [
  urgent, openRfqs,
  ['pending_dispatch_count', 'POs Pending Dispatch', ClipboardCheck, 'amber'],
  ['dispatched_pos_count', 'Active Dispatched POs', Truck, 'green'],
] as const;
const warehouse = [
  ['awaiting_gr_count', 'Dispatched POs Awaiting GR', Truck, 'amber'],
  lowStock,
  ['pending_replenishments_count', 'Replenishments Pending Lead', Boxes, 'slate'],
  ['open_disputes_count', 'Open Issue Disputes', CircleAlert, 'amber'],
] as const;
const accounts = [
  ['ready_for_invoice_count', 'Posted GRs Ready for Invoice', PackageCheck, 'slate'],
  ['matched_invoices_count', 'Invoices Matched (Ready to Pay)', CheckCheck, 'green'],
  ['invoice_variances_count', '3-Way Match Variances', FileWarning, 'amber'],
  ['paid_invoices_count', 'Paid Invoices', Wallet, 'green'],
] as const;
const metrics: Record<Role, readonly Metric[]> = {
  ADMIN: [
    ['active_prs_count', 'Active PRs', ClipboardList, 'slate'],
    ['pending_odm_count', 'Pending ODM Review', ClipboardCheck, 'amber'],
    urgent, openRfqs,
    ['active_pos_count', 'Active POs', ShoppingCart, 'green'],
    ['pending_grs_count', 'Pending GR Inspections', PackageCheck, 'amber'],
    ['unmatched_or_unpaid_invoices_count', 'Unmatched or Unpaid Invoices', ReceiptText, 'slate'],
    lowStock,
  ],
  REQUESTOR: [
    ['drafts_count', 'My Active Drafts', FilePenLine, 'slate'],
    ['pending_odm_count', 'Pending ODM Review', ClipboardCheck, 'amber'],
    ['returned_prs_count', 'Returned (Needs Action)', RotateCcw, 'amber'],
    ['ready_for_issue_count', 'Ready for Stock Issue', PackageCheck, 'green', 'Converted requests awaiting an issue and stock issues ready to pick'],
  ],
  ODM: [
    ['pending_odm_count', 'Pending My Approval', ClipboardCheck, 'amber'],
    urgent,
    ['approved_this_cycle_count', 'Approved This Cycle', CircleCheck, 'green', 'Your approvals this calendar month in Manila'],
    ['low_stock_alerts_count', 'Site Low-Stock Items', PackageMinus, 'amber'],
  ],
  PROCUREMENT_SPEC: purchasing, STRATEGIC_LEAD: purchasing,
  GR_CREATOR: warehouse, STOCKROOM: warehouse,
  DCT: accounts, FINANCE: accounts,
};

interface Activity {
  event_id: string;
  created_at: string;
  document_number: string;
  actor_name: string | null;
  actor_role: Role | null;
  department: string | null;
  from_status: string | null;
  to_status: string | null;
}

interface Summary {
  kpis: Record<string, number>;
  recent_activity: Activity[];
}

function AuditSnapshot({ events }: { events?: Activity[] }) {
  return <Panel title="Recent Activity" blurb="Latest changes across departments at this site, in Manila time."
    className="overflow-hidden max-sm:[&_.panel-head]:flex-col" action={<button type="button" className="btn primary"
      onClick={() => navigateWorkspace({ tab: 'history' })}>Open Global History &amp; Audit Trail <ArrowRight size={16} /></button>}>
    {events?.length ? <Table headings={['Date & Time', 'User', 'Department', 'Transition', 'Reference #']}>
      {events.map((entry) => <tr key={entry.event_id}>
        <td><time className="whitespace-nowrap tabular-nums" dateTime={entry.created_at}>{formatAuditTimestamp(entry.created_at)}</time></td>
        <td>{entry.actor_name ?? '—'}{entry.actor_role && <small className="block text-slate-600">{roleLabels[entry.actor_role]}</small>}</td>
        <td>{entry.department ?? '—'}</td>
        <td><div className="flex flex-wrap items-center gap-1.5">
          {entry.from_status && entry.from_status !== 'NONE' && <>
            <Status value={entry.from_status} /><ArrowRight size={14} aria-label="to" />
          </>}
          {entry.to_status && <Status value={entry.to_status} />}
        </div></td>
        <td className="mono max-w-48 wrap-anywhere font-semibold">{entry.document_number}</td>
      </tr>)}
    </Table> : <Empty>{events ? 'No activity recorded at this site yet.' : 'Loading recent activity…'}</Empty>}
  </Panel>;
}

export default function Dashboard({ api, site, user, revision }: ViewProps) {
  const [refresh, setRefresh] = useState(0);
  const { data, error } = useWorkspaceResource<Summary>(api, `/dashboard/summary?site_id=${site.site_id}`, revision + refresh);
  useEffect(() => {
    const reload = () => { if (!document.hidden) setRefresh((n) => n + 1); };
    const timer = window.setInterval(reload, 60000);
    document.addEventListener('visibilitychange', reload);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', reload);
    };
  }, []);
  const admin = user.role === 'ADMIN';
  return <div className="section-stack mb-5">
    {error && <div className="notice danger" role="alert">Could not refresh the dashboard. {error}
      <button className="btn secondary small" onClick={() => setRefresh((n) => n + 1)}>Retry</button></div>}
    <section aria-label="Action summary" aria-busy={!data && !error}>
      {admin && <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="font-bold">Operational Summary <span className="tag ml-1">{site.site_code}</span></h2>
        <button className="btn secondary small" onClick={() => setRefresh((n) => n + 1)}><RefreshCw size={14} /> Refresh</button>
      </div>}
      <div className="stats-grid">
        {metrics[user.role].map(([key, label, Icon, tone, hint]) =>
          <div key={key} className="stat" title={hint}>
            <span className={`stat-icon stat-${tone}`}><Icon size={19} /></span>
            <div><span>{label}</span><strong>{qty(data?.kpis[key])}</strong></div>
          </div>)}
      </div>
    </section>
    {admin && <>
      <section aria-label="All workspaces">
        <h2 className="pb-3 font-bold">All Workspaces</h2>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {adminWorkspaces.map((item) => <button key={item.name} type="button" onClick={() => navigateWorkspace(item)}
            className="panel group flex flex-col gap-2 p-4 text-left transition-colors hover:border-emerald-600">
            <span className="flex w-full items-center gap-2">
              <item.icon size={18} className="shrink-0 text-emerald-800" />
              <strong className="text-sm leading-snug">{item.name}</strong>
              <ChevronRight size={16} className="ml-auto shrink-0 text-slate-400 group-hover:text-emerald-800" />
            </span>
            <span className="text-xs leading-relaxed text-slate-600">{item.summary}</span>
            <span className="tag mt-auto self-start">{qty(data?.kpis[item.metric])} {item.badge}</span>
          </button>)}
        </div>
      </section>
      <AuditSnapshot events={data?.recent_activity} />
    </>}
  </div>;
}
