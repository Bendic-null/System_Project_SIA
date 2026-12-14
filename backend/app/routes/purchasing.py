from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.guard import require_roles, require_roles_and_idempotency
from app.core.pagination import PageQuery, WorkspacePage, order_line_search, paginate, purchase_line_search
from app.core.workflow import (REQUEST_SUPPLIER_REQUIREMENTS, Currency, Document, NonBlank, digital_number, fail, one,
                               record_audit, require_row, require_status, rows)

router = APIRouter(prefix="/api/v1", tags=["2. Purchasing"])
Quantity = Annotated[Decimal, Field(gt=0, max_digits=12, decimal_places=3)]


class RfqCreate(BaseModel):
    pr_id: UUID
    bid_deadline: datetime


class QuoteCreate(BaseModel):
    supplier_id: UUID
    unit_price: Decimal = Field(gt=0, max_digits=14, decimal_places=4)
    quoted_qty: Quantity
    lead_time_days: int = Field(ge=0, le=2147483647)
    currency: Currency = "PHP"
    warranty_terms: NonBlank | None = None
    quote_doc_url: Document | None = None


class WaiverApproval(BaseModel):
    waiver_reason: NonBlank
    waiver_doc_url: Document


class AwardLine(BaseModel):
    pr_line_id: UUID
    ordered_qty: Quantity
    tolerance_pct: Decimal = Field(default=Decimal(0), ge=0, max_digits=5, decimal_places=2)


class AwardRequest(BaseModel):
    quote_id: UUID
    selection_rationale: Annotated[str, StringConstraints(strip_whitespace=True, min_length=20)]
    lines: list[AwardLine] | None = Field(default=None, min_length=1)


class PoDecision(BaseModel):
    decision: Literal["APPROVE", "RETURN", "REJECT"]
    decision_reason: NonBlank | None = None


def lock_rfq(db, rfq_id, auth):
    return require_row(one(db, """
        SELECT r.* FROM rfqs r JOIN purchase_requests pr USING (pr_id)
        JOIN sites s ON s.site_id = pr.site_id
        WHERE r.rfq_id = :id AND s.tenant_id = :tenant FOR UPDATE OF r
    """, id=rfq_id, tenant=auth["user"]["tenant_id"]), "RFQ")


def require_supplier_materials(db, rfq, supplier_id):
    if rfq["waiver_approved"]:
        return
    supplied = rows(db, """
        SELECT material_id FROM supplier_materials WHERE supplier_id = :supplier FOR KEY SHARE
    """, supplier=supplier_id)
    missing = one(db, """
        SELECT 1 FROM pr_lines l JOIN purchase_requests pr USING (pr_id)
        WHERE pr.pr_id = :pr AND (
            (l.item_type = 'STANDARD' AND
                (l.material_id IS NULL OR NOT (l.material_id = ANY(CAST(:supplied AS uuid[])))))
            OR NOT EXISTS (
                SELECT 1 FROM cost_center_materials cm
                WHERE cm.cost_center_id = COALESCE(l.cost_center_id, pr.cost_center_id)
                  AND cm.material_id = ANY(CAST(:supplied AS uuid[]))
            )
        )
        LIMIT 1
    """, pr=rfq["pr_id"], supplied=[row["material_id"] for row in supplied])
    if missing:
        fail(422, "SUPPLIER_MATERIAL_MISMATCH", "Supplier must cover all requested materials and cost centers.")


def lock_po(db, po_id, auth):
    return require_row(one(db, """
        SELECT p.*, COALESCE(q.lead_time_days, 0) AS lead_time_days, CURRENT_DATE AS today
        FROM purchase_orders p JOIN purchase_requests pr USING (pr_id)
        JOIN sites s ON s.site_id = pr.site_id LEFT JOIN quotations q ON q.quote_id = p.quote_id
        WHERE p.po_id = :id AND s.tenant_id = :tenant FOR UPDATE OF p
    """, id=po_id, tenant=auth["user"]["tenant_id"]), "Purchase order")


