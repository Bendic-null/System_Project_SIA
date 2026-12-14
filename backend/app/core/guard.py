from typing import List, Optional
from uuid import UUID
from fastapi import Depends, Header, HTTPException, Request, status
from fastapi.encoders import jsonable_encoder
from sqlalchemy.orm import Session
from sqlalchemy import text
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import InvalidTokenError

from .database import get_db
from .security import decode_access_token


bearer = HTTPBearer(auto_error=False)


def unauthorized():
    raise HTTPException(status_code=401, headers={"WWW-Authenticate": "Bearer"},
                        detail={"error": "UNAUTHORIZED", "message": "Sign in to continue."})


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
    db: Session = Depends(get_db),
):
    if not credentials:
        unauthorized()
    try:
        claims = decode_access_token(credentials.credentials)
    except (InvalidTokenError, ValueError, TypeError, OverflowError):
        unauthorized()

    logout_key = f"logout:{claims['jti']}"
    user = db.execute(text("""
        SELECT user_id, tenant_id, full_name, email, role, is_active, auth_version
        FROM public.users
        WHERE user_id = :id AND is_active IS TRUE
          AND NOT EXISTS (SELECT FROM audit_events WHERE idempotency_key = :logout)
    """), {"id": claims["sub"], "logout": logout_key}).mappings().first()
    if (not user or user["auth_version"] != claims["ver"] or user["email"] != claims["email"]
            or user["role"] != claims["role"]):
        unauthorized()
    return {**user, "logout_key": logout_key}


def require_roles(*allowed_roles: str):
    def check_role(user: dict = Depends(get_current_user)):
        if user["role"] not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail={
                    "error": "FORBIDDEN_ROLE",
                    "message": f"Role {user['role']} is not permitted to perform this action."
                }
            )
        return user
    return check_role


def require_roles_and_idempotency(allowed_roles: List[str]):
    def dependency(
        request: Request,
        idempotency_key: Optional[str] = Header(default=None),
        user: dict = Depends(require_roles(*allowed_roles)),
        db: Session = Depends(get_db)
    ):
        # Check idempotency only after the caller is authorized.
        if request.method in ["POST", "PATCH", "PUT", "DELETE"]:
            if not idempotency_key:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail={
                        "error": "MISSING_IDEMPOTENCY_KEY",
                        "message": "Header Idempotency-Key (UUID) is required."
                    }
                )
            try:
                idempotency_key = str(UUID(idempotency_key))
            except ValueError:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail={"error": "INVALID_IDEMPOTENCY_KEY", "message": "Provide a valid UUID."},
                )

            db.execute(
                text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 1))"),
                {"key": idempotency_key},
            )
            existing = db.execute(
                text("SELECT event_id, to_status, created_at FROM audit_events WHERE idempotency_key = :key"),
                {"key": idempotency_key}
            ).mappings().first()

            if existing:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={
                        "error": "DUPLICATE_SUBMISSION",
                        "message": "This request was already processed.",
                        "audit_event": jsonable_encoder(dict(existing))
                    }
                )

        return {"user": user, "idempotency_key": idempotency_key}
    return dependency
