"""Gateway ingest and the recording job on real PostgreSQL (docs/specs/VITAL_RECORDING.md VR-00,
VR-04, VR-06, VR-09..13): API key, dedup, last value per interval, gaps, late readings, idempotent
reruns, append-only observations."""

import hashlib
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.db import get_db
from app.main import create_app
from app.models.access import SYSTEM_USER_ID
from app.models.cases import Observation, VitalRecording
from app.services import vital_recording_service as svc
from tests.api.helpers import H, auth, err, make_case, vessel_row

KEY = "test-gateway-key"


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
def vessel(db: Session) -> uuid.UUID:
    return vessel_row(db)


@pytest.fixture
def monitor(db: Session, vessel: uuid.UUID) -> str:
    ext = f"M-{uuid.uuid4().hex[:6]}"
    dev = db.execute(
        text("INSERT INTO devices (vendor, model, type, external_id) "
             "VALUES ('Contec', 'CMS8000', 'MONITOR', :x) RETURNING id"), {"x": ext},
    ).scalar_one()  # fmt: skip
    db.execute(
        text("INSERT INTO device_assignments (device_id, vessel_id, installed_at) "
             "VALUES (:d, :v, now() - interval '1 day')"), {"d": dev, "v": vessel},
    )  # fmt: skip
    db.execute(
        text("INSERT INTO ref_codes (code_group, code, label, sort_order) VALUES "
             "('MEASURE', 'HR', 'Nadi', 1), ('MEASURE', 'SPO2', 'SpO2', 2) ON CONFLICT DO NOTHING")
    )  # fmt: skip
    return ext


def _send(
    client: TestClient, ext: str, at: datetime, msg: str, key: str | None = KEY, **values: float
) -> Any:
    body = {
        "vendor": "Contec", "external_id": ext, "source_event_id": msg,
        "measured_at": at.isoformat(),
        "values": [{"measure_code": k, "value": v} for k, v in values.items()],
    }  # fmt: skip
    return client.post(
        "/v1/ingest/monitor-readings", json=body, headers={"X-Api-Key": key} if key else {}
    )


@pytest.fixture
def recording(
    client: TestClient, db: Session, vessel: uuid.UUID, monitor: str
) -> tuple[VitalRecording, H]:
    """A 10-minute recording that started 5 minutes ago (moved back in the DB)."""
    alarm = auth(db, "ALARM_CENTER", vessel)
    cid = make_case(client, alarm, vessel, vessel_id=str(vessel), claim=True)["id"]
    dev = db.execute(text("SELECT id FROM devices WHERE external_id = :x"), {"x": monitor}).scalar()
    r = client.post(
        f"/v1/cases/{cid}/monitor-sessions", json={"device_id": str(dev)},
        headers=auth(db, "SITE_MEDIC", vessel),
    )  # fmt: skip
    assert r.status_code == 201, r.json()
    rid = client.post(
        f"/v1/cases/{cid}/vital-recordings", json={"duration_minutes": 10}, headers=alarm
    ).json()["data"]["id"]
    db.execute(
        text("UPDATE vital_recordings SET started_at = date_trunc('minute', now()) - interval "
             "'5 minutes', planned_end_at = date_trunc('minute', now()) + interval '5 minutes' "
             "WHERE id = :r"), {"r": rid},
    )  # fmt: skip
    rec = db.get(VitalRecording, uuid.UUID(rid), populate_existing=True)
    assert rec is not None
    return rec, alarm


def _case_of(db: Session, r: VitalRecording) -> Any:
    return db.execute(
        text("SELECT case_id FROM encounters WHERE id = :e"), {"e": r.encounter_id}
    ).scalar()


def _obs(db: Session, r: VitalRecording) -> list[Observation]:
    return list(
        db.scalars(
            select(Observation)
            .where(Observation.recording_id == r.id)
            .order_by(Observation.bucket_start, Observation.measure_code)
        )
    )


# ---------------------------------------------------------------- ingest


def test_ingest_needs_the_gateway_key(client: TestClient, monitor: str) -> None:
    now = datetime.now(UTC)
    assert err(_send(client, monitor, now, "m1", key=None, HR=80)) == (401, "UNAUTHENTICATED")
    assert err(_send(client, monitor, now, "m1", key="wrong", HR=80)) == (401, "UNAUTHENTICATED")


def test_ingest_dedups_a_resent_message(client: TestClient, monitor: str) -> None:
    now = datetime.now(UTC)
    first = _send(client, monitor, now, "m1", HR=80, SPO2=97)
    assert first.status_code == 200 and first.json()["data"]["stored"] == 2
    assert _send(client, monitor, now, "m1", HR=80, SPO2=97).json()["data"]["stored"] == 0


