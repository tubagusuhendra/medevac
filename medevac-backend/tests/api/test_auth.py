"""Auth API on real PostgreSQL: login, context, refresh rotation/reuse, logout, authorization."""

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import jwt
import pytest
from fastapi import Depends
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.auth.deps import Principal, require_role
from app.core.db import get_db
from app.core.response import ApiResponse, ok
from app.core.security import create_access_token, hash_password
from app.main import create_app
from app.models.access import AuditEvent

PW = "test-password"  # synthetic
XHR = {"X-Requested-With": "fetch"}
HASH = hash_password(PW)


def _user(db: Session, *scopes: tuple[str, uuid.UUID | None], active: bool = True) -> str:
    username = f"u-{uuid.uuid4().hex[:8]}"
    uid = db.execute(
        text("INSERT INTO users (username, full_name, password_hash, is_active) "
             "VALUES (:u, 'Test', :h, :a) RETURNING id"),
        {"u": username, "h": HASH, "a": active},
    ).scalar_one()  # fmt: skip
    for role, vessel in scopes:
        db.execute(
            text("INSERT INTO user_role_scopes (user_id, role_code, vessel_id, starts_at) "
                 "VALUES (:u, :r, :v, :s)"),
            {"u": uid, "r": role, "v": vessel, "s": datetime.now(UTC) - timedelta(days=1)},
        )  # fmt: skip
    return username


@pytest.fixture
def vessel(db: Session) -> uuid.UUID:
    vid: uuid.UUID = db.execute(
        text("INSERT INTO vessels (code, name, timezone) VALUES (:c, '[Kapal T]', 'Asia/Jakarta') "
             "RETURNING id"), {"c": f"V-{uuid.uuid4().hex[:6]}"}
    ).scalar_one()  # fmt: skip
    return vid


@pytest.fixture
def client(db: Session) -> Iterator[TestClient]:
    app = create_app()

    @app.get("/_alarm_only", dependencies=[Depends(require_role("ALARM_CENTER"))])
    def _alarm_only() -> ApiResponse[None]:
        return ok(None)

    def _db() -> Iterator[Session]:
        yield db

    app.dependency_overrides[get_db] = _db
    with TestClient(app) as c:
        yield c


def _login(client: TestClient, username: str, password: str = PW) -> dict[str, Any]:
    body: dict[str, Any] = client.post(
        "/v1/auth/login", json={"username": username, "password": password}
    ).json()
    return body


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_login_single_scope_sets_context_and_cookie(
    client: TestClient, db: Session, vessel: uuid.UUID
) -> None:
    username = _user(db, ("ALARM_CENTER", vessel))
    resp = client.post("/v1/auth/login", json={"username": username, "password": PW})
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["context"]["role_code"] == "ALARM_CENTER"
    cookie = resp.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=strict" in cookie and "path=/v1/auth" in cookie
    assert client.get("/_alarm_only", headers=_bearer(data["access_token"])).status_code == 200


def test_wrong_password_and_unknown_user_same_error(client: TestClient, db: Session) -> None:
    username = _user(db, ("ALARM_CENTER", None))
    a = client.post("/v1/auth/login", json={"username": username, "password": "x"})
    b = client.post("/v1/auth/login", json={"username": "nobody", "password": "x"})
    assert a.status_code == b.status_code == 401
    assert a.json()["error"]["code"] == b.json()["error"]["code"] == "INVALID_CREDENTIALS"
    audit = db.scalars(select(AuditEvent).where(AuditEvent.action == "LOGIN_FAILED")).all()
    assert all("password" not in str(e.details) for e in audit)


def test_inactive_user_cannot_login(client: TestClient, db: Session) -> None:
    username = _user(db, ("ALARM_CENTER", None), active=False)
    assert _login(client, username)["error"]["code"] == "INVALID_CREDENTIALS"


def test_login_rate_limited(client: TestClient, db: Session) -> None:
    username = _user(db, ("ALARM_CENTER", None))
    for _ in range(5):
        _login(client, username, "wrong")
    resp = client.post("/v1/auth/login", json={"username": username, "password": PW})
    assert resp.status_code == 429 and resp.json()["error"]["code"] == "TOO_MANY_ATTEMPTS"


