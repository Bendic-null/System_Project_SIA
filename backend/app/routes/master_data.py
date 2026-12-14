from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.guard import get_current_user
from app.core.workflow import (LOW_STOCK, MATERIAL_DEFAULT_CENTER, PR_STATUS_SQL, READY_FOR_INVOICE,
                               REQUEST_SUPPLIER_REQUIREMENTS, fail, one, pr_scope, require_row, rows)
from .history import recent_activity

router = APIRouter(prefix="/api/v1/master-data", tags=["Master data"])
dashboard_router = APIRouter(prefix="/api/v1/dashboard", tags=["Dashboard"])


@dashboard_router.get("/summary")
def dashboard_summary(site_id: UUID | None = None, user: dict = Depends(get_current_user),
                      db: Session = Depends(get_db)):
    role = user["role"]
    admin = role == "ADMIN"
    buyer = role in ("PROCUREMENT_SPEC", "STRATEGIC_LEAD")
    warehouse = role in ("GR_CREATOR", "STOCKROOM")
    accounts = role in ("DCT", "FINANCE")
    # Only include aggregates the role can inspect. Each subquery produces one row,
    # keeping line counts and one-to-many joins out of the document totals.
    groups = []
    if admin or buyer or role in ("REQUESTOR", "ODM"):
        fields = ["""COUNT(*) FILTER (WHERE pr.is_urgent AND pr.status IN
                     ('DRAFT', 'PENDING_ODM', 'RETURNED', 'APPROVED')) AS urgent_prs_count"""]
        if admin or buyer:
            fields.append(f"COUNT(*) FILTER (WHERE {PR_STATUS_SQL} = 'PENDING_PURCHASING') AS pending_purchasing_count")
        if not buyer:
            fields.extend([
                """COUNT(*) FILTER (WHERE pr.status IN ('DRAFT', 'PENDING_ODM', 'RETURNED', 'APPROVED'))
                   AS active_prs_count""",
                f"COUNT(*) FILTER (WHERE {PR_STATUS_SQL} = 'PENDING_ODM') AS pending_odm_count",
            ])
        if role == "REQUESTOR":
            fields.extend([
                "COUNT(*) FILTER (WHERE pr.status = 'DRAFT') AS drafts_count",
                "COUNT(*) FILTER (WHERE pr.status = 'RETURNED') AS returned_prs_count",
                """COUNT(*) FILTER (WHERE pr.status = 'CONVERTED_TO_ISSUE' AND NOT EXISTS (
                       SELECT 1 FROM stock_issues i WHERE i.pr_id = pr.pr_id
                   )) + (SELECT COUNT(*) FROM stock_issues i JOIN selected_sites USING (site_id)
                         WHERE i.requestor_id = :viewer AND i.status = 'READY_TO_PICK') AS ready_for_issue_count""",
            ])
        if role == "ODM":
            fields.append("""COUNT(*) FILTER (WHERE pr.status = 'APPROVED' AND pr.odm_approver_id = :viewer
                AND date_trunc('month', pr.approved_at AT TIME ZONE current_setting('TimeZone') AT TIME ZONE 'Asia/Manila')
                    = date_trunc('month', NOW() AT TIME ZONE 'Asia/Manila')) AS approved_this_cycle_count""")
        groups.append(f"""SELECT {', '.join(fields)} FROM purchase_requests pr
                          JOIN selected_sites USING (site_id) WHERE {pr_scope(user)}""")

    if admin or buyer:
        groups.extend([
            """SELECT COUNT(*) AS open_rfqs_count FROM rfqs r JOIN purchase_requests pr USING (pr_id)
               JOIN selected_sites USING (site_id) WHERE r.status IN ('OPEN', 'EVALUATION')""",
            """SELECT COUNT(*) AS active_pos_count,
                      COUNT(*) FILTER (WHERE p.status = 'PENDING_APPROVAL') AS pending_dispatch_count,
                      COUNT(*) FILTER (WHERE p.status IN ('DISPATCHED', 'PARTIALLY_RECEIVED')) AS dispatched_pos_count
               FROM purchase_orders p JOIN purchase_requests pr USING (pr_id) JOIN selected_sites USING (site_id)
               WHERE p.status IN ('PENDING_APPROVAL', 'DISPATCHED', 'PARTIALLY_RECEIVED')""",
        ])
    if admin or warehouse:
        groups.append("""SELECT COUNT(*) AS pending_grs_count, COUNT(DISTINCT p.po_id) AS awaiting_gr_count
                         FROM goods_receipts g JOIN purchase_orders p USING (po_id)
                         JOIN purchase_requests pr USING (pr_id) JOIN selected_sites USING (site_id)
                         WHERE g.status = 'PENDING_INSPECTION'""")
    if admin or warehouse or role == "ODM":
        groups.append(f"""SELECT COUNT(*) AS low_stock_alerts_count FROM inventory_balances b
                          JOIN selected_sites USING (site_id) WHERE {LOW_STOCK}""")
    if warehouse:
        groups.extend([
            """SELECT COUNT(*) AS pending_replenishments_count FROM replenishments r
               JOIN selected_sites USING (site_id) WHERE r.status = 'PENDING_LEAD'""",
            """SELECT COUNT(*) AS open_disputes_count FROM issue_disputes d JOIN stock_issues i USING (issue_id)
               JOIN selected_sites USING (site_id) WHERE d.status <> 'CLOSED'""",
        ])
    if admin or accounts:
        groups.extend([
            f"""SELECT COUNT(*) AS ready_for_invoice_count FROM goods_receipts g JOIN purchase_orders p USING (po_id)
                JOIN purchase_requests pr USING (pr_id) JOIN selected_sites USING (site_id)
                WHERE {READY_FOR_INVOICE}""",
            """SELECT COUNT(*) FILTER (WHERE i.match_status IN ('LOGGED', 'MATCHED', 'VARIANCE_DISPUTED'))
                          AS unmatched_or_unpaid_invoices_count,
                      COUNT(*) FILTER (WHERE i.match_status = 'MATCHED') AS matched_invoices_count,
                      COUNT(*) FILTER (WHERE i.match_status = 'VARIANCE_DISPUTED') AS invoice_variances_count,
                      COUNT(*) FILTER (WHERE i.match_status = 'PAID') AS paid_invoices_count
               FROM supplier_invoices i JOIN purchase_orders p USING (po_id)
               JOIN purchase_requests pr USING (pr_id) JOIN selected_sites USING (site_id)""",
        ])
    if not groups:
        fail(403, "FORBIDDEN_ROLE", "No dashboard is available for this role.")
    aggregates = " CROSS JOIN ".join(f"({sql}) AS metrics_{index}" for index, sql in enumerate(groups))
    result = one(db, f"""
        WITH selected_sites AS (
            SELECT site_id FROM sites WHERE tenant_id = :tenant AND (:site IS NULL OR site_id = :site)
        )
        SELECT * FROM {aggregates} WHERE EXISTS (SELECT 1 FROM selected_sites)
    """, tenant=user["tenant_id"], viewer=user["user_id"], site=site_id)
    return {"kpis": dict(require_row(result, "Site")), "recent_activity": recent_activity(db, user, site_id)}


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
def list_users(audit_scope: bool = False, user: dict = Depends(get_current_user), db: Session = Depends(get_db)):
    return {"items": rows(db, """
        SELECT user_id, full_name, email, role FROM users
        WHERE :global_directory OR (tenant_id = :tenant AND is_active) ORDER BY full_name, user_id
    """, tenant=user["tenant_id"], global_directory=audit_scope and user["role"] == "ADMIN")}

