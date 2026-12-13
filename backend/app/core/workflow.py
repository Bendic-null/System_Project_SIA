from typing import Annotated, Literal
from uuid import UUID, uuid4, uuid5

from fastapi import HTTPException
from pydantic import StringConstraints
from sqlalchemy import text

NonBlank = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
Document = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^https?://[^\s]+$")]
Currency = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[A-Z]{3}$")]

# A mapped QA center takes priority for food-safety items. Other ties use the cost center code.
MATERIAL_DEFAULT_CENTER = """
    SELECT cc.cost_center_id, cc.code, cc.department_name
    FROM cost_center_materials cm JOIN cost_centers cc USING (cost_center_id)
    WHERE cm.material_id = c.material_id AND cc.site_id = s.site_id
    ORDER BY (c.requires_food_safety IS TRUE AND cc.code LIKE '%-QA') DESC, cc.code, cc.cost_center_id
    LIMIT 1
"""


def fail(http_status, code, message, **details):
    raise HTTPException(http_status, {"error": code, "message": message, **details})


def rows(db, sql, **params):
    return [dict(row) for row in db.execute(text(sql), params).mappings()]


def one(db, sql, **params):
    return db.execute(text(sql), params).mappings().first()


def require_row(row, label):
    if row is None:
        fail(404, "NOT_FOUND", f"{label} not found.")
    return row


def require_status(row, *statuses):
    if row["status"] not in statuses:
        fail(409, "INVALID_STATUS", f"This action is unavailable in status {row['status']}.")


def require_owner(owner_id, auth):
    if owner_id != auth["user"]["user_id"]:
        fail(403, "OWNER_REQUIRED", "Only the request owner can perform this action.")


def record_audit(db, auth, entity_type, entity_id, to_status, from_status=None,
                 reason=None, evidence=None, *, related=False):
    key = auth["idempotency_key"]
    if related:
        key = str(uuid5(UUID(key), f"{entity_type}:{entity_id}:{to_status}"))
    db.execute(text("""
        INSERT INTO audit_events (event_id, entity_type, entity_id, from_status, to_status,
                                  actor_id, actor_role, reason_code, evidence_url, idempotency_key, created_at)
        VALUES (:id, :type, :entity, :before, :after, :actor, :role, :reason, :evidence, :key, NOW())
    """), {
        "id": uuid4(), "type": entity_type, "entity": entity_id, "before": from_status,
        "after": to_status, "actor": auth["user"]["user_id"], "role": auth["user"]["role"],
        "reason": reason, "evidence": evidence, "key": key,
    })


def digital_number(db, prefix: Literal["RFQ", "PO", "GR", "MIS", "PR"]):
    # The table and column are selected from this fixed mapping, never supplied by callers.
    table, column = {
        "RFQ": ("rfqs", "rfq_number"), "PO": ("purchase_orders", "po_number"),
        "GR": ("goods_receipts", "gr_number"), "MIS": ("stock_issues", "mis_number"),
        "PR": ("purchase_requests", "pr_number"),
    }[prefix]
    year = db.execute(text("SELECT EXTRACT(YEAR FROM CURRENT_DATE)::integer")).scalar_one()
    stem = f"{prefix}-{year}-"
    db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:stem, 0))"), {"stem": stem})
    # Use the first gap after a number already in use, or start at one.
    number = db.execute(text(f"""
        WITH used AS (
            SELECT right({column}, 5)::integer AS n FROM {table}
            WHERE {column} ~ :number_pattern
        ), candidates AS (
            SELECT 1 AS n UNION ALL SELECT n + 1 FROM used WHERE n < 99999
        )
        SELECT max(c.n) FROM candidates c
        WHERE NOT EXISTS (SELECT 1 FROM used u WHERE u.n = c.n)
    """), {"number_pattern": f"^{stem}[0-9]{{5}}$"}).scalar_one()
    if number is None:
        fail(409, "NUMBER_RANGE_EXHAUSTED", f"No more {prefix} numbers are available this year.")
    return f"{stem}{number:05d}"


def site_cost_center(db, site_id, cost_center_id, auth):
    if one(db, """
        SELECT 1 FROM sites s JOIN cost_centers c USING (site_id)
        WHERE s.site_id = :site AND s.tenant_id = :tenant AND s.is_active
          AND c.cost_center_id = :center
    """, site=site_id, center=cost_center_id, tenant=auth["user"]["tenant_id"]) is None:
        fail(422, "INVALID_COST_CENTER", "Select a cost center belonging to the active site.")
