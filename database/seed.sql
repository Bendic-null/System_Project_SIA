-- ============================================================================
-- SAI SYSTEM — REVISED QA & STAGING SEED DATA (PostgreSQL - 22 Tables)
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. SITES & COST CENTERS
-- ============================================================================
INSERT INTO sites (site_id, tenant_id, site_code, site_name, is_active)
VALUES
  ('10000000-0000-4000-8000-000000000001', '99999999-0000-4000-8000-000000000001', 'CEB-MAIN', 'Cebu City Manufacturing Plant', TRUE),
  ('10000000-0000-4000-8000-000000000002', '99999999-0000-4000-8000-000000000001', 'MND-COLD', 'Mandaue Cold Storage & Logistics Hub', TRUE)
ON CONFLICT (site_code) DO NOTHING;

INSERT INTO cost_centers (cost_center_id, site_id, code, department_name, budget_limit)
VALUES
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'CC-CEB-PROD', 'Production Line A', 1500000.00),
  ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', 'CC-CEB-QA',   'Quality Assurance & Food Safety', 650000.00),
  ('20000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000002', 'CC-MND-WH',   'Cold Chain Warehouse Ops', 900000.00)
ON CONFLICT (code) DO NOTHING;

-- ============================================================================
-- 2. USERS (ALL 9 SYSTEM ROLES)
-- ============================================================================
INSERT INTO users (user_id, tenant_id, full_name, email, role, is_active, created_at)
VALUES
  ('30000000-0000-4000-8000-000000000001', '99999999-0000-4000-8000-000000000001', 'Carlo Reyes',      'requestor@sai.local',     'REQUESTOR',        TRUE, NOW()),
  ('30000000-0000-4000-8000-000000000002', '99999999-0000-4000-8000-000000000001', 'Elena Navarro',    'odm@sai.local',           'ODM',              TRUE, NOW()),
  ('30000000-0000-4000-8000-000000000003', '99999999-0000-4000-8000-000000000001', 'Marco Villanueva', 'procurement@sai.local',   'PROCUREMENT_SPEC', TRUE, NOW()),
  ('30000000-0000-4000-8000-000000000004', '99999999-0000-4000-8000-000000000001', 'Patricia Lim',     'strategiclead@sai.local', 'STRATEGIC_LEAD',   TRUE, NOW()),
  ('30000000-0000-4000-8000-000000000005', '99999999-0000-4000-8000-000000000001', 'Jomar Bautista',   'grcreator@sai.local',     'GR_CREATOR',       TRUE, NOW()),
  ('30000000-0000-4000-8000-000000000006', '99999999-0000-4000-8000-000000000001', 'Rina Fernandez',   'stockroom@sai.local',     'STOCKROOM',        TRUE, NOW()),
  ('30000000-0000-4000-8000-000000000007', '99999999-0000-4000-8000-000000000001', 'Dante Mercado',    'dct@sai.local',           'DCT',              TRUE, NOW()),
  ('30000000-0000-4000-8000-000000000008', '99999999-0000-4000-8000-000000000001', 'Clarissa Tan',     'finance@sai.local',       'FINANCE',          TRUE, NOW())
ON CONFLICT (email) DO NOTHING;

-- The single-admin trigger runs before ON CONFLICT, so skip this insert on repeat seeds.
INSERT INTO users (user_id, tenant_id, full_name, email, role, is_active, created_at)
SELECT '30000000-0000-4000-8000-000000000009', '99999999-0000-4000-8000-000000000001',
       'System Admin', 'admin@sai.local', 'ADMIN', TRUE, NOW()
WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'ADMIN')
ON CONFLICT (email) DO NOTHING;

