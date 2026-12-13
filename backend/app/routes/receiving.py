from datetime import date
from decimal import Decimal
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.guard import get_current_user, require_roles_and_idempotency
from app.core.pagination import PageQuery, WorkspacePage, order_line_search, paginate
from app.core.workflow import (Currency, Document, NonBlank, digital_number, fail, one,
                               record_audit, require_row, require_status, rows)
from .purchasing import lock_po, pending_receipt

router = APIRouter(prefix="/api/v1", tags=["3. Receiving & matching"])
Quantity = Annotated[Decimal, Field(ge=0, max_digits=12, decimal_places=3)]
AMOUNT_TOLERANCE = Decimal("0.05")
COMPARISON_COLUMNS = """
    COALESCE((SELECT SUM(l.ordered_qty) FROM po_lines l WHERE l.po_id = p.po_id), 0) AS ordered_qty,
    COALESCE((SELECT SUM(l.accepted_qty) FROM gr_lines l WHERE l.gr_id = g.gr_id), 0) AS accepted_qty,
    COALESCE((SELECT ROUND(SUM(l.accepted_qty * pl.unit_price), 2)
              FROM gr_lines l JOIN po_lines pl USING (po_line_id) WHERE l.gr_id = g.gr_id), 0) AS expected_amount
"""


class ReceiptLine(BaseModel):
    po_line_id: UUID
    accepted_qty: Quantity
    rejected_qty: Quantity = Decimal(0)
    lot_number: NonBlank | None = None
    bin_location: NonBlank | None = None
    expiry_date: date | None = None
    coa_doc_url: Document | None = None


class PostReceipt(BaseModel):
    lines: list[ReceiptLine] = Field(min_length=1)
    rejection_reason: NonBlank | None = None
    evidence_url: Document | None = None


class InvoiceCreate(BaseModel):
    supplier_invoice_no: NonBlank
    supplier_id: UUID
    po_id: UUID
    gr_id: UUID
    billed_qty: Annotated[Quantity, Field(gt=0)]
    billed_amount: Decimal = Field(gt=0, max_digits=14, decimal_places=2)
    currency: Currency | None = None


class RecordPayment(BaseModel):
    payment_reference: NonBlank


@router.get("/goods-receipts")
def list_receipts(query: PageQuery = Depends(), user: dict = Depends(get_current_user),
                  db: Session = Depends(get_db)) -> WorkspacePage:
    return paginate(db, query, user["tenant_id"], columns="""
        g.*, p.po_number, p.status AS po_status, p.currency, p.supplier_id,
               p.expected_delivery_date, pr.site_id, sp.name AS supplier_name,
               ARRAY(SELECT row_to_json(d) FROM (
                   SELECT l.*, p_l.item_description, p_l.unit_price, b.batch_lot_no
                   FROM gr_lines l JOIN po_lines p_l USING (po_line_id)
                   LEFT JOIN stock_batches b ON b.batch_id = l.batch_id
                   WHERE l.gr_id = g.gr_id ORDER BY l.gr_line_id
               ) d) AS gr_lines,
               ARRAY(SELECT row_to_json(d) FROM (
                   SELECT l.*, c.requires_coa, c.is_perishable, c.min_shelf_life_days
                   FROM po_lines l LEFT JOIN catalog_items c USING (material_id)
                   WHERE l.po_id = p.po_id ORDER BY l.po_line_id
               ) d) AS po_lines
    """, source="""
        FROM goods_receipts g JOIN purchase_orders p USING (po_id) JOIN suppliers sp USING (supplier_id)
        JOIN purchase_requests pr ON pr.pr_id = p.pr_id JOIN sites s ON s.site_id = pr.site_id
    """, status_column="g.status", search_columns=("g.gr_number", "p.po_number", "sp.name", "pr.pr_number"),
        search_relation=order_line_search("p.po_id"),
        sorts={"gr_number": "g.gr_number", "po_number": "p.po_number", "supplier_name": "sp.name",
               "received_at": "g.received_at", "expected_delivery_date": "p.expected_delivery_date", "status": "g.status"},
        default_order="g.received_at DESC, g.gr_number DESC", key="g.gr_id")


