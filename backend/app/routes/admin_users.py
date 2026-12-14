from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, Field, SecretStr, StrictBool, StringConstraints, field_validator, model_validator
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.guard import require_roles, require_roles_and_idempotency
from app.core.pagination import WorkspacePage, paginate_rows, search_pattern
from app.core.security import hash_password
from app.core.workflow import fail, one, record_audit, require_row
from .auth import EmailInput

router = APIRouter(prefix="/api/v1/admin/users", tags=["User administration"])
admin_write = require_roles_and_idempotency(["ADMIN"])
OPERATIONAL_ROLES = {"REQUESTOR", "ODM", "PROCUREMENT_SPEC", "STRATEGIC_LEAD", "GR_CREATOR", "STOCKROOM", "DCT", "FINANCE"}
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150)]
Password = Annotated[SecretStr, Field(min_length=12, max_length=256)]


def validate_role(role: str, creating: bool):
    if role == "ADMIN":
        code = "ADMIN_CREATION_FORBIDDEN" if creating else "ADMIN_ESCALATION_FORBIDDEN"
        fail(403, code, "Additional System Administrator accounts cannot be created.")
    if role not in OPERATIONAL_ROLES:
        raise ValueError("Choose an operational role.")
    return role


def strong_password(value: SecretStr):
    password = value.get_secret_value()
    if not (any(c.islower() for c in password) and any(c.isupper() for c in password)
            and any(c.isdigit() for c in password) and any(not c.isalnum() and not c.isspace() for c in password)):
        raise ValueError("Use uppercase, lowercase, a number and a symbol.")
    return value


class CreateUser(EmailInput):
    full_name: Name
    role: str
    password: Password

    @field_validator("role")
    @classmethod
    def operational_role(cls, value):
        return validate_role(value, True)

    _strength = field_validator("password")(strong_password)


class UpdateUser(BaseModel):
    model_config = ConfigDict(extra="forbid")
    full_name: Name | None = None
    role: str | None = None
    is_active: StrictBool | None = None
    password: Password | None = None

    @field_validator("role")
    @classmethod
    def operational_role(cls, value):
        return validate_role(value, False)

    @field_validator("password")
    @classmethod
    def password_strength(cls, value):
        return strong_password(value) if value is not None else None

    @model_validator(mode="after")
    def check_fields(self):
        if not self.model_fields_set or any(getattr(self, key) is None for key in self.model_fields_set):
            raise ValueError("Provide one or more non-null changes.")
        return self


@router.get("")
def list_users(page: int = Query(1, ge=1), page_size: int = Query(10, ge=5, le=100),
               search: str = Query("", max_length=254), role_filter: str | None = None, role: str | None = None,
               user: dict = Depends(require_roles("ADMIN")), db: Session = Depends(get_db)) -> WorkspacePage:
    params = {"tenant": user["tenant_id"]}
    conditions = ["u.tenant_id = :tenant"]
    if search.strip():
        params["search"] = search_pattern(search.strip())
        conditions.append("(u.full_name ILIKE :search ESCAPE '!' OR u.email ILIKE :search ESCAPE '!')")
    selected = role_filter or role
    if selected:
        if selected not in OPERATIONAL_ROLES | {"ADMIN"}:
            fail(422, "INVALID_ROLE", "Unknown role.")
        params["role"] = selected
        conditions.append("u.role = :role")
    return paginate_rows(db, page, page_size, columns="""
        u.user_id, u.full_name, u.email, u.role, u.is_active,
        u.created_at AT TIME ZONE current_setting('TimeZone') AS created_at, creator.full_name AS created_by_name
    """, source="""FROM public.users u LEFT JOIN public.users creator
                   ON creator.user_id = u.created_by AND creator.tenant_id = u.tenant_id""",
        where=" AND ".join(conditions), order="u.created_at DESC NULLS LAST, u.full_name, u.user_id", params=params)


@router.post("", status_code=201)
def create_user(payload: CreateUser, auth: dict = Depends(admin_write), db: Session = Depends(get_db)):
    actor = auth["user"]
    user_id = uuid4()
    created = db.execute(text("""
        INSERT INTO public.users (user_id, tenant_id, full_name, email, role, password_hash, is_active, created_by)
        VALUES (:id, :tenant, :name, :email, :role, :digest, TRUE, :actor)
        ON CONFLICT DO NOTHING RETURNING user_id
    """), {"id": user_id, "tenant": actor["tenant_id"], "name": payload.full_name, "email": payload.email,
           "role": payload.role, "digest": hash_password(payload.password.get_secret_value()),
           "actor": actor["user_id"]}).scalar_one_or_none()
    if not created:
        fail(409, "EMAIL_IN_USE", "This email address is already in use.")
    record_audit(db, auth, "USER", user_id, "USER_CREATED", reason=f"Assigned role {payload.role}")
    db.commit()
    return {"user_id": user_id}


@router.patch("/{user_id}")
def update_user(user_id: UUID, payload: UpdateUser, auth: dict = Depends(admin_write), db: Session = Depends(get_db)):
    params = {"id": user_id, "tenant": auth["user"]["tenant_id"]}
    current = require_row(one(db, """
        SELECT role, is_active FROM public.users WHERE user_id = :id AND tenant_id = :tenant FOR UPDATE
    """, **params), "User")
    if current["role"] == "ADMIN" and (payload.role is not None or payload.is_active is False):
        fail(403, "PRIMARY_ADMIN_PROTECTED", "The System Administrator must remain active and retain the admin role.")

    changes = []
    notes = []
    if payload.full_name is not None:
        changes.append("full_name = :name")
        params["name"] = payload.full_name
        notes.append("Updated name")
    if payload.role is not None:
        changes.append("role = :role")
        params["role"] = payload.role
        notes.append(f"Role {current['role']} to {payload.role}")
    if payload.is_active is not None:
        changes.append("is_active = :active")
        params["active"] = payload.is_active
        notes.append("Activated" if payload.is_active else "Deactivated")
    if payload.password is not None:
        changes.append("password_hash = :digest")
        params["digest"] = hash_password(payload.password.get_secret_value())
        notes.append("Reset password")
    db.execute(text(f"UPDATE public.users SET {', '.join(changes)} WHERE user_id = :id AND tenant_id = :tenant"), params)
    record_audit(db, auth, "USER", user_id, "USER_UPDATED", reason=", ".join(notes))
    db.commit()
    return {"user_id": user_id}
