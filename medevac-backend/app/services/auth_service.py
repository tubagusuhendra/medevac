"""Login, context selection, refresh rotation, logout (TECHNICAL.md §3).

Transactions: services call `db.commit()`; anything not committed rolls back when the
request session closes. Failures that must leave a trace (audit, family revoke) commit first.
"""

import hmac
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from ipaddress import IPv4Address, IPv6Address

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.core import security
from app.core.config import settings
from app.core.errors import AppError
from app.core.response import ErrorDetail
from app.models.access import AuditEvent, RefreshToken, User, UserRoleScope
from app.repositories import access as repo

IP = IPv4Address | IPv6Address | None
LOGIN_MAX_FAILURES = 5
LOGIN_WINDOW = timedelta(minutes=1)


@dataclass(frozen=True)
class AuthSession:
    user: User
    scopes: list[UserRoleScope]
    ctx: UserRoleScope | None
    access_token: str
    expires_in: int
    refresh_token: str | None  # raw value, only for the cookie


def _unauth(code: str = "UNAUTHENTICATED", msg: str = "Belum login atau sesi berakhir") -> AppError:
    return AppError(401, code, msg)


def _issue(
    db: Session,
    user: User,
    ctx: UserRoleScope | None,
    family_id: uuid.UUID,
    expires_at: datetime,
    ip: IP,
    user_agent: str | None,
) -> tuple[str, int, str]:
    raw = security.new_refresh_token()
    db.add(
        RefreshToken(
            user_id=user.id,
            family_id=family_id,
            token_hash=security.hash_token(raw),
            ctx_scope_id=ctx.id if ctx else None,
            expires_at=expires_at,
            created_ip=ip,
            user_agent=user_agent,
        )
    )
    access, ttl = security.create_access_token(
        user.id,
        user.token_version,
        family_id,
        ctx.id if ctx else None,
        ctx.role_code if ctx else None,
    )
    return access, ttl, raw


def _recent_failures(db: Session, username: str, ip: IP, now: datetime) -> int:
    # shortcut: counts failures from audit_events (no Redis); ip is the socket peer, so behind a
    # proxy all clients share one ip. Trust X-Forwarded-For from the proxy when deployed behind one.
    return (
        db.scalar(
            select(func.count())
            .select_from(AuditEvent)
            .where(
                AuditEvent.action == "LOGIN_FAILED",
                AuditEvent.occurred_at > now - LOGIN_WINDOW,
                AuditEvent.ip.is_not_distinct_from(ip),
                AuditEvent.details["username"].astext == username,
            )
        )
        or 0
    )


def login(db: Session, username: str, password: str, ip: IP, user_agent: str | None) -> AuthSession:
    now = datetime.now(UTC)
    if _recent_failures(db, username, ip, now) >= LOGIN_MAX_FAILURES:
        raise AppError(429, "TOO_MANY_ATTEMPTS", "Terlalu banyak percobaan login, coba lagi nanti")

    user = repo.get_user_by_username(db, username)
    valid = security.verify_password(
        password, user.password_hash if user else security.dummy_password_hash()
    )
    scopes = repo.active_scopes(db, user.id, now) if user and valid and user.is_active else []
    if not (user and valid and user.is_active and scopes):
        repo.add_audit(db, "LOGIN_FAILED", actor_id=user.id if user else None, ip=ip,
                       details={"username": username})  # fmt: skip
        db.commit()
        raise _unauth("INVALID_CREDENTIALS", "Username atau password salah")

    ctx = scopes[0] if len(scopes) == 1 else None
    expires_at = now + timedelta(days=settings.refresh_token_ttl_days)
    access, ttl, raw = _issue(db, user, ctx, uuid.uuid4(), expires_at, ip, user_agent)
    repo.add_audit(db, "LOGIN", actor_id=user.id, ctx_scope_id=ctx.id if ctx else None, ip=ip)
    db.commit()
    return AuthSession(user, scopes, ctx, access, ttl, raw)