@router.get("/goods-receipts/invoice-candidates")
def invoice_candidates(site_id: UUID, user: dict = Depends(get_current_user), db: Session = Depends(get_db)):
    return {"items": rows(db, f"""
        SELECT g.gr_id, g.gr_number, p.po_id, p.po_number, p.supplier_id, sp.name AS supplier_name,
               p.currency, p.total_amount AS po_total_amount, {COMPARISON_COLUMNS}
        FROM goods_receipts g JOIN purchase_orders p USING (po_id) JOIN suppliers sp USING (supplier_id)
        JOIN purchase_requests pr ON pr.pr_id = p.pr_id JOIN sites s ON s.site_id = pr.site_id
        WHERE s.tenant_id = :tenant AND s.site_id = :site AND g.status = 'GR_POSTED'
        ORDER BY g.received_at DESC, g.gr_number DESC
    """, tenant=user["tenant_id"], site=site_id)}


@router.get("/invoices")
def list_invoices(query: PageQuery = Depends(), user: dict = Depends(get_current_user),
                  db: Session = Depends(get_db)) -> WorkspacePage:
    return paginate(db, query, user["tenant_id"], columns=f"""
        i.*, p.po_number, p.total_amount AS po_total_amount, p.currency AS po_currency,
               g.gr_number, pr.site_id, sp.name AS supplier_name, {COMPARISON_COLUMNS}
    """, source="""
        FROM supplier_invoices i JOIN purchase_orders p ON p.po_id = i.po_id
        JOIN goods_receipts g ON g.gr_id = i.gr_id JOIN suppliers sp ON sp.supplier_id = i.supplier_id
        JOIN purchase_requests pr ON pr.pr_id = p.pr_id JOIN sites s ON s.site_id = pr.site_id
    """, status_column="i.match_status",
        search_columns=("i.supplier_invoice_no", "p.po_number", "g.gr_number", "sp.name", "i.payment_reference"),
        search_relation=order_line_search("p.po_id"),
        sorts={"supplier_invoice_no": "i.supplier_invoice_no", "po_number": "p.po_number", "gr_number": "g.gr_number",
               "supplier_name": "sp.name", "match_status": "i.match_status", "status": "i.match_status",
               "billed_amount": "i.billed_amount",
               "billed_qty": "i.billed_qty", "payment_date": "i.payment_date"},
        default_order="g.received_at DESC, i.supplier_invoice_no", key="i.invoice_id")


