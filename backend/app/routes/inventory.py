import json
from collections import defaultdict
from datetime import date
from decimal import Decimal, ROUND_CEILING
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.guard import require_roles, require_roles_and_idempotency
from app.core.pagination import PageQuery, WorkspacePage, paginate
from app.core.workflow import (LOW_STOCK, MATERIAL_DEFAULT_CENTER, NET_STOCK, Document, NonBlank, digital_number,
                               fail, one, record_audit, require_owner, require_row, require_status, rows, site_cost_center)

router = APIRouter(prefix="/api/v1", tags=["4. Inventory & replenishment"])
Quantity = Annotated[Decimal, Field(gt=0, max_digits=12, decimal_places=3)]
CALCULATION_PREFIX = "Replenishment calculation: "
BALANCE_STATUS = f"CASE WHEN {LOW_STOCK} THEN 'REORDER_POINT_REACHED' ELSE 'AVAILABLE' END"


class IssueLine(BaseModel):
    material_id: UUID
    requested_qty: Quantity


class IssueCreate(BaseModel):
    site_id: UUID
    cost_center_id: UUID | None = None
    requestor_id: UUID | None = None
    pr_id: UUID | None = None
    lines: list[IssueLine] = Field(min_length=1)


class PickedLine(BaseModel):
    issue_line_id: UUID
    picked_batch_id: UUID


class ConfirmIssue(BaseModel):
    lines: list[PickedLine] = Field(default_factory=list)
    batch_override_reason: NonBlank | None = None


class DisputeCreate(BaseModel):
    issue_line_id: UUID
    dispute_type: Literal["SHORTAGE", "DAMAGE"]
    discrepancy_qty: Quantity
    evidence_url: Document


class ReplenishmentCreate(BaseModel):
    site_id: UUID
    material_id: UUID
    verified_physical_qty: Decimal = Field(ge=0, max_digits=12, decimal_places=3)
    avg_lead_time_days: int | None = Field(default=None, ge=0, le=2147483647)


class ReplenishmentDecision(BaseModel):
    decision: Literal["APPROVE", "RETURN", "REJECT"]
    assigned_requestor_id: UUID | None = None
    cost_center_id: UUID | None = None
    food_safety_doc_url: Document | None = None
    reason: NonBlank | None = None


def lock_issue(db, issue_id, auth):
    return require_row(one(db, """
        SELECT i.* FROM stock_issues i JOIN sites s USING (site_id)
        WHERE i.issue_id = :id AND s.tenant_id = :tenant FOR UPDATE OF i
    """, id=issue_id, tenant=auth["user"]["tenant_id"]), "Stock issue")


def lock_balance(db, site_id, material_id, auth):
    return one(db, """
        SELECT b.balance_id, COALESCE(b.physical_qty, 0) AS physical_qty,
               COALESCE(b.reserved_qty, 0) AS reserved_qty,
               COALESCE(b.reorder_point, 0) AS reorder_point, COALESCE(b.safety_stock, 0) AS safety_stock,
               c.tracking_method
        FROM inventory_balances b JOIN catalog_items c USING (material_id) JOIN sites s USING (site_id)
        WHERE b.site_id = :site AND b.material_id = :material AND s.tenant_id = :tenant
        FOR UPDATE OF b
    """, site=site_id, material=material_id, tenant=auth["user"]["tenant_id"])


def eligible_batches(db, balance_id, exclude_issue_id=None):
    return rows(db, """
        SELECT b.*, b.remaining_qty - COALESCE(reservations.qty, 0) AS allocatable_qty
        FROM stock_batches b
        CROSS JOIN LATERAL (
            SELECT SUM(l.requested_qty) AS qty
            FROM stock_issue_lines l JOIN stock_issues i USING (issue_id)
            WHERE l.batch_id = b.batch_id AND i.status = 'READY_TO_PICK'
              AND i.issue_id IS DISTINCT FROM CAST(:exclude AS uuid)
        ) reservations
        WHERE b.balance_id = :balance AND b.remaining_qty > 0
          AND (b.expiry_date IS NULL OR b.expiry_date > CURRENT_DATE)
        ORDER BY b.received_at, b.batch_id
    """, balance=balance_id, exclude=exclude_issue_id)


