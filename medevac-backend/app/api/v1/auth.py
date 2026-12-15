"""Auth endpoints (TECHNICAL.md §3). Refresh token travels only in an httpOnly cookie."""

import uuid
from ipaddress import IPv4Address, IPv6Address, ip_address
from typing import Annotated

from fastapi import APIRouter, Cookie, Depends, Header, Request, Response
from pydantic import BaseModel, Field, SecretStr

from app.auth.deps import AuthenticatedDep, DbDep
from app.core.config import settings
from app.core.errors import AppError
from app.core.response import ApiResponse, ok
from app.models.access import UserRoleScope
from app.services import auth_service
from app.services.auth_service import AuthSession

router = APIRouter(prefix="/v1/auth", tags=["auth"])

COOKIE = "medevac_refresh"
COOKIE_PATH = "/v1/auth"


class LoginIn(BaseModel):
    username: str = Field(min_length=1, max_length=100, examples=["alarm1"])
    password: str = Field(min_length=1, max_length=200, examples=["********"])


class PasswordIn(BaseModel):
    old_password: SecretStr = Field(min_length=1, max_length=200)
    new_password: SecretStr = Field(min_length=10, max_length=128)  # same rule as admin reset


class ContextIn(BaseModel):
    scope_id: uuid.UUID


class ContextOut(BaseModel):
    scope_id: uuid.UUID
    role_code: str = Field(examples=["ALARM_CENTER"])
    vessel_id: uuid.UUID | None = Field(description="null = semua kapal")
    vessel_name: str | None


class UserOut(BaseModel):
    id: uuid.UUID
    username: str
    full_name: str
    must_change_password: bool = Field(description="true = hanya ganti password yang boleh")


class SessionOut(BaseModel):
    access_token: str | None = Field(description="null pada GET /me")
    token_type: str = "Bearer"  # noqa: S105 - scheme name, not a secret
    expires_in: int | None = Field(description="detik")
    user: UserOut
    context: ContextOut | None = Field(description="null = wajib POST /context dulu")
    contexts: list[ContextOut]


def _ctx(s: UserRoleScope) -> ContextOut:
    return ContextOut(
        scope_id=s.id,
        role_code=s.role_code,
        vessel_id=s.vessel_id,
        vessel_name=s.vessel.name if s.vessel else None,
    )


def _out(s: AuthSession) -> SessionOut:
    return SessionOut(
        access_token=s.access_token,
        expires_in=s.expires_in,
        user=UserOut(
            id=s.user.id,
            username=s.user.username,
            full_name=s.user.full_name,
            must_change_password=s.user.must_change_password,
        ),
        context=_ctx(s.ctx) if s.ctx else None,
        contexts=[_ctx(x) for x in s.scopes],
    )


def _ip(request: Request) -> IPv4Address | IPv6Address | None:
    try:
        return ip_address(request.client.host) if request.client else None
    except ValueError:
        return None


def _set_cookie(response: Response, raw: str) -> None:
    response.set_cookie(
        COOKIE,
        raw,
        max_age=settings.refresh_token_ttl_days * 86400,
        path=COOKIE_PATH,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="strict",
    )


def require_xhr(x_requested_with: Annotated[str | None, Header()] = None) -> None:
    """CSRF guard for cookie-authenticated endpoints: browsers cannot add this header cross-site."""
    if not x_requested_with:
        raise AppError(403, "CSRF_HEADER_REQUIRED", "Header X-Requested-With wajib")


RefreshCookie = Annotated[str | None, Cookie(alias=COOKIE)]
Ua = Annotated[str | None, Header(alias="user-agent")]


@router.post("/login", summary="Login dengan username dan password")
def login(
    body: LoginIn, request: Request, response: Response, db: DbDep, ua: Ua = None
) -> ApiResponse[SessionOut]:
    s = auth_service.login(db, body.username, body.password, _ip(request), ua)
    assert s.refresh_token is not None
    _set_cookie(response, s.refresh_token)
    return ok(_out(s))


@router.post("/context", summary="Pilih role + kapal aktif, terbitkan access token baru")
def select_context(
    body: ContextIn, p: AuthenticatedDep, request: Request, db: DbDep
) -> ApiResponse[SessionOut]:
    return ok(
        _out(auth_service.select_context(db, p.user, p.session_id, body.scope_id, _ip(request)))
    )


@router.post("/password", summary="Ganti password sendiri; sesi lain berakhir")
def change_password(
    body: PasswordIn, p: AuthenticatedDep, request: Request, db: DbDep
) -> ApiResponse[SessionOut]:
    old, new = body.old_password.get_secret_value(), body.new_password.get_secret_value()
    s = auth_service.change_password(db, p.user, p.session_id, p.scope, old, new, _ip(request))
    return ok(_out(s))


@router.post(
    "/refresh",
    summary="Rotasi refresh token (cookie) dan terbitkan access token baru",
    dependencies=[Depends(require_xhr)],
)
def refresh(
    request: Request, response: Response, db: DbDep, cookie: RefreshCookie = None, ua: Ua = None
) -> ApiResponse[SessionOut]:
    s = auth_service.refresh(db, cookie, _ip(request), ua)
    assert s.refresh_token is not None
    _set_cookie(response, s.refresh_token)
    return ok(_out(s))


@router.post("/logout", summary="Cabut sesi dan hapus cookie", dependencies=[Depends(require_xhr)])
def logout(
    request: Request, response: Response, db: DbDep, cookie: RefreshCookie = None
) -> ApiResponse[None]:
    auth_service.logout(db, cookie, _ip(request))
    response.delete_cookie(COOKIE, path=COOKIE_PATH)
    return ok(None)


@router.get("/me", summary="Profil, konteks aktif, dan daftar konteks")
def me(p: AuthenticatedDep, db: DbDep) -> ApiResponse[SessionOut]:
    scopes = auth_service.list_scopes(db, p.user)
    return ok(
        SessionOut(
            access_token=None,
            expires_in=None,
            user=UserOut(
                id=p.user.id,
                username=p.user.username,
                full_name=p.user.full_name,
                must_change_password=p.user.must_change_password,
            ),
            context=_ctx(p.scope) if p.scope else None,
            contexts=[_ctx(x) for x in scopes],
        )
    )