@router.post("/goods-receipts/{gr_id}/post")
def post_receipt(gr_id: UUID, payload: PostReceipt,
                 auth: dict = Depends(require_roles_and_idempotency(["GR_CREATOR"])),
                 db: Session = Depends(get_db)):
    po_id = require_row(one(db, "SELECT po_id FROM goods_receipts WHERE gr_id = :id", id=gr_id),
                        "Goods receipt")["po_id"]
    po = lock_po(db, po_id, auth)
    receipt = require_row(one(db, "SELECT * FROM goods_receipts WHERE gr_id = :id FOR UPDATE", id=gr_id),
                          "Goods receipt")
    require_status(receipt, "PENDING_INSPECTION")
    require_status(po, "DISPATCHED", "PARTIALLY_RECEIVED")
    site_id = one(db, "SELECT site_id FROM purchase_requests WHERE pr_id = :id", id=po["pr_id"])["site_id"]
    linked_lines = rows(db, """
        SELECT l.*, c.requires_coa, c.is_perishable, c.min_shelf_life_days,
               CURRENT_DATE + GREATEST(COALESCE(c.min_shelf_life_days, 0), 0) AS min_expiry
        FROM po_lines l LEFT JOIN catalog_items c USING (material_id)
        WHERE l.po_id = :po ORDER BY l.material_id, l.po_line_id
    """, po=po_id)
    by_id = {line["po_line_id"]: line for line in linked_lines}
    line_ids = {line.po_line_id for line in payload.lines}
    if len(line_ids) != len(payload.lines) or not line_ids <= by_id.keys():
        fail(422, "INVALID_RECEIPT_LINES", "Use unique lines from the linked purchase order.")
    if any(line.rejected_qty > 0 for line in payload.lines) and not (payload.rejection_reason and payload.evidence_url):
        fail(422, "REJECTION_EVIDENCE_REQUIRED", "Rejected quantities require a reason and evidence URL.")

    for line in payload.lines:
        linked = by_id[line.po_line_id]
        if line.accepted_qty + line.rejected_qty <= 0:
            fail(422, "EMPTY_RECEIPT_LINE", "Enter an accepted or rejected quantity for each receipt line.")
        limit = linked["ordered_qty"] * (1 + (linked["tolerance_pct"] or 0) / Decimal(100))
        if (linked["received_qty"] or 0) + line.accepted_qty > limit and line.accepted_qty > 0:
            fail(422, "RECEIVING_TOLERANCE_EXCEEDED", "Cumulative accepted quantity exceeds the PO tolerance.",
                 po_line_id=str(line.po_line_id), maximum_accepted=str(limit),
                 previously_received=str(linked["received_qty"] or 0))
        if line.accepted_qty > 0 and linked["requires_coa"] and line.coa_doc_url is None:
            fail(422, "COA_REQUIRED", f"Provide a COA for {linked['item_description']}.")
        if line.accepted_qty > 0 and linked["is_perishable"] and (
            line.expiry_date is None or line.expiry_date < linked["min_expiry"]
        ):
            fail(422, "MIN_SHELF_LIFE", f"{linked['item_description']} must expire on or after {linked['min_expiry']}.")

    accepted = {line.po_line_id: line.accepted_qty for line in payload.lines}
    has_accepted = any(accepted.values())
    next_status = "GR_POSTED" if has_accepted else "REJECTED_DELIVERY"
    number = digital_number(db, "GR") if has_accepted else receipt["gr_number"]

    # Lock affected balances in material order, shared with the inventory workflows.
    material_ids = sorted({by_id[line.po_line_id]["material_id"] for line in payload.lines
                           if line.accepted_qty > 0 and by_id[line.po_line_id]["material_id"] is not None})
    balances = {}
    for material_id in material_ids:
        db.execute(text("""
            INSERT INTO inventory_balances (balance_id, site_id, material_id)
            VALUES (:id, :site, :material) ON CONFLICT (site_id, material_id) DO NOTHING
        """), {"id": uuid4(), "site": site_id, "material": material_id})
        balances[material_id] = one(db, """
            SELECT balance_id, COALESCE(physical_qty, 0) AS physical_qty
            FROM inventory_balances WHERE site_id = :site AND material_id = :material FOR UPDATE
        """, site=site_id, material=material_id)
    for material_id, balance in balances.items():
        increment = sum(line.accepted_qty for line in payload.lines
                        if by_id[line.po_line_id]["material_id"] == material_id)
        if balance["physical_qty"] + increment > Decimal("999999999.999"):
            fail(422, "BALANCE_QUANTITY_OUT_OF_RANGE", "The accepted quantity exceeds the stock balance limit.")

    for line in payload.lines:
        linked = by_id[line.po_line_id]
        gr_line_id = uuid4()
        db.execute(text("""
            INSERT INTO gr_lines (gr_line_id, gr_id, po_line_id, accepted_qty, rejected_qty, expiry_date, coa_doc_url)
            VALUES (:id, :gr, :po_line_id, :accepted_qty, :rejected_qty, :expiry_date, :coa_doc_url)
        """), {"id": gr_line_id, "gr": gr_id, **line.model_dump()})
        if line.accepted_qty <= 0:
            continue
        if (linked["received_qty"] or 0) + line.accepted_qty > Decimal("999999999.999"):
            fail(422, "RECEIVED_QUANTITY_OUT_OF_RANGE", "The accepted quantity exceeds the PO line limit.")
        db.execute(text("""
            UPDATE po_lines SET received_qty = COALESCE(received_qty, 0) + :qty WHERE po_line_id = :id
        """), {"qty": line.accepted_qty, "id": line.po_line_id})
        if linked["material_id"] is None:
            continue
        balance_id = balances[linked["material_id"]]["balance_id"]
        batch_id = uuid4()
        db.execute(text("""
            INSERT INTO stock_batches (batch_id, balance_id, gr_line_id, batch_lot_no, bin_location,
                                       remaining_qty, expiry_date)
            VALUES (:id, :balance, :line, :lot, :bin, :qty, :expiry)
        """), {"id": batch_id, "balance": balance_id, "line": gr_line_id,
               "lot": line.lot_number or f"{number}-{batch_id.hex[:8]}", "bin": line.bin_location,
               "qty": line.accepted_qty, "expiry": line.expiry_date})
        db.execute(text("UPDATE gr_lines SET batch_id = :batch WHERE gr_line_id = :id"),
                   {"batch": batch_id, "id": gr_line_id})
        db.execute(text("""
            UPDATE inventory_balances SET physical_qty = COALESCE(physical_qty, 0) + :qty WHERE balance_id = :id
        """), {"qty": line.accepted_qty, "id": balance_id})

    po_status = po["status"]
    if has_accepted:
        fully_received = all((line["received_qty"] or 0) + accepted.get(line["po_line_id"], 0) >= line["ordered_qty"]
                             for line in linked_lines)
        po_status = "FULLY_RECEIVED" if fully_received else "PARTIALLY_RECEIVED"
        db.execute(text("""
            UPDATE purchase_orders SET status = CAST(:status AS po_status), sap_sync_status = 'DEFERRED_PHASE_2'
            WHERE po_id = :id
        """), {"status": po_status, "id": po_id})
    actor = auth["user"]["user_id"]
    db.execute(text("""
        UPDATE goods_receipts SET gr_number = :number, status = CAST(:status AS gr_status),
            gr_creator_id = :actor, inspected_by = :actor, rejection_reason = :reason, evidence_url = :evidence,
            sap_sync_status = 'DEFERRED_PHASE_2', received_at = NOW()
        WHERE gr_id = :id
    """), {"id": gr_id, "number": number, "status": next_status, "actor": actor,
           "reason": payload.rejection_reason, "evidence": payload.evidence_url})
    next_gr_id = None
    if po_status != "FULLY_RECEIVED" and not one(db, """
        SELECT 1 FROM goods_receipts WHERE po_id = :po AND status = 'PENDING_INSPECTION'
    """, po=po_id):
        next_gr_id = pending_receipt(db, po_id, actor)
    record_audit(db, auth, "GR", gr_id, next_status, receipt["status"],
                 payload.rejection_reason, payload.evidence_url)
    if po_status != po["status"]:
        record_audit(db, auth, "PO", po_id, po_status, po["status"], related=True)
    if next_gr_id:
        record_audit(db, auth, "GR", next_gr_id, "PENDING_INSPECTION", related=True)
    db.commit()
    return {"gr_id": gr_id, "gr_number": number, "status": next_status, "po_status": po_status,
            "next_gr_id": next_gr_id}