def test_ingest_rejects_unknown_device_future_time_and_unknown_measure(
    client: TestClient, monitor: str
) -> None:
    now = datetime.now(UTC)
    assert err(_send(client, "NOPE", now, "m1", HR=80)) == (422, "DEVICE_UNKNOWN")
    late = now + timedelta(hours=1)
    assert err(_send(client, monitor, late, "m2", HR=80)) == (422, "VALIDATION_ERROR")
    assert err(_send(client, monitor, now, "m3", XYZ=1)) == (422, "VALIDATION_ERROR")


# ---------------------------------------------------------------- recording job


def test_job_copies_last_value_per_interval_and_counts_gaps(
    client: TestClient, db: Session, monitor: str, recording: tuple[VitalRecording, H]
) -> None:
    r, _ = recording
    t0 = r.started_at
    _send(client, monitor, t0 + timedelta(seconds=5), "a", HR=80, SPO2=96)
    _send(client, monitor, t0 + timedelta(seconds=50), "b", HR=84)  # same minute: last one wins
    _send(client, monitor, t0 + timedelta(minutes=1, seconds=10), "c", HR=90)
    # minutes 2 and 3: monitor offline (gap); minute 4 has data
    _send(client, monitor, t0 + timedelta(minutes=4, seconds=1), "d", HR=88)
    _send(client, monitor, t0 - timedelta(seconds=1), "before", HR=50)  # before start: ignored

    svc.run_recordings(db, t0 + timedelta(minutes=5, seconds=30))  # fixed clock: no minute race
    rows = _obs(db, r)
    by = {(o.bucket_start, o.measure_code): o.value for o in rows}
    assert by[(t0, "HR")] == 84 and by[(t0, "SPO2")] == 96
    assert by[(t0 + timedelta(minutes=1), "HR")] == 90
    assert by[(t0 + timedelta(minutes=4), "HR")] == 88
    assert all(o.source_type == "DEVICE" and o.entered_by == SYSTEM_USER_ID for o in rows)
    assert 50 not in by.values()
    db.refresh(r)
    assert r.points_recorded == 3  # intervals with data, not values
    assert r.gap_intervals == 2  # minutes 2 and 3; minute 5 is still running


def test_job_is_idempotent_and_takes_late_readings(
    client: TestClient, db: Session, monitor: str, recording: tuple[VitalRecording, H]
) -> None:
    r, _ = recording
    t0 = r.started_at
    _send(client, monitor, t0 + timedelta(seconds=5), "a", HR=80)
    svc.run_recordings(db, datetime.now(UTC))
    svc.run_recordings(db, datetime.now(UTC))  # rerun: nothing new
    assert len(_obs(db, r)) == 1
    _send(client, monitor, t0 + timedelta(minutes=2, seconds=3), "late", HR=99)  # arrives late
    _send(client, monitor, t0 + timedelta(seconds=5), "a", HR=80)  # resent: no duplicate
    svc.run_recordings(db, datetime.now(UTC))
    assert [o.value for o in _obs(db, r)] == [80, 99]
    db.refresh(r)
    assert r.points_recorded == 2


def test_job_completes_at_planned_end_and_still_takes_late_readings(
    client: TestClient, db: Session, monitor: str, recording: tuple[VitalRecording, H]
) -> None:
    r, alarm = recording
    t0 = r.started_at
    _send(client, monitor, t0 + timedelta(minutes=9, seconds=30), "last", HR=70)
    svc.run_recordings(db, t0 + timedelta(minutes=11))  # job tick after the planned end
    db.refresh(r)
    assert r.status == "COMPLETED" and r.ended_at == r.planned_end_at
    _send(client, monitor, t0 + timedelta(minutes=3), "late", HR=75)  # inside the window, VR-10
    _send(client, monitor, t0 + timedelta(minutes=10, seconds=1), "after", HR=1)  # after the end
    svc.run_recordings(db, t0 + timedelta(minutes=12))
    values = [o.value for o in _obs(db, r)]
    assert values == [75, 70]
    db.refresh(r)
    assert r.points_recorded == 2 and r.gap_intervals == 8


def test_recorded_vitals_cannot_be_edited_or_deleted(
    client: TestClient, db: Session, monitor: str, recording: tuple[VitalRecording, H]
) -> None:
    r, _ = recording
    _send(client, monitor, r.started_at + timedelta(seconds=5), "a", HR=80)
    svc.run_recordings(db, datetime.now(UTC))
    for sql in ("UPDATE observations SET value = 1", "DELETE FROM observations"):
        with pytest.raises(DBAPIError), db.begin_nested():
            db.execute(text(f"{sql} WHERE recording_id = :r"), {"r": r.id})


# ---------------------------------------------------------------- reads: vitals and history


