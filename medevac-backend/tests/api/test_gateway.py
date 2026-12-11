"""Contec gateway API on real PostgreSQL (docs/specs/GATEWAY_CONTEC.md C1-C8, GW-05):
registry, ingest + dedup, placement at measured time, vessel mismatch, token. Synthetic data."""

import hashlib
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.db import get_db
from app.main import create_app
from tests.api.helpers import err, vessel_row

KEY = "test-gateway-key"
AUTH = {"Authorization": f"Bearer {KEY}"}
NOW = datetime.now(UTC).replace(microsecond=0)


@pytest.fixture
def client(db: Session, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    monkeypatch.setattr(
        settings, "gateway_api_key_sha256", hashlib.sha256(KEY.encode()).hexdigest()
    )
    app = create_app()

    def _db() -> Iterator[Session]:
        yield db

    app.dependency_overrides[get_db] = _db
    with TestClient(app) as c:
        yield c


@pytest.fixture
def setup(db: Session) -> dict[str, Any]:
    """Vessel with two gateway IPs and one gateway monitor placed there a day ago."""
    vessel = vessel_row(db)
    code = db.execute(text("SELECT code FROM vessels WHERE id = :v"), {"v": vessel}).scalar()
    db.execute(text("INSERT INTO gateway_vessels (vessel_id) VALUES (:v)"), {"v": vessel})
    n = uuid.uuid4().int
    db.execute(
        text("INSERT INTO gateway_vessel_ips (ip, vessel_id) VALUES (:a, :v), (:b, :v)"),
        {
            "a": f"10.{n % 250}.{n // 250 % 250}.1",
            "b": f"10.{n % 250}.{n // 250 % 250}.2",
            "v": vessel,
        },
    )
    ext = f"CMS-{uuid.uuid4().hex[:6]}"
    dev = db.execute(
        text("INSERT INTO devices (vendor, model, type, external_id) "
             "VALUES ('Contec', 'CMS8000', 'MONITOR', :x) RETURNING id"), {"x": ext},
    ).scalar_one()  # fmt: skip
    db.execute(text("INSERT INTO gateway_devices (device_id) VALUES (:d)"), {"d": dev})
    placement = db.execute(
        text("INSERT INTO device_assignments (device_id, vessel_id, installed_at) "
             "VALUES (:d, :v, now() - interval '1 day') RETURNING id"), {"d": dev, "v": vessel},
    ).scalar_one()  # fmt: skip
    db.execute(
        text("INSERT INTO ref_codes (code_group, code, label, sort_order) VALUES "
             "('MEASURE', 'HR', 'Nadi', 1), ('MEASURE', 'SPO2', 'SpO2', 2) ON CONFLICT DO NOTHING")
    )  # fmt: skip
    return {"vessel": vessel, "code": code, "ext": ext, "dev": dev, "placement": placement}


def msg(s: dict[str, Any], eid: str = "MSG-1", at: datetime = NOW, **kw: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "schema_version": "1.0", "source": "CONTEC_HL7", "gateway_id": "GW-01",
        "received_at": (NOW + timedelta(seconds=1)).isoformat(), "sender_ip": "203.0.113.45",
        "vessel_code": s["code"], "vessel_resolved_by": "PUBLIC_IP_AND_DEVICE_ID",
        "device_external_id": s["ext"], "device_model": "CMS8000", "source_event_id": eid,
        "message_type": "ORU^R01", "hl7_version": "2.3.1", "sent_at": NOW.isoformat(),
        "readings": [
            {"seq": 1, "measure_code": "HR", "source_code": "8867-4", "value": 112, "unit": "/min",
             "result_status": "F", "measured_at": at.isoformat()},
            {"seq": 2, "measure_code": "SPO2", "source_code": "59408-5", "value": 96, "unit": "%",
             "result_status": "F", "measured_at": at.isoformat()},
        ],
        "unmapped_codes": [], "raw_ref": f"gw-archive/{eid}.hl7", "raw_sha256": "0" * 64,
    }  # fmt: skip
    return body | kw


def test_registry(client: TestClient, setup: dict[str, Any]) -> None:
    r = client.get("/v1/ingest/registry", headers=AUTH)
    assert r.status_code == 200
    d = r.json()["data"]
    vessel = next(v for v in d["vessels"] if v["vessel_code"] == setup["code"])
    assert vessel["timezone"] == "Asia/Jakarta" and len(vessel["allowed_public_ips"]) == 2
    assert {"device_external_id": setup["ext"], "model": "CMS8000", "vessel_code": setup["code"],
            "max_msg_per_min": 120} in d["devices"]  # fmt: skip
    assert {"source": "CONTEC_HL7", "source_code": "8480-6", "measure_code": "BP_SYS",
            "unit": "mmHg"} in d["measure_codes"]  # fmt: skip


def test_registry_hides_inactive(client: TestClient, db: Session, setup: dict[str, Any]) -> None:
    db.execute(text("UPDATE gateway_devices SET status = 'INACTIVE' WHERE device_id = :d"),
               {"d": setup["dev"]})  # fmt: skip
    db.execute(text("UPDATE gateway_vessels SET status = 'INACTIVE' WHERE vessel_id = :v"),
               {"v": setup["vessel"]})  # fmt: skip
    d = client.get("/v1/ingest/registry", headers=AUTH).json()["data"]
    assert setup["code"] not in {v["vessel_code"] for v in d["vessels"]}
    assert setup["ext"] not in {x["device_external_id"] for x in d["devices"]}


def test_ingest_and_resend(client: TestClient, db: Session, setup: dict[str, Any]) -> None:
    r1 = client.post("/v1/ingest/monitor", json=msg(setup), headers=AUTH)
    assert r1.status_code == 200, r1.json()
    d1 = r1.json()["data"]
    assert d1 | {"ingest_event_id": None} == {
        "status": "accepted", "ingest_event_id": None, "duplicate": False, "readings_stored": 2,
        "device_assignment_id": str(setup["placement"]), "active_monitor_session_id": None,
    }  # fmt: skip
    for _ in range(2):  # GW-05: sent three times, one set of data
        d = client.post("/v1/ingest/monitor", json=msg(setup), headers=AUTH).json()["data"]
        assert (d["duplicate"], d["readings_stored"], d["ingest_event_id"]) == (
            True, 0, d1["ingest_event_id"])  # fmt: skip
    n = db.execute(
        text("SELECT count(*) FROM monitor_readings WHERE ingest_event_id = :e"),
        {"e": d1["ingest_event_id"]},
    ).scalar()
    assert n == 2
    skew = db.execute(text("SELECT clock_skew_seconds FROM ingest_events WHERE id = :e"),
                      {"e": d1["ingest_event_id"]}).scalar()  # fmt: skip
    assert skew == -1


def test_same_msh10_from_another_monitor_is_not_a_duplicate(
    client: TestClient, db: Session, setup: dict[str, Any]
) -> None:
    other = f"CMS-{uuid.uuid4().hex[:6]}"
    dev = db.execute(
        text("INSERT INTO devices (vendor, model, type, external_id) "
             "VALUES ('Contec', 'CMS8000', 'MONITOR', :x) RETURNING id"), {"x": other},
    ).scalar_one()  # fmt: skip
    db.execute(text("INSERT INTO gateway_devices (device_id) VALUES (:d)"), {"d": dev})
    db.execute(
        text("INSERT INTO device_assignments (device_id, vessel_id, installed_at) "
             "VALUES (:d, :v, now() - interval '1 day')"), {"d": dev, "v": setup["vessel"]},
    )  # fmt: skip
    client.post("/v1/ingest/monitor", json=msg(setup), headers=AUTH)
    d = client.post(
        "/v1/ingest/monitor", json=msg(setup, device_external_id=other), headers=AUTH
    ).json()["data"]
    assert (d["duplicate"], d["readings_stored"]) == (False, 2)


def test_active_monitor_session_is_returned(
    client: TestClient, db: Session, setup: dict[str, Any]
) -> None:
    user = db.execute(
        text("INSERT INTO users (username, full_name, password_hash) "
             "VALUES (:u, '[SM]', 'x') RETURNING id"), {"u": f"u-{uuid.uuid4().hex[:6]}"},
    ).scalar_one()  # fmt: skip
    case = db.execute(
        text("INSERT INTO cases (created_by, vessel_id) VALUES (:u, :v) RETURNING id"),
        {"u": user, "v": setup["vessel"]},
    ).scalar_one()
    pat = db.execute(text("INSERT INTO patients (full_name, created_by) VALUES ('[P]', :u) "
                          "RETURNING id"), {"u": user}).scalar_one()  # fmt: skip
    enc = db.execute(text("INSERT INTO encounters (case_id, patient_id) VALUES (:c, :p) "
                          "RETURNING id"), {"c": case, "p": pat}).scalar_one()  # fmt: skip
    sid = db.execute(
        text("INSERT INTO monitor_sessions (encounter_id, device_id, started_at, time_source, "
             "confirmed_by) VALUES (:e, :d, now(), 'SYSTEM', :u) RETURNING id"),
        {"e": enc, "d": setup["dev"], "u": user},
    ).scalar_one()  # fmt: skip
    d = client.post("/v1/ingest/monitor", json=msg(setup), headers=AUTH).json()["data"]
    assert d["active_monitor_session_id"] == str(sid)


def test_placement_at_measured_time(client: TestClient, db: Session, setup: dict[str, Any]) -> None:
    """C4: a reading measured before the monitor was placed on this vessel is refused."""
    early = NOW - timedelta(days=2)
    r = client.post("/v1/ingest/monitor", json=msg(setup, at=early), headers=AUTH)
    assert err(r) == (422, "DEVICE_VESSEL_MISMATCH")


def test_vessel_mismatch(client: TestClient, db: Session, setup: dict[str, Any]) -> None:
    other = vessel_row(db)
    code = db.execute(text("SELECT code FROM vessels WHERE id = :v"), {"v": other}).scalar()
    r = client.post("/v1/ingest/monitor", json=msg(setup, vessel_code=code), headers=AUTH)
    assert err(r) == (422, "DEVICE_VESSEL_MISMATCH")
    n = db.execute(text("SELECT count(*) FROM ingest_events WHERE device_id = :d"),
                   {"d": setup["dev"]}).scalar()  # fmt: skip
    assert n == 0


def test_unknown_or_inactive_device(client: TestClient, db: Session, setup: dict[str, Any]) -> None:
    r = client.post("/v1/ingest/monitor", json=msg(setup, device_external_id="CMS-NOPE"),
                    headers=AUTH)  # fmt: skip
    assert err(r) == (422, "DEVICE_UNKNOWN")
    db.execute(text("UPDATE gateway_devices SET status = 'INACTIVE' WHERE device_id = :d"),
               {"d": setup["dev"]})  # fmt: skip
    assert err(client.post("/v1/ingest/monitor", json=msg(setup), headers=AUTH)) == (
        422, "DEVICE_UNKNOWN")  # fmt: skip


def test_unknown_measure_code(client: TestClient, setup: dict[str, Any]) -> None:
    body = msg(setup)
    body["readings"][0]["measure_code"] = "NOPE"
    assert err(client.post("/v1/ingest/monitor", json=body, headers=AUTH)) == (
        422, "VALIDATION_ERROR")  # fmt: skip


def test_message_without_mapped_readings_is_kept(client: TestClient, setup: dict[str, Any]) -> None:
    """GW-09: only unmapped codes; the message is accepted with zero readings."""
    body = msg(setup, eid="MSG-UNMAPPED", readings=[], unmapped_codes=["99999-9"])
    d = client.post("/v1/ingest/monitor", json=body, headers=AUTH).json()["data"]
    assert (d["duplicate"], d["readings_stored"]) == (False, 0)


@pytest.mark.parametrize("headers", [{}, {"Authorization": "Bearer wrong"}, {"X-Api-Key": "wrong"}])
def test_token_required(client: TestClient, setup: dict[str, Any], headers: dict[str, str]) -> None:
    assert err(client.get("/v1/ingest/registry", headers=headers)) == (401, "UNAUTHENTICATED")
    assert err(client.post("/v1/ingest/monitor", json=msg(setup), headers=headers)) == (
        401, "UNAUTHENTICATED")  # fmt: skip


def test_x_api_key_still_accepted(client: TestClient, setup: dict[str, Any]) -> None:
    assert client.get("/v1/ingest/registry", headers={"X-Api-Key": KEY}).status_code == 200


@pytest.mark.parametrize(
    "patch", [{"schema_version": "2.0"}, {"sender_ip": "x"}, {"source_event_id": ""},
              {"raw_sha256": "zz"}]
)  # fmt: skip
def test_validation(client: TestClient, setup: dict[str, Any], patch: dict[str, Any]) -> None:
    assert err(client.post("/v1/ingest/monitor", json=msg(setup) | patch, headers=AUTH)) == (
        422, "VALIDATION_ERROR")  # fmt: skip