@router.post("/invoices/log-and-match", status_code=201)
def log_invoice(payload: InvoiceCreate, auth: dict = Depends(require_roles_and_idempotency(["DCT"])),
                db: Session = Depends(get_db)):
    receipt = require_row(one(db, """
        SELECT g.po_id, g.status, p.supplier_id, p.currency
        FROM goods_receipts g JOIN purchase_orders p USING (po_id)
        JOIN purchase_requests pr USING (pr_id) JOIN sites s ON s.site_id = pr.site_id
        WHERE g.gr_id = :id AND s.tenant_id = :tenant FOR UPDATE OF g
    """, id=payload.gr_id, tenant=auth["user"]["tenant_id"]), "Goods receipt")
    require_status(receipt, "GR_POSTED")
    if receipt["po_id"] != payload.po_id or receipt["supplier_id"] != payload.supplier_id:
        fail(422, "INVOICE_LINK_MISMATCH", "Select the purchase order and supplier linked to this receipt.")
    if one(db, """
        SELECT 1 FROM supplier_invoices WHERE supplier_id = :supplier AND supplier_invoice_no = :number
    """, supplier=payload.supplier_id, number=payload.supplier_invoice_no):
        fail(409, "DUPLICATE_INVOICE", "This supplier invoice number has already been logged.")

    comparison = one(db, """
        SELECT COALESCE(SUM(g.accepted_qty), 0) AS accepted_qty,
               COALESCE(ROUND(SUM(g.accepted_qty * p.unit_price), 2), 0) AS expected_amount
        FROM gr_lines g JOIN po_lines p USING (po_line_id) WHERE g.gr_id = :gr
    """, gr=payload.gr_id)
    currency = payload.currency or receipt["currency"]
    reasons = []
    if payload.billed_qty != comparison["accepted_qty"]:
        reasons.append(f"Billed quantity {payload.billed_qty} differs from accepted quantity {comparison['accepted_qty']}.")
    if abs(payload.billed_amount - comparison["expected_amount"]) > AMOUNT_TOLERANCE:
        reasons.append(f"Billed amount {payload.billed_amount} differs from expected amount {comparison['expected_amount']}.")
    if currency != receipt["currency"]:
        reasons.append(f"Invoice currency {currency} differs from PO currency {receipt['currency']}.")
    if one(db, "SELECT 1 FROM supplier_invoices WHERE gr_id = :gr AND match_status IN ('MATCHED', 'PAID')",
           gr=payload.gr_id):
        reasons.append("This receipt already has a matched or paid invoice.")
    next_status = "VARIANCE_DISPUTED" if reasons else "MATCHED"
    reason = " ".join(reasons) or None
    invoice_id = uuid4()
    inserted = db.execute(text("""
        INSERT INTO supplier_invoices (invoice_id, supplier_invoice_no, supplier_id, po_id, gr_id,
                                       logged_by_dct, billed_qty, billed_amount, currency, match_status, variance_reason)
        VALUES (:id, :supplier_invoice_no, :supplier_id, :po_id, :gr_id, :actor, :billed_qty,
                :billed_amount, :currency, CAST(:status AS invoice_match_status), :reason)
        ON CONFLICT (supplier_id, supplier_invoice_no) DO NOTHING RETURNING invoice_id
    """), {**payload.model_dump(), "id": invoice_id, "actor": auth["user"]["user_id"],
           "currency": currency, "status": next_status, "reason": reason}).scalar_one_or_none()
    if inserted is None:
        fail(409, "DUPLICATE_INVOICE", "This supplier invoice number has already been logged.")
    record_audit(db, auth, "INVOICE", invoice_id, next_status, reason=reason)
    db.commit()
    return {"invoice_id": invoice_id, "match_status": next_status, "variance_reason": reason, **comparison}


