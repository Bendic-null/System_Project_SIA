from datetime import date
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.guard import get_current_user
from app.core.pagination import WorkspacePage, paginate_rows, search_pattern
from app.core.workflow import fail, rows

router = APIRouter(prefix="/api/v1/history", tags=["History"])

Department = Literal["REQUISITION", "PURCHASING", "DELIVERY", "INVENTORY", "SYSTEM"]
WAREHOUSE_SCOPE = """(h.entity_type IN ('GR', 'INVOICE', 'ISSUE', 'DISPUTE', 'REPLENISHMENT')
    OR (h.entity_type = 'PO' AND h.to_status IN ('DISPATCHED', 'PARTIALLY_RECEIVED', 'FULLY_RECEIVED'))
    OR (h.entity_type = 'COMPLIANCE_UPLOAD' AND h.actor_role = 'GR_CREATOR'))"""
ACCOUNTS_SCOPE = "h.entity_type IN ('PO', 'GR', 'INVOICE')"
ROLE_SCOPE = {
    "REQUESTOR": "(h.pr_owner = :viewer OR h.issue_owner = :viewer)",
    "ODM": """(h.entity_type = 'PR' AND h.department_code = 'REQUISITION'
                AND (h.odm_approver_id = :viewer OR h.actor_id = :viewer
                     OR h.from_status = 'PENDING_ODM' OR h.to_status = 'PENDING_ODM'))""",
    "PROCUREMENT_SPEC": "h.department_code = 'PURCHASING'",
    "STRATEGIC_LEAD": "h.department_code = 'PURCHASING'",
    "GR_CREATOR": WAREHOUSE_SCOPE,
    "STOCKROOM": WAREHOUSE_SCOPE,
    "DCT": ACCOUNTS_SCOPE,
    "FINANCE": ACCOUNTS_SCOPE,
}

HISTORY_SOURCE = """
    FROM (
        SELECT a.event_id, a.actor_id, a.actor_role, a.from_status, a.to_status, a.reason_code, a.evidence_url,
               issue_center.code AS cost_center_code, issue_center.department_name AS cost_center_name,
               a.created_at AT TIME ZONE current_setting('TimeZone') AS created_at,
               actor.full_name AS actor_name, actor.email AS actor_email,
               site.site_id, COALESCE(site.tenant_id, deleted.tenant_id, actor.tenant_id) AS tenant_id,
               CASE a.entity_type WHEN 'MIS' THEN 'ISSUE' WHEN 'ISSUE_DISPUTE' THEN 'DISPUTE'
                    ELSE a.entity_type END AS entity_type,
               CASE WHEN a.entity_type = 'PR' AND (a.from_status = 'PENDING_PURCHASING'
                         OR a.to_status = 'PENDING_PURCHASING') THEN 'PURCHASING'
                    WHEN a.entity_type = 'PR' THEN 'REQUISITION'
                    WHEN a.entity_type IN ('RFQ', 'QUOTATION', 'PO') THEN 'PURCHASING'
                    WHEN a.entity_type IN ('GR', 'INVOICE') THEN 'DELIVERY'
                    WHEN a.entity_type IN ('MIS', 'ISSUE', 'ISSUE_DISPUTE', 'DISPUTE', 'REPLENISHMENT') THEN 'INVENTORY'
                    WHEN a.entity_type = 'COMPLIANCE_UPLOAD' AND a.actor_role = 'REQUESTOR' THEN 'REQUISITION'
                    WHEN a.entity_type = 'COMPLIANCE_UPLOAD' AND a.actor_role = 'GR_CREATOR' THEN 'DELIVERY'
                    WHEN a.entity_type IN ('AUTH', 'USER') THEN 'SYSTEM'
               END AS department_code,
               COALESCE(CASE a.entity_type
                   WHEN 'AUTH' THEN actor.email
                   WHEN 'USER' THEN subject.email
                   WHEN 'PR' THEN COALESCE(pr.pr_number, deleted.pr_number)
                   WHEN 'RFQ' THEN rfq.rfq_number
                   WHEN 'QUOTATION' THEN rfq.rfq_number
                   WHEN 'PO' THEN po.po_number
                   WHEN 'GR' THEN gr.gr_number
                   WHEN 'INVOICE' THEN inv.supplier_invoice_no
                   WHEN 'MIS' THEN issue.mis_number
                   WHEN 'ISSUE' THEN issue.mis_number
                   WHEN 'ISSUE_DISPUTE' THEN issue.mis_number
                   WHEN 'DISPUTE' THEN issue.mis_number
                   WHEN 'REPLENISHMENT' THEN repl_pr.pr_number
               END, CAST(a.entity_id AS text)) AS document_number,
               CASE WHEN a.entity_type = 'PR' THEN COALESCE(pr.requestor_id, deleted.requestor_id) END AS pr_owner,
               issue.requestor_id AS issue_owner,
               pr.odm_approver_id
        FROM audit_events a
        LEFT JOIN users actor ON actor.user_id = a.actor_id
        LEFT JOIN users subject ON a.entity_type = 'USER' AND subject.user_id = a.entity_id
        LEFT JOIN quotations q ON a.entity_type = 'QUOTATION' AND q.quote_id = a.entity_id
        LEFT JOIN rfqs rfq ON rfq.rfq_id = CASE WHEN a.entity_type = 'RFQ' THEN a.entity_id ELSE q.rfq_id END
        LEFT JOIN supplier_invoices inv ON a.entity_type = 'INVOICE' AND inv.invoice_id = a.entity_id
        LEFT JOIN goods_receipts gr ON a.entity_type = 'GR' AND gr.gr_id = a.entity_id
        LEFT JOIN purchase_orders po ON po.po_id = CASE WHEN a.entity_type = 'PO' THEN a.entity_id
                                                        ELSE COALESCE(gr.po_id, inv.po_id) END
        LEFT JOIN purchase_requests pr ON pr.pr_id = CASE WHEN a.entity_type = 'PR' THEN a.entity_id
                                                         ELSE COALESCE(rfq.pr_id, po.pr_id) END
        LEFT JOIN LATERAL (
            SELECT d.reason_code AS pr_number, d.actor_id AS requestor_id, owner.tenant_id
            FROM audit_events d
            LEFT JOIN users owner ON owner.user_id = d.actor_id
            WHERE a.entity_type = 'PR' AND pr.pr_id IS NULL
              AND d.entity_type = 'PR' AND d.entity_id = a.entity_id AND d.to_status = 'DELETED'
            ORDER BY d.created_at DESC, d.event_id DESC LIMIT 1
        ) deleted ON TRUE
        LEFT JOIN issue_disputes dispute ON a.entity_type IN ('ISSUE_DISPUTE', 'DISPUTE') AND dispute.dispute_id = a.entity_id
        LEFT JOIN stock_issues issue ON issue.issue_id = CASE WHEN a.entity_type IN ('MIS', 'ISSUE') THEN a.entity_id
                                                             ELSE dispute.issue_id END
        LEFT JOIN cost_centers issue_center ON issue_center.cost_center_id = issue.cost_center_id
        LEFT JOIN replenishments repl ON a.entity_type = 'REPLENISHMENT' AND repl.replenishment_id = a.entity_id
        LEFT JOIN pr_lines repl_line ON repl_line.linked_replenishment_id = repl.replenishment_id
        LEFT JOIN purchase_requests repl_pr ON repl_pr.pr_id = repl_line.pr_id
        LEFT JOIN sites site ON site.site_id = COALESCE(pr.site_id, issue.site_id, repl.site_id)
    ) h
"""