def find_requestor(db, supplied_id, tenant):
    candidates = rows(db, """
        SELECT user_id FROM users WHERE role = 'REQUESTOR' AND is_active AND tenant_id = :tenant
          AND (CAST(:id AS uuid) IS NULL OR user_id = :id)
        ORDER BY user_id LIMIT 2
    """, id=supplied_id, tenant=tenant)
    if len(candidates) != 1:
        fail(422, "REQUESTOR_REQUIRED", "Select an active requestor for this site.")
    return candidates[0]["user_id"]


@router.get("/inventory/balances")
def list_balances(query: PageQuery = Depends(),
                  user: dict = Depends(require_roles("REQUESTOR", "ODM", "GR_CREATOR", "STOCKROOM", "ADMIN")),
                  db: Session = Depends(get_db)) -> WorkspacePage:
    return paginate(db, query, user["tenant_id"], columns=f"""
        b.*, s.site_code, c.name AS material_name, c.item_code, c.uom, c.tracking_method,
               {NET_STOCK} AS net_available, {BALANCE_STATUS} AS status,
               ARRAY(SELECT row_to_json(d) FROM (
                   SELECT sb.*, (sb.expiry_date IS NOT NULL AND sb.expiry_date <= CURRENT_DATE) AS expired
                   FROM stock_batches sb WHERE sb.balance_id = b.balance_id
                   ORDER BY CASE WHEN c.tracking_method = 'FEFO' THEN sb.expiry_date END NULLS LAST,
                            sb.received_at, sb.batch_id
               ) d) AS stock_batches
    """, source="FROM inventory_balances b JOIN sites s USING (site_id) JOIN catalog_items c USING (material_id)",
        status_column=BALANCE_STATUS, search_columns=("c.name", "c.item_code", "s.site_code"),
        sorts={"material_name": "c.name", "item_code": "c.item_code", "site_code": "s.site_code",
               "physical_qty": "b.physical_qty", "reserved_qty": "b.reserved_qty", "net_available": f"({NET_STOCK})",
               "reorder_point": "b.reorder_point", "last_counted_at": "b.last_counted_at", "status": f"({BALANCE_STATUS})"},
        default_order="s.site_code, c.item_code", key="b.balance_id")


@router.get("/stock-issues")
def list_issues(query: PageQuery = Depends(),
                user: dict = Depends(require_roles("REQUESTOR", "GR_CREATOR", "STOCKROOM", "ADMIN")),
                db: Session = Depends(get_db)) -> WorkspacePage:
    return paginate(db, query, user["tenant_id"], columns="""
        i.*, s.site_code, u.full_name AS requestor_name,
               cc.code AS cost_center_code, cc.department_name AS cost_center_name,
               ARRAY(SELECT row_to_json(d) FROM (
                   SELECT l.*, b.batch_lot_no, c.name AS material_name, c.uom,
                       CASE WHEN i.status = 'READY_TO_PICK' THEN ARRAY(
                           SELECT row_to_json(pick) FROM (
                               SELECT lot.batch_id, lot.batch_lot_no, lot.remaining_qty
                               FROM inventory_balances balance JOIN stock_batches lot USING (balance_id)
                               WHERE balance.site_id = i.site_id AND balance.material_id = l.material_id
                                 AND lot.batch_id IS DISTINCT FROM l.batch_id AND lot.remaining_qty > 0
                                 AND (lot.expiry_date IS NULL OR lot.expiry_date > CURRENT_DATE)
                               ORDER BY CASE WHEN c.tracking_method = 'FEFO' THEN lot.expiry_date END NULLS LAST,
                                        lot.received_at, lot.batch_id
                           ) pick
                       ) ELSE ARRAY[]::json[] END AS pickable_batches
                   FROM stock_issue_lines l JOIN catalog_items c USING (material_id)
                   LEFT JOIN stock_batches b USING (batch_id)
                   WHERE l.issue_id = i.issue_id ORDER BY l.material_id,
                     CASE WHEN c.tracking_method = 'FEFO' THEN b.expiry_date END NULLS LAST,
                     b.received_at, l.issue_line_id
               ) d) AS stock_issue_lines,
               ARRAY(SELECT row_to_json(d) FROM issue_disputes d WHERE d.issue_id = i.issue_id
                     ORDER BY d.dispute_id) AS issue_disputes
    """, source="""
        FROM stock_issues i JOIN sites s USING (site_id) JOIN users u ON u.user_id = i.requestor_id
        LEFT JOIN cost_centers cc ON cc.cost_center_id = i.cost_center_id
    """, status_column="i.status", search_columns=("i.mis_number", "u.full_name", "s.site_code", "cc.code", "cc.department_name"),
        search_relation="""EXISTS (
            SELECT 1 FROM stock_issue_lines search_line JOIN catalog_items search_item USING (material_id)
            LEFT JOIN stock_batches search_batch USING (batch_id)
            WHERE search_line.issue_id = i.issue_id AND (search_item.name ILIKE :search ESCAPE '!'
                OR search_item.item_code ILIKE :search ESCAPE '!' OR search_batch.batch_lot_no ILIKE :search ESCAPE '!')
        )""",
        sorts={"mis_number": "i.mis_number", "requestor_name": "u.full_name", "issued_at": "i.issued_at",
               "acknowledged_at": "i.acknowledged_at", "status": "i.status"},
        default_order="i.mis_number DESC", key="i.issue_id",
        scope="i.requestor_id = :viewer" if user["role"] == "REQUESTOR" else "TRUE", viewer_id=user["user_id"])


