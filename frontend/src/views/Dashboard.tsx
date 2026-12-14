import { useEffect, useState } from 'react';
import {
  AlarmClock, ArrowRight, Boxes, ChevronRight, CircleCheck, ClipboardCheck, ClipboardList,
  FileCheck2, FilePenLine, FileWarning, History, MapPin, PackageCheck, PackageMinus,
  ReceiptText, RotateCcw, ShoppingCart, Truck, Users, Wallet, type LucideIcon,
} from 'lucide-react';
import { Empty, Panel, Status, Table, money, qty, type ViewProps } from '../components/ui';
import { ROLE_NAV_CONFIG } from '../hooks/roleNavigation';
import { useWorkspaceResource } from '../hooks/useWorkspace';
import { navigateWorkspace } from '../hooks/workspaceLocation';
import { roleLabels, type Role } from '../types/workflow';
import { formatAuditTimestamp } from '../utils/formatters';

interface Activity {
  event_id: string;
  document_number: string;
  entity_type: string;
  action_label: string;
  to_status: string | null;
  created_at: string;
}

type Counts = Record<string, number>;
interface Summary {
  kpis: Counts;
  recent_activities: Activity[];
}

function useSummary({ api, site, revision }: ViewProps) {
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const reload = () => { if (!document.hidden) setRefresh((n) => n + 1); };
    const timer = window.setInterval(reload, 60000);
    document.addEventListener('visibilitychange', reload);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', reload);
    };
  }, []);
  return useWorkspaceResource<Summary>(api, `/dashboard/summary?site_id=${site.site_id}`, revision + refresh);
}

interface Metric {
  label: string;
  icon: LucideIcon;
  value: (counts: Counts) => string;
  detail: string | ((counts: Counts) => string);
  tone?: 'amber' | 'sky' | 'green';
}

function countLabel(value: number, label: string) {
  return `${qty(value)} ${label}${value === 1 ? '' : 's'}`;
}

const purchasing: Metric[] = [
  { label: 'Urgent Approvals', icon: AlarmClock, tone: 'amber',
    value: k => qty(k.urgent_approvals_pending), detail: 'Awaiting Purchasing review' },
  { label: 'Open RFQs (3-Quote Progress)', icon: FileCheck2, tone: 'sky',
    value: k => qty(k.open_rfqs_count), detail: k => k.open_rfqs_count
      ? `${qty(k.quotes_toward_minimum)} of ${qty(k.quotes_required)} quotes · ${countLabel(k.rfqs_with_three_quotes_count, 'RFQ')} with 3+`
      : '3 supplier quotes per RFQ' },
  { label: 'Active / Dispatched POs', icon: Truck,
    value: k => `${qty(k.active_pos_count)} / ${qty(k.dispatched_pos_count)}`, detail: 'Includes partial deliveries' },
  { label: 'Accredited Suppliers', icon: Users, tone: 'sky',
    value: k => `QA: ${qty(k.accredited_suppliers_qa_count)} · PROD: ${qty(k.accredited_suppliers_prod_count)}`,
    detail: 'Approved vendors by cost center' },
];

const warehouse: Metric[] = [
  { label: 'Dispatched POs Awaiting GR', icon: Truck, tone: 'amber',
    value: k => qty(k.dispatched_pos_awaiting_gr), detail: 'Awaiting inspection' },
  { label: 'Posted Digital GRs', icon: PackageCheck,
    value: k => qty(k.posted_grs_count), detail: 'Posted at this site' },
  { label: 'Low-Stock / Reorder Alerts', icon: PackageMinus, tone: 'amber',
    value: k => qty(k.low_stock_alerts_count), detail: k => `${countLabel(k.pending_replenishments_count, 'replenishment')} pending review` },
  { label: 'Open Material Issue Slips', icon: ClipboardList, tone: 'sky',
    value: k => qty(k.open_mis_count), detail: 'Awaiting issue or acknowledgment' },
];

