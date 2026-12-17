"""Monitor data in Assessment (GATEWAY_CONTEC.md "Tampilan dan proses di Assessment", AS-01..AS-07):
feed states, preview only for the Site Medic, "Simpan vital ke assessment" without duplicates,
data before confirmation never in the record. Synthetic data."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.services import vital_recording_service as svc
from tests.api.gateway_helpers import AUTH, gateway_client, monitor_on, msg
from tests.api.helpers import H, auth, err, make_case


@pytest.fixture
def client(db: Session, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    yield from gateway_client(db, monkeypatch)


@pytest.fixture
def world(client: TestClient, db: Session) -> dict[str, Any]:
    s = monitor_on(db)
    alarm = auth(db, "ALARM_CENTER", s["vessel"])
    cid = make_case(client, alarm, s["vessel"], vessel_id=str(s["vessel"]), claim=True)["id"]
    return s | {"case": cid, "alarm": alarm, "sm": auth(db, "SITE_MEDIC", s["vessel"])}


def send(client: TestClient, s: dict[str, Any], eid: str, at: datetime, hr: int = 112) -> None:
    body = msg(s, eid=eid, at=at)
    body["readings"][0]["value"] = hr
    body["received_at"] = datetime.now(UTC).isoformat()
    assert client.post("/v1/ingest/monitor", json=body, headers=AUTH).status_code == 200


def feed(client: TestClient, w: dict[str, Any], h: H) -> dict[str, Any]:
    r = client.get(f"/v1/cases/{w['case']}/monitor-feed", headers=h)
    assert r.status_code == 200, r.json()
    data: dict[str, Any] = r.json()["data"]
    return data


def confirm(client: TestClient, w: dict[str, Any]) -> str:
    r = client.post(f"/v1/cases/{w['case']}/monitor-sessions", json={"device_id": str(w["dev"])},
                    headers=w["sm"])  # fmt: skip
    assert r.status_code == 201, r.json()
    sid: str = r.json()["data"]["id"]
    return sid


def test_state_1_no_data(client: TestClient, world: dict[str, Any]) -> None:
    assert feed(client, world, world["sm"]) | {"stale_after_seconds": 0} == {
        "state": "NO_DATA", "stale_after_seconds": 0, "session_id": None, "session_started_at": None, "monitors": []}  # fmt: skip


def test_state_2_preview_only_for_site_medic(client: TestClient, world: dict[str, Any]) -> None:
    """AS-04: before confirmation the values are a Site Medic preview, never for other roles."""
    send(client, world, "M-1", datetime.now(UTC) - timedelta(minutes=1))
    f = feed(client, world, world["sm"])
    assert f["state"] == "UNLINKED" and f["monitors"][0]["linked"] is False
    assert {v["measure_code"]: v["value"] for v in f["monitors"][0]["values"]} == {
        "HR": "112",
        "SPO2": "96",
    }
    other = feed(client, world, world["alarm"])
    assert (other["state"], other["monitors"]) == ("NO_DATA", [])


def test_state_3_linked_and_live_for_alarm_center(
    client: TestClient, world: dict[str, Any]
) -> None:
    """AS-01: confirmed monitor; Alarm Center sees the latest values live."""
    sid = confirm(client, world)
    send(client, world, "M-1", datetime.now(UTC))
    for h in (world["sm"], world["alarm"]):
        f = feed(client, world, h)
        assert (f["state"], f["session_id"], f["monitors"][0]["linked"]) == ("LINKED", sid, True)
        assert f["monitors"][0]["values"][0]["saved"] is None


def test_as02_as03_save_to_assessment_once(
    client: TestClient, db: Session, world: dict[str, Any]
) -> None:
    sid = confirm(client, world)
    send(client, world, "M-1", datetime.now(UTC))
    body = {"monitor_session_id": sid, "note": "Vital saat assessment awal"}
    r = client.post(f"/v1/cases/{world['case']}/import-monitor", json=body, headers=world["sm"])
    assert r.status_code == 201, r.json()
    assert (
        r.json()["data"]["observations_created"],
        r.json()["data"]["skipped_already_saved"],
    ) == (2, 0)
    again = client.post(f"/v1/cases/{world['case']}/import-monitor", json=body, headers=world["sm"])
    assert (
        again.json()["data"]["observations_created"],
        again.json()["data"]["skipped_already_saved"],
    ) == (0, 2)
    rows = db.execute(text(
        "SELECT o.source_type, o.monitor_reading_id IS NOT NULL, o.recording_id FROM observations o "
        "JOIN encounters e ON e.id = o.encounter_id WHERE e.case_id = :c"), {"c": world["case"]}).all()  # fmt: skip
    assert [tuple(r) for r in rows] == [("DEVICE", True, None)] * 2
    events = db.execute(text("SELECT event_type, data->>'count' FROM case_events WHERE case_id = :c "
                             "AND event_type = 'VITALS_IMPORTED'"), {"c": world["case"]}).all()  # fmt: skip
    assert [tuple(e) for e in events] == [("VITALS_IMPORTED", "2")]
    v = feed(client, world, world["sm"])["monitors"][0]["values"][0]
    assert v["saved"]["entered_by_name"]  # state 4: Tersimpan + who
    # a new reading = a new point in time: saved again
    send(client, world, "M-2", datetime.now(UTC) + timedelta(seconds=1), hr=100)
    third = client.post(f"/v1/cases/{world['case']}/import-monitor", json=body, headers=world["sm"])
    assert third.json()["data"]["observations_created"] == 2


def test_as04_data_before_confirmation_never_saved(
    client: TestClient, world: dict[str, Any]
) -> None:
    send(client, world, "M-OLD", datetime.now(UTC) - timedelta(minutes=2))
    sid = confirm(client, world)
    r = client.post(f"/v1/cases/{world['case']}/import-monitor", json={"monitor_session_id": sid},
                    headers=world["sm"])  # fmt: skip
    assert err(r) == (422, "NO_MONITOR_DATA")


def test_as05_stale(client: TestClient, db: Session, world: dict[str, Any]) -> None:
    confirm(client, world)
    send(client, world, "M-1", datetime.now(UTC))
    db.execute(text("UPDATE ingest_events SET received_at = now() - interval '20 minutes'"))
    db.execute(
        text("ALTER TABLE monitor_readings DISABLE TRIGGER trg_monitor_readings_append_only")
    )
    db.execute(text("UPDATE monitor_readings SET received_at = now() - interval '20 minutes' "
                    "WHERE device_id = :d"), {"d": world["dev"]})  # fmt: skip
    db.execute(text("ALTER TABLE monitor_readings ENABLE TRIGGER trg_monitor_readings_append_only"))
    assert feed(client, world, world["sm"])["state"] == "STALE"


def test_as06_end_session_back_to_unlinked(client: TestClient, world: dict[str, Any]) -> None:
    sid = confirm(client, world)
    send(client, world, "M-1", datetime.now(UTC))
    assert (
        client.post(f"/v1/monitor-sessions/{sid}/end", json={}, headers=world["sm"]).status_code
        == 200
    )
    assert feed(client, world, world["sm"])["state"] == "UNLINKED"
    assert feed(client, world, world["alarm"])["state"] == "NO_DATA"


def test_import_requires_the_active_session(client: TestClient, world: dict[str, Any]) -> None:
    r = client.post(f"/v1/cases/{world['case']}/import-monitor",
                    json={"monitor_session_id": "00000000-0000-0000-0000-000000000000"},
                    headers=world["sm"])  # fmt: skip
    assert err(r) == (422, "MONITOR_SESSION_REQUIRED")


@pytest.mark.parametrize("role", ["ALARM_CENTER", "DOCTOR", "VIEWER", "ADMIN"])
def test_import_only_site_medic(
    client: TestClient, db: Session, world: dict[str, Any], role: str
) -> None:
    r = client.post(f"/v1/cases/{world['case']}/import-monitor",
                    json={"monitor_session_id": "00000000-0000-0000-0000-000000000000"},
                    headers=auth(db, role, world["vessel"]))  # fmt: skip
    assert err(r)[0] == 403


@pytest.mark.parametrize("role", ["VIEWER", "ADMIN"])
def test_feed_not_for_viewer_or_admin(
    client: TestClient, db: Session, world: dict[str, Any], role: str
) -> None:
    r = client.get(
        f"/v1/cases/{world['case']}/monitor-feed", headers=auth(db, role, world["vessel"])
    )
    assert err(r)[0] == 403


def test_reading_in_the_confirmation_second_counts(
    client: TestClient, world: dict[str, Any]
) -> None:
    """HL7 times are whole seconds; the session start has microseconds (seen in a browser run)."""
    sid = confirm(client, world)
    send(client, world, "M-SAME-SECOND", datetime.now(UTC).replace(microsecond=0))
    r = client.post(f"/v1/cases/{world['case']}/import-monitor", json={"monitor_session_id": sid},
                    headers=world["sm"])  # fmt: skip
    assert r.status_code == 201, r.json()


def wave(
    client: TestClient, s: dict[str, Any], eid: str, at: datetime, raw: bytes, rx: int = 0
) -> None:
    import base64

    body = msg(s, eid=eid, at=at, readings=[])
    body["received_at"] = (at + timedelta(seconds=rx)).isoformat()  # gateway receive time
    body["waveforms"] = [{"code": "15", "name": "Pleth", "measured_at": at.isoformat(),
                          "data": base64.b64encode(raw).decode()}]  # fmt: skip
    assert client.post("/v1/ingest/monitor", json=body, headers=AUTH).status_code == 200


def test_waveforms_only_for_the_linked_monitor_and_purged_after_retention(
    client: TestClient, db: Session, world: dict[str, Any]
) -> None:
    """Waveform follows the Live Monitor rule: nothing before a Site Medic confirms the monitor on the
    patient (no preview), then the raw samples of the last seconds. Clinical data: not Admin/Viewer."""
    import base64

    url = f"/v1/cases/{world['case']}/monitor-waveforms"
    wave(client, world, "W-0", datetime.now(UTC) - timedelta(seconds=3), bytes([1, 2, 3]))
    d = client.get(url, headers=world["alarm"]).json()["data"]
    assert (d["device_id"], d["packets"], d["calibrated"]) == (
        None,
        [],
        False,
    )  # not linked: no preview
    confirm(client, world)
    wave(client, world, "W-1", datetime.now(UTC) + timedelta(seconds=1), bytes([86, 85, 84]))
    d = client.get(url, headers=world["alarm"]).json()["data"]
    assert [(p["channel"], base64.b64decode(p["data"])) for p in d["packets"]] == [
        ("15", bytes([86, 85, 84]))
    ]
    # two packets with the same second (real monitor): they come back in the order they arrived
    same = datetime.now(UTC).replace(microsecond=0) + timedelta(seconds=2)
    wave(client, world, "W-3", same, bytes([12, 13]), rx=2)  # arrived second, sent first
    wave(client, world, "W-2", same, bytes([10, 11]), rx=1)
    d = client.get(url, headers=world["alarm"]).json()["data"]
    assert [list(base64.b64decode(p["data"])) for p in d["packets"][-2:]] == [[10, 11], [12, 13]]
    # monitor clock off by an hour (Contec +0800 on a WIB vessel): still drawn, it just arrived
    wave(client, world, "W-4", datetime.now(UTC) - timedelta(hours=1), bytes([7, 7]), rx=3600)
    d = client.get(url, headers=world["alarm"]).json()["data"]
    assert [7, 7] in [list(base64.b64decode(p["data"])) for p in d["packets"]]
    assert d["last_received_at"] is not None
    for role in ("VIEWER", "ADMIN"):
        assert err(client.get(url, headers=auth(db, role, world["vessel"])))[0] == 403
    db.execute(text("UPDATE monitor_waveforms SET received_at = now() - interval '25 hours'"))
    assert svc.purge_waveforms(db, datetime.now(UTC)) >= 1
    assert client.get(url, headers=world["alarm"]).json()["data"]["packets"] == []


def test_live_trend_needs_no_recording_and_writes_nothing(
    client: TestClient, db: Session, world: dict[str, Any]
) -> None:
    """The chart is live as soon as the monitor is confirmed on the patient: per-minute averages of
    the staging values. Nothing goes into the medical record (observations) without Mulai rekam or
    Simpan vital. Before confirmation: empty (no preview outside the Site Medic)."""
    url = f"/v1/cases/{world['case']}/monitor-trend"
    send(client, world, "T-0", datetime.now(UTC) - timedelta(seconds=30), hr=70)
    assert client.get(url, headers=world["alarm"]).json()["data"] == []  # not linked yet
    confirm(client, world)
    minute = datetime.now(UTC).replace(second=0, microsecond=0) + timedelta(minutes=1)
    send(client, world, "T-1", minute + timedelta(seconds=5), hr=80)
    send(client, world, "T-2", minute + timedelta(seconds=35), hr=90)
    rows = client.get(url, params={"to": (minute + timedelta(minutes=2)).isoformat()},
                      headers=world["alarm"]).json()["data"]  # fmt: skip
    hr = [r for r in rows if r["measure_code"] == "HR"]
    assert [(r["minute"][:16], float(r["value"])) for r in hr][-1] == (
        minute.isoformat()[:16], 85.0)  # fmt: skip
    obs = db.execute(text("SELECT count(*) FROM observations o JOIN encounters e ON e.id = o.encounter_id "
                          "WHERE e.case_id = :c"), {"c": world["case"]}).scalar()  # fmt: skip
    assert obs == 0  # live trend is not the medical record
    for role in ("VIEWER", "ADMIN"):
        assert err(client.get(url, headers=auth(db, role, world["vessel"])))[0] == 403


def test_waveforms_delivered_late_still_draw_and_report_the_delay(
    client: TestClient, db: Session, world: dict[str, Any]
) -> None:
    """A queue or a slow API can put the newest packet ~15 s behind the clock. The window ends at
    that packet, so the strip still has the last seconds, and the answer says when it arrived."""
    url = f"/v1/cases/{world['case']}/monitor-waveforms"
    confirm(client, world)
    for i in range(3):
        at = datetime.now(UTC) + timedelta(seconds=1)
        wave(client, world, f"L-{i}", at, bytes([i]), rx=0)
    db.execute(text("UPDATE monitor_sessions SET started_at = now() - interval '1 minute'"))
    # the same three packets as if they had reached the server 15, 14 and 13 s ago
    db.execute(text("UPDATE monitor_waveforms SET received_at = now() - (interval '15 seconds' "
                    "- (right(source_event_id, 1)::int * interval '1 second'))"))  # fmt: skip
    d = client.get(url, headers=world["alarm"]).json()["data"]
    assert len(d["packets"]) == 3
    lag = (datetime.now(UTC) - datetime.fromisoformat(d["last_received_at"])).total_seconds()
    assert 12 < lag < 20
    db.execute(text("UPDATE monitor_waveforms SET received_at = now() - interval '1 hour'"))
    d = client.get(url, headers=world["alarm"]).json()["data"]
    assert (d["packets"], d["last_received_at"]) == ([], None)  # older than the stale limit


def test_retention_keeps_saved_readings_and_stays_append_only(
    client: TestClient, db: Session, world: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    """MON-22: raw monitor data older than N days goes, except readings saved into observations;
    0 days deletes nothing; outside the job DELETE/UPDATE are still refused by the trigger."""
    sid = confirm(client, world)
    send(client, world, "OLD-SAVED", datetime.now(UTC))
    body = {"monitor_session_id": sid}
    r = client.post(f"/v1/cases/{world['case']}/import-monitor", json=body, headers=world["sm"])
    assert r.status_code == 201, r.json()
    send(client, world, "OLD-RAW", datetime.now(UTC) + timedelta(seconds=1))
    send(client, world, "NEW", datetime.now(UTC) + timedelta(seconds=2))
    db.execute(
        text("ALTER TABLE monitor_readings DISABLE TRIGGER trg_monitor_readings_append_only")
    )
    db.execute(text("UPDATE monitor_readings SET received_at = now() - interval '40 days' "
                    "WHERE source_event_id LIKE 'OLD-%'"))  # fmt: skip
    db.execute(text("ALTER TABLE monitor_readings ENABLE TRIGGER trg_monitor_readings_append_only"))
    db.execute(text("UPDATE ingest_events SET received_at = now() - interval '40 days' "
                    "WHERE source_event_id LIKE 'OLD-%'"))  # fmt: skip
    db.execute(text(
        "INSERT INTO gateway_rejections (gateway_id, reason, device_external_id, source_event_id, "
        "sender_ip, received_at) VALUES ('GW-01', 'UNKNOWN_DEVICE', 'X', 'REJ-1', '203.0.113.9', "
        "now() - interval '40 days')"))  # fmt: skip

    def left() -> tuple[list[str], list[str], int]:
        q = "SELECT DISTINCT source_event_id FROM {} WHERE device_id = :d ORDER BY 1"
        return (
            list(db.execute(text(q.format("monitor_readings")), {"d": world["dev"]}).scalars()),
            list(db.execute(text(q.format("ingest_events")), {"d": world["dev"]}).scalars()),
            db.execute(text("SELECT count(*) FROM gateway_rejections WHERE source_event_id = 'REJ-1'")).scalar_one(),
        )  # fmt: skip

    before = left()
    monkeypatch.setattr(settings, "monitor_retention_days", 0)
    assert svc.purge_monitor_data(db, datetime.now(UTC)) == {}  # 0: keep forever
    assert left() == before
    monkeypatch.setattr(settings, "monitor_retention_days", 30)
    counts = svc.purge_monitor_data(db, datetime.now(UTC))
    assert counts == {"readings": 2, "messages": 1, "rejections": 1}  # OLD-RAW: HR + SPO2
    assert left() == (["NEW", "OLD-SAVED"], ["NEW", "OLD-SAVED"], 0)
    saved = db.execute(text("SELECT count(*) FROM observations o JOIN monitor_readings r "
                            "ON r.id = o.monitor_reading_id")).scalar_one()  # fmt: skip
    assert saved == 2  # the record keeps its origin
    for sql in ("DELETE FROM monitor_readings WHERE source_event_id = 'NEW'",
                "UPDATE monitor_readings SET value = 0"):  # fmt: skip
        with pytest.raises(DBAPIError, match="append-only"), db.begin_nested():
            db.execute(text(sql))
