import re
from pathlib import Path, PureWindowsPath
from uuid import uuid4

from fastapi import APIRouter, Depends, Request, UploadFile
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.guard import require_roles_and_idempotency
from app.core.workflow import fail, record_audit

UPLOADS_DIR = Path(__file__).resolve().parents[2] / "uploads"
COMPLIANCE_DIR = UPLOADS_DIR / "compliance"
MAX_FILE_BYTES = 10 * 1024 * 1024
FILE_SIGNATURES = {
    ".pdf": b"%PDF-",
    ".png": b"\x89PNG\r\n\x1a\n",
    ".jpg": b"\xff\xd8\xff",
    ".jpeg": b"\xff\xd8\xff",
}

router = APIRouter(prefix="/api/v1/uploads", tags=["Compliance documents"])


class ComplianceUpload(BaseModel):
    url: str
    filename: str


@router.post("/compliance", max_body_size=MAX_FILE_BYTES + 64 * 1024)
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
    url = str(request.url_for("uploads", path=f"compliance/{stored_name}"))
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
