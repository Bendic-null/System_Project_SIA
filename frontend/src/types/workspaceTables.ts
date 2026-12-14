import type { WorkspaceTableConfig } from '../hooks/useAsyncWorkspaceTable';
import type { WorkspaceTableId } from '../hooks/workspaceLocation';

export const tables = {
  users: { id: 'users', path: '/admin/users', statuses: [], sorts: [], filters: ['role_filter'] },
  requests: {
    id: 'requests', path: '/purchase-requests',
    statuses: ['DRAFT', 'PENDING_ODM', 'PENDING_PURCHASING', 'APPROVED', 'RETURNED', 'REJECTED', 'CONVERTED_TO_ISSUE', 'LINKED_DUPLICATE'],
    sorts: [['pr_number', 'PR number'], ['purpose', 'Purpose'], ['requestor_name', 'Requestor'],
      ['needed_by_date', 'Needed by'], ['status', 'Status'], ['submitted_at', 'Submitted date']],
  },
  urgentRequests: {
    id: 'urgentRequests', path: '/purchase-requests/purchasing-review', statuses: [],
    sorts: [['pr_number', 'PR number'], ['needed_by_date', 'Needed by'], ['requestor_name', 'Requestor'],
      ['submitted_at', 'Submitted date']],
  },
  rfqs: {
    id: 'rfqs', path: '/rfqs', statuses: ['OPEN', 'EVALUATION', 'AWARDED', 'CANCELLED'],
    sorts: [['rfq_number', 'RFQ number'], ['pr_number', 'PR number'], ['bid_deadline', 'Bid deadline'], ['status', 'Status']],
  },
  orders: {
    id: 'orders', path: '/purchase-orders',
    statuses: ['DRAFT', 'PENDING_APPROVAL', 'RETURNED', 'REJECTED', 'APPROVED', 'DISPATCHED',
      'PARTIALLY_RECEIVED', 'FULLY_RECEIVED', 'CLOSED'],
    sorts: [['po_number', 'PO number'], ['supplier_name', 'Supplier'], ['expected_delivery_date', 'Expected delivery'],
      ['total_amount', 'Total amount'], ['status', 'Status'], ['dispatched_at', 'Dispatch date']],
  },
  receipts: {
    id: 'receipts', path: '/goods-receipts', statuses: ['PENDING_INSPECTION', 'REJECTED_DELIVERY', 'GR_POSTED'],
    sorts: [['gr_number', 'GR number'], ['po_number', 'PO number'], ['supplier_name', 'Supplier'],
      ['received_at', 'Receipt date'], ['expected_delivery_date', 'Expected delivery'], ['status', 'Status']],
  },
  invoices: {
    id: 'invoices', path: '/invoices', statuses: ['LOGGED', 'MATCHED', 'VARIANCE_DISPUTED', 'ON_HOLD', 'PAID'],
    sorts: [['supplier_invoice_no', 'Invoice number'], ['supplier_name', 'Supplier'], ['po_number', 'PO number'],
      ['match_status', 'Match status'], ['billed_amount', 'Billed amount'], ['payment_date', 'Payment date']],
  },
  balances: {
    id: 'balances', path: '/inventory/balances', statuses: ['AVAILABLE', 'REORDER_POINT_REACHED'],
    sorts: [['material_name', 'Item name'], ['item_code', 'Item code'], ['net_available', 'Net available'],
      ['physical_qty', 'Physical quantity'], ['reserved_qty', 'Reserved quantity'], ['reorder_point', 'Reorder point'],
      ['last_counted_at', 'Count date'], ['status', 'Stock status']],
  },
  issues: {
    id: 'issues', path: '/stock-issues',
    statuses: ['REQUESTED', 'READY_TO_PICK', 'SHORT_QUEUED', 'ISSUED_PENDING_ACK', 'ACKNOWLEDGED', 'DISPUTED'],
    sorts: [['mis_number', 'MIS number'], ['requestor_name', 'Requestor'], ['issued_at', 'Issue date'],
      ['acknowledged_at', 'Acknowledgment date'], ['status', 'Status']],
  },
  replenishments: {
    id: 'replenishments', path: '/replenishments',
    statuses: ['DRAFT', 'VARIANCE_BLOCKED', 'PENDING_LEAD', 'RETURNED', 'REJECTED', 'PR_CREATED'],
    sorts: [['material_name', 'Item name'], ['item_code', 'Item code'], ['suggested_qty', 'Suggested quantity'],
      ['pr_number', 'PR number'], ['status', 'Status']],
  },
  history: {
    id: 'history', path: '/history', statuses: [], sorts: [],
    filters: ['department_filter', 'entity_type', 'date_from', 'date_to'],
  },
} as const satisfies Record<WorkspaceTableId, WorkspaceTableConfig>;