-- ============================================================================
-- 3. CATALOG ITEMS, COST-CENTER MAPPINGS & SUPPLIER MAPPINGS
-- ============================================================================
INSERT INTO catalog_items (
  material_id, item_code, name, category, uom, is_standard,
  requires_food_safety, requires_coa, is_perishable, min_shelf_life_days, tracking_method, is_active
)
VALUES
  ('40000000-0000-4000-8000-000000000001', 'MAT-FOOD-001', 'Ascorbic Acid Food Grade (25kg Drum)', 'RAW_INGREDIENT', 'DRUM', TRUE, TRUE, TRUE, TRUE, 90, 'FEFO', TRUE),
  ('40000000-0000-4000-8000-000000000002', 'MAT-CHEM-002', 'Peracetic Acid Food-Grade Sanitizer (20L)', 'CHEMICAL_SANITATION', 'PAIL', TRUE, TRUE, TRUE, TRUE, 60, 'FEFO', TRUE),
  ('40000000-0000-4000-8000-000000000003', 'MAT-PKG-003',  'Heavy-Duty Corrugated Export Carton (50/Bundle)', 'PACKAGING', 'BUNDLE', TRUE, FALSE, FALSE, FALSE, 0, 'FIFO', TRUE),
  ('40000000-0000-4000-8000-000000000004', 'MAT-MRO-004',  'Stainless Tri-Clamp Sanitary Gasket 2-Inch', 'MRO_SPARES', 'PCS', TRUE, FALSE, FALSE, FALSE, 0, 'FIFO', TRUE)
ON CONFLICT (item_code) DO NOTHING;

-- Auto-Assignment Mapping: Material -> Cost Center
INSERT INTO cost_center_materials (cost_center_id, material_id)
VALUES
  -- CC-CEB-QA (Quality Assurance & Food Safety)
  ('20000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000001'),
  ('20000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000002'),
  -- CC-CEB-PROD (Production Line A)
  ('20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000003'),
  ('20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000004'),
  -- CC-MND-WH (Cold Chain Warehouse Ops)
  ('20000000-0000-4000-8000-000000000003', '40000000-0000-4000-8000-000000000003'),
  ('20000000-0000-4000-8000-000000000003', '40000000-0000-4000-8000-000000000004')
ON CONFLICT (cost_center_id, material_id) DO NOTHING;

INSERT INTO suppliers (supplier_id, supplier_code, name, contact_email, payment_terms, is_approved_vendor, is_active)
VALUES
  ('50000000-0000-4000-8000-000000000001', 'SUP-CEB-01', 'Visayas Food Ingredients Corp.', 'sales@visayasfood.sai.local', 'NET_30', TRUE, TRUE),
  ('50000000-0000-4000-8000-000000000002', 'SUP-CEB-02', 'Mactan Industrial Chemicals Inc.', 'orders@mactanchem.sai.local', 'NET_30', TRUE, TRUE),
  ('50000000-0000-4000-8000-000000000003', 'SUP-CEB-03', 'Queen City Packaging Solutions', 'quotes@qcpackaging.sai.local', 'NET_15', TRUE, TRUE),
  ('50000000-0000-4000-8000-000000000004', 'SUP-CEB-04', 'Cebu BioSafe & Hygiene Supply Co.', 'sales@cebubiosafe.sai.local', 'NET_30', TRUE, TRUE),
  ('50000000-0000-4000-8000-000000000005', 'SUP-CEB-05', 'Pacific PureLab & Food Grade Solutions', 'quotes@pacificpurelab.sai.local', 'NET_30', TRUE, TRUE),
  ('50000000-0000-4000-8000-000000000006', 'SUP-CEB-06', 'Lapu-Lapu Industrial & MRO Trading', 'orders@lapulapumro.sai.local', 'NET_30', TRUE, TRUE),
  ('50000000-0000-4000-8000-000000000007', 'SUP-CEB-07', 'Central Visayas Corrugated & Mill Supply', 'sales@cvcorrugated.sai.local', 'NET_15', TRUE, TRUE),
  ('50000000-0000-4000-8000-000000000008', 'SUP-CEB-08', 'Metro Cebu Sanitary Fittings & Packaging', 'quotes@metrocebufittings.sai.local', 'NET_30', TRUE, TRUE)
ON CONFLICT DO NOTHING;

-- Supplier Filtering Mapping: Supplier -> Supplied Materials
INSERT INTO supplier_materials (supplier_id, material_id)
SELECT s.supplier_id, c.material_id
FROM suppliers s CROSS JOIN catalog_items c
WHERE (s.supplier_code IN ('SUP-CEB-01', 'SUP-CEB-02', 'SUP-CEB-04', 'SUP-CEB-05')
       AND c.item_code IN ('MAT-FOOD-001', 'MAT-CHEM-002'))
   OR (s.supplier_code IN ('SUP-CEB-03', 'SUP-CEB-06', 'SUP-CEB-07', 'SUP-CEB-08')
       AND c.item_code IN ('MAT-PKG-003', 'MAT-MRO-004'))
ON CONFLICT DO NOTHING;

