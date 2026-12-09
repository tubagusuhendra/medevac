"""Admin users/scopes, duty shifts, devices on real PostgreSQL: roles, constraints, audit."""

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.main import create_app
from app.models.access import AuditEvent, DeviceAssignment, DoctorProfile, UserRoleScope
from tests.api.helpers import H, auth, bearer, scope_row, vessel_row

NOW = datetime.now(UTC)
PW = "sandi-awal-uji-1"


@pytest.fixture
def client(db: Session) -> Iterator[TestClient]:
    app = create_app()

    def _db() -> Iterator[Session]:
        yield db

    app.dependency_overrides[get_db] = _db
    with TestClient(app) as c:
        yield c


@pytest.fixture
def admin(db: Session) -> H:
    return auth(db, "ADMIN")


def _ok(resp: Any, status: int = 200) -> Any:
    assert resp.status_code == status, resp.text
    return resp.json()["data"]


def _err(resp: Any) -> tuple[int, str]:
    return resp.status_code, resp.json()["error"]["code"]


def _user(client: TestClient, h: H, **over: Any) -> dict[str, Any]:
    body = {"username": f"U{uuid.uuid4().hex[:6]}", "password": PW, "full_name": "[Baru]", **over}
    return _ok(client.post("/v1/users", json=body, headers=h), 201)  # type: ignore[no-any-return]


def _login(client: TestClient, username: str, password: str = PW) -> Any:
    return client.post("/v1/auth/login", json={"username": username, "password": password})


# ---------------------------------------------------------------- users + scopes


@pytest.mark.parametrize("role", ["ALARM_CENTER", "SITE_MEDIC", "DOCTOR", "PJ_KLINIK", "VIEWER"])
def test_only_admin(client: TestClient, db: Session, role: str) -> None:
    h = auth(db, role, vessel_row(db) if role == "SITE_MEDIC" else None)
    for url in ("/v1/users", "/v1/duty-shifts", "/v1/devices"):
        assert _err(client.get(url, headers=h)) == (403, "FORBIDDEN_ROLE")
    assert _err(client.post("/v1/users", json={}, headers=h)) == (403, "FORBIDDEN_ROLE")


def test_create_user_assign_vessel_then_login(client: TestClient, db: Session, admin: H) -> None:
    vessel = vessel_row(db)
    u = _user(client, admin, username="Medic.Baru")
    assert u["username"] == "medic.baru" and u["scopes"] == []
    assert _login(client, "medic.baru").status_code == 401  # no role yet
    body = {"role_code": "SITE_MEDIC", "vessel_id": str(vessel)}
    u = _ok(client.post(f"/v1/users/{u['id']}/scopes", json=body, headers=admin), 201)
    assert [(s["role_code"], s["vessel_id"]) for s in u["scopes"]] == [("SITE_MEDIC", str(vessel))]
    ctx = _ok(_login(client, "medic.baru"))["context"]
    assert ctx["role_code"] == "SITE_MEDIC" and ctx["vessel_id"] == str(vessel)
    audit = db.scalar(select(AuditEvent).where(AuditEvent.action == "USER_CREATED"))
    assert audit is not None and PW not in str(audit.details)
    assert _err(
        client.post(
            "/v1/users",
            json={"username": "medic.baru", "password": PW, "full_name": "x"},
            headers=admin,
        )
    ) == (409, "CONFLICT")


def test_scope_rules(client: TestClient, db: Session, admin: H) -> None:
    vessel = vessel_row(db)
    uid = _user(client, admin)["id"]
    url = f"/v1/users/{uid}/scopes"
    resp = client.post(url, json={"role_code": "SITE_MEDIC"}, headers=admin)
    assert _err(resp) == (422, "VALIDATION_ERROR")
    assert resp.json()["error"]["details"][0]["field"] == "vessel_id"
    _ok(client.post(url, json={"role_code": "ALARM_CENTER"}, headers=admin), 201)
    # Same role + vessel (all vessels) overlapping: DB exclusion constraint.
    assert _err(client.post(url, json={"role_code": "ALARM_CENTER"}, headers=admin)) == (
        409,
        "SCOPE_OVERLAP",
    )
    # Same role on another vessel is fine; DOCTOR gets a doctor profile.
    body = {"role_code": "DOCTOR", "vessel_id": str(vessel)}
    _ok(client.post(url, json=body, headers=admin), 201)
    assert db.get(DoctorProfile, uuid.UUID(uid)) is not None
    end = {"role_code": "VIEWER", "starts_at": NOW.isoformat(), "ends_at": NOW.isoformat()}
    assert _err(client.post(url, json=end, headers=admin)) == (422, "VALIDATION_ERROR")