const accounts: Metric[] = [
  { label: 'Posted GRs Awaiting Invoice', icon: PackageCheck, tone: 'sky',
    value: k => qty(k.posted_grs_awaiting_invoice), detail: 'Available for matching' },
  { label: 'Matched Invoices', icon: CircleCheck,
    value: k => qty(k.matched_invoices_count), detail: 'Ready for Finance' },
  { label: '3-Way Match Variances', icon: FileWarning, tone: 'amber',
    value: k => qty(k.variance_invoices_count), detail: 'Disputed invoices' },
  { label: 'Total Billed Value (PHP ₱)', icon: Wallet,
    value: k => money(k.total_billed_php, 'PHP'), detail: k => countLabel(k.paid_invoices_count, 'paid invoice') },
];

const metrics: Record<Role, Metric[]> = {
  REQUESTOR: [
    { label: 'Draft PRs', icon: FilePenLine, tone: 'sky', value: k => qty(k.my_draft_prs), detail: 'Saved for submission' },
    { label: 'Returned (Needs Revision)', icon: RotateCcw, tone: 'amber',
      value: k => qty(k.my_returned_prs), detail: 'Review feedback and resubmit' },
    { label: 'Pending ODM / Approved', icon: ClipboardCheck,
      value: k => `${qty(k.my_pending_odm_prs)} / ${qty(k.my_approved_prs)}`, detail: 'Your purchase requests' },
    { label: 'Low-Stock Site Alerts', icon: PackageMinus, tone: 'amber',
      value: k => qty(k.low_stock_alerts_count), detail: 'At or below reorder point' },
  ],
  ODM: [
    { label: 'Awaiting ODM Review (Pending ODM)', icon: ClipboardCheck, tone: 'sky',
      value: k => qty(k.pending_odm_total), detail: 'Requests in the approval queue' },
    { label: 'Returned / Rejected', icon: RotateCcw, tone: 'amber',
      value: k => `${qty(k.returned_total)} / ${qty(k.rejected_total)}`, detail: 'Site purchase requests' },
    { label: 'Urgent Requests', icon: AlarmClock, tone: 'amber',
      value: k => qty(k.urgent_prs_total), detail: 'Active urgent PRs at this site' },
    { label: 'Site Low-Stock Alerts', icon: PackageMinus,
      value: k => qty(k.low_stock_alerts_count), detail: 'At or below reorder point' },
  ],
  PROCUREMENT_SPEC: purchasing, STRATEGIC_LEAD: purchasing,
  GR_CREATOR: warehouse, STOCKROOM: warehouse,
  DCT: accounts, FINANCE: accounts,
  ADMIN: [
    { label: 'Active PRs', icon: ClipboardList, tone: 'sky', value: k => qty(k.active_prs_count),
      detail: k => countLabel(k.urgent_prs_total, 'urgent request') },
    { label: 'Active Purchase Orders', icon: ShoppingCart, value: k => qty(k.active_pos_count),
      detail: k => `${qty(k.dispatched_pos_count)} dispatched or partially received` },
    { label: 'Posted Digital GRs', icon: PackageCheck, value: k => qty(k.posted_grs_count),
      detail: k => `${qty(k.posted_grs_awaiting_invoice)} awaiting invoice` },
    { label: 'Total Billed Value (PHP ₱)', icon: Wallet, tone: 'sky', value: k => money(k.total_billed_php, 'PHP'),
      detail: k => countLabel(k.variance_invoices_count, 'disputed invoice') },
  ],
};

const pipeline = [
  ['Requisition', 'active_prs_count', 'Active PRs'],
  ['ODM', 'pending_odm_total', 'Pending review'],
  ['Purchasing', 'open_rfqs_count', 'Open RFQs'],
  ['GR', 'pending_grs_count', 'Inspections due'],
  ['3-Way Match', 'unmatched_or_unpaid_invoices_count', 'Unmatched or unpaid'],
  ['Inventory', 'low_stock_alerts_count', 'Low-stock alerts'],
] as const;

