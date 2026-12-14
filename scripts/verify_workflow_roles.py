"""Check the seeded development roles against a running local FastAPI instance.

Run python scripts/verify_workflow_roles.py [port]. Writes omit the idempotency
key and request body so only the authorization and missing-key checks run.
"""
import json
import re
import sys
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import uuid4

ROLES = ("requestor", "odm", "procurement", "strategiclead", "grcreator", "stockroom", "dct", "finance", "admin")
WRITERS = {
    "POST /purchase-requests": {"requestor"},
    "PUT /purchase-requests/{pr_id}": {"requestor"},
    "DELETE /purchase-requests/{pr_id}": {"requestor"},
    "DELETE /purchase-requests/bulk": {"requestor"},
    "POST /purchase-requests/bulk-delete": {"requestor"},
    "POST /purchase-requests/{pr_id}/submit": {"requestor"},
    "POST /purchase-requests/{pr_id}/convert-to-issue": {"requestor"},
    "POST /purchase-requests/{pr_id}/decision": {"odm"},
    "POST /purchase-requests/{pr_id}/purchasing-decision": {"procurement"},
    "POST /rfqs": {"procurement"},
    "POST /rfqs/{rfq_id}/quotations": {"procurement"},
    "POST /rfqs/{rfq_id}/waiver": {"strategiclead"},
    "POST /rfqs/{rfq_id}/award": {"procurement"},
    "POST /purchase-orders/{po_id}/submit": {"procurement"},
    "POST /purchase-orders/{po_id}/decision": {"strategiclead"},
    "POST /goods-receipts/{gr_id}/post": {"grcreator"},
    "POST /invoices/log-and-match": {"dct"},
    "POST /invoices/{invoice_id}/pay": {"finance"},
    "POST /stock-issues": {"requestor", "stockroom"},
    "POST /stock-issues/{issue_id}/confirm-issue": {"stockroom"},
    "POST /stock-issues/{issue_id}/acknowledge": {"requestor"},
    "POST /stock-issues/{issue_id}/disputes": {"requestor"},
    "POST /replenishments/calculate-and-draft": {"stockroom"},
    "POST /replenishments/{replenishment_id}/decision": {"stockroom"},
    "POST /uploads/compliance": {"requestor", "grcreator"},
}


def verify(port):
    root = f"http://127.0.0.1:{port}"
    with urlopen(root + "/openapi.json", timeout=10) as response:
        paths = json.load(response)["paths"]
    writes = {
        f"{method.upper()} {path.removeprefix('/api/v1')}"
        for path, methods in paths.items()
        for method in methods.keys() & {"post", "put", "patch", "delete"}
    }
    if writes != WRITERS.keys():
        raise AssertionError(f"Update the permission matrix for {writes ^ WRITERS.keys()}")

    for operation, allowed in WRITERS.items():
        method, template = operation.split()
        url = root + "/api/v1" + re.sub(r"\{[^}]+\}", str(uuid4()), template)
        for role in ROLES:
            request = Request(url, method=method, headers={"X-Dev-User-Email": f"{role}@sai.local"})
            expected = (400, "MISSING_IDEMPOTENCY_KEY") if role in allowed else (403, "FORBIDDEN_ROLE")
            try:
                with urlopen(request, timeout=10) as response:
                    raise AssertionError(f"{operation} unexpectedly succeeded for {role} ({response.status})")
            except HTTPError as error:
                actual = error.code, json.load(error)["detail"]["error"]
                if actual != expected:
                    raise AssertionError(f"{operation} for {role} returned {actual}, expected {expected}") from error
    print(f"Passed {len(WRITERS)} write operations across {len(ROLES)} roles.")


if __name__ == "__main__":
    verify(int(sys.argv[1]) if len(sys.argv) > 1 else 3000)