def select_context(
    db: Session, user: User, family_id: uuid.UUID, scope_id: uuid.UUID, ip: IP
) -> AuthSession:
    now = datetime.now(UTC)
    scopes = repo.active_scopes(db, user.id, now)
    ctx = next((s for s in scopes if s.id == scope_id), None)
    if ctx is None:
        raise AppError(403, "FORBIDDEN_SCOPE", "Konteks tidak tersedia untuk akun ini")
    # The live refresh token of this session carries the context into later refreshes.
    current = db.scalar(
        select(RefreshToken)
        .where(
            RefreshToken.family_id == family_id,
            RefreshToken.user_id == user.id,
            RefreshToken.used_at.is_(None),
            RefreshToken.revoked_at.is_(None),
        )
        .with_for_update()
    )
    if current is None:
        raise _unauth()
    current.ctx_scope_id = ctx.id
    access, ttl = security.create_access_token(
        user.id, user.token_version, family_id, ctx.id, ctx.role_code
    )
    repo.add_audit(db, "SELECT_CONTEXT", actor_id=user.id, ctx_scope_id=ctx.id, ip=ip)
    db.commit()
    return AuthSession(user, scopes, ctx, access, ttl, None)


def refresh(db: Session, raw: str | None, ip: IP, user_agent: str | None) -> AuthSession:
    if not raw:
        raise _unauth()
    now = datetime.now(UTC)
    token = repo.get_refresh_token_for_update(db, security.hash_token(raw))
    if token is None or token.revoked_at is not None:
        raise _unauth()
    if token.used_at is not None:
        repo.revoke_family(db, token.family_id, now)
        repo.add_audit(db, "REFRESH_TOKEN_REUSED", actor_id=token.user_id, ip=ip,
                       entity_type="refresh_token_family", entity_id=token.family_id)  # fmt: skip
        db.commit()
        raise _unauth("REFRESH_TOKEN_REUSED", "Sesi tidak valid, silakan login ulang")
    idle_limit = token.created_at + timedelta(hours=settings.refresh_idle_hours)
    if now >= token.expires_at or now >= idle_limit:
        raise _unauth()

    user = db.get(User, token.user_id)
    if user is None or not user.is_active:
        raise _unauth()
    scopes = repo.active_scopes(db, user.id, now)
    ctx = next((s for s in scopes if s.id == token.ctx_scope_id), None)
    token.used_at = now
    access, ttl, new_raw = _issue(db, user, ctx, token.family_id, token.expires_at, ip, user_agent)
    db.commit()
    return AuthSession(user, scopes, ctx, access, ttl, new_raw)


def list_scopes(db: Session, user: User) -> list[UserRoleScope]:
    return repo.active_scopes(db, user.id, datetime.now(UTC))


def logout(db: Session, raw: str | None, ip: IP) -> None:
    token = repo.get_refresh_token_for_update(db, security.hash_token(raw)) if raw else None
    if token is None:
        return
    repo.revoke_family(db, token.family_id, datetime.now(UTC))
    repo.add_audit(db, "LOGOUT", actor_id=token.user_id, ip=ip)
    db.commit()


def change_password(
    db: Session, user: User, family_id: uuid.UUID, ctx: UserRoleScope | None,
    old: str, new: str, ip: IP,
) -> AuthSession:  # fmt: skip
    """IMP-12b. Other sessions end (token_version + their refresh tokens); this one gets a new
    access token and keeps its refresh cookie."""
    user = db.get(User, user.id, with_for_update={"of": User}) or user
    if not security.verify_password(old, user.password_hash):
        bad = ErrorDetail(field="old_password", message="Password lama salah")
        raise AppError(422, "VALIDATION_ERROR", "Input tidak valid", [bad])
    if security.verify_password(new, user.password_hash) or hmac.compare_digest(
        new.encode(), settings.import_default_password.encode()
    ):
        raise AppError(422, "PASSWORD_REUSED", "Password baru harus berbeda dari password lama "
                       "dan password awal")  # fmt: skip
    now = datetime.now(UTC)
    user.password_hash = security.hash_password(new)
    user.must_change_password = False
    user.token_version += 1
    user.updated_at = now
    db.execute(
        update(RefreshToken)
        .where(RefreshToken.user_id == user.id, RefreshToken.family_id != family_id,
               RefreshToken.revoked_at.is_(None))
        .values(revoked_at=now)
    )  # fmt: skip
    repo.add_audit(db, "USER_PASSWORD_CHANGE", actor_id=user.id,
                   ctx_scope_id=ctx.id if ctx else None, entity_type="user", entity_id=user.id,
                   ip=ip)  # fmt: skip
    access, ttl = security.create_access_token(
        user.id,
        user.token_version,
        family_id,
        ctx.id if ctx else None,
        ctx.role_code if ctx else None,
    )
    db.commit()
    return AuthSession(user, repo.active_scopes(db, user.id, now), ctx, access, ttl, None)
