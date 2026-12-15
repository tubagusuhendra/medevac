"""Contec gateway API on real PostgreSQL (docs/specs/GATEWAY_CONTEC.md C1-C8, GW-05):
registry, ingest + dedup, placement at measured time, vessel mismatch, token. Synthetic data."""

import uuid
from collections.abc import Iterator
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import Session

from tests.api.gateway_helpers import AUTH, KEY, NOW, gateway_client, monitor_on, msg
from tests.api.helpers import err, vessel_row


@pytest.fixture
def client(db: Session, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    yield from gateway_client(db, monkeypatch)


@pytest.fixture
def setup(db: Session) -> dict[str, Any]:
    return monitor_on(db)


def test_registry(client: TestClient, db: Session, setup: dict[str, Any]) -> None:
    # No seeded map since 019: the registry carries whatever the admin mapped.
    db.execute(text("INSERT INTO measure_code_map VALUES ('CONTEC_HL7', '24', 'BP_SYS', 'mmHg') "
                    "ON CONFLICT DO NOTHING"))  # fmt: skip
    r = client.get("/v1/ingest/registry", headers=AUTH)
    assert r.status_code == 200
    d = r.json()["data"]
    vessel = next(v for v in d["vessels"] if v["vessel_code"] == setup["code"])
    assert vessel["timezone"] == "Asia/Jakarta" and len(vessel["allowed_public_ips"]) == 2
    assert {"device_external_id": setup["ext"], "model": "CMS8000", "vessel_code": setup["code"],
            "max_msg_per_min": 120} in d["devices"]  # fmt: skip
    assert {"source": "CONTEC_HL7", "source_code": "24", "measure_code": "BP_SYS",
            "unit": "mmHg"} in d["measure_codes"]  # fmt: skip


def test_registry_hides_inactive(client: TestClient, db: Session, setup: dict[str, Any]) -> None:
    db.execute(text("UPDATE gateway_devices SET status = 'INACTIVE' WHERE device_id = :d"),
               {"d": setup["dev"]})  # fmt: skip
    db.execute(text("UPDATE gateway_vessels SET status = 'INACTIVE' WHERE vessel_id = :v"),
               {"v": setup["vessel"]})  # fmt: skip
    d = client.get("/v1/ingest/registry", headers=AUTH).json()["data"]
    assert setup["code"] not in {v["vessel_code"] for v in d["vessels"]}
    assert setup["ext"] not in {x["device_external_id"] for x in d["devices"]}


def test_registry_hides_monitor_of_inactive_vessel(
    client: TestClient, db: Session, setup: dict[str, Any]
) -> None:
    """MON-24: an ACTIVE monitor on an INACTIVE vessel is not served (INGEST_TRUST_DEVICE_ID)."""
    db.execute(text("UPDATE gateway_vessels SET status = 'INACTIVE' WHERE vessel_id = :v"),
               {"v": setup["vessel"]})  # fmt: skip
    d = client.get("/v1/ingest/registry", headers=AUTH).json()["data"]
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
    """C4: readings measured before the monitor was placed on this vessel are not stored. All of
    them: the message is refused. Some (an old NIBP time): the rest is stored, the old ones noted."""
    early = NOW - timedelta(days=2)
    r = client.post("/v1/ingest/monitor", json=msg(setup, at=early), headers=AUTH)
    assert err(r) == (422, "DEVICE_VESSEL_MISMATCH")
    body = msg(setup, eid="MSG-MIX")
    body["readings"][1]["measured_at"] = early.isoformat()  # SPO2 measured before placement
    r = client.post("/v1/ingest/monitor", json=body, headers=AUTH)
    assert r.json()["data"]["readings_stored"] == 1
    skipped = db.execute(
        text("SELECT unmapped FROM ingest_events WHERE source_event_id = 'MSG-MIX'")
    )
    [u] = skipped.scalar_one()
    assert (u["code"], u["type"]) == ("SPO2", "SKIPPED") and "value" not in u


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


def test_waveform_stored_dropped_outside_placement_and_read_back(
    client: TestClient, db: Session, setup: dict[str, Any]
) -> None:
    """Waveform packets: stored per channel (raw bytes), skipped outside the placement, resent = no
    duplicate. The message is accepted with no readings at all (waveform-only is normal for Contec)."""
    import base64

    raw = bytes([86, 86, 85, 84, 80, 70, 60])
    ok_pkt = {"code": "15", "name": "Pleth", "measured_at": NOW.isoformat(),
              "data": base64.b64encode(raw).decode()}  # fmt: skip
    old = {
        **ok_pkt,
        "code": "14",
        "name": "RESP",
        "measured_at": (NOW - timedelta(days=2)).isoformat(),
    }
    body = msg(setup, eid="MSG-WAVE", readings=[], waveforms=[ok_pkt, old])
    assert client.post("/v1/ingest/monitor", json=body, headers=AUTH).status_code == 200
    client.post("/v1/ingest/monitor", json=body, headers=AUTH)  # resend: one message, one packet
    rows = db.execute(text("SELECT channel, label, data FROM monitor_waveforms WHERE device_id = :d"),
                      {"d": setup["dev"]}).all()  # fmt: skip
    assert [(r[0], r[1], bytes(r[2])) for r in rows] == [("15", "Pleth", raw)]
    bad = {**ok_pkt, "data": "not base64!"}
    r = client.post(
        "/v1/ingest/monitor", json=msg(setup, eid="MSG-BAD", waveforms=[bad]), headers=AUTH
    )
    assert err(r) == (422, "VALIDATION_ERROR")


def test_skipped_note_not_repeated(client: TestClient, db: Session, setup: dict[str, Any]) -> None:
    """MON-25: the same old reading repeated in the next message is noted only once."""
    early = (NOW - timedelta(days=2)).isoformat()
    for eid in ("MSG-R1", "MSG-R2"):
        body = msg(setup, eid=eid)
        body["readings"][1]["measured_at"] = early
        assert client.post("/v1/ingest/monitor", json=body, headers=AUTH).status_code == 200
    n = db.execute(
        text("SELECT jsonb_array_length(unmapped) FROM ingest_events "
             "WHERE source_event_id IN ('MSG-R1','MSG-R2') ORDER BY source_event_id")
    ).scalars().all()  # fmt: skip
    assert n == [1, 0]