def pending_receipt(db, po_id, assigned_user_id):
    gr_id = uuid4()
    db.execute(text("""
        INSERT INTO goods_receipts (gr_id, gr_number, po_id, inspected_by, status, sap_sync_status, received_at)
        VALUES (:id, :number, :po, :actor, 'PENDING_INSPECTION', 'DEFERRED_PHASE_2', NOW())
    """), {"id": gr_id, "number": f"GR-DRAFT-{gr_id}", "po": po_id, "actor": assigned_user_id})
    return gr_id


@router.get("/rfqs")
def list_rfqs(query: PageQuery = Depends(), user: dict = Depends(require_roles("PROCUREMENT_SPEC", "STRATEGIC_LEAD", "ADMIN")),
              db: Session = Depends(get_db)) -> WorkspacePage:
    return paginate(db, query, user["tenant_id"], columns=f"""
        r.*, pr.pr_number, pr.site_id, {REQUEST_SUPPLIER_REQUIREMENTS},
               ARRAY(SELECT row_to_json(qt) FROM (
                   SELECT q.*, sp.name AS supplier_name FROM quotations q JOIN suppliers sp USING (supplier_id)
                   WHERE q.rfq_id = r.rfq_id ORDER BY q.submitted_at, q.quote_id
               ) qt) AS quotations
    """, source="FROM rfqs r JOIN purchase_requests pr USING (pr_id) JOIN sites s ON s.site_id = pr.site_id",
        status_column="r.status", search_columns=("r.rfq_number", "pr.pr_number", "pr.purpose"),
        search_relation=purchase_line_search("pr.pr_id") + """ OR EXISTS (
            SELECT 1 FROM quotations search_quote JOIN suppliers search_supplier USING (supplier_id)
            WHERE search_quote.rfq_id = r.rfq_id AND search_supplier.name ILIKE :search ESCAPE '!'
        )""",
        sorts={"rfq_number": "r.rfq_number", "pr_number": "pr.pr_number", "bid_deadline": "r.bid_deadline",
               "status": "r.status"},
        default_order="r.rfq_number DESC", key="r.rfq_id")


@router.get("/purchase-orders")
def list_purchase_orders(query: PageQuery = Depends(),
                         user: dict = Depends(require_roles("PROCUREMENT_SPEC", "STRATEGIC_LEAD", "DCT", "FINANCE", "ADMIN")),
                         db: Session = Depends(get_db)) -> WorkspacePage:
    return paginate(db, query, user["tenant_id"], columns="""
        p.*, pr.pr_number, pr.site_id, sp.name AS supplier_name, q.lead_time_days,
               ARRAY(SELECT row_to_json(l) FROM po_lines l WHERE l.po_id = p.po_id
                     ORDER BY l.po_line_id) AS po_lines
    """, source="""
        FROM purchase_orders p JOIN purchase_requests pr USING (pr_id)
        JOIN sites s ON s.site_id = pr.site_id JOIN suppliers sp USING (supplier_id)
        LEFT JOIN quotations q USING (quote_id)
    """, status_column="p.status", search_columns=("p.po_number", "pr.pr_number", "sp.name", "sp.supplier_code"),
        search_relation=order_line_search("p.po_id"),
        sorts={"po_number": "p.po_number", "pr_number": "pr.pr_number", "supplier_name": "sp.name",
               "expected_delivery_date": "p.expected_delivery_date", "status": "p.status",
               "total_amount": "p.total_amount", "dispatched_at": "p.dispatched_at", "lead_time_days": "q.lead_time_days"},
        default_order="p.po_number DESC", key="p.po_id",
        scope="p.status IN ('DISPATCHED', 'PARTIALLY_RECEIVED', 'FULLY_RECEIVED', 'CLOSED')"
              if user["role"] in ("DCT", "FINANCE") else "TRUE")


