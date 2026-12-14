from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.guard import get_current_user, require_roles
from app.core.workflow import (LOW_STOCK, MATERIAL_DEFAULT_CENTER, PR_STATUS_SQL, READY_FOR_INVOICE,
                               REQUEST_SUPPLIER_REQUIREMENTS, fail, one, pr_scope, require_row, rows)
from .history import recent_activities

router = APIRouter(prefix="/api/v1/master-data", tags=["Master data"])
dashboard_router = APIRouter(prefix="/api/v1/dashboard", tags=["Dashboard"])

# Each aggregate returns one row. Only authorized groups participate, all
# using the same tenant and site boundary.
MY_REQUESTS = f"""
    SELECT COUNT(*) FILTER (WHERE pr.status = 'DRAFT') AS my_draft_prs,
           COUNT(*) FILTER (WHERE pr.status = 'RETURNED') AS my_returned_prs,
           COUNT(*) FILTER (WHERE {PR_STATUS_SQL} = 'PENDING_ODM') AS my_pending_odm_prs,
           COUNT(*) FILTER (WHERE pr.status = 'APPROVED') AS my_approved_prs
    FROM purchase_requests pr JOIN selected_sites USING (site_id)
    WHERE pr.requestor_id = :viewer
"""
SITE_REQUESTS = f"""
    SELECT COUNT(*) FILTER (WHERE pr.status IN ('DRAFT', 'PENDING_ODM', 'RETURNED', 'APPROVED')) AS active_prs_count,
           COUNT(*) FILTER (WHERE {PR_STATUS_SQL} = 'PENDING_ODM') AS pending_odm_total,
           COUNT(*) FILTER (WHERE pr.status = 'RETURNED') AS returned_total,
           COUNT(*) FILTER (WHERE pr.status = 'REJECTED') AS rejected_total,
           COUNT(*) FILTER (WHERE pr.is_urgent AND pr.status IN
                            ('DRAFT', 'PENDING_ODM', 'RETURNED', 'APPROVED')) AS urgent_prs_total
    FROM purchase_requests pr JOIN selected_sites USING (site_id)
"""
URGENT_APPROVALS = f"""
    SELECT COUNT(*) AS urgent_approvals_pending
    FROM purchase_requests pr JOIN selected_sites USING (site_id)
    WHERE {PR_STATUS_SQL} = 'PENDING_PURCHASING'
"""
RFQ_PROGRESS = """
    SELECT COUNT(*) AS open_rfqs_count,
           COUNT(*) FILTER (WHERE quotes >= 3) AS rfqs_with_three_quotes_count,
           COALESCE(SUM(LEAST(quotes, 3)), 0) AS quotes_toward_minimum,
           COUNT(*) * 3 AS quotes_required
    FROM (
        SELECT r.rfq_id, COUNT(DISTINCT q.supplier_id) AS quotes
        FROM rfqs r JOIN purchase_requests pr USING (pr_id) JOIN selected_sites USING (site_id)
        LEFT JOIN quotations q USING (rfq_id)
        WHERE r.status IN ('OPEN', 'EVALUATION')
        GROUP BY r.rfq_id
    ) progress
"""
ORDERS = """
    SELECT COUNT(*) AS active_pos_count,
           COUNT(*) FILTER (WHERE p.status IN ('DISPATCHED', 'PARTIALLY_RECEIVED')) AS dispatched_pos_count
    FROM purchase_orders p JOIN purchase_requests pr USING (pr_id) JOIN selected_sites USING (site_id)
    WHERE p.status IN ('PENDING_APPROVAL', 'DISPATCHED', 'PARTIALLY_RECEIVED')
"""
SUPPLIER_COUNTS = """
    SELECT COUNT(DISTINCT sp.supplier_id) FILTER (WHERE cc.code LIKE '%-QA') AS accredited_suppliers_qa_count,
           COUNT(DISTINCT sp.supplier_id) FILTER (WHERE cc.code LIKE '%-PROD') AS accredited_suppliers_prod_count
    FROM suppliers sp JOIN supplier_materials sm USING (supplier_id)
    JOIN cost_center_materials cm USING (material_id) JOIN cost_centers cc USING (cost_center_id)
    JOIN selected_sites USING (site_id)
    WHERE sp.is_active AND sp.is_approved_vendor
"""
RECEIPTS = """
    SELECT COUNT(*) FILTER (WHERE g.status = 'PENDING_INSPECTION') AS pending_grs_count,
           COUNT(DISTINCT p.po_id) FILTER (WHERE g.status = 'PENDING_INSPECTION'
               AND p.status IN ('DISPATCHED', 'PARTIALLY_RECEIVED')) AS dispatched_pos_awaiting_gr,
           COUNT(*) FILTER (WHERE g.status = 'GR_POSTED') AS posted_grs_count
    FROM goods_receipts g JOIN purchase_orders p USING (po_id)
    JOIN purchase_requests pr USING (pr_id) JOIN selected_sites USING (site_id)
"""
STOCK_ALERTS = f"""
    SELECT COUNT(*) AS low_stock_alerts_count
    FROM inventory_balances b JOIN selected_sites USING (site_id) WHERE {LOW_STOCK}
"""
ISSUES = """
    SELECT COUNT(*) AS open_mis_count FROM stock_issues i JOIN selected_sites USING (site_id)
    WHERE i.status <> 'ACKNOWLEDGED'
"""
REORDERS = """
    SELECT COUNT(*) AS pending_replenishments_count FROM replenishments r
    JOIN selected_sites USING (site_id) WHERE r.status = 'PENDING_LEAD'
"""
UNBILLED_RECEIPTS = f"""
    SELECT COUNT(*) AS posted_grs_awaiting_invoice FROM goods_receipts g JOIN purchase_orders p USING (po_id)
    JOIN purchase_requests pr USING (pr_id) JOIN selected_sites USING (site_id)
    WHERE {READY_FOR_INVOICE}
"""
INVOICES = """
    SELECT COUNT(*) FILTER (WHERE i.match_status IN ('LOGGED', 'MATCHED', 'VARIANCE_DISPUTED'))
               AS unmatched_or_unpaid_invoices_count,
           COUNT(*) FILTER (WHERE i.match_status = 'MATCHED') AS matched_invoices_count,
           COUNT(*) FILTER (WHERE i.match_status = 'VARIANCE_DISPUTED') AS variance_invoices_count,
           COUNT(*) FILTER (WHERE i.match_status = 'PAID') AS paid_invoices_count,
           COALESCE(SUM(i.billed_amount) FILTER (WHERE i.currency = 'PHP'), 0) AS total_billed_php
    FROM supplier_invoices i JOIN purchase_orders p USING (po_id)
    JOIN purchase_requests pr USING (pr_id) JOIN selected_sites USING (site_id)
"""
PURCHASING_METRICS = (URGENT_APPROVALS, RFQ_PROGRESS, ORDERS, SUPPLIER_COUNTS)
WAREHOUSE_METRICS = (RECEIPTS, STOCK_ALERTS, ISSUES, REORDERS)
ACCOUNTS_METRICS = (UNBILLED_RECEIPTS, INVOICES)
DASHBOARD_METRICS = {
    "REQUESTOR": (MY_REQUESTS, STOCK_ALERTS),
    "ODM": (SITE_REQUESTS, STOCK_ALERTS),
    "PROCUREMENT_SPEC": PURCHASING_METRICS,
    "STRATEGIC_LEAD": PURCHASING_METRICS,
    "GR_CREATOR": WAREHOUSE_METRICS,
    "STOCKROOM": WAREHOUSE_METRICS,
    "DCT": ACCOUNTS_METRICS,
    "FINANCE": ACCOUNTS_METRICS,
    "ADMIN": (SITE_REQUESTS, *PURCHASING_METRICS, *WAREHOUSE_METRICS, *ACCOUNTS_METRICS),
}


