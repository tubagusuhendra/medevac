"""Authorization dependencies (TECHNICAL.md §3). Access decisions use the DB scope row,
never the `role` claim in the JWT (CLAUDE.md rule 1)."""

import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Annotated

import jwt
from fastapi import Depends
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.errors import AppError
from app.core.security import decode_access_token
from app.models.access import User, UserRoleScope
from app.repositories import access as repo

DbDep = Annotated[Session, Depends(get_db)]
_bearer = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class Principal:
    user: User
    session_id: uuid.UUID
    scope: UserRoleScope | None  # None until a context is chosen

    def can_see_vessel(self, vessel_id: uuid.UUID | None) -> bool:
        """NULL scope vessel = all vessels. Use the same rule in repository list filters."""
        return self.scope is not None and self.scope.vessel_id in (None, vessel_id)


def _unauth() -> AppError:
    return AppError(401, "UNAUTHENTICATED", "Belum login atau sesi berakhir")


def authenticated(
    db: DbDep, cred: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)]
) -> Principal:
    """Valid JWT + active user + matching token_version; context may still be empty."""
    if cred is None:
        raise _unauth()
    try:
        claims = decode_access_token(cred.credentials)
        user_id, sid = uuid.UUID(claims["sub"]), uuid.UUID(claims["sid"])
        ctx = uuid.UUID(claims["ctx"]) if claims.get("ctx") else None
    except (jwt.InvalidTokenError, ValueError, KeyError) as e:
        raise _unauth() from e
    user = db.get(User, user_id)
    if user is None or not user.is_active or user.token_version != claims["ver"]:
        raise _unauth()
    scope = None
    if ctx is not None:
        scopes = repo.active_scopes(db, user.id, datetime.now(UTC))
        scope = next((s for s in scopes if s.id == ctx), None)
        if scope is None:  # scope ended or removed since the token was issued
            raise AppError(403, "CONTEXT_REQUIRED", "Pilih konteks role dan kapal terlebih dahulu")
    return Principal(user, sid, scope)


AuthenticatedDep = Annotated[Principal, Depends(authenticated)]


def current_principal(p: AuthenticatedDep) -> Principal:
    """Authenticated and a role/vessel context has been chosen."""
    if p.scope is None:
        raise AppError(403, "CONTEXT_REQUIRED", "Pilih konteks role dan kapal terlebih dahulu")
    return p


PrincipalDep = Annotated[Principal, Depends(current_principal)]


def require_role(*roles: str) -> Callable[[Principal], Principal]:
    def dep(p: PrincipalDep) -> Principal:
        assert p.scope is not None
        if p.scope.role_code not in roles:
            raise AppError(403, "FORBIDDEN_ROLE", "Role tidak berwenang untuk aksi ini")
        return p

    return dep