def unpack_calculation(row):
    reason = row["reason"] or ""
    if reason.startswith(CALCULATION_PREFIX):
        snapshot = json.loads(reason.removeprefix(CALCULATION_PREFIX))
        return {**row, "reason": snapshot.get("reason"), "calculation": snapshot["calculation"]}
    return {**row, "calculation": None}


@router.get("/replenishments")
def list_replenishments(query: PageQuery = Depends(),
                        user: dict = Depends(require_roles("ODM", "GR_CREATOR", "STOCKROOM", "ADMIN")),
                        db: Session = Depends(get_db)) -> WorkspacePage:
    result = paginate(db, query, user["tenant_id"], columns="""
        r.*, s.site_code, c.name AS material_name, c.uom, pr.pr_id, pr.pr_number
    """, source="""
        FROM replenishments r JOIN sites s USING (site_id) JOIN catalog_items c USING (material_id)
        LEFT JOIN pr_lines l ON l.linked_replenishment_id = r.replenishment_id
        LEFT JOIN purchase_requests pr USING (pr_id)
    """, status_column="r.status", search_columns=("c.name", "c.item_code", "pr.pr_number", "s.site_code"),
        sorts={"material_name": "c.name", "item_code": "c.item_code", "status": "r.status",
               "suggested_qty": "r.suggested_qty", "pr_number": "pr.pr_number"},
        default_order="r.status = 'PENDING_LEAD' DESC, c.name", key="r.replenishment_id")
    result.items = [unpack_calculation(row) for row in result.items]
    return result


def resolve_issue_cost_center(db: Session, payload: IssueCreate, tenant_id: UUID):
    center = one(db, f"""
        SELECT cc.cost_center_id, cc.code AS cost_center_code, cc.department_name AS cost_center_name
        FROM sites s
        LEFT JOIN catalog_items c ON c.material_id = :material
        LEFT JOIN LATERAL ({MATERIAL_DEFAULT_CENTER}) mapped ON :supplied_center IS NULL
        JOIN cost_centers cc ON cc.site_id = s.site_id
        WHERE s.site_id = :site AND s.is_active AND s.tenant_id = :tenant
          AND (:supplied_center IS NULL OR cc.cost_center_id = :supplied_center)
        ORDER BY (cc.cost_center_id = mapped.cost_center_id) DESC NULLS LAST, cc.code, cc.cost_center_id
        LIMIT 1 FOR SHARE OF cc
    """, site=payload.site_id, material=payload.lines[0].material_id,
         supplied_center=payload.cost_center_id, tenant=tenant_id)
    if center is None:
        fail(422, "INVALID_COST_CENTER", "A valid cost center is required at the selected site.")
    return dict(center)


