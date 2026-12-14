import hmac
import os
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from secrets import token_urlsafe
from uuid import UUID, uuid4

import jwt
from argon2 import PasswordHasher, Type
from argon2.exceptions import InvalidHashError, VerificationError

HASHER = PasswordHasher(type=Type.ID)
ISSUER = "sia-platform"


def signing_key() -> str:
    key = os.getenv("JWT_SECRET", "")
    if len(key.encode()) < 32:
        raise RuntimeError("Configure JWT_SECRET with at least 32 random bytes in backend/.env.")
    return key


def _password_input(password: str) -> bytes:
    pepper = os.getenv("AUTH_PEPPER")
    return hmac.digest(pepper.encode(), password.encode(), "sha256") if pepper else password.encode()


def hash_password(password: str) -> str:
    return HASHER.hash(_password_input(password))


@lru_cache(maxsize=1)
def dummy_hash() -> str:
    return hash_password(token_urlsafe(32))


def verify_password(password: str, password_hash: str | None) -> bool:
    try:
        verified = HASHER.verify(password_hash or dummy_hash(), _password_input(password))
        return bool(password_hash and verified)
    except (InvalidHashError, VerificationError):
        return False


def create_access_token(user_id: UUID, email: str, role: str, version: int = 0) -> str:
    now = datetime.now(timezone.utc)
    return jwt.encode({
        "iss": ISSUER, "sub": str(user_id), "email": email, "role": role, "ver": version,
        "jti": str(uuid4()), "iat": now, "exp": now + timedelta(hours=8),
    }, signing_key(), algorithm="HS256")


def decode_access_token(token: str) -> dict:
    claims = jwt.decode(token, signing_key(), algorithms=["HS256"], issuer=ISSUER,
                        options={"require": ["sub", "exp", "iat", "jti", "role", "email", "ver"]})
    claims["sub"] = UUID(claims["sub"])
    claims["jti"] = UUID(claims["jti"])
    return claims
