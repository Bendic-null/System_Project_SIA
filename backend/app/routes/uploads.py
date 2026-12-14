import re
from pathlib import Path, PureWindowsPath
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.guard import get_current_user, require_roles_and_idempotency
from app.core.workflow import fail, one, record_audit

UPLOADS_DIR = Path(__file__).resolve().parents[2] / "uploads"
COMPLIANCE_DIR = UPLOADS_DIR / "compliance"
MAX_FILE_BYTES = 10 * 1024 * 1024
FILE_SIGNATURES = {
    ".pdf": b"%PDF-",
    ".png": b"\x89PNG\r\n\x1a\n",
    ".jpg": b"\xff\xd8\xff",
    ".jpeg": b"\xff\xd8\xff",
}

router = APIRouter(tags=["Compliance documents"])


class ComplianceUpload(BaseModel):
    url: str
    filename: str


@router.get("/uploads/compliance/{filename}")
def compliance_file(filename: str, user: dict = Depends(get_current_user), db: Session = Depends(get_db)):
    # Preserve issued URLs while authorizing against the original upload and its tenant.
    missing = "Document not found."
    if not re.fullmatch(r"[a-f0-9-]{36}_[a-zA-Z0-9_-]{1,100}\.(pdf|png|jpe?g)", filename):
        fail(404, "NOT_FOUND", missing)
    try:
        upload_id = UUID(filename[:36])
    except ValueError:
        fail(404, "NOT_FOUND", missing)
    upload = one(db, """
        SELECT a.actor_id, a.actor_role
        FROM public.audit_events a JOIN public.users u ON u.user_id = a.actor_id
        WHERE a.entity_id = :id AND a.entity_type = 'COMPLIANCE_UPLOAD' AND u.tenant_id = :tenant
          AND right(a.evidence_url, length(:suffix)) = :suffix
    """, id=upload_id, tenant=user["tenant_id"], suffix="/" + filename)
    reviewers = {
        "REQUESTOR": {"ODM", "PROCUREMENT_SPEC", "STRATEGIC_LEAD"},
        "GR_CREATOR": {"STOCKROOM", "GR_CREATOR", "DCT", "FINANCE"},
    }
    path = COMPLIANCE_DIR / filename
    if not upload or not (upload["actor_id"] == user["user_id"] or user["role"] == "ADMIN"
                          or user["role"] in reviewers.get(upload["actor_role"], ())):
        fail(404, "NOT_FOUND", missing)
    if not path.is_file() or path.is_symlink():
        fail(404, "NOT_FOUND", missing)
    return FileResponse(path, filename=filename[37:], headers={
        "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    })


@router.post("/api/v1/uploads/compliance", max_body_size=MAX_FILE_BYTES + 64 * 1024)
def upload_compliance(
    request: Request,
    file: UploadFile,
    auth: dict = Depends(require_roles_and_idempotency(["REQUESTOR", "GR_CREATOR"])),
    db: Session = Depends(get_db),
) -> ComplianceUpload:
    if file.size is not None and file.size > MAX_FILE_BYTES:
        fail(413, "FILE_TOO_LARGE", "The maximum file size is 10 MB.")
    original_name = PureWindowsPath(file.filename or "").name
    suffix = Path(original_name).suffix.lower()
    signature = FILE_SIGNATURES.get(suffix)
    if signature is None:
        fail(415, "INVALID_FILE_TYPE", "Choose a PDF, PNG, or JPG file.")
    contents = file.file.read(MAX_FILE_BYTES + 1)
    if len(contents) > MAX_FILE_BYTES:
        fail(413, "FILE_TOO_LARGE", "The maximum file size is 10 MB.")
    if not contents.startswith(signature):
        fail(415, "INVALID_FILE_CONTENT", "The file contents do not match the file type.")

    upload_id = uuid4()
    stem = re.sub(r"[^a-zA-Z0-9_-]+", "-", Path(original_name).stem).strip("-")[:100] or "document"
    stored_name = f"{upload_id}_{stem}{suffix}"
    target = COMPLIANCE_DIR / stored_name
    url = str(request.url_for("compliance_file", filename=stored_name))
    created = False
    try:
        with target.open("xb") as output:
            created = True
            output.write(contents)
        record_audit(db, auth, "COMPLIANCE_UPLOAD", upload_id, "UPLOADED", evidence=url)
        db.commit()
    except Exception:
        if created:
            target.unlink(missing_ok=True)
        raise

    return ComplianceUpload(url=url, filename=original_name)