def test_multi_scope_requires_context(client: TestClient, db: Session, vessel: uuid.UUID) -> None:
    username = _user(db, ("ALARM_CENTER", None), ("VIEWER", vessel))
    data = _login(client, username)["data"]
    assert data["context"] is None and len(data["contexts"]) == 2
    token = data["access_token"]
    resp = client.get("/_alarm_only", headers=_bearer(token))
    assert resp.status_code == 403 and resp.json()["error"]["code"] == "CONTEXT_REQUIRED"

    viewer = next(c for c in data["contexts"] if c["role_code"] == "VIEWER")
    ctx = client.post("/v1/auth/context", json={"scope_id": viewer["scope_id"]},
                      headers=_bearer(token)).json()["data"]  # fmt: skip
    resp = client.get("/_alarm_only", headers=_bearer(ctx["access_token"]))
    assert resp.status_code == 403 and resp.json()["error"]["code"] == "FORBIDDEN_ROLE"

    # Context survives refresh.
    refreshed = client.post("/v1/auth/refresh", headers=XHR).json()["data"]
    assert refreshed["context"]["role_code"] == "VIEWER"


def test_context_of_other_user_rejected(client: TestClient, db: Session) -> None:
    other = _login(client, _user(db, ("VIEWER", None)))["data"]["context"]["scope_id"]
    token = _login(client, _user(db, ("ALARM_CENTER", None), ("ADMIN", None)))["data"][
        "access_token"
    ]
    resp = client.post("/v1/auth/context", json={"scope_id": other}, headers=_bearer(token))
    assert resp.status_code == 403 and resp.json()["error"]["code"] == "FORBIDDEN_SCOPE"


def test_role_claim_is_ignored(client: TestClient, db: Session) -> None:
    """A token whose `role` claim says ALARM_CENTER but whose ctx is VIEWER must be rejected."""
    data = _login(client, _user(db, ("VIEWER", None)))["data"]
    claims = jwt.decode(data["access_token"], options={"verify_signature": False})
    ids = [uuid.UUID(claims[k]) for k in ("sub", "sid", "ctx")]
    forged, _ = create_access_token(ids[0], claims["ver"], ids[1], ids[2], "ALARM_CENTER")
    assert client.get("/_alarm_only", headers=_bearer(forged)).status_code == 403


def test_refresh_rotates_and_reuse_revokes_family(client: TestClient, db: Session) -> None:
    _login(client, _user(db, ("ALARM_CENTER", None)))
    old = client.cookies.get("medevac_refresh")
    assert client.post("/v1/auth/refresh", headers=XHR).status_code == 200
    new = client.cookies.get("medevac_refresh")
    assert new and new != old

    client.cookies.set("medevac_refresh", old, path="/v1/auth")
    resp = client.post("/v1/auth/refresh", headers=XHR)
    assert resp.status_code == 401 and resp.json()["error"]["code"] == "REFRESH_TOKEN_REUSED"
    # The whole family is dead, including the newest token.
    client.cookies.set("medevac_refresh", new, path="/v1/auth")
    assert client.post("/v1/auth/refresh", headers=XHR).status_code == 401
    assert db.scalar(select(AuditEvent).where(AuditEvent.action == "REFRESH_TOKEN_REUSED"))


def test_refresh_requires_xhr_header(client: TestClient, db: Session) -> None:
    _login(client, _user(db, ("ALARM_CENTER", None)))
    resp = client.post("/v1/auth/refresh")
    assert resp.status_code == 403 and resp.json()["error"]["code"] == "CSRF_HEADER_REQUIRED"


def test_logout_revokes_refresh(client: TestClient, db: Session) -> None:
    _login(client, _user(db, ("ALARM_CENTER", None)))
    raw = client.cookies.get("medevac_refresh")
    assert client.post("/v1/auth/logout", headers=XHR).status_code == 200
    client.cookies.set("medevac_refresh", raw, path="/v1/auth")
    assert client.post("/v1/auth/refresh", headers=XHR).status_code == 401


def test_token_version_bump_kills_access_token(client: TestClient, db: Session) -> None:
    username = _user(db, ("ALARM_CENTER", None))
    token = _login(client, username)["data"]["access_token"]
    db.execute(text("UPDATE users SET token_version = token_version + 1 WHERE username = :u"),
               {"u": username})  # fmt: skip
    assert client.get("/v1/auth/me", headers=_bearer(token)).status_code == 401