def test_end_scope_now_or_remove_future(client: TestClient, db: Session, admin: H) -> None:
    uid = _user(client, admin)["id"]
    url = f"/v1/users/{uid}/scopes"
    live = _ok(client.post(url, json={"role_code": "VIEWER"}, headers=admin), 201)["scopes"][0]
    later = (NOW + timedelta(days=3)).isoformat()
    fut = _ok(client.post(url, json={"role_code": "ADMIN", "starts_at": later}, headers=admin), 201)
    fut_id = next(s["id"] for s in fut["scopes"] if s["role_code"] == "ADMIN")
    u = _ok(client.delete(f"{url}/{fut_id}", headers=admin))
    assert [s["role_code"] for s in u["scopes"]] == ["VIEWER"]  # future one removed
    u = _ok(client.delete(f"{url}/{live['id']}", headers=admin))
    assert u["scopes"] == []  # ended now: no longer listed
    assert _err(client.delete(f"{url}/{live['id']}", headers=admin)) == (422, "INVALID_TRANSITION")


def test_admin_cannot_lock_self_out(client: TestClient, db: Session) -> None:
    uid, sid = scope_row(db, "ADMIN", None)
    h = bearer(uid, sid, "ADMIN")
    assert _err(client.delete(f"/v1/users/{uid}/scopes/{sid}", headers=h)) == (422, "SELF_LOCKOUT")
    body = {"full_name": "[Saya]", "is_active": False}
    assert _err(client.put(f"/v1/users/{uid}", json=body, headers=h)) == (422, "SELF_LOCKOUT")


def test_deactivate_and_reset_password_end_sessions(
    client: TestClient, db: Session, admin: H
) -> None:
    u = _user(client, admin)
    _ok(
        client.post(f"/v1/users/{u['id']}/scopes", json={"role_code": "VIEWER"}, headers=admin), 201
    )
    token = _ok(_login(client, u["username"]))["access_token"]
    me = {"Authorization": f"Bearer {token}"}
    assert client.get("/v1/reports/summary", headers=me).status_code == 200
    _ok(
        client.post(
            f"/v1/users/{u['id']}/password", json={"password": "sandi-baru-uji-2"}, headers=admin
        )
    )
    assert _err(client.get("/v1/reports/summary", headers=me)) == (401, "UNAUTHENTICATED")
    assert _login(client, u["username"]).status_code == 401
    assert _login(client, u["username"], "sandi-baru-uji-2").status_code == 200
    body = {"full_name": u["full_name"], "is_active": False}
    assert _ok(client.put(f"/v1/users/{u['id']}", json=body, headers=admin))["is_active"] is False
    assert _login(client, u["username"], "sandi-baru-uji-2").status_code == 401
    short = client.post(f"/v1/users/{u['id']}/password", json={"password": "pendek"}, headers=admin)
    assert short.status_code == 422 and "pendek" not in short.text  # never echoed


def test_admin_reads_no_rme(client: TestClient, admin: H) -> None:
    rows = _ok(client.get("/v1/users", headers=admin))
    assert rows and set(rows[0]) == {
        "id",
        "username",
        "full_name",
        "phone",
        "is_active",
        "specialty",
        "updated_at",
        "scopes",
    }


# ---------------------------------------------------------------- duty shifts


def _doctor(client: TestClient, admin: H) -> str:
    u = _user(client, admin, specialty="Sp.EM")
    _ok(
        client.post(f"/v1/users/{u['id']}/scopes", json={"role_code": "DOCTOR"}, headers=admin), 201
    )
    return str(u["id"])


def test_duty_shift_feeds_on_duty_list(client: TestClient, db: Session, admin: H) -> None:
    doc = _doctor(client, admin)
    body = {
        "doctor_id": doc,
        "starts_at": (NOW - timedelta(hours=1)).isoformat(),
        "ends_at": (NOW + timedelta(hours=8)).isoformat(),
        "duty_type": "MAIN",
    }
    s = _ok(client.post("/v1/duty-shifts", json=body, headers=admin), 201)
    assert s["doctor_name"] == "[Baru]" and s["vessel_name"] is None
    on_duty = _ok(client.get("/v1/doctors/on-duty", headers=admin))
    assert doc in [d["id"] for d in on_duty]
    assert _err(client.delete(f"/v1/duty-shifts/{s['id']}", headers=admin)) == (
        422,
        "INVALID_TRANSITION",
    )  # started: kept as record
    bad = {**body, "ends_at": body["starts_at"]}
    assert _err(client.post("/v1/duty-shifts", json=bad, headers=admin)) == (
        422,
        "VALIDATION_ERROR",
    )
    not_doc = {**body, "doctor_id": _user(client, admin)["id"]}
    assert _err(client.post("/v1/duty-shifts", json=not_doc, headers=admin)) == (
        422,
        "VALIDATION_ERROR",
    )


