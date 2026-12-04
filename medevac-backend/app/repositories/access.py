"""Queries for users, role scopes, refresh tokens and audit events."""

import uuid
from datetime import datetime
from ipaddress import IPv4Address, IPv6Address
from typing import Any

from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session

from app.core.request_id import request_id_ctx
from app.models.access import AuditEvent, RefreshToken, User, UserRoleScope


def get_user_by_username(db: Session, username: str) -> User | None:
    return db.scalar(select(User).where(User.username == username))


def active_scopes(db: Session, user_id: uuid.UUID, now: datetime) -> list[UserRoleScope]:
    return list(
        db.scalars(
            select(UserRoleScope)
            .where(
                UserRoleScope.user_id == user_id,
                UserRoleScope.starts_at <= now,
                or_(UserRoleScope.ends_at.is_(None), UserRoleScope.ends_at > now),
            )
            .order_by(UserRoleScope.role_code, UserRoleScope.starts_at)
        )
    )


def get_refresh_token_for_update(db: Session, token_hash: str) -> RefreshToken | None:
    return db.scalar(
        select(RefreshToken).where(RefreshToken.token_hash == token_hash).with_for_update()
    )


def revoke_family(db: Session, family_id: uuid.UUID, now: datetime) -> None:
    db.execute(
        update(RefreshToken)
        .where(RefreshToken.family_id == family_id, RefreshToken.revoked_at.is_(None))
        .values(revoked_at=now)
    )


def full_names(db: Session, user_ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
    if not user_ids:
        return {}
    rows = db.execute(select(User.id, User.full_name).where(User.id.in_(user_ids))).all()
    return dict(rows)


def add_audit(
    db: Session,
    action: str,
    *,
    actor_id: uuid.UUID | None = None,
    ctx_scope_id: uuid.UUID | None = None,
    entity_type: str | None = None,
    entity_id: uuid.UUID | None = None,
    ip: IPv4Address | IPv6Address | None = None,
    details: dict[str, Any] | None = None,
) -> None:
    """Never pass clinical content, passwords or tokens in `details` (CLAUDE.md rule 5)."""
    db.add(
        AuditEvent(
            request_id=request_id_ctx.get(),
            actor_id=actor_id,
            ctx_scope_id=ctx_scope_id,
            action=action,
            entity_type=entity_type,
            entity_id=entity_id,
            ip=ip,
            details=details or {},
        )
    )