DEPARTMENT_LABEL = """CASE h.department_code
    WHEN 'REQUISITION' THEN 'Requisition'
    WHEN 'PURCHASING' THEN 'Purchasing'
    WHEN 'DELIVERY' THEN 'Delivery & Receiving'
    WHEN 'INVENTORY' THEN 'Inventory'
    WHEN 'SYSTEM' THEN 'System Administration'
END"""


ACTIVITY_LABELS = {
    "AUTH": {"SIGNED_IN": "Signed in", "SIGNED_OUT": "Signed out"},
    "USER": {"USER_CREATED": "Created user", "USER_UPDATED": "Updated user"},
    "PR": {
        "DRAFT": "Created PR draft", "PENDING_ODM": "Submitted to ODM",
        "PENDING_PURCHASING": "Submitted for urgent approval", "APPROVED": "Approved PR",
        "RETURNED": "Returned PR for revision", "REJECTED": "Rejected PR",
        "CONVERTED_TO_ISSUE": "Converted PR to stock issue", "DELETED": "Deleted PR draft",
    },
    "RFQ": {"OPEN": "Created RFQ", "AWARDED": "Awarded RFQ"},
    "QUOTATION": {"LOGGED": "Logged supplier quotation"},
    "PO": {
        "DRAFT": "Generated PO", "PENDING_APPROVAL": "Submitted PO for approval",
        "DISPATCHED": "Approved and dispatched PO", "RETURNED": "Returned PO for revision",
        "REJECTED": "Rejected PO", "PARTIALLY_RECEIVED": "Received partial delivery",
        "FULLY_RECEIVED": "Completed PO delivery",
    },
    "GR": {"GR_POSTED": "Posted Digital GR", "PENDING_INSPECTION": "Queued GR for inspection",
           "REJECTED_DELIVERY": "Rejected delivery"},
    "INVOICE": {"MATCHED": "Matched supplier invoice", "VARIANCE_DISPUTED": "Flagged invoice variance",
                "PAID": "Recorded invoice payment"},
    "ISSUE": {"READY_TO_PICK": "Reserved stock for issue", "ISSUED_PENDING_ACK": "Confirmed stock pick",
              "ACKNOWLEDGED": "Acknowledged stock issue", "DISPUTED": "Disputed stock issue"},
    "DISPUTE": {"OPEN": "Opened stock issue dispute"},
    "REPLENISHMENT": {"PENDING_LEAD": "Submitted replenishment draft", "PR_CREATED": "Created replenishment PR",
                      "VARIANCE_BLOCKED": "Flagged stock variance"},
    "COMPLIANCE_UPLOAD": {"UPLOADED": "Uploaded compliance document"},
}