@dashboard_router.get("/summary")
def dashboard_summary(site_id: UUID | None = None, user: dict = Depends(get_current_user),
                      db: Session = Depends(get_db)):
    groups = DASHBOARD_METRICS.get(user["role"])
    if not groups:
        fail(403, "FORBIDDEN_ROLE", "No dashboard is available for this role.")
    aggregates = " CROSS JOIN ".join(f"({sql}) AS metrics_{index}" for index, sql in enumerate(groups))
    result = one(db, f"""
        WITH selected_sites AS (
            SELECT site_id FROM sites WHERE tenant_id = :tenant AND (:site IS NULL OR site_id = :site)
        )
        SELECT * FROM {aggregates} WHERE EXISTS (SELECT 1 FROM selected_sites)
    """, tenant=user["tenant_id"], viewer=user["user_id"], site=site_id)
    return {"kpis": dict(require_row(result, "Site")), "recent_activities": recent_activities(db, user, site_id)}


@router.get("/sites")
def list_sites(user: dict = Depends(get_current_user), db: Session = Depends(get_db)):
    return {"items": rows(db, """
        SELECT s.site_id, s.site_code, s.site_name,
               ARRAY(SELECT row_to_json(cc) FROM cost_centers cc
                     WHERE cc.site_id = s.site_id ORDER BY cc.code) AS cost_centers
        FROM sites s WHERE s.is_active AND s.tenant_id = :tenant ORDER BY s.site_code
    """, tenant=user["tenant_id"])}


