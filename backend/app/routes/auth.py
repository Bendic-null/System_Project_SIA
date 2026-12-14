from datetime import datetime
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.guard import get_current_user, unauthorized
from app.core.security import create_access_token, verify_password
from app.core.workflow import one, record_audit

router = APIRouter(prefix="/api/v1/auth", tags=["Authentication"])


class EmailInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(max_length=254, pattern=r"^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$")

    @field_validator("email", mode="before")
    @classmethod
    def normalize_email(cls, value):
        return value.strip().lower() if isinstance(value, str) else value


class LoginInput(EmailInput):
    password: SecretStr = Field(min_length=8, max_length=256)

    @field_validator("password")
    @classmethod
    def nonblank(cls, value):
        if not value.get_secret_value().strip():
            raise ValueError("Password is required.")
        return value


class Profile(BaseModel):
    user_id: UUID
    full_name: str
    email: str
    role: str


class AccountProfile(Profile):
    role_label: str
    department_scope: str
    assigned_site_code: str | None
    assigned_site_name: str | None
    is_active: bool
    created_at: datetime | None
    created_by_name: str | None


ROLE_INFO = {
    "REQUESTOR": ("Requestor", "Production & Quality Operations"),
    "ODM": ("ODM", "Production & Quality Operations"),
    "PROCUREMENT_SPEC": ("Procurement Specialist", "Purchasing & Vendor Sourcing"),
    "STRATEGIC_LEAD": ("Strategic Lead", "Purchasing & Vendor Sourcing"),
    "GR_CREATOR": ("GR Creator", "Warehouse & Cold Chain"),
    "STOCKROOM": ("Stockroom", "Warehouse & Cold Chain"),
    "DCT": ("DCT", "Accounts & 3-Way Match"),
    "FINANCE": ("Finance", "Accounts & 3-Way Match"),
    "ADMIN": ("Administrator", "Global System Administration"),
}


class SessionResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: Profile


@router.post("/login", response_model=SessionResponse)
def login(payload: LoginInput, response: Response, db: Session = Depends(get_db)):
    user = one(db, """
        SELECT user_id, full_name, email, role, is_active, password_hash, auth_version
        FROM public.users WHERE lower(email) = :email
    """, email=payload.email)
    # Verify a dummy hash for unknown accounts to keep the failure paths comparable.
    verified = verify_password(payload.password.get_secret_value(), user["password_hash"] if user else None)
    if not user or not user["is_active"] or not verified:
        return JSONResponse(status_code=401, content={
            "error": "INVALID_CREDENTIALS", "message": "Invalid email or password.",
        }, headers={"WWW-Authenticate": "Bearer", "Cache-Control": "no-store"})
    token = create_access_token(user["user_id"], user["email"], user["role"], user["auth_version"])
    record_audit(db, {"user": user, "idempotency_key": str(uuid4())}, "AUTH", user["user_id"], "SIGNED_IN")
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return SessionResponse(access_token=token, user=Profile.model_validate(dict(user)))


@router.get("/me", response_model=AccountProfile)
def me(response: Response, user: dict = Depends(get_current_user), db: Session = Depends(get_db)):
    # Users have a tenant but no site FK. Resolve a stable home site independently
    # of the current workspace selector and only within this account's tenant.
    row = one(db, """
        SELECT u.user_id, u.full_name, u.email, u.role, u.is_active,
               u.created_at AT TIME ZONE current_setting('TimeZone') AS created_at,
               creator.full_name AS created_by_name,
               home.site_code AS assigned_site_code, home.site_name AS assigned_site_name,
               (SELECT string_agg(cc.code, ' / ' ORDER BY cc.code)
                FROM public.cost_centers cc
                WHERE cc.site_id = home.site_id AND (cc.code LIKE '%-PROD' OR cc.code LIKE '%-QA')
               ) AS center_codes
        FROM public.users u
        LEFT JOIN public.users creator ON creator.user_id = u.created_by AND creator.tenant_id = u.tenant_id
        LEFT JOIN LATERAL (
            SELECT site_id, site_code, site_name FROM public.sites
            WHERE tenant_id = u.tenant_id AND is_active
            ORDER BY (site_code = 'CEB-MAIN') DESC, site_code LIMIT 1
        ) home ON TRUE
        WHERE u.user_id = :viewer AND u.tenant_id = :tenant AND u.is_active AND u.auth_version = :version
    """, viewer=user["user_id"], tenant=user["tenant_id"], version=user["auth_version"])
    if not row:
        unauthorized()
    label, scope = ROLE_INFO[row["role"]]
    if row["role"] in ("REQUESTOR", "ODM") and row["center_codes"]:
        scope += f" ({row['center_codes']})"
    if row["role"] in ("GR_CREATOR", "STOCKROOM") and row["assigned_site_code"]:
        scope += f" ({row['assigned_site_code']})"
    response.headers["Cache-Control"] = "private, no-store"
    return AccountProfile(**row, role_label=label, department_scope=scope)


@router.post("/logout")
def logout(user: dict = Depends(get_current_user), db: Session = Depends(get_db)):
    # The unique audit key revokes this session across workers, including after a restart.
    key = user["logout_key"]
    db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 1))"), {"key": key})
    if not one(db, "SELECT 1 FROM audit_events WHERE idempotency_key = :key", key=key):
        record_audit(db, {"user": user, "idempotency_key": key}, "AUTH", user["user_id"], "SIGNED_OUT")
        db.commit()
    return {"ok": True}
