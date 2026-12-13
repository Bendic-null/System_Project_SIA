import uuid
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from hashlib import sha256
from typing import Annotated, Iterable, List, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, BeforeValidator, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from sqlalchemy import text

from app.core.database import get_db
from app.core.guard import get_current_user, require_roles_and_idempotency
from app.core.pagination import PageQuery, WorkspacePage, paginate, purchase_line_search
from app.core.workflow import (MATERIAL_DEFAULT_CENTER, Document, fail, one, record_audit,
                               require_row, rows, site_cost_center)

router = APIRouter(
    prefix="/api/v1/purchase-requests",
    tags=["1. Requisition"],
)
DELETE_DRAFT_MESSAGE = "Only Draft purchase requests can be deleted. Rejected requests are retained for audit history."
EDITABLE_STATUSES = ("DRAFT", "RETURNED")
STOCK_REDIRECT_MESSAGE = "There is sufficient stock available for this item. Please proceed to Request Stock instead."
UPDATED_STOCK_REDIRECT_MESSAGE = (
    "There is now sufficient stock available for the updated quantity. Please proceed to Request Stock Issue instead."
)
COST_CENTER_MATERIAL_MESSAGE = "Selected material has no cost center assignment at this site."
SITE_TIMEZONE = timezone(timedelta(hours=8))


def needed_by_date(value):
    if isinstance(value, str):
        value = datetime.fromisoformat(value) if len(value) > 10 else date.fromisoformat(value)
    if isinstance(value, datetime):
        try:
            return value.astimezone(SITE_TIMEZONE).date() if value.tzinfo else value.date()
        except OverflowError as exc:
            raise ValueError("Needed-by date is outside the supported range.") from exc
    if isinstance(value, date):
        return value
    raise ValueError("Provide a needed-by date in YYYY-MM-DD format.")


NeededByDate = Annotated[date, BeforeValidator(needed_by_date)]
DUPLICATE_ITEM_MESSAGE = (
    "This item is already added to your request. Duplicate entries are not allowed—"
    "please modify the quantity directly in the selected item list instead."
)
PENDING_PURCHASING = "PENDING_PURCHASING"
# The urgency flag and submission audit record identify the review queue within the existing PR enum.
PURCHASING_ROUTING_EVENT = """
    a.entity_type = 'PR' AND a.from_status = 'DRAFT' AND a.to_status = 'PENDING_PURCHASING'
"""
PURCHASING_PENDING_SQL = f"""
    pr.status = 'PENDING_ODM' AND pr.is_urgent IS TRUE AND EXISTS (
        SELECT 1 FROM audit_events a WHERE a.entity_id = pr.pr_id AND {PURCHASING_ROUTING_EVENT}
    ) AND NOT EXISTS (
        SELECT 1 FROM audit_events a WHERE a.entity_id = pr.pr_id AND a.entity_type = 'PR'
          AND a.from_status = 'RETURNED' AND a.to_status = 'PENDING_ODM'
    )
"""
PR_STATUS_SQL = f"(CASE WHEN {PURCHASING_PENDING_SQL} THEN 'PENDING_PURCHASING' ELSE CAST(pr.status AS text) END)"


# ============================================================================
# PYDANTIC REQUEST SCHEMAS
# ============================================================================
class PrLineCreate(BaseModel):
    material_id: UUID | None = None
    item_type: str = Field(..., pattern="^(STANDARD|NON_STANDARD)$")
    spec_description: Optional[str] = None
    requested_qty: Decimal = Field(gt=0, max_digits=12, decimal_places=3)
    uom: str = Field(..., min_length=1)
    food_safety_doc_url: Optional[str] = None


class CreatePrRequest(BaseModel):
    site_id: UUID
    cost_center_id: UUID | None = None
    needed_by_date: NeededByDate
    purpose: str = Field(..., min_length=10)
    lines: List[PrLineCreate] = Field(..., min_length=1)


class SubmitPrRequest(BaseModel):
    is_urgent: bool = False
    urgency_reason: Optional[str] = None
    confirm_additional_need: bool = False


class OdmDecisionRequest(BaseModel):
    decision: str = Field(..., pattern="^(APPROVE|RETURN|REJECT)$")
    decision_reason: Optional[str] = None


class PrLineEdit(BaseModel):
    pr_line_id: UUID | None = None
    item_type: str | None = Field(default=None, pattern="^(STANDARD|NON_STANDARD)$")
    material_id: UUID | None = None
    uom: str | None = None
    requested_qty: Decimal = Field(gt=0, max_digits=12, decimal_places=3)
    spec_description: str | None = None
    food_safety_doc_url: Document | None = None


class PrEdit(BaseModel):
    edit_token: str = Field(pattern=r"^[a-f0-9]{64}$")
    site_id: UUID | None = None
    cost_center_id: UUID | None = None
    needed_by_date: NeededByDate
    purpose: str
    is_urgent: bool | None = None
    urgency_reason: str | None = None
    lines: list[PrLineEdit] = Field(min_length=1)


class PrBulkDelete(BaseModel):
    pr_ids: set[UUID] = Field(min_length=1, max_length=100)


