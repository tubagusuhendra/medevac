"""Master data on real PostgreSQL: CRUD, validation, roles, scope, audit, soft delete."""

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.security import create_access_token
from app.main import create_app
from app.models.access import AuditEvent

H = dict[str, str]
RS = "/v1/referral-facilities"


def _auth(db: Session, role: str, vessel: uuid.UUID | None = None) -> H:
    uid = db.execute(
        text("INSERT INTO users (username, full_name, password_hash) VALUES (:u, '[T]', 'x') "
             "RETURNING id"), {"u": f"u-{uuid.uuid4().hex[:8]}"},
    ).scalar_one()  # fmt: skip
    sid = db.execute(
        text("INSERT INTO user_role_scopes (user_id, role_code, vessel_id, starts_at) "
             "VALUES (:u, :r, :v, :s) RETURNING id"),
        {"u": uid, "r": role, "v": vessel, "s": datetime.now(UTC) - timedelta(days=1)},
    ).scalar_one()  # fmt: skip
    token, _ = create_access_token(uid, 0, uuid.uuid4(), sid, role)
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def client(db: Session) -> Iterator[TestClient]:
    db.execute(text(
        "INSERT INTO ref_codes (code_group, code, label) VALUES "
        "('FACILITY_TYPE', 'GENERAL_B', 'B'), ('FACILITY_CAPABILITY', 'ICU', 'ICU'), "
        "('FACILITY_CAPABILITY', 'TRAUMA', 'Trauma') ON CONFLICT DO NOTHING"))  # fmt: skip
    app = create_app()

    def _db() -> Iterator[Session]:
        yield db

    app.dependency_overrides[get_db] = _db
    with TestClient(app) as c:
        yield c


@pytest.fixture
def admin(db: Session) -> H:
    return _auth(db, "ADMIN")


def _tag() -> str:
    return uuid.uuid4().hex[:6].upper()


def _post(client: TestClient, h: H, url: str, body: dict[str, Any]) -> dict[str, Any]:
    resp = client.post(url, json=body, headers=h)
    assert resp.status_code == 201, resp.text
    data: dict[str, Any] = resp.json()["data"]
    return data


def _rs(**over: Any) -> dict[str, Any]:
    return {"code": f"rs-{_tag()}", "name": "[RS T]", "facility_type": "GENERAL_B",
            "city": "Balikpapan", "capabilities": ["TRAUMA", "ICU", "ICU"], **over}  # fmt: skip


def _err(resp: Any) -> tuple[int, str]:
    return resp.status_code, resp.json()["error"]["code"]


def _audit(db: Session, action: str) -> AuditEvent | None:
    return db.scalar(select(AuditEvent).where(AuditEvent.action == action)
                     .order_by(AuditEvent.occurred_at.desc()))  # fmt: skip


# ---------------------------------------------------------------- referral facilities


def test_facility_create_normalizes_and_audits(client: TestClient, admin: H, db: Session) -> None:
    f = _post(client, admin, RS, _rs(code="rs-bpn-9"))
    assert f["code"] == "RS-BPN-9" and f["capabilities"] == ["ICU", "TRAUMA"] and f["active"]
    assert _audit(db, "REFERRAL_FACILITY_CREATED") is not None
    assert _err(client.post(RS, json=_rs(code="RS-BPN-9"), headers=admin)) == (409, "CONFLICT")


@pytest.mark.parametrize(
    ("over", "field"),
    [
        ({"facility_type": "NOPE"}, "facility_type"),
        ({"capabilities": ["TELEPORT"]}, "capabilities"),
        ({"lat": "-1.2"}, "lat"),
        ({"lat": "91", "lon": "0"}, "body.lat"),
        ({"email": "bukan-email"}, "body.email"),
        ({"name": "  "}, "body.name"),
    ],
)
def test_facility_validation(
    client: TestClient, admin: H, over: dict[str, Any], field: str
) -> None:
    resp = client.post(RS, json=_rs(**over), headers=admin)
    assert resp.status_code == 422
    assert field in [d["field"] for d in resp.json()["error"]["details"]]


def test_facility_update_keeps_code(client: TestClient, admin: H, db: Session) -> None:
    f = _post(client, admin, RS, _rs())
    body = {**_rs(), "name": "[RS Baru]", "has_helipad": True, "code": "IGNORED"}
    out = client.put(f"{RS}/{f['id']}", json=body, headers=admin).json()["data"]
    assert out["code"] == f["code"] and out["has_helipad"] and out["name"] == "[RS Baru]"
    audit = _audit(db, "REFERRAL_FACILITY_UPDATED")
    assert audit is not None and audit.details["fields"] == ["has_helipad", "name"]