-- ============================================================================
-- 4. INVENTORY BALANCES & FEFO/FIFO STOCK BATCHES
-- ============================================================================
INSERT INTO inventory_balances (balance_id, site_id, material_id, physical_qty, reserved_qty, quarantine_qty, reorder_point, safety_stock, last_counted_at)
VALUES
  ('60000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', 40.000, 0.000, 0.000, 15.000, 10.000, NOW() - INTERVAL '2 days'),
  ('60000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000003', 12.000, 0.000, 0.000, 30.000, 15.000, NOW() - INTERVAL '1 day'),
  ('60000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000004', 250.000, 0.000, 0.000, 40.000, 20.000, NOW() - INTERVAL '3 days')
ON CONFLICT (site_id, material_id) DO NOTHING;

INSERT INTO stock_batches (batch_id, balance_id, gr_line_id, batch_lot_no, bin_location, remaining_qty, expiry_date, received_at)
VALUES
  ('61000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000001', NULL, 'LOT-ASC-2026-A1', 'COLD-RACK-01', 15.000, CURRENT_DATE + INTERVAL '45 days', NOW() - INTERVAL '30 days'),
  ('61000000-0000-4000-8000-000000000002', '60000000-0000-4000-8000-000000000001', NULL, 'LOT-ASC-2026-B2', 'COLD-RACK-02', 25.000, CURRENT_DATE + INTERVAL '240 days', NOW() - INTERVAL '5 days'),
  ('61000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000002', NULL, 'LOT-PKG-2026-09', 'DRY-ZONE-B4', 12.000, NULL, NOW() - INTERVAL '20 days'),
  ('61000000-0000-4000-8000-000000000004', '60000000-0000-4000-8000-000000000003', NULL, 'LOT-MRO-2026-14', 'MRO-BIN-12', 250.000, NULL, NOW() - INTERVAL '15 days')
ON CONFLICT (batch_id) DO NOTHING;