@router.post("/rfqs", status_code=201)
def create_rfq(payload: RfqCreate,
               auth: dict = Depends(require_roles_and_idempotency(["PROCUREMENT_SPEC"])),
               db: Session = Depends(get_db)):
    pr = require_row(one(db, """
        SELECT pr.status FROM purchase_requests pr JOIN sites s USING (site_id)
        WHERE pr.pr_id = :id AND s.tenant_id = :tenant FOR UPDATE OF pr
    """, id=payload.pr_id, tenant=auth["user"]["tenant_id"]), "Purchase request")
    require_status(pr, "APPROVED")
    if one(db, "SELECT rfq_id FROM rfqs WHERE pr_id = :pr", pr=payload.pr_id):
        fail(409, "RFQ_ALREADY_EXISTS", "This purchase request already has an RFQ.")
    rfq_id, number = uuid4(), digital_number(db, "RFQ")
    deadline = payload.bid_deadline
    if deadline.tzinfo is not None:
        deadline = deadline.astimezone(timezone.utc).replace(tzinfo=None)
    db.execute(text("""
        INSERT INTO rfqs (rfq_id, rfq_number, pr_id, specialist_id, bid_deadline, status)
        VALUES (:id, :number, :pr, :actor, :deadline, 'OPEN')
    """), {"id": rfq_id, "number": number, "pr": payload.pr_id,
           "actor": auth["user"]["user_id"], "deadline": deadline})
    record_audit(db, auth, "RFQ", rfq_id, "OPEN")
    db.commit()
    return {"rfq_id": rfq_id, "rfq_number": number, "status": "OPEN"}


@router.post("/rfqs/{rfq_id}/quotations", status_code=201)
def log_quote(rfq_id: UUID, payload: QuoteCreate,
              auth: dict = Depends(require_roles_and_idempotency(["PROCUREMENT_SPEC"])),
              db: Session = Depends(get_db)):
    rfq = lock_rfq(db, rfq_id, auth)
    require_status(rfq, "OPEN", "EVALUATION")
    if not one(db, "SELECT 1 FROM suppliers WHERE supplier_id = :id AND is_active AND is_approved_vendor",
               id=payload.supplier_id):
        fail(422, "INVALID_SUPPLIER", "Select an active approved supplier.")
    require_supplier_materials(db, rfq, payload.supplier_id)
    if one(db, "SELECT 1 FROM quotations WHERE rfq_id = :rfq AND supplier_id = :supplier",
           rfq=rfq_id, supplier=payload.supplier_id):
        fail(409, "SUPPLIER_ALREADY_QUOTED", "This supplier already has a quotation for the RFQ.")
    quote_id = uuid4()
    db.execute(text("""
        INSERT INTO quotations (quote_id, rfq_id, supplier_id, unit_price, currency, quoted_qty,
                                lead_time_days, warranty_terms, quote_doc_url, submitted_at)
        VALUES (:id, :rfq, :supplier_id, :unit_price, :currency, :quoted_qty,
                :lead_time_days, :warranty_terms, :quote_doc_url, NOW())
    """), {"id": quote_id, "rfq": rfq_id, **payload.model_dump()})
    record_audit(db, auth, "QUOTATION", quote_id, "LOGGED", evidence=payload.quote_doc_url)
    db.commit()
    return {"quote_id": quote_id, "rfq_id": rfq_id}


@router.post("/rfqs/{rfq_id}/waiver")
def approve_waiver(rfq_id: UUID, payload: WaiverApproval,
                   auth: dict = Depends(require_roles_and_idempotency(["STRATEGIC_LEAD"])),
                   db: Session = Depends(get_db)):
    rfq = lock_rfq(db, rfq_id, auth)
    require_status(rfq, "OPEN", "EVALUATION")
    if rfq["specialist_id"] == auth["user"]["user_id"]:
        fail(403, "SOD_VIOLATION", "The RFQ creator cannot approve its waiver.")
    if rfq["waiver_approved"]:
        fail(409, "WAIVER_ALREADY_APPROVED", "This RFQ already has an approved waiver.")
    db.execute(text("""
        UPDATE rfqs SET waiver_approved = TRUE, waiver_reason = :waiver_reason,
                        waiver_doc_url = :waiver_doc_url WHERE rfq_id = :id
    """), {"id": rfq_id, **payload.model_dump()})
    record_audit(db, auth, "RFQ", rfq_id, rfq["status"], rfq["status"],
                 payload.waiver_reason, payload.waiver_doc_url)
    db.commit()
    return {"rfq_id": rfq_id, "waiver_approved": True}