def test_facility_contacts_soft_delete(client: TestClient, admin: H, db: Session) -> None:
    f = _post(client, admin, RS, _rs())
    out = _post(client, admin, f"{RS}/{f['id']}/contacts", {"name": "[IGD]", "phone": "+62-1"})
    (c,) = out["contacts"]
    resp = client.delete(f"{RS}/{f['id']}/contacts/{c['id']}", headers=admin)
    assert resp.status_code == 200 and resp.json()["data"]["contacts"] == []
    assert db.execute(text("SELECT active FROM referral_facility_contacts WHERE id = :i"),
                      {"i": c["id"]}).scalar_one() is False  # fmt: skip
    again = client.delete(f"{RS}/{f['id']}/contacts/{c['id']}", headers=admin)
    assert _err(again) == (404, "NOT_FOUND")


def test_facility_list_search_and_filter(client: TestClient, admin: H) -> None:
    tag = _tag()
    _post(client, admin, RS, _rs(city=f"Samarinda{tag}", active=False))
    _post(client, admin, RS, _rs(name=f"[RS {tag}]"))
    assert len(client.get(RS, params={"q": tag.lower()}, headers=admin).json()["data"]) == 2
    active = client.get(RS, params={"q": tag, "status": "active"}, headers=admin).json()["data"]
    assert [r["name"] for r in active] == [f"[RS {tag}]"]


# ---------------------------------------------------------------- vessels


def test_vessel_crud_and_contacts(client: TestClient, admin: H) -> None:
    code = f"VSL-{_tag()}"
    v = _post(
        client, admin, "/v1/vessels", {"code": code, "name": "[K]", "timezone": "Asia/Makassar"}
    )
    out = _post(
        client, admin, f"/v1/vessels/{v['id']}/contacts", {"label": "Anjungan", "phone": "+62-9"}
    )
    assert out["contacts"][0]["name"] == "Anjungan"
    upd = client.put(f"/v1/vessels/{v['id']}", json={"name": "[K2]", "timezone": "Asia/Jakarta",
                     "active": False}, headers=admin).json()["data"]  # fmt: skip
    assert upd["code"] == code and not upd["active"]
    # Default list hides inactive vessels; Admin can ask for them.
    assert v["id"] not in [x["id"] for x in client.get("/v1/vessels", headers=admin).json()["data"]]
    inactive = client.get("/v1/vessels", params={"status": "inactive"}, headers=admin).json()[
        "data"
    ]
    assert v["id"] in [x["id"] for x in inactive]


def test_vessel_list_respects_scope(client: TestClient, admin: H, db: Session) -> None:
    a = _post(
        client,
        admin,
        "/v1/vessels",
        {"code": f"V-{_tag()}", "name": "A", "timezone": "Asia/Jakarta"},
    )
    b = _post(
        client,
        admin,
        "/v1/vessels",
        {"code": f"V-{_tag()}", "name": "B", "timezone": "Asia/Jakarta"},
    )
    medic = _auth(db, "SITE_MEDIC", uuid.UUID(a["id"]))
    assert [x["id"] for x in client.get("/v1/vessels", headers=medic).json()["data"]] == [a["id"]]
    assert _err(client.get(f"/v1/vessels/{b['id']}", headers=medic)) == (404, "NOT_FOUND")
    assert _err(client.get("/v1/vessels?status=all", headers=medic)) == (403, "FORBIDDEN_ROLE")


def test_vessel_timezone_whitelist(client: TestClient, admin: H) -> None:
    resp = client.post("/v1/vessels", json={"code": "V-X", "name": "X", "timezone": "Mars/Base"},
                       headers=admin)  # fmt: skip
    assert resp.status_code == 422


# ---------------------------------------------------------------- operators + assets


