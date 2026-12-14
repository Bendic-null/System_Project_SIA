export type Role = 'REQUESTOR' | 'ODM' | 'PROCUREMENT_SPEC' | 'STRATEGIC_LEAD' | 'GR_CREATOR' | 'STOCKROOM' | 'DCT' | 'FINANCE' | 'ADMIN';
export type NumberValue = number | string;
export type Decision = 'APPROVE' | 'RETURN' | 'REJECT';
export interface User { user_id: string; full_name: string; email: string; role: Role }
export interface AccountProfile extends User {
  role_label: string;
  department_scope: string;
  assigned_site_code: string | null;
  assigned_site_name: string | null;
  is_active: boolean;
  created_at: string | null;
  created_by_name: string | null;
}
export interface CostCenter { cost_center_id: string; code: string; department_name: string }
export interface Site { site_id: string; site_code: string; site_name: string; cost_centers: CostCenter[] }
export interface SiteRecord { site_id: string }
export interface CatalogItem extends SiteRecord {
  material_id: string; item_code: string; name: string; uom: string; is_standard: boolean;
  is_active: boolean; allowed_cost_center_ids: string[];
  default_cost_center_id: string | null; default_cost_center_code: string | null; default_cost_center_name: string | null;
  supplied_by_supplier_ids: string[];
  requires_food_safety: boolean; requires_coa: boolean; is_perishable: boolean; min_shelf_life_days: number;
  tracking_method: string; physical_qty: NumberValue; reserved_qty: NumberValue; available_qty: NumberValue;
}
export interface Supplier {
  supplier_id: string; name: string; supplier_code: string; contact_email: string | null; payment_terms: string | null;
  is_approved_vendor: boolean; supplied_material_ids: string[]; accredited_cost_center_codes: string[];
}
export interface PR {
  pr_id: string; pr_number: string; version: number; status: string; is_urgent: boolean;
  needed_by_date: string; purpose: string; requestor_id: string; requestor_name: string; cost_center_code: string; site_code: string;
}
export interface PRLine {
  pr_line_id: string; material_name: string | null; item_code: string | null; spec_description: string | null;
  item_type: string; material_id: string | null; requested_qty: NumberValue; uncovered_qty: NumberValue;
  uom: string; food_safety_doc_url: string | null;
  unit_price: NumberValue | null; currency: string | null; is_estimate: boolean | null; price_reference: string | null;
  linked_replenishment_id: string | null;
  cost_center_id: string | null; cost_center_code: string | null; cost_center_name: string | null;
  available_qty: NumberValue;
}
export interface PRDetail {
  pr: PR & { site_id: string; site_name: string; cost_center_id: string; cost_center_name: string;
    odm_decision_reason: string | null; decision_reason: string | null; revision_pr_id: string | null; urgency_reason: string | null;
    decision_role: Role | null; linked_issue_id: string | null };
  lines: PRLine[];
  edit_token: string;
  open_coverage: { reference: string }[];
  audit_history: { event_id: string; to_status: string; actor_role: Role; reason_code: string | null; created_at: string }[];
}
export interface PRSubmission {
  status: 'PENDING_ODM' | 'PENDING_PURCHASING';
  routed_to: 'ODM' | 'PURCHASING';
  is_urgent: boolean;
}
export interface PRStockConversion {
  pr_id: string; pr_number: string; site_id: string; cost_center_id: string; status: 'CONVERTED_TO_ISSUE';
  lines: { material_id: string; requested_qty: NumberValue }[];
}
export interface Quotation {
  quote_id: string; supplier_id: string; supplier_name: string; unit_price: NumberValue; currency: string;
  quoted_qty: NumberValue; lead_time_days: number; is_selected: boolean; warranty_terms: string | null;
}
export interface SupplierRequirements {
  requested_material_ids: string[];
  requested_cost_center_codes: string[];
}
export interface RFQ extends SiteRecord, SupplierRequirements {
  specialist_id: string;
  rfq_id: string; rfq_number: string; pr_id: string; pr_number: string; bid_deadline: string;
  status: string; waiver_approved: boolean; waiver_reason: string | null; waiver_doc_url: string | null;
  quotations: Quotation[];
}
export interface POLine {
  po_line_id: string; material_id: string | null; item_description: string; ordered_qty: NumberValue;
  received_qty: NumberValue; unit_price: NumberValue; tolerance_pct: NumberValue; uom: string;
  requires_coa: boolean | null; is_perishable: boolean | null; min_shelf_life_days: number | null;
}
export interface PO extends SiteRecord {
  sap_sync_status: string;
  po_id: string; po_number: string; pr_number: string; supplier_name: string; created_by: string;
  status: string; expected_delivery_date: string | null; decision_reason: string | null; lead_time_days: number | null;
  total_amount: NumberValue; currency: string; po_lines: POLine[];
}
export interface GRLine {
  gr_line_id: string; item_description: string; accepted_qty: NumberValue; rejected_qty: NumberValue;
  bin_location: string | null;
  expiry_date: string | null; coa_doc_url: string | null; unit_price: NumberValue; batch_lot_no: string | null;
}
export interface GR extends SiteRecord {
  sap_sync_status: string;
  gr_id: string; gr_number: string; po_id: string; po_number: string; supplier_id: string; supplier_name: string;
  status: string; po_status: string; received_at: string; expected_delivery_date: string | null; currency: string;
  po_lines: (POLine & { effective_shelf_life_days: number | null })[]; gr_lines: GRLine[];
}
export interface Invoice extends SiteRecord {
  invoice_id: string; supplier_invoice_no: string; supplier_name: string; po_number: string; gr_number: string;
  match_status: string; payment_reference: string | null; payment_date: string | null; variance_reason: string | null;
  ordered_qty: NumberValue; accepted_qty: NumberValue; billed_qty: NumberValue; po_total_amount: NumberValue;
  expected_amount: NumberValue; billed_amount: NumberValue; currency: string; po_currency: string;
}
export interface Batch { batch_id: string; batch_lot_no: string; bin_location: string | null; expiry_date: string | null; expired: boolean; remaining_qty: NumberValue }
export interface Balance extends SiteRecord {
  balance_id: string; material_id: string; item_code: string; material_name: string; uom: string;
  physical_qty: NumberValue; reserved_qty: NumberValue; quarantine_qty: NumberValue | null; net_available: NumberValue;
  reorder_point: NumberValue; safety_stock: NumberValue; tracking_method: string; status: string; stock_batches: Batch[];
}
export interface IssueLine {
  issue_line_id: string; material_id: string; batch_id: string | null; batch_lot_no: string | null;
  material_name: string; requested_qty: NumberValue; issued_qty: NumberValue; uom: string;
  pickable_batches: Pick<Batch, 'batch_id' | 'batch_lot_no' | 'remaining_qty'>[];
}
export interface Issue extends SiteRecord {
  issue_id: string; mis_number: string; requestor_id: string; requestor_name: string; status: string;
  cost_center_id: string; cost_center_code: string | null; cost_center_name: string | null;
  stock_issue_lines: IssueLine[];
  issue_disputes: { dispute_id: string; dispute_type: string; discrepancy_qty: NumberValue; status: string; evidence_url: string }[];
}
export interface Replenishment extends SiteRecord {
  replenishment_id: string; material_id: string; material_name: string; uom: string; status: string;
  calculation: Record<string, NumberValue> | null; suggested_qty: NumberValue | null;
  pr_number: string | null; reason: string | null;
}
export const roleLabels: Record<Role, string> = {
  REQUESTOR: 'Requestor', ODM: 'ODM', PROCUREMENT_SPEC: 'Procurement Specialist',
  STRATEGIC_LEAD: 'Strategic Lead', GR_CREATOR: 'GR Creator', STOCKROOM: 'Stockroom',
  DCT: 'DCT', FINANCE: 'Finance', ADMIN: 'Administrator',
};