@router.post("/rfqs/{rfq_id}/award", status_code=201)
def award_rfq(rfq_id: UUID, payload: AwardRequest,
              auth: dict = Depends(require_roles_and_idempotency(["PROCUREMENT_SPEC"])),
              db: Session = Depends(get_db)):
    rfq = lock_rfq(db, rfq_id, auth)
    require_status(rfq, "OPEN", "EVALUATION")
    quote = require_row(one(db, """
        SELECT q.* FROM quotations q JOIN suppliers sp USING (supplier_id)
        WHERE q.quote_id = :quote AND q.rfq_id = :rfq AND sp.is_active AND sp.is_approved_vendor
    """, quote=payload.quote_id, rfq=rfq_id), "Eligible quotation")
    require_supplier_materials(db, rfq, quote["supplier_id"])
    quote_count = db.execute(text("""
        SELECT COUNT(DISTINCT supplier_id) FROM quotations WHERE rfq_id = :rfq
    """), {"rfq": rfq_id}).scalar_one()
    waiver = rfq["waiver_approved"] and (rfq["waiver_reason"] or "").strip() and (rfq["waiver_doc_url"] or "").strip()
    if quote_count < 3 and not waiver:
        fail(409, "THREE_QUOTE_GATE", "Log three supplier quotations or obtain a documented waiver.",
             quote_count=quote_count)
    pr_lines = rows(db, """
        SELECT l.pr_line_id, l.material_id, l.uom,
               COALESCE(l.uncovered_qty, l.requested_qty) AS uncovered_qty,
               COALESCE(c.name, l.spec_description, 'Non-standard purchase') AS description
        FROM pr_lines l LEFT JOIN catalog_items c USING (material_id)
        WHERE l.pr_id = :pr
    """, pr=rfq["pr_id"])
    by_id = {line["pr_line_id"]: line for line in pr_lines}
    order_lines = payload.lines or [
        AwardLine(pr_line_id=line["pr_line_id"], ordered_qty=line["uncovered_qty"])
        for line in pr_lines if line["uncovered_qty"] > 0
    ]
    if not order_lines or len({line.pr_line_id for line in order_lines}) != len(order_lines):
        fail(422, "INVALID_PO_LINES", "Supply at least one unique purchase request line.")
    for line in order_lines:
        if line.pr_line_id not in by_id or line.ordered_qty > by_id[line.pr_line_id]["uncovered_qty"]:
            fail(422, "PR_QUANTITY_EXCEEDED", "Order quantities must fit the approved uncovered quantities.")
    order_qty = sum(line.ordered_qty for line in order_lines)
    if order_qty > quote["quoted_qty"]:
        fail(422, "QUOTE_QUANTITY_EXCEEDED", "The order quantity exceeds the winning quote quantity.")
    total = order_qty * quote["unit_price"]
    if total >= Decimal("999999999999.995"):
        fail(422, "PO_TOTAL_OUT_OF_RANGE", "The order total exceeds the supported amount.")

    po_id, number = uuid4(), digital_number(db, "PO")
    db.execute(text("""
        UPDATE quotations SET is_selected = (quote_id = :quote),
            selection_rationale = CASE WHEN quote_id = :quote THEN :rationale ELSE NULL END
        WHERE rfq_id = :rfq
    """), {"quote": payload.quote_id, "rationale": payload.selection_rationale, "rfq": rfq_id})
    db.execute(text("UPDATE rfqs SET status = 'AWARDED' WHERE rfq_id = :id"), {"id": rfq_id})
    db.execute(text("""
        INSERT INTO purchase_orders (po_id, po_number, pr_id, quote_id, supplier_id, created_by,
                                     total_amount, currency, status, sap_sync_status)
        VALUES (:id, :number, :pr, :quote_id, :supplier_id, :actor,
                :total, :currency, 'DRAFT', 'DEFERRED_PHASE_2')
    """), {"id": po_id, "number": number, "pr": rfq["pr_id"], "total": total,
           "actor": auth["user"]["user_id"], "quote_id": quote["quote_id"],
           "supplier_id": quote["supplier_id"], "currency": quote["currency"]})
    db.execute(text("""
        INSERT INTO po_lines (po_line_id, po_id, pr_line_id, material_id, item_description,
                              ordered_qty, tolerance_pct, unit_price, uom)
        VALUES (:id, :po, :pr_line_id, :material_id, :description,
                :ordered_qty, :tolerance_pct, :price, :uom)
    """), [{**by_id[line.pr_line_id], **line.model_dump(), "id": uuid4(), "po": po_id,
            "price": quote["unit_price"]} for line in order_lines])
    record_audit(db, auth, "RFQ", rfq_id, "AWARDED", rfq["status"], payload.selection_rationale)
    record_audit(db, auth, "PO", po_id, "DRAFT", related=True)
    db.commit()
    return {"rfq_id": rfq_id, "status": "AWARDED", "po_id": po_id,
            "po_number": number, "po_status": "DRAFT"}