# ============================================================================
# 1. LIST & GET PURCHASE REQUESTS
# ============================================================================
@router.get("")
def list_purchase_requests(
    status_filter: Optional[str] = None,
    query: PageQuery = Depends(),
    user: dict = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> WorkspacePage:
    return purchase_request_page(db, query, user, status_filter=status_filter)


def purchase_request_page(db, query, user, *, status_filter=None, review=False):
    review_columns = """
        , pr.urgency_reason, ARRAY(
            SELECT row_to_json(item) FROM (
                SELECT l.pr_line_id, l.spec_description, l.requested_qty, l.uom, c.name AS material_name
                FROM pr_lines l LEFT JOIN catalog_items c USING (material_id)
                WHERE l.pr_id = pr.pr_id ORDER BY l.pr_line_id
            ) item
        ) AS lines
    """ if review else ""
    return paginate(db, query, user["tenant_id"], columns=f"""
        pr.pr_id, pr.pr_number, pr.version, {PR_STATUS_SQL} AS status, pr.is_urgent, pr.requestor_id,
               pr.site_id, CAST(pr.needed_by_date AS date) AS needed_by_date, pr.purpose, pr.submitted_at, pr.approved_at,
               s.site_code, s.site_name, cc.code AS cost_center_code,
               u.full_name AS requestor_name {review_columns}
    """, source="""
        FROM purchase_requests pr
        JOIN sites s ON pr.site_id = s.site_id
        JOIN cost_centers cc ON pr.cost_center_id = cc.cost_center_id
        JOIN users u ON pr.requestor_id = u.user_id
    """, status_column=PR_STATUS_SQL,
        search_columns=("pr.pr_number", "pr.purpose", "cc.code", "u.full_name"),
        search_relation=purchase_line_search("pr.pr_id"),
        sorts={"pr_number": "pr.pr_number", "purpose": "pr.purpose", "requestor_name": "u.full_name",
               "needed_by_date": "pr.needed_by_date", "status": PR_STATUS_SQL, "submitted_at": "pr.submitted_at",
               "approved_at": "pr.approved_at", "is_urgent": "pr.is_urgent"},
        default_order="pr.is_urgent DESC, pr.needed_by_date ASC", key="pr.pr_id",
        legacy_status=status_filter)


@router.get("/summary")
def purchase_request_summary(site_id: UUID, user: dict = Depends(get_current_user), db: Session = Depends(get_db)):
    return dict(db.execute(text(f"""
        SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE {PR_STATUS_SQL} = 'PENDING_ODM') AS awaiting,
               COUNT(*) FILTER (WHERE pr.status = 'APPROVED') AS approved
        FROM purchase_requests pr JOIN sites s USING (site_id)
        WHERE s.tenant_id = :tenant AND s.site_id = :site
    """), {"tenant": user["tenant_id"], "site": site_id}).mappings().one())


@router.get("/purchasing-review")
def purchasing_review(query: PageQuery = Depends(), user: dict = Depends(get_current_user),
                      db: Session = Depends(get_db)) -> WorkspacePage:
    query.status = PENDING_PURCHASING
    return purchase_request_page(db, query, user, review=True)


@router.get("/rfq-candidates")
def rfq_candidates(site_id: UUID, user: dict = Depends(get_current_user), db: Session = Depends(get_db)):
    return {"items": rows(db, """
        SELECT pr.pr_id, pr.pr_number, pr.purpose
        FROM purchase_requests pr JOIN sites s USING (site_id)
        WHERE s.tenant_id = :tenant AND s.site_id = :site AND pr.status = 'APPROVED'
          AND NOT EXISTS (SELECT 1 FROM rfqs r WHERE r.pr_id = pr.pr_id)
        ORDER BY pr.needed_by_date, pr.pr_number
    """, tenant=user["tenant_id"], site=site_id)}


def read_pr(db, pr_id, user, *, lock=False):
    pr = dict(require_row(one(db, f"""
        SELECT pr.*, s.site_code, s.site_name, cc.code AS cost_center_code,
               cc.department_name AS cost_center_name, u.full_name AS requestor_name,
               {PR_STATUS_SQL} AS workflow_status,
               (SELECT child.pr_id FROM purchase_requests child WHERE child.parent_pr_id = pr.pr_id
                ORDER BY child.version DESC, child.pr_id LIMIT 1) AS revision_pr_id
        FROM purchase_requests pr JOIN sites s USING (site_id)
        JOIN cost_centers cc USING (cost_center_id) JOIN users u ON u.user_id = pr.requestor_id
        WHERE pr.pr_id = :id AND s.tenant_id = :tenant
    """ + (" FOR UPDATE OF pr" if lock else ""), id=pr_id, tenant=user["tenant_id"]), "Purchase request"))
    pr["status"] = pr.pop("workflow_status")
    return pr


def open_coverage(db, pr):
    return rows(db, """
        WITH wanted AS (
            SELECT DISTINCT material_id FROM pr_lines WHERE pr_id = :id AND material_id IS NOT NULL
        ), coverage AS (
            SELECT other.pr_number AS reference
            FROM purchase_requests other JOIN pr_lines l USING (pr_id) JOIN wanted w USING (material_id)
            WHERE other.site_id = :site AND other.pr_id <> :id
              AND other.status IN ('PENDING_ODM', 'APPROVED') AND l.requested_qty > 0
            UNION
            SELECT po.po_number
            FROM purchase_orders po JOIN purchase_requests other USING (pr_id)
            JOIN po_lines l USING (po_id) JOIN wanted w USING (material_id)
            WHERE other.site_id = :site AND other.pr_id <> :id
              AND po.status IN ('DRAFT', 'RETURNED', 'PENDING_APPROVAL', 'APPROVED', 'DISPATCHED', 'PARTIALLY_RECEIVED')
              AND l.ordered_qty > COALESCE(l.received_qty, 0)
            UNION
            SELECT c.item_code || ' replenishment'
            FROM replenishments r JOIN wanted w USING (material_id) JOIN catalog_items c USING (material_id)
            WHERE r.site_id = :site AND r.status IN ('DRAFT', 'PENDING_LEAD')
              AND COALESCE(r.final_proposed_qty, r.suggested_qty, 0) > 0
        )
        SELECT reference FROM coverage ORDER BY reference
    """, id=pr["pr_id"], site=pr["site_id"])


def edit_token(pr, lines):
    fields = (pr["pr_id"], pr["version"], pr["status"], pr["needed_by_date"], pr["purpose"], pr["cost_center_id"],
              pr["is_urgent"], pr["urgency_reason"])
    items = [(line["pr_line_id"], line["requested_qty"], line["spec_description"], line["food_safety_doc_url"], line["cost_center_id"])
             for line in lines]
    return sha256(repr((fields, items)).encode()).hexdigest()


def request_detail(db, pr):
    lines = rows(db, """
        SELECT l.*, c.item_code, c.name AS material_name, c.requires_food_safety,
               cc.code AS cost_center_code, cc.department_name AS cost_center_name,
               COALESCE(b.physical_qty, 0) - COALESCE(b.reserved_qty, 0) AS available_qty,
               price.unit_price, price.currency, price.is_estimate, price.po_number AS price_reference
        FROM pr_lines l LEFT JOIN catalog_items c USING (material_id)
        LEFT JOIN cost_centers cc ON cc.cost_center_id = l.cost_center_id
        LEFT JOIN inventory_balances b ON b.site_id = :site AND b.material_id = l.material_id
        LEFT JOIN LATERAL (
            SELECT pl.unit_price, p.currency, (pl.pr_line_id <> l.pr_line_id) AS is_estimate, p.po_number
            FROM po_lines pl JOIN purchase_orders p USING (po_id) JOIN purchase_requests origin USING (pr_id)
            WHERE origin.site_id = :site AND (
                (pl.pr_line_id = l.pr_line_id AND p.status <> 'REJECTED')
                OR (l.material_id IS NOT NULL AND pl.material_id = l.material_id AND pl.uom = l.uom
                    AND p.status IN ('APPROVED', 'DISPATCHED', 'PARTIALLY_RECEIVED', 'FULLY_RECEIVED', 'CLOSED'))
            )
            ORDER BY (pl.pr_line_id = l.pr_line_id) DESC, p.dispatched_at DESC NULLS LAST, p.po_number DESC, pl.po_line_id
            LIMIT 1
        ) price ON TRUE
        WHERE l.pr_id = :id ORDER BY l.pr_line_id
    """, id=pr["pr_id"], site=pr["site_id"])
    audit = rows(db, """
        SELECT event_id, from_status, to_status, actor_role, reason_code,
               created_at AT TIME ZONE current_setting('TimeZone') AS created_at
        FROM audit_events WHERE entity_type = 'PR' AND entity_id = :id ORDER BY created_at, event_id
    """, id=pr["pr_id"])
    decision = None
    if pr["status"] in ("APPROVED", "RETURNED", "REJECTED"):
        decision = next((event for event in reversed(audit)
                         if event["from_status"] in ("PENDING_ODM", PENDING_PURCHASING)
                         and event["to_status"] == pr["status"]), None)
    reason = decision["reason_code"] if decision else pr["odm_decision_reason"]
    issue = linked_stock_issue(db, pr["pr_id"]) if pr["status"] == "CONVERTED_TO_ISSUE" else None
    return {"pr": {**pr, "needed_by_date": needed_by_date(pr["needed_by_date"]), "decision_reason": reason,
                   "decision_role": decision["actor_role"] if decision else None,
                   "linked_issue_id": issue["issue_id"] if issue else None},
            "lines": lines, "audit_history": audit,
            "edit_token": edit_token(pr, lines),
            "open_coverage": open_coverage(db, pr) if pr["status"] in EDITABLE_STATUSES and not pr["revision_pr_id"] else []}


@router.get("/{pr_id}")
def get_purchase_request_detail(pr_id: UUID, user: dict = Depends(get_current_user), db: Session = Depends(get_db)):
    return request_detail(db, read_pr(db, pr_id, user))


def require_pr_owner(pr, user):
    if pr["requestor_id"] != user["user_id"]:
        fail(403, "FORBIDDEN", "Only the request owner can perform this action.")


def require_current_revision(pr):
    if pr["revision_pr_id"]:
        fail(409, "REVISION_ALREADY_EXISTS", "Open the existing revision to act on this request.")


def linked_stock_issue(db, pr_id):
    return one(db, "SELECT issue_id FROM stock_issues WHERE pr_id = :id LIMIT 1", id=pr_id)


def urgency_justification(urgent: bool, reason: str | None) -> str | None:
    if not urgent:
        return None
    reason = (reason or "").strip()
    if len(reason) < 15:
        fail(422, "URGENCY_REASON_REQUIRED", "Urgent PRs require a business justification (min. 15 chars).")
    return reason


def reject_duplicate_materials(material_ids: Iterable[UUID | None]):
    seen = set()
    for material_id in material_ids:
        if material_id is None:
            continue
        if material_id in seen:
            fail(422, "DUPLICATE_REQUEST_ITEM", DUPLICATE_ITEM_MESSAGE, material_id=str(material_id))
        seen.add(material_id)


def assign_cost_centers(
    db: Session, site_id: UUID, auth: dict, lines: list[tuple[str, UUID | None]], requested_center: UUID | None = None,
) -> list[UUID] | JSONResponse:
    if requested_center is not None:
        site_cost_center(db, site_id, requested_center, auth)
    default = one(db, """
        SELECT cc.cost_center_id FROM sites s JOIN cost_centers cc USING (site_id)
        WHERE s.site_id = :site AND s.tenant_id = :tenant AND s.is_active
        ORDER BY cc.code, cc.cost_center_id LIMIT 1 FOR SHARE OF s, cc
    """, site=site_id, tenant=auth["user"]["tenant_id"])
    if default is None:
        fail(422, "INVALID_COST_CENTER", "No cost center is configured for the active site.")
    materials = {material for kind, material in lines if kind == "STANDARD" or material is not None}
    allowed = {}
    if materials:
        allowed = {row["material_id"]: row["cost_center_id"] for row in rows(db, f"""
            SELECT c.material_id, assigned.cost_center_id
            FROM catalog_items c CROSS JOIN sites s
            JOIN LATERAL ({MATERIAL_DEFAULT_CENTER} FOR SHARE OF cm, cc) assigned ON TRUE
            WHERE c.is_active AND c.is_standard AND s.site_id = :site
              AND c.material_id = ANY(CAST(:materials AS uuid[]))
            ORDER BY c.material_id FOR SHARE OF c
        """, site=site_id, materials=sorted(materials - {None}))}
    if materials != allowed.keys():
        db.rollback()
        return JSONResponse(status_code=422, content={
            "error": "MATERIAL_NOT_ALLOWED_FOR_COST_CENTER", "message": COST_CENTER_MATERIAL_MESSAGE,
        })
    return [allowed.get(material, default["cost_center_id"]) for _, material in lines]


def validate_needed_by(value: date) -> date:
    if value < datetime.now(SITE_TIMEZONE).date():
        fail(422, "INVALID_DATE", "Needed-by date cannot be in the past.")
    return value


def available_stock(db: Session, site_id: UUID, materials: set[UUID]) -> dict[UUID, Decimal]:
    if not materials:
        return {}
    # Lock the balances in material order so concurrent stock writes cannot alter a checked balance before commit.
    balances = rows(db, """
        SELECT material_id, COALESCE(physical_qty, 0) - COALESCE(reserved_qty, 0) AS available_qty
        FROM inventory_balances
        WHERE site_id = :site AND material_id = ANY(CAST(:materials AS uuid[]))
        ORDER BY material_id FOR SHARE
    """, site=site_id, materials=sorted(materials))
    return {row["material_id"]: row["available_qty"] for row in balances}


def stock_redirect(db: Session, site_id: UUID, items: Iterable[tuple[UUID | None, Decimal]],
                   message: str = STOCK_REDIRECT_MESSAGE) -> JSONResponse | None:
    lines = [(material_id, quantity) for material_id, quantity in items if material_id is not None]
    availability = available_stock(db, site_id, {material_id for material_id, _ in lines})
    if any(availability.get(material_id, 0) >= requested_qty for material_id, requested_qty in lines):
        db.rollback()
        return JSONResponse(status_code=409, content={
            "error": "STOCK_AVAILABLE_REDIRECT", "message": message,
        })
    return None


@router.put("/{pr_id}", responses={409: {"description": "Request conflict, including sufficient site stock"}})
def update_purchase_request(
    pr_id: UUID, payload: PrEdit,
    auth: dict = Depends(require_roles_and_idempotency(["REQUESTOR"])),
    db: Session = Depends(get_db),
):
    user = auth["user"]
    pr = read_pr(db, pr_id, user, lock=True)
    require_pr_owner(pr, user)
    if payload.site_id is not None and payload.site_id != pr["site_id"]:
        fail(422, "INVALID_REQUEST_SITE", "Edit the request using its saved site.")
    if pr["status"] not in EDITABLE_STATUSES:
        fail(409, "INVALID_STATUS", "Only draft or returned requests can be edited.")
    require_current_revision(pr)

    current = {line["pr_line_id"]: line for line in rows(db, """
        SELECT * FROM pr_lines WHERE pr_id = :id ORDER BY pr_line_id
    """, id=pr_id)}
    if payload.edit_token != edit_token(pr, current.values()):
        fail(409, "STALE_REQUEST", "This purchase request changed. Reopen its latest version and try again.")
    purpose = payload.purpose.strip()
    if len(purpose) < 10:
        fail(422, "INVALID_REQUEST_DETAILS", "Use a purpose of at least 10 characters.")
    needed_by = validate_needed_by(payload.needed_by_date)
    urgent = bool(pr["is_urgent"] if payload.is_urgent is None else payload.is_urgent)
    urgency_reason = urgency_justification(urgent, payload.urgency_reason if "urgency_reason" in payload.model_fields_set
                                           else pr["urgency_reason"])
    supplied_ids = [edit.pr_line_id for edit in payload.lines if edit.pr_line_id is not None]
    ids = set(supplied_ids)
    if len(ids) != len(supplied_ids) or not ids <= current.keys():
        fail(422, "INVALID_PR_LINES", "Use unique line IDs from this purchase request.")
    removed = sorted(current.keys() - ids)
    if any(current[line_id]["linked_replenishment_id"] for line_id in removed) or (removed and one(db, """
        SELECT 1 FROM po_lines WHERE pr_line_id = ANY(CAST(:ids AS uuid[]))
    """, ids=removed)):
        fail(409, "LINKED_PR_LINE", "A line linked to replenishment or purchasing cannot be removed.")

    changes = []
    for edit in payload.lines:
        previous = current.get(edit.pr_line_id)
        item_type = previous["item_type"] if previous else edit.item_type
        material_id = previous["material_id"] if previous else edit.material_id
        uom = previous["uom"] if previous else (edit.uom or "").strip()
        spec = previous["spec_description"] if previous else (edit.spec_description or "").strip() or None
        if item_type is None:
            fail(422, "INVALID_PR_LINES", "Choose an item type for each new line.")
        if item_type == "NON_STANDARD":
            if previous is None and (material_id is not None or not uom):
                fail(422, "INVALID_PR_LINES", "New non-standard items require a unit of measure and no catalog material.")
            spec = (edit.spec_description or "").strip()
            if len(spec) < 20:
                fail(422, "INVALID_ITEM_SPEC", "Describe each non-standard item in at least 20 characters.")
        uncovered_qty = edit.requested_qty
        if previous and previous["uncovered_qty"] is not None:
            covered_qty = max(Decimal(0), previous["requested_qty"] - previous["uncovered_qty"])
            uncovered_qty = max(Decimal(0), edit.requested_qty - covered_qty)
        changes.append({"pr_line_id": edit.pr_line_id, "material_id": material_id, "item_type": item_type, "uom": uom,
                        "spec_description": spec, "requested_qty": edit.requested_qty, "uncovered_qty": uncovered_qty,
                        "food_safety_doc_url": edit.food_safety_doc_url})

    reject_duplicate_materials(line["material_id"] for line in changes)
    centers = assign_cost_centers(db, pr["site_id"], auth,
                                  [(line["item_type"], line["material_id"]) for line in changes], payload.cost_center_id)
    if isinstance(centers, JSONResponse):
        return centers
    header_center = pr["cost_center_id"] if pr["cost_center_id"] in centers else centers[0]
    returned = pr["status"] == "RETURNED"
    if not returned:
        redirect = stock_redirect(db, pr["site_id"], (
            (line["material_id"], line["requested_qty"]) for line in changes if line["item_type"] == "STANDARD"
        ))
        if redirect is not None:
            return redirect

    for line, center in zip(changes, centers, strict=True):
        line["cost_center_id"] = center
    added = [line for line in changes if line["pr_line_id"] is None]
    updated = [line for line in changes if line["pr_line_id"] is not None]
    new_materials = [line["material_id"] for line in added if line["item_type"] == "STANDARD"]
    if new_materials:
        uoms = {row["material_id"]: row["uom"] for row in rows(db, """
            SELECT material_id, uom FROM catalog_items WHERE material_id = ANY(CAST(:ids AS uuid[]))
        """, ids=new_materials)}
        for line in added:
            if line["item_type"] == "STANDARD":
                line["uom"] = uoms[line["material_id"]]

    db.execute(text("""
        UPDATE purchase_requests SET needed_by_date = :date, purpose = :purpose, cost_center_id = :center,
            is_urgent = :urgent, urgency_reason = :urgency_reason,
            version = CASE WHEN :returned THEN COALESCE(version, 1) + 1 ELSE version END
        WHERE pr_id = :id
    """), {"date": needed_by, "purpose": purpose, "center": header_center, "id": pr_id, "returned": returned,
           "urgent": urgent, "urgency_reason": urgency_reason})
    if updated:
        db.execute(text("""
            UPDATE pr_lines SET requested_qty = :requested_qty, uncovered_qty = :uncovered_qty,
                spec_description = :spec_description, food_safety_doc_url = :food_safety_doc_url, cost_center_id = :cost_center_id
            WHERE pr_line_id = :pr_line_id
        """), updated)
    if removed:
        db.execute(text("DELETE FROM pr_lines WHERE pr_line_id = ANY(CAST(:ids AS uuid[]))"), {"ids": removed})
    if added:
        db.execute(text("""
            INSERT INTO pr_lines (pr_line_id, pr_id, material_id, item_type, spec_description, requested_qty,
                                  uncovered_qty, uom, food_safety_doc_url, cost_center_id)
            VALUES (:line_id, :pr_id, :material_id, :item_type, :spec_description, :requested_qty,
                    :uncovered_qty, :uom, :food_safety_doc_url, :cost_center_id)
        """), [{**line, "line_id": uuid.uuid4(), "pr_id": pr_id} for line in added])
    record_audit(db, auth, "PR", pr_id, pr["status"], pr["status"], "REVISION_EDITED" if returned else "Edited draft")
    result = request_detail(db, read_pr(db, pr_id, user))
    db.commit()
    return result


def delete_purchase_requests(db, ids, auth):
    user = auth["user"]
    requests = rows(db, """
        SELECT pr.pr_id, pr.pr_number, pr.requestor_id, pr.status
        FROM purchase_requests pr JOIN sites s USING (site_id)
        WHERE s.tenant_id = :tenant AND pr.pr_id = ANY(CAST(:ids AS uuid[]))
        ORDER BY pr.pr_id FOR UPDATE OF pr
    """, tenant=user["tenant_id"], ids=ids)
    if len(requests) != len(ids):
        fail(404, "NOT_FOUND", "One or more purchase requests could not be found.")
    for pr in requests:
        require_pr_owner(pr, user)
    if any(pr["status"] != "DRAFT" for pr in requests):
        db.rollback()
        return JSONResponse(status_code=409, content={"error": "ONLY_DRAFT_DELETABLE", "message": DELETE_DRAFT_MESSAGE})
    if one(db, """
        SELECT 1 FROM purchase_requests child WHERE child.parent_pr_id = ANY(CAST(:ids AS uuid[]))
        UNION ALL SELECT 1 FROM rfqs WHERE pr_id = ANY(CAST(:ids AS uuid[]))
        UNION ALL SELECT 1 FROM purchase_orders WHERE pr_id = ANY(CAST(:ids AS uuid[]))
        UNION ALL SELECT 1 FROM stock_issues WHERE pr_id = ANY(CAST(:ids AS uuid[]))
        UNION ALL SELECT 1 FROM pr_lines l LEFT JOIN po_lines pl USING (pr_line_id)
                  WHERE l.pr_id = ANY(CAST(:ids AS uuid[]))
                    AND (l.linked_replenishment_id IS NOT NULL OR pl.po_line_id IS NOT NULL)
        LIMIT 1
    """, ids=ids):
        fail(409, "LINKED_PURCHASE_REQUEST", "A selected request is linked to a revision or downstream record and cannot be deleted.")
    try:
        db.execute(text("DELETE FROM pr_lines WHERE pr_id = ANY(CAST(:ids AS uuid[]))"), {"ids": ids})
        db.execute(text("DELETE FROM purchase_requests WHERE pr_id = ANY(CAST(:ids AS uuid[]))"), {"ids": ids})
        for index, pr in enumerate(requests):
            event_auth = auth
            if index:
                event_auth = {**auth, "idempotency_key": str(uuid.uuid5(UUID(auth["idempotency_key"]), str(pr["pr_id"])))}
            record_audit(db, event_auth, "PR", pr["pr_id"], "DELETED", pr["status"], pr["pr_number"])
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        if getattr(exc.orig, "sqlstate", None) != "23503":
            raise
        fail(409, "LINKED_PURCHASE_REQUEST", "A selected request is linked to another record and cannot be deleted.")
    return {"deleted_ids": ids}


@router.post("/bulk-delete")
@router.delete("/bulk")
def delete_purchase_request_batch(
    payload: PrBulkDelete,
    auth: dict = Depends(require_roles_and_idempotency(["REQUESTOR"])),
    db: Session = Depends(get_db),
):
    return delete_purchase_requests(db, sorted(payload.pr_ids), auth)


@router.delete("/{pr_id}")
def delete_purchase_request(
    pr_id: UUID,
    auth: dict = Depends(require_roles_and_idempotency(["REQUESTOR"])),
    db: Session = Depends(get_db),
):
    return delete_purchase_requests(db, [pr_id], auth)


# ============================================================================
# 2. CREATE DRAFT PR
# ============================================================================
@router.post("", status_code=status.HTTP_201_CREATED, responses={409: {"description": "Sufficient site stock or duplicate submission"}})
def create_draft_pr(
    payload: CreatePrRequest,
    auth: dict = Depends(require_roles_and_idempotency(["REQUESTOR"])),
    db: Session = Depends(get_db),
):
    user = auth["user"]
    reject_duplicate_materials(line.material_id for line in payload.lines)

    needed_by = validate_needed_by(payload.needed_by_date)

    for line in payload.lines:
        if line.item_type == "NON_STANDARD":
            if line.material_id is not None:
                fail(422, "VALIDATION_ERROR", "Catalog materials must be requested as standard items.")
            if not line.spec_description or len(line.spec_description.strip()) < 20:
                fail(422, "VALIDATION_ERROR", "Non-standard spec must be at least 20 characters.")

    centers = assign_cost_centers(db, payload.site_id, auth,
                                  [(line.item_type, line.material_id) for line in payload.lines], payload.cost_center_id)
    if isinstance(centers, JSONResponse):
        return centers
    redirect = stock_redirect(db, payload.site_id, (
        (line.material_id, line.requested_qty) for line in payload.lines if line.item_type == "STANDARD"
    ))
    if redirect is not None:
        return redirect

    pr_id = str(uuid.uuid4())
    pr_number = f"PR-{datetime.now().year}-{str(uuid.uuid4().int)[:5]}"

    db.execute(
        text(
            """
            INSERT INTO purchase_requests (
                pr_id, pr_number, version, site_id, cost_center_id, requestor_id,
                needed_by_date, purpose, status
            ) VALUES (
                :pr_id, :pr_number, 1, :site_id, :cost_center_id, :requestor_id,
                :needed_by_date, :purpose, 'DRAFT'
            )
            """
        ),
        {
            "pr_id": pr_id,
            "pr_number": pr_number,
            "site_id": payload.site_id,
            "cost_center_id": centers[0],
            "requestor_id": str(user["user_id"]),
            "needed_by_date": needed_by,
            "purpose": payload.purpose,
        },
    )

    for line, center in zip(payload.lines, centers, strict=True):
        db.execute(
            text(
                """
                INSERT INTO pr_lines (
                    pr_line_id, pr_id, material_id, item_type, spec_description,
                    requested_qty, uncovered_qty, uom, food_safety_doc_url, cost_center_id
                ) VALUES (
                    :pr_line_id, :pr_id, :material_id, :item_type, :spec_description,
                    :requested_qty, :requested_qty, :uom, :food_safety_doc_url, :cost_center_id
                )
                """
            ),
            {
                "pr_line_id": str(uuid.uuid4()),
                "pr_id": pr_id,
                "material_id": line.material_id,
                "item_type": line.item_type,
                "spec_description": line.spec_description,
                "requested_qty": line.requested_qty,
                "uom": line.uom,
                "food_safety_doc_url": line.food_safety_doc_url,
                "cost_center_id": center,
            },
        )

    record_audit(db, auth, "PR", pr_id, "DRAFT", "NONE")
    db.commit()

    return {"status": "DRAFT", "pr_id": pr_id, "pr_number": pr_number}


# ============================================================================
# 3. SUBMIT PR (ENFORCES LIVE STOCK REDIRECT & DUPLICATE COVERAGE GATES)
# ============================================================================
@router.post("/{pr_id}/submit")
def submit_pr(
    pr_id: UUID,
    payload: SubmitPrRequest,
    auth: dict = Depends(require_roles_and_idempotency(["REQUESTOR"])),
    db: Session = Depends(get_db),
):
    user = auth["user"]
    pr = read_pr(db, pr_id, user, lock=True)
    require_pr_owner(pr, user)
    if pr["status"] not in EDITABLE_STATUSES:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "INVALID_STATUS",
                "message": f"Cannot submit PR from status {pr['status']}.",
            },
        )
    require_current_revision(pr)
    returned = pr["status"] == "RETURNED"
    urgent = bool(pr["is_urgent"]) if returned else payload.is_urgent
    urgency_reason = pr["urgency_reason"] if returned else urgency_justification(urgent, payload.urgency_reason)

    lines = db.execute(
        text(
            """
            SELECT l.*, c.name AS material_name, c.requires_food_safety
            FROM pr_lines l
            LEFT JOIN catalog_items c ON l.material_id = c.material_id
            WHERE l.pr_id = :pr_id ORDER BY l.pr_line_id
            """
        ),
        {"pr_id": pr_id},
    ).mappings().all()

    if not lines:
        fail(422, "INVALID_PR_LINES", "Add at least one item before submitting.")
    reject_duplicate_materials(line["material_id"] for line in lines)
    centers = assign_cost_centers(db, pr["site_id"], auth, [(line["item_type"], line["material_id"]) for line in lines])
    if isinstance(centers, JSONResponse):
        return centers
    redirect = stock_redirect(db, pr["site_id"], (
        (line["material_id"], line["requested_qty"]) for line in lines if line["item_type"] == "STANDARD"
    ), UPDATED_STOCK_REDIRECT_MESSAGE)
    if redirect is not None:
        return redirect
    for line in lines:
        if line["requires_food_safety"] and not line["food_safety_doc_url"]:
            raise HTTPException(
                status_code=422,
                detail={
                    "error": "MISSING_COMPLIANCE_DOC",
                    "message": f"Food safety documentation is required for {line['material_name']}.",
                },
            )

    if not payload.confirm_additional_need:
        coverage = open_coverage(db, pr)
        if coverage:
            fail(409, "DUPLICATE_COVERAGE_DETECTED",
                 "Open records cover one or more requested items. Confirm this additional operational requirement.",
                 existing_ref=coverage[0]["reference"], open_coverage=coverage)

    next_status = PENDING_PURCHASING if urgent and not returned else "PENDING_ODM"
    changed_centers = [{"id": line["pr_line_id"], "center": center}
                       for line, center in zip(lines, centers, strict=True) if line["cost_center_id"] != center]
    if changed_centers:
        db.execute(text("UPDATE pr_lines SET cost_center_id = :center WHERE pr_line_id = :id"), changed_centers)
    db.execute(
        text(
            """
            UPDATE purchase_requests
            SET status = 'PENDING_ODM',
                cost_center_id = :center,
                is_urgent = :is_urgent,
                urgency_reason = :urgency_reason,
                odm_decision_reason = NULL,
                submitted_at = NOW()
            WHERE pr_id = :pr_id
            """
        ),
        {
            "pr_id": pr_id,
            "center": pr["cost_center_id"] if pr["cost_center_id"] in centers else centers[0],
            "is_urgent": urgent,
            "urgency_reason": urgency_reason,
        },
    )
    record_audit(db, auth, "PR", pr_id, next_status, pr["status"], "RESUBMITTED_TO_ODM" if returned else urgency_reason)
    db.commit()
    return {
        "status": next_status,
        "pr_id": pr_id,
        "pr_number": pr["pr_number"],
        "is_urgent": urgent,
        "routed_to": "PURCHASING" if next_status == PENDING_PURCHASING else "ODM",
    }


