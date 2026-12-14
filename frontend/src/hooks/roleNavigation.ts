import {
  Boxes, ClipboardCheck, ClipboardList, FileCheck2, History, LayoutDashboard, Users,
  PackageCheck, ReceiptText, ShoppingCart, Timer, UserRound, type LucideIcon,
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
  shortcuts: readonly [Shortcut, Shortcut];
}

export const dashboard: NavItem = { tab: 'dashboard', name: 'Dashboard', icon: LayoutDashboard,
  summary: 'Your site metrics and recent activities.' };
export const profile: NavItem = { tab: 'profile', name: 'Profile', icon: UserRound,
  summary: 'Your sign-in details, assigned role and site.' };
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
const users: NavItem = { tab: 'users', name: 'Existing Users & Roles', icon: Users,
  summary: 'Manage access, update operational roles, and reset passwords.' };

interface Shortcut {
  label: string;
  target: NavItem;
}

function navigation(label: string, workspaces: NavItem[], shortcuts: Navigation['shortcuts']): Navigation {
  return { label, items: [dashboard, ...workspaces], shortcuts };
}

const stockRequests: NavItem = { ...inventory, name: 'Stock Issue & Inventory', subtab: 'issues',
  inventoryTabs: ['balances', 'issues'], summary: 'Request stock, acknowledge material issues, and view available balances.' };
const stockOverview: NavItem = { ...inventory, name: 'Site Inventory Overview', inventoryTabs: ['balances', 'replenishments'],
  summary: 'Inspect site balances and replenishment status.' };
const globalHistory: NavItem = { ...history, name: 'Global History & Audit Trail',
  summary: 'Review activity across all users and departments in Manila time.' };

const purchasing = navigation('Purchasing Workspace', [urgent, rfqs, orders, history], [
  { label: 'Review Urgent Approvals', target: urgent }, { label: 'Open RFQs & Quotations', target: rfqs },
]);
const warehouse = navigation('Warehouse & Receiving', [receipts, invoices, inventory, history], [
  { label: 'Receive Dispatched POs', target: receipts }, { label: 'Manage Stock & Reorders', target: inventory },
]);
const accounts = navigation('Accounts & 3-Way Match', [
  invoices, { ...receipts, summary: 'Check posted digital goods receipts for invoice verification.' },
  { ...orders, summary: 'Inspect dispatched and received purchase orders for invoice verification.' }, history,
], [
  { label: 'Log & Match Invoice', target: invoices }, { label: 'View Posted GRs', target: receipts },
]);

export const ROLE_NAV_CONFIG: Record<Role, Navigation> = {
  REQUESTOR: navigation('Requestor Workspace', [requisitions, stockRequests, history], [
    { label: '+ Create New PR', target: requisitions }, { label: 'Request Stock Issue', target: stockRequests },
  ]),
  ODM: navigation('Department Approval', [approvals, stockOverview, history], [
    { label: 'Review Pending PRs', target: approvals }, { label: 'View Site Inventory', target: stockOverview },
  ]),
  PROCUREMENT_SPEC: purchasing,
  STRATEGIC_LEAD: purchasing,
  GR_CREATOR: warehouse,
  STOCKROOM: warehouse,
  DCT: accounts,
  FINANCE: accounts,
  ADMIN: navigation('System Administration', [users, globalHistory], [
    { label: users.name, target: users }, { label: globalHistory.name, target: globalHistory },
  ]),
};

// Profile is a footer destination for every signed-in role.
function allowedViews(role: Role) {
  return [...ROLE_NAV_CONFIG[role].items, profile];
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
    return views[0];
  }
  return views.find((item) => item.subtab === subtab || item.inventoryTabs?.some((id) => id === subtab));
}