@router.post("/invoices/{invoice_id}/pay")
def pay_invoice(invoice_id: UUID, payload: RecordPayment,
                auth: dict = Depends(require_roles_and_idempotency(["FINANCE"])),
                db: Session = Depends(get_db)):
    invoice = require_row(one(db, """
        SELECT i.match_status FROM supplier_invoices i JOIN purchase_orders p USING (po_id)
        JOIN purchase_requests pr USING (pr_id) JOIN sites s ON s.site_id = pr.site_id
        WHERE i.invoice_id = :id AND s.tenant_id = :tenant FOR UPDATE OF i
    """, id=invoice_id, tenant=auth["user"]["tenant_id"]), "Invoice")
    if invoice["match_status"] != "MATCHED":
        fail(409, "INVOICE_NOT_MATCHED", "Payment requires a matched invoice.")
    payment_date = db.execute(text("""
        UPDATE supplier_invoices SET match_status = 'PAID', payment_reference = :payment_reference,
            payment_date = CAST(NOW() AT TIME ZONE 'Asia/Manila' AS date), approved_by_finance = :actor
        WHERE invoice_id = :id RETURNING payment_date
    """), {"id": invoice_id, "actor": auth["user"]["user_id"], **payload.model_dump()}).scalar_one()
    record_audit(db, auth, "INVOICE", invoice_id, "PAID", "MATCHED", payload.payment_reference)
    db.commit()
    return {"invoice_id": invoice_id, "match_status": "PAID", "payment_date": payment_date, **payload.model_dump()}