@router.post("/{pr_id}/convert-to-issue")
def convert_to_issue(
    pr_id: UUID,
    auth: dict = Depends(require_roles_and_idempotency(["REQUESTOR"])),
    db: Session = Depends(get_db),
):
    pr = read_pr(db, pr_id, auth["user"], lock=True)
    require_pr_owner(pr, auth["user"])
    current_status = pr["status"]
    if current_status not in (*EDITABLE_STATUSES, "CONVERTED_TO_ISSUE"):
        fail(409, "INVALID_STATUS", "Only draft or returned requests can be converted to a stock issue.")
    require_current_revision(pr)
    if linked_stock_issue(db, pr_id):
        fail(409, "ISSUE_ALREADY_CREATED", "A material issue slip already exists for this purchase request.")

    lines = rows(db, """
        SELECT material_id, requested_qty, item_type FROM pr_lines WHERE pr_id = :id ORDER BY pr_line_id
    """, id=pr_id)
    if not lines or any(line["item_type"] != "STANDARD" or line["material_id"] is None for line in lines):
        fail(409, "STOCK_ISSUE_UNAVAILABLE", "Keep only stocked catalog items before converting the entire request.")
    reject_duplicate_materials(line["material_id"] for line in lines)
    if current_status in EDITABLE_STATUSES:
        availability = available_stock(db, pr["site_id"], {line["material_id"] for line in lines})
        if any(availability.get(line["material_id"], 0) < line["requested_qty"] for line in lines):
            fail(409, "STOCK_ISSUE_UNAVAILABLE", "All requested quantities must be covered by site stock before conversion.")
        db.execute(text("UPDATE purchase_requests SET status = 'CONVERTED_TO_ISSUE' WHERE pr_id = :id"), {"id": pr_id})
        record_audit(db, auth, "PR", pr_id, "CONVERTED_TO_ISSUE", current_status)
        db.commit()

    return {"pr_id": pr_id, "pr_number": pr["pr_number"], "status": "CONVERTED_TO_ISSUE",
            "cost_center_id": pr["cost_center_id"], "site_id": pr["site_id"],
            "lines": [{"material_id": line["material_id"], "requested_qty": line["requested_qty"]} for line in lines]}