def test_observations_series_and_access(
    client: TestClient, db: Session, vessel: uuid.UUID, monitor: str,
    recording: tuple[VitalRecording, H],
) -> None:  # fmt: skip
    r, alarm = recording
    _send(client, monitor, r.started_at + timedelta(seconds=5), "a", HR=80, SPO2=96)
    svc.run_recordings(db, datetime.now(UTC))
    cid = _case_of(db, r)
    rows = client.get(f"/v1/cases/{cid}/observations", headers=alarm).json()["data"]
    assert [(o["measure_code"], o["value"]) for o in rows] == [("HR", "80"), ("SPO2", "96")]
    assert rows[0]["recording_id"] == str(r.id) and rows[0]["source_type"] == "DEVICE"
    before = {
        "from": (r.started_at - timedelta(days=1)).isoformat(),
        "to": r.started_at.isoformat(),
    }
    url = f"/v1/cases/{cid}/observations"
    assert client.get(url, params=before, headers=alarm).json()["data"] == []
    for role in ("ADMIN", "VIEWER"):
        assert err(client.get(url, headers=auth(db, role, vessel))) == (403, "FORBIDDEN_ROLE")
    audited = db.execute(
        text("SELECT count(*) FROM audit_events WHERE action = 'VIEW_VITALS' AND entity_id = :c"),
        {"c": cid},
    ).scalar()
    assert audited == 2  # the two allowed reads


def test_history_merges_events_work_log_and_recordings(
    client: TestClient, db: Session, vessel: uuid.UUID, recording: tuple[VitalRecording, H]
) -> None:
    r, alarm = recording
    cid = _case_of(db, r)
    items = client.get(f"/v1/cases/{cid}/history", headers=alarm).json()["data"]
    kinds = [i["kind"] for i in items]
    assert "RECORDING" in kinds and "MONITOR_SESSION" in kinds and "CASE_EVENT" in kinds
    assert [i["event_at"] for i in items] == sorted((i["event_at"] for i in items), reverse=True)
    rec = next(i for i in items if i["kind"] == "RECORDING")
    assert rec["status"] == "RUNNING" and rec["detail"].startswith("10 menit")
    only = client.get(f"/v1/cases/{cid}/history", params={"kind": "RECORDING"}, headers=alarm)
    assert [i["kind"] for i in only.json()["data"]] == ["RECORDING"]
    # Alarm Center reads the full history (K-3); Site Medic and PJ Klinik too; Viewer/Admin never.
    url = f"/v1/cases/{cid}/history"
    for role in ("SITE_MEDIC", "PJ_KLINIK"):
        assert client.get(url, headers=auth(db, role, vessel)).status_code == 200
    for role in ("ADMIN", "VIEWER"):
        assert err(client.get(url, headers=auth(db, role, vessel))) == (403, "FORBIDDEN_ROLE")
    assert db.execute(
        text("SELECT count(*) FROM audit_events WHERE action = 'VIEW_HISTORY' AND entity_id = :c"),
        {"c": cid},
    ).scalar() == 4  # fmt: skip


# ---------------------------------------------------------------- raw messages (Ingest Gateway)

RAW = {
    "source_ref": "CONTEC^BED1",
    "source_event_id": "RAW-1",
    "schema_version": "2.4",
    "source_ip": "203.0.113.10",
    "payload_raw": "MSH|^~\\&|CONTEC|BED1|||t||ORU^R01|RAW-1|P|2.4\rOBX|1|NM|SPO2||97\r",
}


def test_raw_store_and_resend(client: TestClient, db: Session) -> None:
    r1 = client.post("/v1/ingest/raw", json=RAW, headers={"X-Api-Key": KEY})
    r2 = client.post("/v1/ingest/raw", json=RAW, headers={"X-Api-Key": KEY})
    assert (r1.status_code, r1.json()["data"]) == (200, {"stored": True})
    assert r2.json()["data"] == {"stored": False}  # IG-06: resend is not a second row
    row = db.execute(
        text("SELECT host(source_ip), status, protocol FROM ingest_events "
             "WHERE source_event_id = 'RAW-1'")
    ).all()  # fmt: skip
    assert [tuple(x) for x in row] == [("203.0.113.10", "RECEIVED", "HL7_MLLP")]


@pytest.mark.parametrize("key", [None, "wrong"])
def test_raw_requires_gateway_key(client: TestClient, key: str | None) -> None:
    r = client.post("/v1/ingest/raw", json=RAW, headers={"X-Api-Key": key} if key else {})
    assert err(r) == (401, "UNAUTHENTICATED")


@pytest.mark.parametrize(
    "patch", [{"source_ip": "not-an-ip"}, {"source_event_id": ""}, {"extra": 1}]
)
def test_raw_validation(client: TestClient, patch: dict[str, Any]) -> None:
    r = client.post("/v1/ingest/raw", json=RAW | patch, headers={"X-Api-Key": KEY})
    assert err(r) == (422, "VALIDATION_ERROR")