def test_operator_and_asset(client: TestClient, admin: H) -> None:
    op = _post(client, admin, "/v1/asset-operators", {"code": f"OPR-{_tag()}", "name": "[Op]"})
    _post(
        client, admin, f"/v1/asset-operators/{op['id']}/contacts", {"name": "[D]", "phone": "+62-8"}
    )
    reg = f"PK-{_tag()}"
    a = _post(client, admin, "/v1/transport-assets", {"registration": reg.lower(),
              "operator_id": op["id"], "mode": "HELICOPTER", "capacity": 2})  # fmt: skip
    assert a["registration"] == reg and a["operator_name"] == "[Op]"
    assert (
        client.get(f"/v1/transport-assets/{a['id']}", headers=admin).json()["data"]["mode"]
        == "HELICOPTER"
    )
    detail = client.get(f"/v1/asset-operators/{op['id']}", headers=admin).json()["data"]
    assert len(detail["contacts"]) == 1
    dup = client.post("/v1/transport-assets", json={"registration": reg, "operator_id": op["id"],
                      "mode": "BOAT"}, headers=admin)  # fmt: skip
    assert _err(dup) == (409, "CONFLICT")
    bad = client.post("/v1/transport-assets", json={"registration": f"X-{_tag()}",
                      "operator_id": str(uuid.uuid4()), "mode": "BOAT"}, headers=admin)  # fmt: skip
    assert _err(bad) == (422, "VALIDATION_ERROR")
    assert client.post("/v1/transport-assets", json={"registration": "X-1", "operator_id": op["id"],
                       "mode": "SUBMARINE"}, headers=admin).status_code == 422  # fmt: skip


# ---------------------------------------------------------------- ref codes


def test_ref_codes(client: TestClient, admin: H, db: Session) -> None:
    g = f"G_{_tag()}"
    _post(
        client,
        admin,
        "/v1/ref-codes",
        {"code_group": g, "code": "a1", "label": "A", "sort_order": 2},
    )
    upd = client.put(f"/v1/ref-codes/{g}/A1", json={"label": "A!", "active": False}, headers=admin)
    assert upd.json()["data"]["label"] == "A!"
    alarm = _auth(db, "ALARM_CENTER")
    assert client.get("/v1/ref-codes", params={"group": g}, headers=alarm).json()["data"] == []
    every = client.get("/v1/ref-codes", params={"group": g, "status": "all"}, headers=admin)
    assert [r["code"] for r in every.json()["data"]] == ["A1"]
    assert _err(client.put(f"/v1/ref-codes/{g}/NOPE", json={"label": "x"}, headers=admin)) == (
        404, "NOT_FOUND")  # fmt: skip


# ---------------------------------------------------------------- authorization matrix

WRITES = [
    ("post", RS, _rs()),
    ("post", "/v1/vessels", {"code": "V-Z", "name": "Z", "timezone": "Asia/Jakarta"}),
    ("post", "/v1/asset-operators", {"code": "OPR-Z", "name": "Z"}),
    ("post", "/v1/ref-codes", {"code_group": "G", "code": "Z", "label": "Z"}),
]


@pytest.mark.parametrize("role", ["ALARM_CENTER", "SITE_MEDIC", "DOCTOR", "PJ_KLINIK", "VIEWER"])
@pytest.mark.parametrize(("method", "url", "body"), WRITES)
def test_only_admin_writes(
    client: TestClient, db: Session, role: str, method: str, url: str, body: dict[str, Any]
) -> None:
    resp = getattr(client, method)(url, json=body, headers=_auth(db, role))
    assert _err(resp) == (403, "FORBIDDEN_ROLE")


@pytest.mark.parametrize("url", [RS, "/v1/asset-operators", "/v1/transport-assets"])
@pytest.mark.parametrize("role", ["SITE_MEDIC", "DOCTOR", "PJ_KLINIK", "VIEWER"])
def test_operational_reads_limited(client: TestClient, db: Session, role: str, url: str) -> None:
    assert _err(client.get(url, headers=_auth(db, role))) == (403, "FORBIDDEN_ROLE")


@pytest.mark.parametrize("url", [RS, "/v1/asset-operators", "/v1/transport-assets"])
def test_alarm_center_reads_masters(client: TestClient, db: Session, url: str) -> None:
    assert client.get(url, headers=_auth(db, "ALARM_CENTER")).status_code == 200


def test_unknown_ids_are_404(client: TestClient, admin: H) -> None:
    for url, body in [(f"{RS}/{uuid.uuid4()}", _rs()),
                      (f"/v1/vessels/{uuid.uuid4()}", {"name": "x", "timezone": "Asia/Jakarta"}),
                      (f"/v1/asset-operators/{uuid.uuid4()}", {"name": "x"})]:  # fmt: skip
        assert _err(client.put(url, json=body, headers=admin)) == (404, "NOT_FOUND")