@router.post("/stock-issues", status_code=201)
def create_issue(payload: IssueCreate,
                 auth: dict = Depends(require_roles_and_idempotency(["REQUESTOR", "STOCKROOM"])),
                 db: Session = Depends(get_db)):
    actor = auth["user"]
    center = resolve_issue_cost_center(db, payload, actor["tenant_id"])
    center_id = center["cost_center_id"]
    requestor_id = actor["user_id"]
    if actor["role"] == "STOCKROOM":
        requestor_id = find_requestor(db, payload.requestor_id, actor["tenant_id"])
    elif payload.requestor_id is not None:
        require_owner(payload.requestor_id, auth)
    requested = defaultdict(Decimal)
    for line in payload.lines:
        requested[line.material_id] += line.requested_qty
    source = None
    if payload.pr_id:
        source = require_row(one(db, """
            SELECT status FROM purchase_requests WHERE pr_id = :pr AND site_id = :site
              AND cost_center_id = :center AND requestor_id = :requestor FOR UPDATE
        """, pr=payload.pr_id, site=payload.site_id, center=center_id,
             requestor=requestor_id), "Linked purchase request")
        require_status(source, "DRAFT", "CONVERTED_TO_ISSUE")
        if one(db, "SELECT 1 FROM stock_issues WHERE pr_id = :pr", pr=payload.pr_id):
            fail(409, "ISSUE_ALREADY_CREATED", "A material issue slip already exists for this purchase request.")
        source_lines = rows(db, """
            SELECT material_id, SUM(requested_qty) AS quantity FROM pr_lines
            WHERE pr_id = :id GROUP BY material_id
        """, id=payload.pr_id)
        if requested != {line["material_id"]: line["quantity"] for line in source_lines}:
            fail(422, "PR_QUANTITY_MISMATCH", "Match the linked PR items and quantities to reserve stock for it.")
    allocations, shortfalls = [], []
    balances = {}
    for material_id in sorted(requested):
        quantity = requested[material_id]
        balance = lock_balance(db, payload.site_id, material_id, auth)
        balances[material_id] = balance
        unreserved, eligible_qty = Decimal(0), Decimal(0)
        if balance:
            unreserved = max(Decimal(0), balance["physical_qty"] - balance["reserved_qty"])
            batches = eligible_batches(db, balance["balance_id"])
            if balance["tracking_method"] == "FEFO":
                batches.sort(key=lambda b: (b["expiry_date"] is None, b["expiry_date"]))
            eligible_qty = sum(max(Decimal(0), b["allocatable_qty"]) for b in batches)
            if min(unreserved, eligible_qty) >= quantity:
                remaining = quantity
                for batch in batches:
                    picked = min(remaining, max(Decimal(0), batch["allocatable_qty"]))
                    if picked > 0:
                        allocations.append({"id": uuid4(), "material": material_id,
                                            "batch": batch["batch_id"], "qty": picked})
                        remaining -= picked
                    if remaining == 0:
                        break
        available = min(unreserved, eligible_qty)
        if available < quantity:
            shortfalls.append({"material_id": str(material_id), "requested_qty": str(quantity),
                               "unreserved_qty": str(unreserved), "eligible_batch_qty": str(eligible_qty),
                               "shortfall_qty": str(quantity - available)})
    if shortfalls:
        fail(409, "INSUFFICIENT_STOCK", "There is insufficient eligible unreserved stock.", shortfalls=shortfalls)

    issue_id, number = uuid4(), digital_number(db, "MIS")
    db.execute(text("""
        INSERT INTO stock_issues (issue_id, mis_number, site_id, cost_center_id, pr_id, requestor_id, status)
        VALUES (:id, :number, :site, :center, :pr, :requestor, 'READY_TO_PICK')
    """), {"id": issue_id, "number": number, "site": payload.site_id, "center": center_id,
           "pr": payload.pr_id, "requestor": requestor_id})
    db.execute(text("""
        INSERT INTO stock_issue_lines (issue_line_id, issue_id, material_id, batch_id, requested_qty)
        VALUES (:id, :issue, :material, :batch, :qty)
    """), [{**allocation, "issue": issue_id} for allocation in allocations])
    for material, qty in requested.items():
        db.execute(text("""
            UPDATE inventory_balances SET reserved_qty = COALESCE(reserved_qty, 0) + :qty WHERE balance_id = :id
        """), {"qty": qty, "id": balances[material]["balance_id"]})
    if source and source["status"] == "DRAFT":
        db.execute(text("""
            UPDATE purchase_requests SET status = 'CONVERTED_TO_ISSUE' WHERE pr_id = :id
        """), {"id": payload.pr_id})
        record_audit(db, auth, "PR", payload.pr_id, "CONVERTED_TO_ISSUE", "DRAFT", reason=number, related=True)
    record_audit(db, auth, "MIS", issue_id, "READY_TO_PICK",
                 reason=json.dumps({"cost_center_id": str(center_id)}))
    db.commit()
    return {"issue_id": issue_id, "mis_number": number, "status": "READY_TO_PICK", **center,
            "stock_issue_lines": [{"issue_line_id": a["id"], "material_id": a["material"],
                                   "batch_id": a["batch"], "requested_qty": a["qty"]} for a in allocations]}


