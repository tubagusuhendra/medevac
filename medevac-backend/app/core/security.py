"""JWT RS256 access tokens, JWKS, password and refresh-token hashing (TECHNICAL.md §3)."""

import hashlib
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from functools import cache
from pathlib import Path
from typing import Any

import jwt
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey
from cryptography.hazmat.primitives.serialization import load_pem_private_key
from jwt.algorithms import RSAAlgorithm
from pwdlib import PasswordHash

from app.core.config import settings

ALG = "RS256"
_hasher = PasswordHash.recommended()


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password: str, password_hash: str) -> bool:
    return _hasher.verify(password, password_hash)


@cache
def dummy_password_hash() -> str:
    """Verified against when the username is unknown, so timing does not reveal valid usernames."""
    return _hasher.hash(secrets.token_urlsafe(16))


@cache
def _private_key() -> RSAPrivateKey:
    path = Path(settings.jwt_private_key_path)
    try:
        raw = path.read_bytes()
    except OSError as e:  # e.g. missing file or wrong permissions for the container user
        raise RuntimeError(f"cannot read JWT_PRIVATE_KEY_PATH ({path}): {e.strerror}") from e
    key = load_pem_private_key(raw, password=None)
    if not isinstance(key, RSAPrivateKey):
        raise RuntimeError("JWT_PRIVATE_KEY_PATH must be an RSA private key")
    return key


def load_signing_key() -> None:
    """Load the signing key now so a bad path/permission stops startup with a clear message."""
    _private_key()


def create_access_token(
    user_id: uuid.UUID,
    token_version: int,
    sid: uuid.UUID,
    ctx: uuid.UUID | None,
    role: str | None,
) -> tuple[str, int]:
    """Return (token, ttl seconds). `role` is for FE menus only; access checks read the DB scope."""
    now = datetime.now(UTC)
    ttl = settings.access_token_ttl_min * 60
    claims = {
        "iss": settings.jwt_issuer,
        "aud": settings.jwt_audience,
        "sub": str(user_id),
        "jti": str(uuid.uuid4()),
        "iat": now,
        "exp": now + timedelta(seconds=ttl),
        "ver": token_version,
        "sid": str(sid),  # refresh token family = login session
        "ctx": str(ctx) if ctx else None,
        "role": role,
    }
    token = jwt.encode(claims, _private_key(), algorithm=ALG, headers={"kid": settings.jwt_kid})
    return token, ttl


def decode_access_token(token: str) -> dict[str, Any]:
    """Raise `jwt.InvalidTokenError` on any problem (signature, exp, aud, iss, kid)."""
    # shortcut: single active key; keep old keys in a kid->key map when rotation is needed.
    if jwt.get_unverified_header(token).get("kid") != settings.jwt_kid:
        raise jwt.InvalidTokenError("unknown kid")
    return jwt.decode(
        token,
        _private_key().public_key(),
        algorithms=[ALG],
        audience=settings.jwt_audience,
        issuer=settings.jwt_issuer,
        options={"require": ["exp", "iat", "sub", "jti", "sid", "ver"]},
    )


def jwks() -> dict[str, list[dict[str, Any]]]:
    jwk = RSAAlgorithm.to_jwk(_private_key().public_key(), as_dict=True)
    assert isinstance(jwk, dict)
    return {"keys": [{**jwk, "kid": settings.jwt_kid, "alg": ALG, "use": "sig"}]}


def new_refresh_token() -> str:
    return secrets.token_urlsafe(32)  # 256-bit


def hash_token(raw: str) -> str:
    """Only this SHA-256 hex is stored; the raw refresh token never reaches the DB or logs."""
    return hashlib.sha256(raw.encode()).hexdigest()