@router.get("/catalog")
def list_catalog(cost_center_id: UUID | None = None, site_id: UUID | None = None,
                 user: dict = Depends(get_current_user), db: Session = Depends(get_db)):
    return {"items": rows(db, f"""
        SELECT c.*, s.site_id, s.site_code, s.site_name,
               assigned.cost_center_id AS default_cost_center_id, assigned.code AS default_cost_center_code,
               assigned.department_name AS default_cost_center_name,
               ARRAY(SELECT sm.supplier_id FROM supplier_materials sm JOIN suppliers sp USING (supplier_id)
                     WHERE sm.material_id = c.material_id AND sp.is_active AND sp.is_approved_vendor
                     ORDER BY sm.supplier_id) AS supplied_by_supplier_ids,
               ARRAY(SELECT cm.cost_center_id
                     FROM cost_center_materials cm
                     JOIN cost_centers cc ON cc.cost_center_id = cm.cost_center_id
                     JOIN sites cs ON cs.site_id = cc.site_id
                     WHERE cm.material_id = c.material_id AND cs.tenant_id = :tenant AND cs.is_active
                     ORDER BY cm.cost_center_id) AS allowed_cost_center_ids,
               COALESCE(b.physical_qty, 0) AS physical_qty,
               COALESCE(b.reserved_qty, 0) AS reserved_qty,
               COALESCE(b.physical_qty, 0) - COALESCE(b.reserved_qty, 0) AS available_qty,
               COALESCE(b.reorder_point, 0) AS reorder_point,
               COALESCE(b.safety_stock, 0) AS safety_stock
        FROM catalog_items c CROSS JOIN sites s
        LEFT JOIN LATERAL ({MATERIAL_DEFAULT_CENTER}) assigned ON TRUE
        LEFT JOIN inventory_balances b ON b.site_id = s.site_id AND b.material_id = c.material_id
        WHERE c.is_active AND s.is_active AND s.tenant_id = :tenant
          AND (:site_id IS NULL OR s.site_id = :site_id)
          AND (:cost_center_id IS NULL OR EXISTS (
                SELECT 1 FROM cost_center_materials cm JOIN cost_centers cc USING (cost_center_id)
                WHERE cm.cost_center_id = :cost_center_id AND cm.material_id = c.material_id AND cc.site_id = s.site_id
          ))
        ORDER BY s.site_code, c.item_code
    """, tenant=user["tenant_id"], cost_center_id=cost_center_id, site_id=site_id)}


@router.get("/suppliers")
def list_suppliers(pr_id: UUID | None = None, material_ids: list[str] | None = Query(None),
                   user: dict = Depends(get_current_user), db: Session = Depends(get_db)):
    try:
        ids = {UUID(part.strip()) for entry in (material_ids or []) for part in entry.split(",")}
    except ValueError:
        fail(422, "INVALID_MATERIAL_IDS", "Provide UUIDs for the requested material IDs.")
    centers = []
    if pr_id is not None:
        request = require_row(one(db, f"""
            SELECT {REQUEST_SUPPLIER_REQUIREMENTS} FROM purchase_requests pr JOIN sites s USING (site_id)
            WHERE pr.pr_id = :pr AND s.tenant_id = :tenant AND ({pr_scope(user)})
        """, pr=pr_id, tenant=user["tenant_id"], viewer=user["user_id"]), "Purchase request")
        ids.update(request["requested_material_ids"])
        centers = request["requested_cost_center_codes"]
    return {"items": rows(db, """
        SELECT s.supplier_id, s.supplier_code, s.name, s.contact_email, s.payment_terms, s.is_approved_vendor,
               supplied.material_ids AS supplied_material_ids, accreditation.codes AS accredited_cost_center_codes
        FROM suppliers s
        CROSS JOIN LATERAL (SELECT ARRAY(
            SELECT sm.material_id FROM supplier_materials sm WHERE sm.supplier_id = s.supplier_id ORDER BY sm.material_id
        ) AS material_ids) supplied
        CROSS JOIN LATERAL (SELECT ARRAY(
            SELECT DISTINCT cc.code FROM cost_center_materials cm
            JOIN cost_centers cc USING (cost_center_id) JOIN sites site USING (site_id)
            WHERE cm.material_id = ANY(supplied.material_ids) AND site.is_active AND site.tenant_id = :tenant
            ORDER BY cc.code
        ) AS codes) accreditation
        WHERE s.is_active AND s.is_approved_vendor AND supplied.material_ids @> CAST(:materials AS uuid[])
          AND accreditation.codes @> CAST(:centers AS varchar[])
        ORDER BY s.name
    """, materials=sorted(ids), centers=centers, tenant=user["tenant_id"])}


@router.get("/users")
def list_users(audit_scope: bool = False, user: dict = Depends(require_roles("ADMIN", "STOCKROOM")),
               db: Session = Depends(get_db)):
    return {"items": rows(db, """
        SELECT user_id, full_name, CASE WHEN :admin THEN email END AS email, role FROM users
        WHERE :global_directory OR (tenant_id = :tenant AND is_active AND (:admin OR role = 'REQUESTOR'))
        ORDER BY full_name, user_id
    """, tenant=user["tenant_id"], admin=user["role"] == "ADMIN",
        global_directory=audit_scope and user["role"] == "ADMIN")}