# ============================================================================
# 4. ODM APPROVAL / RETURN / REJECT
# ============================================================================
@router.post("/{pr_id}/decision")
def odm_decision(
    pr_id: UUID,
    payload: OdmDecisionRequest,
    auth: dict = Depends(require_roles_and_idempotency(["ODM"])),
    db: Session = Depends(get_db),
):
    return decide_purchase_request(db, pr_id, payload, auth, "PENDING_ODM")


@router.post("/{pr_id}/purchasing-decision")
def purchasing_decision(
    pr_id: UUID,
    payload: OdmDecisionRequest,
    auth: dict = Depends(require_roles_and_idempotency(["PROCUREMENT_SPEC"])),
    db: Session = Depends(get_db),
):
    return decide_purchase_request(db, pr_id, payload, auth, PENDING_PURCHASING)


def decide_purchase_request(db, pr_id, payload, auth, pending_status):
    user = auth["user"]

    pr = read_pr(db, pr_id, user, lock=True)
    if pr["requestor_id"] == user["user_id"]:
        raise HTTPException(
            status_code=403,
            detail={
                "error": "SOD_VIOLATION",
                "message": "Segregation of Duties: You cannot approve your own PR.",
            },
        )
    if pr["status"] != pending_status:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "INVALID_STATUS",
                "message": f"PR is in {pr['status']} status.",
            },
        )
    if payload.decision in ["RETURN", "REJECT"] and (
        not payload.decision_reason
        or len(payload.decision_reason.strip()) < 10
    ):
        raise HTTPException(
            status_code=422,
            detail={
                "error": "REASON_REQUIRED",
                "message": "A reason (min. 10 chars) is required when returning or rejecting.",
            },
        )

    status_map = {
        "APPROVE": "APPROVED",
        "RETURN": "RETURNED",
        "REJECT": "REJECTED",
    }
    new_status = status_map[payload.decision]

    db.execute(
        text(
            """
            UPDATE purchase_requests
            SET status = CAST(:new_status AS pr_status),
                odm_approver_id = CASE WHEN :is_odm THEN :approver_id ELSE odm_approver_id END,
                odm_decision_reason = CASE WHEN :is_odm THEN :reason ELSE odm_decision_reason END,
                approved_at = CASE WHEN :approved THEN NOW() ELSE approved_at END
            WHERE pr_id = :pr_id
            """
        ),
        {
            "new_status": new_status,
            "approver_id": user["user_id"],
            "is_odm": pending_status == "PENDING_ODM",
            "approved": new_status == "APPROVED",
            "reason": payload.decision_reason,
            "pr_id": pr_id,
        },
    )
    record_audit(db, auth, "PR", pr_id, new_status, pending_status, payload.decision_reason)
    db.commit()
    return {"status": new_status, "pr_id": pr_id, "pr_number": pr["pr_number"]}