def test_future_shift_edit_and_delete(client: TestClient, admin: H) -> None:
    doc = _doctor(client, admin)
    start = NOW + timedelta(days=1)
    body = {
        "doctor_id": doc,
        "starts_at": start.isoformat(),
        "ends_at": (start + timedelta(hours=12)).isoformat(),
        "duty_type": "BACKUP",
    }
    s = _ok(client.post("/v1/duty-shifts", json=body, headers=admin), 201)
    s = _ok(
        client.put(f"/v1/duty-shifts/{s['id']}", json={**body, "duty_type": "MAIN"}, headers=admin)
    )
    assert s["duty_type"] == "MAIN"
    _ok(client.delete(f"/v1/duty-shifts/{s['id']}", headers=admin))
    assert s["id"] not in [x["id"] for x in _ok(client.get("/v1/duty-shifts", headers=admin))]


# ---------------------------------------------------------------- devices


def test_device_place_move_remove(client: TestClient, db: Session, admin: H) -> None:
    a, b = vessel_row(db), vessel_row(db)
    body = {
        "vendor": "Contec",
        "model": "CMS8000",
        "type": "MONITOR",
        "external_id": f"SN-{uuid.uuid4().hex[:6]}",
    }
    d = _ok(client.post("/v1/devices", json=body, headers=admin), 201)
    assert d["vessel_id"] is None
    assert _err(client.post("/v1/devices", json=body, headers=admin)) == (409, "CONFLICT")
    url = f"/v1/devices/{d['id']}/placement"
    t1, t2 = NOW - timedelta(days=2), NOW - timedelta(days=1)
    d = _ok(client.post(url, json={"vessel_id": str(a), "at": t1.isoformat()}, headers=admin))
    assert d["vessel_id"] == str(a)
    back = {"vessel_id": str(b), "at": (t1 - timedelta(hours=1)).isoformat()}
    assert _err(client.post(url, json=back, headers=admin)) == (422, "VALIDATION_ERROR")
    d = _ok(client.post(url, json={"vessel_id": str(b), "at": t2.isoformat()}, headers=admin))
    assert d["vessel_id"] == str(b)
    d = _ok(client.post(url, json={"vessel_id": None, "at": NOW.isoformat()}, headers=admin))
    assert d["vessel_id"] is None
    rows = db.scalars(
        select(DeviceAssignment)
        .where(DeviceAssignment.device_id == uuid.UUID(d["id"]))
        .order_by(DeviceAssignment.installed_at)
    ).all()
    assert [(r.vessel_id, r.removed_at is not None) for r in rows] == [(a, True), (b, True)]


def test_change_scope_moves_user_to_another_vessel(
    client: TestClient, db: Session, admin: H
) -> None:
    a, b = vessel_row(db), vessel_row(db)
    u = _user(client, admin)
    url = f"/v1/users/{u['id']}/scopes"
    body = {"role_code": "SITE_MEDIC", "vessel_id": str(a)}
    old = _ok(client.post(url, json=body, headers=admin), 201)["scopes"][0]
    moved = {"role_code": "SITE_MEDIC", "vessel_id": str(b)}
    u2 = _ok(client.put(f"{url}/{old['id']}", json=moved, headers=admin))
    assert [(s["role_code"], s["vessel_id"]) for s in u2["scopes"]] == [("SITE_MEDIC", str(b))]
    # The old access is kept as history (ended), not deleted.
    ended = db.execute(
        select(UserRoleScope).where(UserRoleScope.id == uuid.UUID(old["id"]))
    ).scalar_one()
    assert ended.ends_at is not None
    # Invalid change (Site Medic without vessel): nothing changes.
    bad = {"role_code": "SITE_MEDIC", "vessel_id": None}
    sid = u2["scopes"][0]["id"]
    assert _err(client.put(f"{url}/{sid}", json=bad, headers=admin)) == (422, "VALIDATION_ERROR")
    still = _ok(client.get("/v1/users", headers=admin))
    mine = next(x for x in still if x["id"] == u["id"])
    assert [s["id"] for s in mine["scopes"]] == [sid]


def test_admin_may_change_own_admin_vessel_but_not_drop_admin(
    client: TestClient, db: Session
) -> None:
    uid, sid = scope_row(db, "ADMIN", None)
    h = bearer(uid, sid, "ADMIN")
    url = f"/v1/users/{uid}/scopes/{sid}"
    assert _err(client.put(url, json={"role_code": "VIEWER"}, headers=h)) == (422, "SELF_LOCKOUT")
