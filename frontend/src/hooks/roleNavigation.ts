import {
  Boxes, ClipboardCheck, ClipboardList, FileCheck2, History, LayoutDashboard,
  PackageCheck, ReceiptText, ShoppingCart, Timer, type LucideIcon,
} from 'lucide-react';
import type { Role } from '../types/workflow';
import type { Department, InventoryTab, WorkspaceRoute } from './workspaceLocation';

export interface NavItem extends WorkspaceRoute {
  name: string;
  icon: LucideIcon;
  summary: string;
  inventoryTabs?: readonly InventoryTab[];
}
interface Navigation {
  label: string;
  items: readonly NavItem[];
  landing: NavItem;
}

const requisitions: NavItem = { tab: 'requisition', name: 'My Requisitions', icon: ClipboardList,
  summary: 'Create purchase requests, check stock, and track your approvals.' };
const approvals: NavItem = { tab: 'requisition', name: 'PR Approvals', icon: ClipboardCheck, status: 'PENDING_ODM',
  summary: 'Review pending requests and check prior decisions.' };
const urgent: NavItem = { tab: 'purchasing', subtab: 'urgent', name: 'Urgent Approvals', icon: Timer,
  summary: 'Review priority requests routed directly to Purchasing.' };
const rfqs: NavItem = { tab: 'purchasing', subtab: 'rfqs', name: 'RFQs & Quotations', icon: FileCheck2,
  summary: 'Compare supplier quotations, review waivers, and track awards.' };
const orders: NavItem = { tab: 'purchasing', subtab: 'pos', name: 'Purchase Orders', icon: ShoppingCart,
  summary: 'Track order quantities, approvals, and dispatch.' };
const receipts: NavItem = { tab: 'receiving', subtab: 'grs', name: 'Goods Receipts (GR)', icon: PackageCheck,
  summary: 'Review delivery inspections, accepted quantities, and stock allocations.' };
const invoices: NavItem = { tab: 'receiving', subtab: 'invoices', name: 'Supplier Invoices & 3-Way Match', icon: ReceiptText,
  summary: 'Compare invoices with purchase orders and posted receipts, then check payment status.' };
const inventory: NavItem = { tab: 'inventory', subtab: 'balances', name: 'Inventory & Replenishment', icon: Boxes,
  inventoryTabs: ['balances', 'issues', 'replenishments'], summary: 'Review site stock, material issues, and replenishment drafts.' };
const history: NavItem = { tab: 'history', name: 'History', icon: History,
  summary: 'Review activity in your workflow, newest first. Times are shown in Manila time.' };
const overview: NavItem = { tab: 'overview', name: 'All Workspaces / Overview', icon: LayoutDashboard,
  summary: 'Review site operations, inspect workspace records, and follow recent decisions.' };

const purchasing = { label: 'Purchasing Workspace', items: [urgent, rfqs, orders, history], landing: rfqs };
const warehouse = { label: 'Warehouse & Receiving', items: [receipts, invoices, inventory, history] };
const accounts = { label: 'Accounts & 3-Way Match', items: [
  invoices, { ...receipts, summary: 'Check posted digital goods receipts for invoice verification.' },
  { ...orders, summary: 'Inspect dispatched and received purchase orders for invoice verification.' }, history,
], landing: invoices };

export const ROLE_NAV_CONFIG: Record<Role, Navigation> = {
  REQUESTOR: { label: 'Requestor Workspace', landing: requisitions, items: [
    requisitions, { ...inventory, name: 'Stock Issue & Inventory', subtab: 'issues', inventoryTabs: ['balances', 'issues'],
      summary: 'Request stock, acknowledge material issues, and view available balances.' }, history,
  ] },
  ODM: { label: 'Department Approval', landing: approvals, items: [
    approvals, { ...inventory, name: 'Site Inventory Overview', inventoryTabs: ['balances', 'replenishments'],
      summary: 'Inspect site balances and replenishment status.' }, history,
  ] },
  PROCUREMENT_SPEC: purchasing,
  STRATEGIC_LEAD: purchasing,
  GR_CREATOR: { ...warehouse, landing: receipts },
  STOCKROOM: { ...warehouse, landing: inventory },
  DCT: accounts,
  FINANCE: accounts,
  ADMIN: { label: 'System Administration', landing: overview, items: [
    overview, { ...history, name: 'Global History & Audit Trail', summary: 'Review activity across all users and departments in Manila time.' },
  ] },
};

export const adminWorkspaces = [
  { ...requisitions, name: 'Requisition', summary: 'Inspect all purchase requests and their line items.',
    metric: 'active_prs_count', badge: 'active' },
  { ...approvals, metric: 'pending_odm_count', badge: 'pending' },
  { ...urgent, metric: 'pending_purchasing_count', badge: 'awaiting review' },
  { ...rfqs, metric: 'open_rfqs_count', badge: 'open' },
  { ...orders, metric: 'active_pos_count', badge: 'active' },
  { ...receipts, metric: 'pending_grs_count', badge: 'pending inspection' },
  { ...invoices, metric: 'unmatched_or_unpaid_invoices_count', badge: 'unmatched or unpaid' },
  { ...inventory, metric: 'low_stock_alerts_count', badge: 'low stock' },
];

export function allowedViews(role: Role) {
  const { items } = ROLE_NAV_CONFIG[role];
  return role === 'ADMIN' ? [...items, ...adminWorkspaces] : items;
}

export function canView(role: Role, tab: Department, subtab?: string) {
  return allowedViews(role).some((item) => item.tab === tab &&
    (item.subtab === subtab || item.inventoryTabs?.some((id) => id === subtab)));
}

export function resolveView(role: Role, params: URLSearchParams) {
  if (params.has('view') || params.getAll('tab').length !== 1 || params.getAll('subtab').length > 1) return;
  const tab = params.get('tab');
  const legacy = params.get('table');
  const subtab = params.get('subtab') ?? (legacy === 'orders' ? 'pos' : legacy === 'urgentRequests' ? 'urgent'
    : legacy === 'receipts' ? 'grs' : legacy);
  const views = allowedViews(role).filter((item) => item.tab === tab);
  if (subtab == null) {
    if (tab === 'purchasing') return views.find((item) => item.subtab === 'rfqs');
    if (tab === 'receiving') return views.find((item) => item.subtab === 'grs');
    if (tab === 'requisition' && params.get('status') === 'PENDING_ODM' && role === 'ADMIN') return approvals;
    return views[0];
  }
  return views.find((item) => item.subtab === subtab || item.inventoryTabs?.some((id) => id === subtab));
}