function Pipeline({ counts, site }: { counts?: Counts; site: string }) {
  return <section className="panel p-5" aria-labelledby="pipeline-heading">
    <div className="flex items-center gap-2">
      <h2 className="font-bold" id="pipeline-heading">End-to-End Workflow</h2><span className="tag">{site}</span>
    </div>
    <ol className="mt-4 grid gap-2 sm:grid-cols-3 xl:grid-cols-6">
      {pipeline.map(([stage, key, label], index) =>
        <li key={key} className="relative rounded-lg bg-emerald-50/70 px-3 py-3">
          <div className="text-xs font-semibold text-emerald-900">{stage}</div>
          <strong className="block text-xl tabular-nums">{qty(counts?.[key])}</strong>
          <div className="text-xs text-slate-600">{label}</div>
          {index < pipeline.length - 1 && <ArrowRight size={20} aria-hidden="true"
            className="absolute top-1/2 -right-3.5 z-10 hidden -translate-y-1/2 rounded-full bg-white p-0.5 text-emerald-700 xl:block" />}
        </li>)}
    </ol>
  </section>;
}

function RecentActivities({ events, failed }: { events?: Activity[]; failed: boolean }) {
  return <Panel title="Recent Activities" blurb="Your latest 4 workflow actions"
    className="dashboard-activity overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm max-sm:[&_.panel-head]:flex-col"
    action={<button type="button" className="text-btn inline-flex items-center gap-1"
      onClick={() => navigateWorkspace({ tab: 'history' })}>View all in History <ArrowRight size={15} /></button>}>
    {events?.length ? <Table headings={['Reference / Entity', 'Action / Event', 'Status', 'Timestamp']}>
      {events.slice(0, 4).map((entry) => <tr key={entry.event_id}>
        <td className="mono max-w-52 wrap-anywhere font-semibold">{entry.document_number}</td>
        <td>{entry.action_label}<small className="block text-slate-500">{entry.entity_type.replaceAll('_', ' ')}</small></td>
        <td>{entry.to_status ? <Status value={entry.to_status} /> : '—'}</td>
        <td><time className="whitespace-nowrap tabular-nums" dateTime={entry.created_at}>{formatAuditTimestamp(entry.created_at)}</time></td>
      </tr>)}
    </Table> : events ? <div className="grid justify-items-center gap-2 px-4 py-9 text-center text-sm text-slate-600">
      <History size={22} className="text-slate-400" />No recent activities recorded for your account yet.
    </div> : <Empty>{failed ? 'Recent activities unavailable.' : 'Loading recent activities…'}</Empty>}
  </Panel>;
}

export default function Dashboard(props: ViewProps) {
  const { site, user } = props;
  const { data, error } = useSummary(props);
  const counts = data?.kpis;
  return <div className="section-stack min-w-0">
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Welcome, {user.full_name}</h1>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <span className="rounded-md bg-emerald-100 px-2 py-1 text-xs font-semibold text-emerald-900">{roleLabels[user.role]}</span>
          <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-600"><MapPin size={14} />{site.site_code}</span>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {ROLE_NAV_CONFIG[user.role].shortcuts.map(({ label, target }, index) =>
          <button type="button" key={label} className={index ? 'btn secondary' : 'btn primary'}
            onClick={() => navigateWorkspace(target)}>{label} <ArrowRight size={15} /></button>)}
      </div>
    </header>
    {error && <div className="notice danger" role="alert">Dashboard update failed. {error}</div>}
    <section className="stats-grid" aria-label="Dashboard summary" aria-busy={!counts && !error}>
      {metrics[user.role].map(({ label, icon: Icon, value, detail, tone }) =>
        <div key={label} className="panel flex flex-col gap-2 p-4">
          <div className="flex items-center justify-between gap-2 text-sm font-semibold leading-snug text-slate-700">
            {label}
            <span className={`stat-icon stat-${tone ?? 'green'}`}><Icon size={18} /></span>
          </div>
          <strong className="mt-auto text-2xl font-bold tracking-tight wrap-anywhere tabular-nums">{counts ? value(counts) : '—'}</strong>
          <span className="text-xs text-slate-600">{typeof detail === 'string' ? detail : counts && detail(counts)}</span>
        </div>)}
    </section>
    {user.role === 'ADMIN' && <Pipeline counts={counts} site={site.site_code} />}
    <RecentActivities events={data?.recent_activities} failed={Boolean(error)} />
  </div>;
}