def activity_label(entity, previous, status):
    if previous == status:
        if entity == "RFQ" and status in ("OPEN", "EVALUATION"):
            return "Approved RFQ waiver"
        if entity == "PR":
            return "Edited PR"
    if entity == "PR" and previous == "RETURNED" and status == "PENDING_ODM":
        return "Resubmitted to ODM"
    return ACTIVITY_LABELS.get(entity, {}).get(status) or (status or "Updated").replace("_", " ").capitalize()


def recent_activities(db: Session, user: dict, site_id: UUID | None):
    # Personal activity is narrower than History, including for administrators.
    # Requestors also see decisions and fulfillment directly on their PRs and MIS.
    events = rows(db, f"""
        SELECT h.event_id, h.created_at, h.document_number, h.entity_type, h.from_status, h.to_status
        {HISTORY_SOURCE}
        WHERE h.tenant_id = :tenant AND (:site IS NULL OR h.site_id = :site)
          AND (h.actor_id = :viewer OR (:requestor AND (
              (h.entity_type = 'PR' AND h.pr_owner = :viewer) OR
              (h.entity_type = 'ISSUE' AND h.issue_owner = :viewer)
          )))
        ORDER BY h.created_at DESC NULLS LAST, h.event_id DESC LIMIT 4
    """, tenant=user["tenant_id"], viewer=user["user_id"], site=site_id, requestor=user["role"] == "REQUESTOR")
    for event in events:
        event["action_label"] = activity_label(event["entity_type"], event.pop("from_status"), event["to_status"])
    return events


@router.get("")
def list_history(
    page: int = Query(1, ge=1),
    page_size: int = Query(15, ge=5, le=100),
    search: str | None = Query(None),
    entity_type: str | None = Query(None),
    user_id: str | None = Query(None),
    role_filter: str | None = Query(None),
    department_filter: Department | None = Query(None),
    date_from: date | None = Query(None),
    date_to: date | None = Query(None),
    user: dict = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> WorkspacePage:
    admin = user["role"] == "ADMIN"
    predicates = ["TRUE"]
    params = {}
    if admin:
        if user_id:
            try:
                params["actor"] = UUID(user_id)
            except ValueError:
                fail(422, "INVALID_USER_ID", "Choose a valid user.")
            predicates.append("h.actor_id = :actor")
        if role_filter:
            params["role"] = role_filter.upper()
            predicates.append("CAST(h.actor_role AS text) = :role")
    else:
        predicates.extend(("h.tenant_id = :tenant", ROLE_SCOPE.get(user["role"], "FALSE")))
        params.update(tenant=user["tenant_id"], viewer=user["user_id"])

    if search and search.strip():
        params["search"] = search_pattern(search.strip())
        predicates.append("""(h.document_number ILIKE :search ESCAPE '!' OR h.reason_code ILIKE :search ESCAPE '!'
                              OR h.cost_center_code ILIKE :search ESCAPE '!')""")
    if entity_type:
        params["entity"] = entity_type.upper()
        predicates.append("h.entity_type = :entity")
    if department_filter:
        params["department"] = department_filter
        predicates.append("h.department_code = :department")
    if date_from and date_to and date_from > date_to:
        fail(422, "INVALID_DATE_RANGE", "From date must be on or before To date.")
    if date_from:
        params["date_from"] = date_from
        predicates.append("CAST(h.created_at AT TIME ZONE 'Asia/Manila' AS date) >= :date_from")
    if date_to:
        params["date_to"] = date_to
        predicates.append("CAST(h.created_at AT TIME ZONE 'Asia/Manila' AS date) <= :date_to")

    email = "h.actor_email" if admin else "NULL"
    return paginate_rows(db, page, page_size, source=HISTORY_SOURCE, where=" AND ".join(predicates),
                         order="h.created_at DESC NULLS LAST, h.event_id DESC", params=params, columns=f"""
        h.event_id, h.document_number, h.entity_type, h.from_status, h.to_status, h.cost_center_code, h.cost_center_name,
        h.actor_name, {email} AS actor_email, h.actor_role, h.reason_code, h.evidence_url, h.created_at,
        {DEPARTMENT_LABEL} AS department
    """)