@router.post("/stock-issues/{issue_id}/confirm-issue")
def confirm_issue(issue_id: UUID, payload: ConfirmIssue | None = None,
                  auth: dict = Depends(require_roles_and_idempotency(["STOCKROOM"])),
                  db: Session = Depends(get_db)):
    payload = payload or ConfirmIssue()
    issue = lock_issue(db, issue_id, auth)
    require_status(issue, "READY_TO_PICK")
    allocated = rows(db, "SELECT * FROM stock_issue_lines WHERE issue_id = :id", id=issue_id)
    overrides = {line.issue_line_id: line.picked_batch_id for line in payload.lines}
    if len(overrides) != len(payload.lines) or not overrides.keys() <= {line["issue_line_id"] for line in allocated}:
        fail(422, "INVALID_PICK_LINES", "Use unique stock issue line IDs from this issue.")
    picked = [(line, overrides.get(line["issue_line_id"], line["batch_id"])) for line in allocated]
    changed = [(line, batch) for line, batch in picked if batch != line["batch_id"]]
    if changed and len(payload.batch_override_reason or "") < 10:
        fail(422, "BATCH_OVERRIDE_REASON_REQUIRED", "Provide an override reason of at least 10 characters.")
    if not picked:
        fail(409, "NO_ALLOCATIONS", "This stock issue has no batch allocations.")

    by_material = defaultdict(lambda: defaultdict(Decimal))
    for line, batch in picked:
        by_material[line["material_id"]][batch] += line["requested_qty"]
    low_stock = []
    for material_id in sorted(by_material):
        batch_quantities = by_material[material_id]
        quantity = sum(batch_quantities.values())
        balance = require_row(lock_balance(db, issue["site_id"], material_id, auth), "Inventory balance")
        if quantity > min(balance["physical_qty"], balance["reserved_qty"]):
            fail(409, "INSUFFICIENT_STOCK", "The balance can no longer cover the reserved stock issue.")
        eligible = {b["batch_id"]: b["allocatable_qty"]
                    for b in eligible_batches(db, balance["balance_id"], exclude_issue_id=issue_id)}
        for batch, qty in batch_quantities.items():
            if qty > eligible.get(batch, 0):
                fail(409, "BATCH_UNAVAILABLE",
                     "The picked lot is expired, belongs to another balance, or lacks unreserved stock.",
                     batch_id=str(batch))
            db.execute(text("UPDATE stock_batches SET remaining_qty = remaining_qty - :qty WHERE batch_id = :id"),
                       {"qty": qty, "id": batch})
        db.execute(text("""
            UPDATE inventory_balances SET physical_qty = physical_qty - :qty, reserved_qty = reserved_qty - :qty
            WHERE balance_id = :id
        """), {"qty": quantity, "id": balance["balance_id"]})
        net = balance["physical_qty"] - balance["reserved_qty"]
        if net <= balance["reorder_point"]:
            low_stock.append({"material_id": material_id, "net_available": net, "reorder_point": balance["reorder_point"]})
    audit_reason = None
    if changed:
        audit_reason = json.dumps({
            "reason": payload.batch_override_reason,
            "overrides": [{"issue_line_id": str(line["issue_line_id"]), "allocated_batch_id": str(line["batch_id"]),
                           "picked_batch_id": str(batch)} for line, batch in changed],
        })
    db.execute(text("""
        UPDATE stock_issue_lines SET batch_id = :batch, issued_qty = requested_qty WHERE issue_line_id = :id
    """), [{"batch": batch, "id": line["issue_line_id"]} for line, batch in picked])
    db.execute(text("""
        UPDATE stock_issues SET status = 'ISSUED_PENDING_ACK', issued_by_sic = :actor, issued_at = NOW()
        WHERE issue_id = :id
    """), {"id": issue_id, "actor": auth["user"]["user_id"]})
    record_audit(db, auth, "MIS", issue_id, "ISSUED_PENDING_ACK", issue["status"], audit_reason)
    db.commit()
    return {"issue_id": issue_id, "status": "ISSUED_PENDING_ACK", "low_stock_items": low_stock}


@router.post("/stock-issues/{issue_id}/acknowledge")
def acknowledge_issue(issue_id: UUID, auth: dict = Depends(require_roles_and_idempotency(["REQUESTOR"])),
                      db: Session = Depends(get_db)):
    issue = lock_issue(db, issue_id, auth)
    require_owner(issue["requestor_id"], auth)
    if one(db, "SELECT 1 FROM issue_disputes WHERE issue_id = :id AND status != 'CLOSED'", id=issue_id):
        fail(409, "OPEN_DISPUTE", "Resolve the open issue dispute before acknowledgment.")
    require_status(issue, "ISSUED_PENDING_ACK", "DISPUTED")
    db.execute(text("""
        UPDATE stock_issues SET status = 'ACKNOWLEDGED', acknowledged_at = NOW() WHERE issue_id = :id
    """), {"id": issue_id})
    record_audit(db, auth, "MIS", issue_id, "ACKNOWLEDGED", issue["status"])
    db.commit()
    return {"issue_id": issue_id, "status": "ACKNOWLEDGED"}