@router.post("/purchase-orders/{po_id}/submit")
def submit_po(po_id: UUID, auth: dict = Depends(require_roles_and_idempotency(["PROCUREMENT_SPEC"])),
              db: Session = Depends(get_db)):
    po = lock_po(db, po_id, auth)
    require_status(po, "DRAFT", "RETURNED")
    db.execute(text("UPDATE purchase_orders SET status = 'PENDING_APPROVAL', submitted_at = NOW() WHERE po_id = :id"),
               {"id": po_id})
    record_audit(db, auth, "PO", po_id, "PENDING_APPROVAL", po["status"])
    db.commit()
    return {"po_id": po_id, "status": "PENDING_APPROVAL"}


@router.post("/purchase-orders/{po_id}/decision")
def decide_po(po_id: UUID, payload: PoDecision,
              auth: dict = Depends(require_roles_and_idempotency(["STRATEGIC_LEAD"])),
              db: Session = Depends(get_db)):
    po = lock_po(db, po_id, auth)
    require_status(po, "PENDING_APPROVAL")
    actor = auth["user"]["user_id"]
    if po["created_by"] == actor:
        fail(403, "SOD_VIOLATION", "The purchase order creator cannot decide its approval.")
    if payload.decision != "APPROVE" and len(payload.decision_reason or "") < 10:
        fail(422, "REASON_REQUIRED", "Supply a decision reason of at least 10 characters.")

    next_status = {"APPROVE": "DISPATCHED", "RETURN": "RETURNED", "REJECT": "REJECTED"}[payload.decision]
    params = {"id": po_id, "actor": actor, "reason": payload.decision_reason, "status": next_status}
    response = {"po_id": po_id, "status": next_status}
    if next_status == "DISPATCHED":
        if po["lead_time_days"] > (date.max - po["today"]).days:
            fail(422, "INVALID_DELIVERY_DATE", "The quotation lead time exceeds the supported date range.")
        response["expected_delivery_date"] = db.execute(text("""
            UPDATE purchase_orders SET status = 'DISPATCHED', strategic_lead_id = :actor,
                decision_reason = :reason, approved_at = NOW(), dispatched_at = NOW(),
                expected_delivery_date = CURRENT_DATE + :lead_time, sap_sync_status = 'DEFERRED_PHASE_2'
            WHERE po_id = :id RETURNING expected_delivery_date
        """), {**params, "lead_time": po["lead_time_days"]}).scalar_one()
        assignee = one(db, """
            SELECT user_id FROM users WHERE tenant_id = :tenant AND role = 'GR_CREATOR' AND is_active
            ORDER BY user_id LIMIT 1
        """, tenant=auth["user"]["tenant_id"])
        response["gr_id"] = pending_receipt(db, po_id, assignee["user_id"] if assignee else actor)
        record_audit(db, auth, "GR", response["gr_id"], "PENDING_INSPECTION", related=True)
    else:
        db.execute(text("""
            UPDATE purchase_orders SET status = CAST(:status AS po_status), strategic_lead_id = :actor,
                                       decision_reason = :reason WHERE po_id = :id
        """), params)
    record_audit(db, auth, "PO", po_id, next_status, po["status"], payload.decision_reason)
    db.commit()
    return response
