-- ============================================================================
-- SAI SYSTEM — REVISED POSTGRESQL SCHEMA (COMPLETE & VERIFIED)
-- Includes:
--   - All 22 tables (including cost_center_materials & supplier_materials)
--   - Per-line cost_center_id on pr_lines for auto-assigned cost centers
--   - Corrected 1-to-1 UNIQUE constraints & Foreign Keys
--   - Phase 2 SAP Hold flags (sap_sync_status = 'DEFERRED_PHASE_2')
-- ============================================================================

BEGIN;

-- ============================================================================
-- ENUMS
-- ============================================================================
DO $$ BEGIN
    CREATE TYPE user_role AS ENUM (
        'REQUESTOR', 'ODM', 'PROCUREMENT_SPEC', 'STRATEGIC_LEAD',
        'GR_CREATOR', 'STOCKROOM', 'DCT', 'FINANCE', 'ADMIN'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE tracking_method AS ENUM ('NONE', 'FIFO', 'FEFO');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE item_type AS ENUM ('STANDARD', 'NON_STANDARD');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE pr_status AS ENUM (
        'DRAFT', 'PENDING_ODM', 'RETURNED', 'REJECTED',
        'APPROVED', 'CONVERTED_TO_ISSUE', 'LINKED_DUPLICATE'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE rfq_status AS ENUM ('OPEN', 'EVALUATION', 'AWARDED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE po_status AS ENUM (
        'DRAFT', 'PENDING_APPROVAL', 'RETURNED', 'REJECTED',
        'APPROVED', 'DISPATCHED', 'PARTIALLY_RECEIVED', 'FULLY_RECEIVED', 'CLOSED'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE gr_status AS ENUM ('PENDING_INSPECTION', 'REJECTED_DELIVERY', 'GR_POSTED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE invoice_match_status AS ENUM ('LOGGED', 'MATCHED', 'VARIANCE_DISPUTED', 'ON_HOLD', 'PAID');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE issue_status AS ENUM (
        'REQUESTED', 'READY_TO_PICK', 'SHORT_QUEUED',
        'ISSUED_PENDING_ACK', 'ACKNOWLEDGED', 'DISPUTED'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE dispute_type AS ENUM ('SHORTAGE', 'DAMAGE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE dispute_status AS ENUM ('OPEN', 'INFO_REQUESTED', 'RESOLVED_PENDING_ACK', 'CLOSED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE replenishment_status AS ENUM (
        'DRAFT', 'VARIANCE_BLOCKED', 'PENDING_LEAD', 'RETURNED', 'REJECTED', 'PR_CREATED'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ============================================================================
-- 1. CORE ACCESS, MASTER DATA, MAPPINGS & AUDIT
-- ============================================================================
CREATE TABLE IF NOT EXISTS users (
    user_id UUID PRIMARY KEY,
    tenant_id UUID NOT NULL,
    full_name VARCHAR NOT NULL,
    email VARCHAR UNIQUE NOT NULL,
    role user_role NOT NULL,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sites (
    site_id UUID PRIMARY KEY,
    tenant_id UUID NOT NULL,
    site_code VARCHAR UNIQUE NOT NULL,
    site_name VARCHAR NOT NULL,
    is_active BOOLEAN DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS cost_centers (
    cost_center_id UUID PRIMARY KEY,
    site_id UUID NOT NULL REFERENCES sites(site_id),
    code VARCHAR UNIQUE NOT NULL,
    department_name VARCHAR NOT NULL,
    budget_limit NUMERIC(14, 2)
);

CREATE TABLE IF NOT EXISTS catalog_items (
    material_id UUID PRIMARY KEY,
    item_code VARCHAR UNIQUE NOT NULL,
    name VARCHAR NOT NULL,
    category VARCHAR NOT NULL,
    uom VARCHAR NOT NULL,
    is_standard BOOLEAN DEFAULT TRUE,
    requires_food_safety BOOLEAN DEFAULT FALSE,
    requires_coa BOOLEAN DEFAULT FALSE,
    is_perishable BOOLEAN DEFAULT FALSE,
    min_shelf_life_days INT DEFAULT 0,
    tracking_method tracking_method DEFAULT 'FIFO',
    is_active BOOLEAN DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS cost_center_materials (
    cost_center_id UUID NOT NULL REFERENCES cost_centers(cost_center_id) ON DELETE CASCADE,
    material_id UUID NOT NULL REFERENCES catalog_items(material_id) ON DELETE CASCADE,
    created_at TIMESTAMP DEFAULT NOW(),
    PRIMARY KEY (cost_center_id, material_id)
);

CREATE TABLE IF NOT EXISTS suppliers (
    supplier_id UUID PRIMARY KEY,
    supplier_code VARCHAR UNIQUE NOT NULL,
    name VARCHAR NOT NULL,
    contact_email VARCHAR,
    payment_terms VARCHAR,
    is_approved_vendor BOOLEAN DEFAULT TRUE,
    is_active BOOLEAN DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS supplier_materials (
    supplier_id UUID NOT NULL REFERENCES suppliers(supplier_id) ON DELETE CASCADE,
    material_id UUID NOT NULL REFERENCES catalog_items(material_id) ON DELETE CASCADE,
    created_at TIMESTAMP DEFAULT NOW(),
    PRIMARY KEY (supplier_id, material_id)
);

CREATE TABLE IF NOT EXISTS audit_events (
    event_id UUID PRIMARY KEY,
    entity_type VARCHAR NOT NULL,
    entity_id UUID NOT NULL,
    from_status VARCHAR,
    to_status VARCHAR NOT NULL,
    actor_id UUID NOT NULL REFERENCES users(user_id),
    actor_role VARCHAR NOT NULL,
    reason_code VARCHAR,
    evidence_url TEXT,
    idempotency_key VARCHAR UNIQUE NOT NULL,
    created_at TIMESTAMP DEFAULT NOW()
);

-- ============================================================================
-- 2. INVENTORY & REPLENISHMENT (BASE TABLES FOR FK REFERENCES)
-- ============================================================================
CREATE TABLE IF NOT EXISTS inventory_balances (
    balance_id UUID PRIMARY KEY,
    site_id UUID NOT NULL REFERENCES sites(site_id),
    material_id UUID NOT NULL REFERENCES catalog_items(material_id),
    physical_qty NUMERIC(12, 3) DEFAULT 0,
    reserved_qty NUMERIC(12, 3) DEFAULT 0,
    quarantine_qty NUMERIC(12, 3) DEFAULT 0,
    reorder_point NUMERIC(12, 3) DEFAULT 0,
    safety_stock NUMERIC(12, 3) DEFAULT 0,
    last_counted_at TIMESTAMP,
    CONSTRAINT uq_site_material_balance UNIQUE (site_id, material_id)
);

CREATE TABLE IF NOT EXISTS replenishments (
    replenishment_id UUID PRIMARY KEY,
    site_id UUID NOT NULL REFERENCES sites(site_id),
    material_id UUID NOT NULL REFERENCES catalog_items(material_id),
    proposed_by UUID NOT NULL REFERENCES users(user_id),
    approved_by_lead UUID REFERENCES users(user_id),
    assigned_requestor_id UUID REFERENCES users(user_id),
    system_recorded_qty NUMERIC(12, 3) NOT NULL,
    verified_physical_qty NUMERIC(12, 3) NOT NULL,
    avg_daily_usage_90d NUMERIC(12, 3),
    avg_lead_time_days INT,
    suggested_qty NUMERIC(12, 3),
    final_proposed_qty NUMERIC(12, 3),
    status replenishment_status DEFAULT 'DRAFT',
    reason TEXT
);

-- ============================================================================
-- 3. REQUISITION MODULE
-- ============================================================================
CREATE TABLE IF NOT EXISTS purchase_requests (
    pr_id UUID PRIMARY KEY,
    pr_number VARCHAR UNIQUE NOT NULL,
    version INT DEFAULT 1,
    parent_pr_id UUID REFERENCES purchase_requests(pr_id),
    site_id UUID NOT NULL REFERENCES sites(site_id),
    cost_center_id UUID NOT NULL REFERENCES cost_centers(cost_center_id),
    requestor_id UUID NOT NULL REFERENCES users(user_id),
    odm_approver_id UUID REFERENCES users(user_id),
    is_urgent BOOLEAN DEFAULT FALSE,
    urgency_reason TEXT,
    needed_by_date DATE NOT NULL,
    purpose TEXT NOT NULL,
    status pr_status DEFAULT 'DRAFT',
    odm_decision_reason TEXT,
    submitted_at TIMESTAMP,
    approved_at TIMESTAMP
);

CREATE TABLE IF NOT EXISTS pr_lines (
    pr_line_id UUID PRIMARY KEY,
    pr_id UUID NOT NULL REFERENCES purchase_requests(pr_id) ON DELETE CASCADE,
    material_id UUID REFERENCES catalog_items(material_id),
    cost_center_id UUID REFERENCES cost_centers(cost_center_id),
    item_type item_type NOT NULL,
    spec_description TEXT,
    requested_qty NUMERIC(12, 3) NOT NULL,
    uncovered_qty NUMERIC(12, 3),
    uom VARCHAR NOT NULL,
    food_safety_doc_url TEXT,
    linked_replenishment_id UUID UNIQUE REFERENCES replenishments(replenishment_id)
);

-- ============================================================================
-- 4. PURCHASING MODULE
-- ============================================================================
CREATE TABLE IF NOT EXISTS rfqs (
    rfq_id UUID PRIMARY KEY,
    rfq_number VARCHAR UNIQUE NOT NULL,
    pr_id UUID UNIQUE NOT NULL REFERENCES purchase_requests(pr_id),
    specialist_id UUID NOT NULL REFERENCES users(user_id),
    bid_deadline TIMESTAMP NOT NULL,
    waiver_approved BOOLEAN DEFAULT FALSE,
    waiver_reason TEXT,
    waiver_doc_url TEXT,
    status rfq_status DEFAULT 'OPEN'
);

CREATE TABLE IF NOT EXISTS quotations (
    quote_id UUID PRIMARY KEY,
    rfq_id UUID NOT NULL REFERENCES rfqs(rfq_id) ON DELETE CASCADE,
    supplier_id UUID NOT NULL REFERENCES suppliers(supplier_id),
    unit_price NUMERIC(14, 4) NOT NULL,
    currency VARCHAR(3) NOT NULL,
    quoted_qty NUMERIC(12, 3) NOT NULL,
    lead_time_days INT NOT NULL,
    warranty_terms VARCHAR,
    quote_doc_url TEXT,
    is_selected BOOLEAN DEFAULT FALSE,
    selection_rationale TEXT,
    submitted_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS purchase_orders (
    po_id UUID PRIMARY KEY,
    po_number VARCHAR UNIQUE NOT NULL,
    pr_id UUID NOT NULL REFERENCES purchase_requests(pr_id),
    quote_id UUID UNIQUE REFERENCES quotations(quote_id),
    supplier_id UUID NOT NULL REFERENCES suppliers(supplier_id),
    created_by UUID NOT NULL REFERENCES users(user_id),
    strategic_lead_id UUID REFERENCES users(user_id),
total_amount NUMERIC(14, 2) NOT NULL,
currency VARCHAR(3) NOT NULL,
expected_delivery_date DATE,
status po_status DEFAULT 'DRAFT',
decision_reason TEXT,
sap_sync_status VARCHAR DEFAULT 'DEFERRED_PHASE_2',
dispatched_at TIMESTAMP
);
CREATE TABLE IF NOT EXISTS po_lines (
po_line_id UUID PRIMARY KEY,
po_id UUID NOT NULL REFERENCES purchase_orders(po_id) ON DELETE CASCADE,
pr_line_id UUID NOT NULL REFERENCES pr_lines(pr_line_id),
material_id UUID REFERENCES catalog_items(material_id),
item_description TEXT NOT NULL,
ordered_qty NUMERIC(12, 3) NOT NULL,
received_qty NUMERIC(12, 3) DEFAULT 0,
tolerance_pct NUMERIC(5, 2) DEFAULT 0,
unit_price NUMERIC(14, 4) NOT NULL,
uom VARCHAR NOT NULL
);
-- ============================================================================
-- 5. DELIVERY, RECEIVING & 3-WAY MATCH
-- ============================================================================
CREATE TABLE IF NOT EXISTS goods_receipts (
gr_id UUID PRIMARY KEY,
gr_number VARCHAR UNIQUE NOT NULL,
po_id UUID NOT NULL REFERENCES purchase_orders(po_id),
inspected_by UUID NOT NULL REFERENCES users(user_id),
gr_creator_id UUID REFERENCES users(user_id),
status gr_status DEFAULT 'PENDING_INSPECTION',
rejection_reason TEXT,
evidence_url TEXT,
sap_gr_number VARCHAR,
sap_sync_status VARCHAR DEFAULT 'DEFERRED_PHASE_2',
received_at TIMESTAMP DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS gr_lines (
gr_line_id UUID PRIMARY KEY,
gr_id UUID NOT NULL REFERENCES goods_receipts(gr_id) ON DELETE CASCADE,
po_line_id UUID NOT NULL REFERENCES po_lines(po_line_id),
batch_id UUID UNIQUE,
accepted_qty NUMERIC(12, 3) NOT NULL,
rejected_qty NUMERIC(12, 3) DEFAULT 0,
expiry_date DATE,
coa_doc_url TEXT
);
CREATE TABLE IF NOT EXISTS stock_batches (
batch_id UUID PRIMARY KEY,
balance_id UUID NOT NULL REFERENCES inventory_balances(balance_id),
gr_line_id UUID UNIQUE REFERENCES gr_lines(gr_line_id),
batch_lot_no VARCHAR NOT NULL,
bin_location VARCHAR,
remaining_qty NUMERIC(12, 3) NOT NULL,
expiry_date DATE,
received_at TIMESTAMP DEFAULT NOW()
);
ALTER TABLE gr_lines
DROP CONSTRAINT IF EXISTS gr_lines_batch_id_fkey,
ADD CONSTRAINT gr_lines_batch_id_fkey FOREIGN KEY (batch_id) REFERENCES stock_batches(batch_id);
CREATE TABLE IF NOT EXISTS supplier_invoices (
invoice_id UUID PRIMARY KEY,
supplier_invoice_no VARCHAR NOT NULL,
supplier_id UUID NOT NULL REFERENCES suppliers(supplier_id),
po_id UUID NOT NULL REFERENCES purchase_orders(po_id),
gr_id UUID NOT NULL REFERENCES goods_receipts(gr_id),
logged_by_dct UUID NOT NULL REFERENCES users(user_id),
approved_by_finance UUID REFERENCES users(user_id),
billed_qty NUMERIC(12, 3) NOT NULL,
billed_amount NUMERIC(14, 2) NOT NULL,
currency VARCHAR(3) NOT NULL,
match_status invoice_match_status DEFAULT 'LOGGED',
variance_reason TEXT,
payment_reference VARCHAR,
payment_date DATE,
CONSTRAINT uq_supplier_invoice UNIQUE (supplier_id, supplier_invoice_no)
);
-- ============================================================================
-- 6. STOCK ISSUANCE & DISPUTE TICKETS
-- ============================================================================
CREATE TABLE IF NOT EXISTS stock_issues (
issue_id UUID PRIMARY KEY,
mis_number VARCHAR UNIQUE NOT NULL,
site_id UUID NOT NULL REFERENCES sites(site_id),
cost_center_id UUID NOT NULL REFERENCES cost_centers(cost_center_id),
pr_id UUID REFERENCES purchase_requests(pr_id),
requestor_id UUID NOT NULL REFERENCES users(user_id),
issued_by_sic UUID REFERENCES users(user_id),
status issue_status DEFAULT 'REQUESTED',
issued_at TIMESTAMP,
acknowledged_at TIMESTAMP
);
CREATE TABLE IF NOT EXISTS stock_issue_lines (
issue_line_id UUID PRIMARY KEY,
issue_id UUID NOT NULL REFERENCES stock_issues(issue_id) ON DELETE CASCADE,
material_id UUID NOT NULL REFERENCES catalog_items(material_id),
batch_id UUID REFERENCES stock_batches(batch_id),
requested_qty NUMERIC(12, 3) NOT NULL,
issued_qty NUMERIC(12, 3) DEFAULT 0
);
CREATE TABLE IF NOT EXISTS issue_disputes (
dispute_id UUID PRIMARY KEY,
issue_id UUID NOT NULL REFERENCES stock_issues(issue_id),
issue_line_id UUID NOT NULL REFERENCES stock_issue_lines(issue_line_id),
reported_by UUID NOT NULL REFERENCES users(user_id),
resolved_by UUID REFERENCES users(user_id),
dispute_type dispute_type NOT NULL,
discrepancy_qty NUMERIC(12, 3) NOT NULL,
evidence_url TEXT,
supplemental_issued BOOLEAN DEFAULT FALSE,
quarantined BOOLEAN DEFAULT FALSE,
status dispute_status DEFAULT 'OPEN',
resolution_notes TEXT
);
COMMIT;