@pytest.mark.parametrize("token", ["", "garbage", "a.b.c"])
def test_bad_token_is_401(client: TestClient, token: str) -> None:
    resp = client.get("/v1/auth/me", headers=_bearer(token))
    assert resp.status_code == 401 and resp.json()["error"]["code"] == "UNAUTHENTICATED"


def test_jwks_exposes_public_key_only(client: TestClient) -> None:
    key = client.get("/.well-known/jwks.json").json()["keys"][0]
    assert key["kty"] == "RSA" and "kid" in key and "d" not in key


def test_principal_vessel_scope() -> None:
    v1, v2 = uuid.uuid4(), uuid.uuid4()

    class S:
        vessel_id: uuid.UUID | None

    all_s, one = S(), S()
    all_s.vessel_id, one.vessel_id = None, v1
    p_all = Principal(user=None, session_id=uuid.uuid4(), scope=all_s)  # type: ignore[arg-type]
    p_one = Principal(user=None, session_id=uuid.uuid4(), scope=one)  # type: ignore[arg-type]
    assert p_all.can_see_vessel(v2) and p_one.can_see_vessel(v1) and not p_one.can_see_vessel(v2)


def _forced(db: Session, vessel: uuid.UUID) -> str:
    username = _user(db, ("ALARM_CENTER", vessel))
    db.execute(text("UPDATE users SET must_change_password = true WHERE username = :u"),
               {"u": username})  # fmt: skip
    return username


def test_must_change_password_blocks_everything_but_password_change(
    client: TestClient, db: Session, vessel: uuid.UUID
) -> None:
    """IMP-12a: login works, /me works, a role endpoint is 403 PASSWORD_CHANGE_REQUIRED."""
    d = _login(client, _forced(db, vessel))["data"]
    h = _bearer(d["access_token"])
    assert d["user"]["must_change_password"] is True
    assert client.get("/v1/auth/me", headers=h).json()["data"]["user"]["must_change_password"]
    r = client.get("/_alarm_only", headers=h)
    assert (r.status_code, r.json()["error"]["code"]) == (403, "PASSWORD_CHANGE_REQUIRED")


def test_change_password_unblocks_and_ends_other_sessions(
    client: TestClient, db: Session, vessel: uuid.UUID
) -> None:
    """IMP-12b: new password works, old one does not, the other session's token dies, audited."""
    username = _forced(db, vessel)
    other = _login(client, username)["data"]["access_token"]
    mine = _login(client, username)["data"]["access_token"]
    new = "sandi-baru-uji-123"
    r = client.post("/v1/auth/password", headers=_bearer(mine),
                    json={"old_password": PW, "new_password": new})  # fmt: skip
    assert r.status_code == 200, r.text
    fresh = r.json()["data"]
    assert fresh["user"]["must_change_password"] is False
    assert client.get("/_alarm_only", headers=_bearer(fresh["access_token"])).status_code == 200
    assert client.get("/v1/auth/me", headers=_bearer(other)).status_code == 401
    assert (
        client.post("/v1/auth/login", json={"username": username, "password": PW}).status_code
        == 401
    )
    assert _login(client, username, new)["data"]["access_token"]
    assert db.scalars(select(AuditEvent).where(AuditEvent.action == "USER_PASSWORD_CHANGE")).all()


def test_change_password_rejects_wrong_old_same_and_default(
    client: TestClient, db: Session, vessel: uuid.UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.core.config import settings

    monkeypatch.setattr(settings, "import_default_password", "default-awal-123")
    h = _bearer(_login(client, _forced(db, vessel))["data"]["access_token"])

    def post(old: str, new: str) -> Any:
        return client.post("/v1/auth/password", headers=h,
                           json={"old_password": old, "new_password": new})  # fmt: skip

    assert post("salah-salah", "sandi-baru-uji-123").status_code == 422
    for reused in (PW, "default-awal-123"):  # the current password, and the import default
        r = post(PW, reused)
        assert (r.status_code, r.json()["error"]["code"]) == (422, "PASSWORD_REUSED")
    assert post(PW, "pendek").status_code == 422