@router.post("/stock-issues/{issue_id}/disputes", status_code=201)
def create_dispute(issue_id: UUID, payload: DisputeCreate,
                   auth: dict = Depends(require_roles_and_idempotency(["REQUESTOR"])),
                   db: Session = Depends(get_db)):
    issue = lock_issue(db, issue_id, auth)
    require_owner(issue["requestor_id"], auth)
    require_status(issue, "ISSUED_PENDING_ACK", "DISPUTED")
    line = require_row(one(db, """
        SELECT issued_qty FROM stock_issue_lines WHERE issue_line_id = :line AND issue_id = :issue
    """, line=payload.issue_line_id, issue=issue_id), "Stock issue line")
    if payload.discrepancy_qty > (line["issued_qty"] or 0):
        fail(422, "DISCREPANCY_EXCEEDS_ISSUE", "The discrepancy cannot exceed the quantity issued on this line.")
    if one(db, "SELECT 1 FROM issue_disputes WHERE issue_line_id = :line AND status != 'CLOSED'",
           line=payload.issue_line_id):
        fail(409, "OPEN_DISPUTE", "This issue line already has an open dispute.")
    dispute_id = uuid4()
    db.execute(text("""
        INSERT INTO issue_disputes (dispute_id, issue_id, issue_line_id, reported_by, dispute_type,
                                    discrepancy_qty, evidence_url, status)
        VALUES (:id, :issue, :issue_line_id, :actor, CAST(:dispute_type AS dispute_type),
                :discrepancy_qty, :evidence_url, 'OPEN')
    """), {"id": dispute_id, "issue": issue_id, "actor": auth["user"]["user_id"], **payload.model_dump()})
    db.execute(text("UPDATE stock_issues SET status = 'DISPUTED' WHERE issue_id = :id"), {"id": issue_id})
    record_audit(db, auth, "ISSUE_DISPUTE", dispute_id, "OPEN",
                 reason=payload.dispute_type, evidence=payload.evidence_url)
    if issue["status"] != "DISPUTED":
        record_audit(db, auth, "MIS", issue_id, "DISPUTED", issue["status"], related=True)
    db.commit()
    return {"dispute_id": dispute_id, "issue_id": issue_id, "status": "DISPUTED"}


def replenishment_inputs(db, site_id, material_id):
    return one(db, """
        WITH order_lines AS (
            SELECT l.pr_line_id, l.ordered_qty, COALESCE(l.received_qty, 0) AS received_qty,
                   p.status, q.lead_time_days
            FROM po_lines l JOIN purchase_orders p USING (po_id)
            JOIN purchase_requests pr ON pr.pr_id = p.pr_id LEFT JOIN quotations q USING (quote_id)
            WHERE pr.site_id = :site AND l.material_id = :material AND p.status <> 'REJECTED'
        ), po_coverage AS (
            SELECT pr_line_id, SUM(ordered_qty) AS ordered_qty FROM order_lines GROUP BY pr_line_id
        ), open_pr AS (
            SELECT SUM(GREATEST(COALESCE(l.uncovered_qty, l.requested_qty) - COALESCE(c.ordered_qty, 0), 0)) AS qty
            FROM pr_lines l JOIN purchase_requests pr USING (pr_id) LEFT JOIN po_coverage c USING (pr_line_id)
            WHERE pr.site_id = :site AND l.material_id = :material AND pr.status IN ('DRAFT', 'PENDING_ODM', 'APPROVED')
        ), history AS (
            SELECT SUM(l.issued_qty) AS qty
            FROM stock_issue_lines l JOIN stock_issues i USING (issue_id)
            WHERE i.site_id = :site AND l.material_id = :material
              AND i.issued_at >= NOW() - INTERVAL '90 days' AND i.issued_at <= NOW()
              AND i.status IN ('ISSUED_PENDING_ACK', 'ACKNOWLEDGED', 'DISPUTED')
        )
        SELECT COALESCE(history.qty, 0) AS total_issued_90d,
               COALESCE(open_pr.qty, 0) + COALESCE((
                  SELECT SUM(GREATEST(ordered_qty - received_qty, 0)) FROM order_lines
                  WHERE status IN ('DRAFT', 'RETURNED', 'PENDING_APPROVAL', 'APPROVED', 'DISPATCHED', 'PARTIALLY_RECEIVED')
               ), 0) AS open_pr_po_qty,
               (SELECT ROUND(AVG(lead_time_days))::integer FROM order_lines
                WHERE status IN ('DISPATCHED', 'PARTIALLY_RECEIVED', 'FULLY_RECEIVED', 'CLOSED')) AS historical_lead_time_days
        FROM open_pr CROSS JOIN history
    """, site=site_id, material=material_id)


