"""Admin "Integrasi perangkat" / "Tinjauan data perangkat" (GATEWAY_CONTEC.md A3, A4, A6) and the
gateway rejection report, on real PostgreSQL. Synthetic data."""

import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import Session

from tests.api.gateway_helpers import AUTH, gateway_client, monitor_on, msg
from tests.api.helpers import auth, err, vessel_row


@pytest.fixture
def client(db: Session, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    yield from gateway_client(db, monkeypatch)


def _ip() -> str:
    # 203.0.113.0/24 (TEST-NET-3) counts as private in Python and the API refuses it: skip octet 113.
    n = uuid.uuid4().int
    third = n % 249
    return f"203.0.{third + (third >= 113)}.{n // 249 % 250 + 1}"


def test_admin_registers_vessel_ips_and_registry_follows(client: TestClient, db: Session) -> None:
    admin = auth(db, "ADMIN")
    v = vessel_row(db)
    ip1, ip2 = _ip(), _ip()
    r = client.put(f"/v1/gateway/vessels/{v}", json={"status": "ACTIVE", "ips": [ip1, ip2]},
                   headers=admin)  # fmt: skip
    assert r.status_code == 200, r.json()
    assert r.json()["data"]["status"] == "ACTIVE" and sorted(r.json()["data"]["ips"]) == sorted(
        [ip1, ip2]
    )
    code = r.json()["data"]["code"]
    reg = client.get("/v1/ingest/registry", headers=AUTH).json()["data"]
    assert sorted(
        next(x for x in reg["vessels"] if x["vessel_code"] == code)["allowed_public_ips"]
    ) == sorted([ip1, ip2])
    # replace the list; inactive vessel disappears from the registry
    r = client.put(
        f"/v1/gateway/vessels/{v}", json={"status": "INACTIVE", "ips": [ip2]}, headers=admin
    )
    assert r.json()["data"]["ips"] == [ip2]
    reg = client.get("/v1/ingest/registry", headers=AUTH).json()["data"]
    assert code not in {x["vessel_code"] for x in reg["vessels"]}
    audit = db.execute(text("SELECT count(*) FROM audit_events WHERE action = 'GATEWAY_VESSEL_SET' "
                            "AND entity_id = :v"), {"v": v}).scalar()  # fmt: skip
    assert audit == 2


@pytest.mark.parametrize(
    ("ips", "status"),
    [(["x.y"], "ACTIVE"), (["10.0.0.1"], "ACTIVE"), (["127.0.0.1"], "ACTIVE"), ([], "ACTIVE"),
     (["203.0.113.9", "203.0.113.9"], "ACTIVE")],
)  # fmt: skip
def test_vessel_ip_validation(client: TestClient, db: Session, ips: list[str], status: str) -> None:
    r = client.put(f"/v1/gateway/vessels/{vessel_row(db)}", json={"status": status, "ips": ips},
                   headers=auth(db, "ADMIN"))  # fmt: skip
    assert err(r) == (422, "VALIDATION_ERROR")


def test_ip_of_another_vessel_conflicts(client: TestClient, db: Session) -> None:
    admin, ip = auth(db, "ADMIN"), _ip()
    client.put(
        f"/v1/gateway/vessels/{vessel_row(db)}",
        json={"status": "ACTIVE", "ips": [ip]},
        headers=admin,
    )
    r = client.put(f"/v1/gateway/vessels/{vessel_row(db)}", json={"status": "ACTIVE", "ips": [ip]},
                   headers=admin)  # fmt: skip
    assert err(r) == (409, "CONFLICT")


def test_admin_allows_and_blocks_monitor(client: TestClient, db: Session) -> None:
    admin = auth(db, "ADMIN")
    s = monitor_on(db, gateway=False)
    rows = client.get("/v1/gateway/devices", headers=admin).json()["data"]
    row = next(x for x in rows if x["external_id"] == s["ext"])
    assert row["status"] is None and row["vessel_id"] is not None and row["vessel_name"] is not None
    r = client.put(f"/v1/gateway/devices/{s['dev']}", json={"status": "ACTIVE", "max_msg_per_min": 60},
                   headers=admin)  # fmt: skip
    assert (r.json()["data"]["status"], r.json()["data"]["max_msg_per_min"]) == ("ACTIVE", 60)
    assert client.post("/v1/ingest/monitor", json=msg(s), headers=AUTH).status_code == 200
    client.put(f"/v1/gateway/devices/{s['dev']}", json={"status": "INACTIVE"}, headers=admin)
    assert err(client.post("/v1/ingest/monitor", json=msg(s, eid="MSG-2"), headers=AUTH)) == (
        422, "DEVICE_UNKNOWN")  # fmt: skip


def test_gps_device_cannot_be_a_gateway_monitor(client: TestClient, db: Session) -> None:
    gps = db.execute(text("INSERT INTO devices (vendor, model, type, external_id) VALUES "
                          "('X', 'T1', 'GPS', :x) RETURNING id"), {"x": f"G-{uuid.uuid4().hex[:6]}"}).scalar()  # fmt: skip
    r = client.put(
        f"/v1/gateway/devices/{gps}", json={"status": "ACTIVE"}, headers=auth(db, "ADMIN")
    )
    assert err(r) == (422, "VALIDATION_ERROR")


def test_measure_code_map_crud(client: TestClient, db: Session) -> None:
    admin = auth(db, "ADMIN")
    db.execute(text("INSERT INTO ref_codes (code_group, code, label, sort_order) VALUES "
                    "('MEASURE', 'PAIN', 'Nyeri', 1) ON CONFLICT DO NOTHING"))  # fmt: skip
    r = client.put("/v1/gateway/measure-codes/CONTEC-147842", json={"measure_code": "PAIN", "unit": "/min"},
                   headers=admin)  # fmt: skip
    assert r.json()["data"] == {
        "source_code": "CONTEC-147842",
        "measure_code": "PAIN",
        "unit": "/min",
    }
    assert any(c["source_code"] == "CONTEC-147842"
               for c in client.get("/v1/gateway/measure-codes", headers=admin).json()["data"])  # fmt: skip
    two = client.put(
        "/v1/gateway/measure-codes/PVC",
        json={"measure_code": "PAIN", "unit": "/min"},
        headers=admin,
    )
    assert err(two) == (409, "CONFLICT")  # one Contec code per measure (PVC must not become HR)
    bad = client.put(
        "/v1/gateway/measure-codes/X", json={"measure_code": "NOPE", "unit": "x"}, headers=admin
    )
    assert err(bad) == (422, "VALIDATION_ERROR")
    assert (
        client.delete("/v1/gateway/measure-codes/CONTEC-147842", headers=admin).status_code == 200
    )
    assert err(client.delete("/v1/gateway/measure-codes/CONTEC-147842", headers=admin)) == (
        404,
        "NOT_FOUND",
    )


def test_real_contec_code_maps_to_hr_on_a_fresh_database(client: TestClient, db: Session) -> None:
    """019: the LOINC example rows are gone, so HR is free for the code the monitor really sends."""
    db.execute(text("INSERT INTO ref_codes (code_group, code, label, sort_order) VALUES "
                    "('MEASURE', 'HR', 'Nadi', 1) ON CONFLICT DO NOTHING"))  # fmt: skip
    loinc = db.execute(text("SELECT count(*) FROM measure_code_map WHERE source_code = '8867-4'"))
    assert loinc.scalar() == 0
    r = client.put("/v1/gateway/measure-codes/1", json={"measure_code": "HR", "unit": "bpm"},
                   headers=auth(db, "ADMIN"))  # fmt: skip
    assert r.status_code == 200, r.json()


def test_review_shows_metadata_and_rejections(client: TestClient, db: Session) -> None:
    s = monitor_on(db)
    u = {"code": "99999-9", "name": "PVCs", "unit": "bpm", "type": "NM"}
    body = msg(s, unmapped_codes=["99999-9"], unmapped=[u])
    assert client.post("/v1/ingest/monitor", json=body, headers=AUTH).status_code == 200
    client.post("/v1/ingest/monitor", json=msg(s, eid="MSG-OK"), headers=AUTH)
    rej: dict[str, Any] = {
        "gateway_id": "GW-01", "reason": "UNKNOWN_DEVICE", "device_external_id": "CMS-NEW",
        "source_event_id": "MSG-9", "sender_ip": "203.0.113.45", "vessel_code": "VSL-003",
        "received_at": "2026-12-11T06:16:03Z",
    }  # fmt: skip
    for _ in range(2):  # resent refusal = one row
        assert client.post("/v1/ingest/rejections", json=rej, headers=AUTH).status_code == 200
    items = client.get("/v1/gateway/review", headers=auth(db, "ADMIN")).json()["data"]
    acc = next(i for i in items if i["device_external_id"] == s["ext"])
    assert (acc["kind"], acc["readings"], acc["unmapped_codes"]) == ("ACCEPTED", 2, ["99999-9"])
    assert "value" not in str(acc) and "112" not in str(acc.values())  # no vitals (rule 3)
    assert acc["unmapped"] == [u]
    assert [i["kind"] for i in items if i["device_external_id"] == "CMS-NEW"] == ["UNKNOWN_DEVICE"]

    def get(**params: str) -> tuple[list[str], int]:
        r = client.get("/v1/gateway/review", params=params, headers=auth(db, "ADMIN")).json()
        return sorted(i["source_event_id"] for i in r["data"]), r["meta"]["total"]

    assert get(q=s["ext"].lower(), kind="ACCEPTED") == (["MSG-1", "MSG-OK"], 2)  # search accepted
    assert get(q="99999", kind="UNMAPPED") == (["MSG-1"], 1)
    assert get(q="cms-new") == (["MSG-9"], 1)
    assert get(q="%") == ([], 0)  # MON-31: wildcard is literal
    assert get(q=s["ext"], kind="REJECTED") == ([], 0)


@pytest.mark.parametrize("role", ["ALARM_CENTER", "SITE_MEDIC", "DOCTOR", "VIEWER"])
def test_only_admin(client: TestClient, db: Session, role: str) -> None:
    h = auth(db, role, vessel_row(db))
    for path in ("/v1/gateway/vessels", "/v1/gateway/devices", "/v1/gateway/measure-codes",
                 "/v1/gateway/review"):  # fmt: skip
        assert err(client.get(path, headers=h))[0] == 403


def test_rejection_report_needs_gateway_token(client: TestClient) -> None:
    assert err(client.post("/v1/ingest/rejections", json={}, headers={})) == (
        401,
        "UNAUTHENTICATED",
    )