-- ============================================================================
-- 5. HISTORICAL 90-DAY ISSUES (FOR REORDER CALCULATOR)
-- ============================================================================
INSERT INTO stock_issues (issue_id, mis_number, site_id, cost_center_id, pr_id, requestor_id, issued_by_sic, status, issued_at, acknowledged_at)
VALUES
  ('70000000-0000-4000-8000-000000000001', 'MIS-2026-00101', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', NULL, '30000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000006', 'ACKNOWLEDGED', NOW() - INTERVAL '45 days', NOW() - INTERVAL '44 days'),
  ('70000000-0000-4000-8000-000000000002', 'MIS-2026-00102', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', NULL, '30000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000006', 'ACKNOWLEDGED', NOW() - INTERVAL '15 days', NOW() - INTERVAL '14 days')
ON CONFLICT (mis_number) DO NOTHING;

INSERT INTO stock_issue_lines (issue_line_id, issue_id, material_id, batch_id, requested_qty, issued_qty)
VALUES
  ('71000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000003', '61000000-0000-4000-8000-000000000003', 150.000, 150.000),
  ('71000000-0000-4000-8000-000000000002', '70000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000003', '61000000-0000-4000-8000-000000000003', 120.000, 120.000)
ON CONFLICT (issue_line_id) DO NOTHING;

-- ============================================================================
-- 6. ACTIVE PR, RFQ/QUOTES, DISPATCHED PO, PENDING GR & INITIAL AUDIT HISTORY
-- ============================================================================
INSERT INTO purchase_requests (pr_id, pr_number, version, parent_pr_id, site_id, cost_center_id, requestor_id, odm_approver_id, is_urgent, urgency_reason, needed_by_date, purpose, status, submitted_at, approved_at)
VALUES
('80000000-0000-4000-8000-000000000001', 'PR-2026-00501', 1, NULL, '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000002', FALSE, NULL, CURRENT_DATE + INTERVAL '7 days', 'Monthly CIP sanitation chemical supply for bottling line.', 'APPROVED', NOW() - INTERVAL '5 days', NOW() - INTERVAL '4 days')
ON CONFLICT (pr_number) DO NOTHING;
INSERT INTO pr_lines (pr_line_id, pr_id, material_id, cost_center_id, item_type, spec_description, requested_qty, uncovered_qty, uom, food_safety_doc_url)
VALUES
('81000000-0000-4000-8000-000000000001', '80000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', 'STANDARD', NULL, 30.000, 30.000, 'PAIL', 'http://localhost:3000/docs/Sample_FoodSafety_SDS_COA_PeraceticAcid.pdf')
ON CONFLICT (pr_line_id) DO NOTHING;
INSERT INTO rfqs (rfq_id, rfq_number, pr_id, specialist_id, bid_deadline, waiver_approved, status)
VALUES
('82000000-0000-4000-8000-000000000001', 'RFQ-2026-00301', '80000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000003', NOW() - INTERVAL '2 days', FALSE, 'AWARDED')
ON CONFLICT (rfq_number) DO NOTHING;
INSERT INTO quotations (quote_id, rfq_id, supplier_id, unit_price, currency, quoted_qty, lead_time_days, warranty_terms, is_selected, selection_rationale)
VALUES
('83000000-0000-4000-8000-000000000001', '82000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002', 3200.0000, 'PHP', 30.000, 5, '12-month shelf-life guarantee', TRUE, 'Lowest compliant bidder with 5-day delivery to Cebu Plant.'),
('83000000-0000-4000-8000-000000000002', '82000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', 3450.0000, 'PHP', 30.000, 7, 'Standard warranty', FALSE, NULL),
('83000000-0000-4000-8000-000000000003', '82000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000004', 3600.0000, 'PHP', 30.000, 6, 'Standard warranty', FALSE, NULL)
ON CONFLICT (quote_id) DO NOTHING;
INSERT INTO purchase_orders (po_id, po_number, pr_id, quote_id, supplier_id, created_by, strategic_lead_id, total_amount, currency, expected_delivery_date, status, sap_sync_status, dispatched_at)
VALUES
('84000000-0000-4000-8000-000000000001', 'PO-2026-00701', '80000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000003', '30000000-0000-4000-8000-000000000004', 96000.00, 'PHP', CURRENT_DATE + INTERVAL '2 days', 'DISPATCHED', 'DEFERRED_PHASE_2', NOW() - INTERVAL '3 days')
ON CONFLICT (po_number) DO NOTHING;
INSERT INTO po_lines (po_line_id, po_id, pr_line_id, material_id, item_description, ordered_qty, received_qty, tolerance_pct, unit_price, uom)
VALUES
('85000000-0000-4000-8000-000000000001', '84000000-0000-4000-8000-000000000001', '81000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000002', 'Peracetic Acid Food-Grade Sanitizer (20L)', 30.000, 0.000, 5.00, 3200.0000, 'PAIL')
ON CONFLICT (po_line_id) DO NOTHING;
INSERT INTO goods_receipts (gr_id, gr_number, po_id, inspected_by, gr_creator_id, status, sap_gr_number, sap_sync_status, received_at)
VALUES
('86000000-0000-4000-8000-000000000001', 'GR-2026-DRAFT-001', '84000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000006', '30000000-0000-4000-8000-000000000005', 'PENDING_INSPECTION', NULL, 'DEFERRED_PHASE_2', NOW())
ON CONFLICT (gr_number) DO NOTHING;
-- Initial Audit Trail Events so the History Tab displays lifecycle events immediately
INSERT INTO audit_events (event_id, entity_type, entity_id, from_status, to_status, actor_id, actor_role, reason_code, idempotency_key, created_at)
VALUES
('90000000-0000-4000-8000-000000000001', 'PR', '80000000-0000-4000-8000-000000000001', 'DRAFT', 'PENDING_ODM', '30000000-0000-4000-8000-000000000001', 'REQUESTOR', 'INITIAL_SUBMIT', 'seed-idem-pr-00501-submit', NOW() - INTERVAL '5 days'),
('90000000-0000-4000-8000-000000000002', 'PR', '80000000-0000-4000-8000-000000000001', 'PENDING_ODM', 'APPROVED', '30000000-0000-4000-8000-000000000002', 'ODM', 'ODM_APPROVED', 'seed-idem-pr-00501-approve', NOW() - INTERVAL '4 days'),
('90000000-0000-4000-8000-000000000003', 'PO', '84000000-0000-4000-8000-000000000001', 'PENDING_APPROVAL', 'DISPATCHED', '30000000-0000-4000-8000-000000000004', 'STRATEGIC_LEAD', 'PO_DISPATCHED_SAP_HOLD', 'seed-idem-po-00701-dispatch', NOW() - INTERVAL '3 days')
ON CONFLICT (idempotency_key) DO NOTHING;
COMMIT;