@router.post("/replenishments/calculate-and-draft", status_code=201)
def calculate_replenishment(payload: ReplenishmentCreate,
                            auth: dict = Depends(require_roles_and_idempotency(["STOCKROOM"])),
                            db: Session = Depends(get_db)):
    actor = auth["user"]
    if not one(db, """
        SELECT 1 FROM sites s CROSS JOIN catalog_items c
        WHERE s.site_id = :site AND s.tenant_id = :tenant AND s.is_active
          AND c.material_id = :material AND c.is_active
    """, site=payload.site_id, tenant=actor["tenant_id"], material=payload.material_id):
        fail(422, "INVALID_SITE_OR_ITEM", "Select an active site and catalog item.")
    balance = lock_balance(db, payload.site_id, payload.material_id, auth)
    physical = balance["physical_qty"] if balance else Decimal(0)
    verified = payload.verified_physical_qty
    mismatch = verified != physical
    status = "VARIANCE_BLOCKED" if mismatch else "PENDING_LEAD"
    suggested, daily_usage, lead_time = None, None, payload.avg_lead_time_days
    calculation = {"system_recorded_qty": str(physical), "verified_physical_qty": str(verified),
                   "physical_variance_qty": str(verified - physical)}
    if not mismatch:
        inputs = replenishment_inputs(db, payload.site_id, payload.material_id)
        if lead_time is None:
            lead_time = inputs["historical_lead_time_days"]
        if lead_time is None:
            fail(422, "LEAD_TIME_REQUIRED", "Enter a lead-time estimate for this item.")
        total = inputs["total_issued_90d"]
        daily_usage = total / 90
        net = physical - (balance["reserved_qty"] if balance else Decimal(0))
        safety_stock = balance["safety_stock"] if balance else Decimal(0)
        demand = total * lead_time / 90
        suggested = max(Decimal(0), (demand + safety_stock - net - inputs["open_pr_po_qty"])
                        .to_integral_value(rounding=ROUND_CEILING))
        if max(daily_usage, suggested) > Decimal("999999999.999"):
            fail(422, "REPLENISHMENT_QUANTITY_OUT_OF_RANGE", "The calculated quantity exceeds the supported range.")
        calculation.update(total_issued_90d=str(total), avg_daily_usage_90d=str(daily_usage),
                           avg_lead_time_days=lead_time, lead_time_demand=str(demand),
                           safety_stock=str(safety_stock), net_available=str(net),
                           open_pr_po_qty=str(inputs["open_pr_po_qty"]), suggested_qty=str(suggested))
    replenishment_id = uuid4()
    reason = "Verified physical quantity differs from the system balance." if mismatch else None
    db.execute(text("""
        INSERT INTO replenishments (replenishment_id, site_id, material_id, proposed_by,
            system_recorded_qty, verified_physical_qty, avg_daily_usage_90d, avg_lead_time_days,
            suggested_qty, final_proposed_qty, status, reason)
        VALUES (:id, :site, :material, :actor, :physical, :verified, :usage, :lead,
                :suggested, :suggested, CAST(:status AS replenishment_status), :snapshot)
    """), {"id": replenishment_id, "site": payload.site_id, "material": payload.material_id,
           "actor": actor["user_id"], "physical": physical, "verified": verified, "usage": daily_usage,
           "lead": lead_time, "suggested": suggested, "status": status,
           "snapshot": CALCULATION_PREFIX + json.dumps({"calculation": calculation, "reason": reason})})
    if not mismatch and balance:
        db.execute(text("UPDATE inventory_balances SET last_counted_at = NOW() WHERE balance_id = :id"),
                   {"id": balance["balance_id"]})
    record_audit(db, auth, "REPLENISHMENT", replenishment_id, status, reason=reason)
    db.commit()
    result = {"replenishment_id": str(replenishment_id), "status": status,
              "calculation": calculation, "suggested_qty": str(suggested) if suggested is not None else None}
    if mismatch:
        fail(409, "PHYSICAL_VARIANCE_BLOCKED", reason, **result)
    return result


