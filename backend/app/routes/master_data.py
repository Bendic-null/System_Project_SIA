from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.guard import get_current_user
from app.core.workflow import MATERIAL_DEFAULT_CENTER, fail, one, require_row, rows

router = APIRouter(prefix="/api/v1/master-data", tags=["Master data"])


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
    if pr_id is not None:
        require_row(one(db, """
            SELECT pr.pr_id FROM purchase_requests pr JOIN sites s USING (site_id)
            WHERE pr.pr_id = :pr AND s.tenant_id = :tenant
        """, pr=pr_id, tenant=user["tenant_id"]), "Purchase request")
        ids.update(row["material_id"] for row in rows(db, """
            SELECT DISTINCT material_id FROM pr_lines
            WHERE pr_id = :pr AND item_type = 'STANDARD' AND material_id IS NOT NULL
        """, pr=pr_id))
    return {"items": rows(db, """
        SELECT s.supplier_id, s.supplier_code, s.name, s.contact_email, s.payment_terms, supplied.material_ids AS supplied_material_ids
        FROM suppliers s
        CROSS JOIN LATERAL (SELECT ARRAY(
            SELECT sm.material_id FROM supplier_materials sm WHERE sm.supplier_id = s.supplier_id ORDER BY sm.material_id
        ) AS material_ids) supplied
        WHERE s.is_active AND s.is_approved_vendor AND supplied.material_ids @> CAST(:materials AS uuid[])
        ORDER BY s.name
    """, materials=sorted(ids))}


@router.get("/users")
def list_users(audit_scope: bool = False, user: dict = Depends(get_current_user), db: Session = Depends(get_db)):
    return {"items": rows(db, """
        SELECT user_id, full_name, email, role FROM users
        WHERE :global_directory OR (tenant_id = :tenant AND is_active) ORDER BY full_name, user_id
    """, tenant=user["tenant_id"], global_directory=audit_scope and user["role"] == "ADMIN")}