@router.post("/replenishments/{replenishment_id}/decision")
def decide_replenishment(replenishment_id: UUID, payload: ReplenishmentDecision,
                         auth: dict = Depends(require_roles_and_idempotency(["STOCKROOM"])),
                         db: Session = Depends(get_db)):
    actor = auth["user"]
    draft = require_row(one(db, """
        SELECT r.*, c.name AS material_name, c.uom, CURRENT_DATE AS today
        FROM replenishments r JOIN sites s USING (site_id) JOIN catalog_items c USING (material_id)
        WHERE r.replenishment_id = :id AND s.tenant_id = :tenant FOR UPDATE OF r
    """, id=replenishment_id, tenant=actor["tenant_id"]), "Replenishment draft")
    require_status(draft, "PENDING_LEAD")
    response = {"replenishment_id": replenishment_id}
    requestor_id = None
    next_status = {"APPROVE": "PR_CREATED", "RETURN": "RETURNED", "REJECT": "REJECTED"}[payload.decision]
    if payload.decision == "APPROVE":
        quantity = draft["final_proposed_qty"] if draft["final_proposed_qty"] is not None else draft["suggested_qty"]
        if not quantity or quantity <= 0:
            fail(422, "NO_REORDER_NEEDED", "The suggested reorder quantity is zero.")
        requestor_id = find_requestor(db, payload.assigned_requestor_id or draft["assigned_requestor_id"], actor["tenant_id"])
        center = payload.cost_center_id
        if center is None:
            center = require_row(one(db, """
                SELECT cost_center_id FROM cost_centers WHERE site_id = :site ORDER BY code LIMIT 1
            """, site=draft["site_id"]), "Site cost center")["cost_center_id"]
        site_cost_center(db, draft["site_id"], center, auth)
        lead_time = draft["avg_lead_time_days"] or 0
        if lead_time > (date.max - draft["today"]).days:
            fail(422, "INVALID_NEEDED_BY_DATE", "The lead time exceeds the supported PR date range.")
        pr_id = uuid4()
        while True:
            number = digital_number(db, "PR")
            # The existing requisition writer also generates PR references.
            inserted = db.execute(text("""
                INSERT INTO purchase_requests (pr_id, pr_number, version, site_id, cost_center_id, requestor_id,
                                               needed_by_date, purpose, status)
                VALUES (:id, :number, 1, :site, :center, :requestor, CURRENT_DATE + :lead, :purpose, 'DRAFT')
                ON CONFLICT (pr_number) DO NOTHING RETURNING pr_id
            """), {"id": pr_id, "number": number, "site": draft["site_id"], "center": center,
                   "requestor": requestor_id, "lead": lead_time,
                   "purpose": f"Replenishment of {draft['material_name']} following verified physical count."}).scalar_one_or_none()
            if inserted:
                break
        db.execute(text("""
            INSERT INTO pr_lines (pr_line_id, pr_id, material_id, item_type, requested_qty, uncovered_qty,
                                  uom, linked_replenishment_id, food_safety_doc_url, cost_center_id)
            VALUES (:id, :pr, :material, 'STANDARD', :qty, :qty, :uom, :replenishment, :document, :center)
        """), {"id": uuid4(), "pr": pr_id, "material": draft["material_id"], "qty": quantity,
               "uom": draft["uom"], "replenishment": replenishment_id, "document": payload.food_safety_doc_url, "center": center})
        response.update(pr_id=pr_id, pr_number=number)
        record_audit(db, auth, "PR", pr_id, "DRAFT", "NONE", related=True)
    elif not payload.reason or len(payload.reason) < 10:
        fail(422, "REASON_REQUIRED", "Provide a decision reason of at least 10 characters.")
    db.execute(text("""
        UPDATE replenishments SET status = CAST(:status AS replenishment_status),
            approved_by_lead = :actor, assigned_requestor_id = COALESCE(:requestor, assigned_requestor_id)
        WHERE replenishment_id = :id
    """), {"id": replenishment_id, "status": next_status, "actor": actor["user_id"], "requestor": requestor_id})
    record_audit(db, auth, "REPLENISHMENT", replenishment_id, next_status, draft["status"], payload.reason)
    db.commit()
    return {**response, "status": next_status}
