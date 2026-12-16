"""Monitor sessions and vital recordings on real PostgreSQL (docs/specs/VITAL_RECORDING.md):
who may record (Alarm Center any time, doctor only after ACCEPT), duration bounds, one running
recording, stop with reason, auto-stop when the session ends, auto-complete at planned end, and
the DB constraints behind them."""

import threading
import uuid
from collections.abc import Iterator
from datetime import datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from app.auth.deps import Principal
from app.core.db import get_db
from app.core.errors import AppError
from app.main import create_app
from app.models.access import SYSTEM_USER_ID, AuditEvent, User, UserRoleScope
from app.models.cases import CaseEvent, OutboxEvent
from app.services import vital_recording_service
from app.services.case_service import EventTime
from tests.api.helpers import H, auth, doctor, err, make_case, scope_row, vessel_row


@pytest.fixture
def client(db: Session) -> Iterator[TestClient]:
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
def monitor(db: Session, vessel: uuid.UUID) -> uuid.UUID:
    dev = db.execute(
        text("INSERT INTO devices (vendor, model, type, external_id) "
             "VALUES ('Contec', 'CMS8000', 'MONITOR', :x) RETURNING id"),
        {"x": f"M-{uuid.uuid4().hex[:6]}"},
    ).scalar_one()  # fmt: skip
    db.execute(
        text("INSERT INTO device_assignments (device_id, vessel_id, installed_at) "
             "VALUES (:d, :v, now() - interval '1 day')"), {"d": dev, "v": vessel},
    )  # fmt: skip
    did: uuid.UUID = dev
    return did


@pytest.fixture
def alarm(db: Session, vessel: uuid.UUID) -> H:
    return auth(db, "ALARM_CENTER", vessel)


@pytest.fixture
def medic(db: Session, vessel: uuid.UUID) -> H:
    return auth(db, "SITE_MEDIC", vessel)


@pytest.fixture
def case_id(client: TestClient, alarm: H, vessel: uuid.UUID) -> str:
    return str(make_case(client, alarm, vessel, vessel_id=str(vessel), claim=True)["id"])


def _session(client: TestClient, h: H, cid: str, device: uuid.UUID) -> Any:
    return client.post(
        f"/v1/cases/{cid}/monitor-sessions", json={"device_id": str(device)}, headers=h
    )


def _start(client: TestClient, h: H, cid: str, minutes: int = 60, **extra: Any) -> Any:
    return client.post(
        f"/v1/cases/{cid}/vital-recordings", json={"duration_minutes": minutes, **extra}, headers=h
    )


def _stop(client: TestClient, h: H, rid: str, reason: str | None = "Pasien dipindah") -> Any:
    body = {"reason": reason} if reason is not None else {}
    return client.post(f"/v1/vital-recordings/{rid}/stop", json=body, headers=h)


def _panel(client: TestClient, h: H, cid: str) -> dict[str, Any]:
    r = client.get(f"/v1/cases/{cid}/vital-panel", headers=h)
    assert r.status_code == 200, r.json()
    data: dict[str, Any] = r.json()["data"]
    return data


def _escalated_to(client: TestClient, alarm: H, cid: str, doc: uuid.UUID) -> str:
    r = client.post(
        f"/v1/cases/{cid}/actions",
        json={"action": "ESCALATE", "doctor_id": str(doc)},
        headers=alarm,
    )
    assert r.status_code == 200, r.json()
    rows = client.get(f"/v1/cases/{cid}/doctor-assignments", headers=alarm).json()["data"]
    aid: str = rows[-1]["id"]
    return aid


# ---------------------------------------------------------------- monitor session


def test_site_medic_confirms_monitor_creates_encounter_and_event(
    client: TestClient, db: Session, medic: H, alarm: H, case_id: str, monitor: uuid.UUID
) -> None:
    panel = _panel(client, alarm, case_id)
    assert panel["session"] is None and [m["id"] for m in panel["monitors"]] == [str(monitor)]
    assert panel["config"]["quick_options"] == [15, 30, 60, 120]

    r = _session(client, medic, case_id, monitor)
    assert r.status_code == 201, r.json()
    assert _panel(client, alarm, case_id)["session"]["device"]["id"] == str(monitor)
    events = [
        e["event_type"]
        for e in client.get(f"/v1/cases/{case_id}/events", headers=alarm).json()["data"]
    ]
    assert "MONITOR_SESSION_STARTED" in events
    # Confirming the same monitor again is harmless: same session back, no second event.
    again = _session(client, medic, case_id, monitor)
    assert again.status_code == 201 and again.json()["data"]["id"] == r.json()["data"]["id"]


def test_monitor_must_be_on_the_case_vessel(
    client: TestClient, db: Session, medic: H, case_id: str
) -> None:
    other = db.execute(
        text("INSERT INTO devices (vendor, model, type, external_id) "
             "VALUES ('Contec', 'X', 'MONITOR', 'ELSEWHERE') RETURNING id"),
    ).scalar_one()  # fmt: skip
    assert err(_session(client, medic, case_id, other)) == (422, "VALIDATION_ERROR")


def test_other_roles_cannot_confirm_monitor(
    client: TestClient, db: Session, vessel: uuid.UUID, case_id: str, monitor: uuid.UUID
) -> None:
    for role in ("PJ_KLINIK", "ADMIN", "VIEWER"):
        h = auth(db, role, vessel)
        assert err(_session(client, h, case_id, monitor)) == (403, "FORBIDDEN_ROLE")


def test_alarm_center_moves_active_monitor_to_another_case(
    client: TestClient, medic: H, alarm: H, vessel: uuid.UUID, case_id: str, monitor: uuid.UUID
) -> None:
    assert _session(client, medic, case_id, monitor).status_code == 201
    rid = _start(client, alarm, case_id).json()["data"]["id"]
    other = make_case(client, alarm, vessel, vessel_id=str(vessel), claim=True)
    # Panel of the other case says where the monitor is in use (banner).
    m = _panel(client, alarm, other["id"])["monitors"][0]
    assert m["in_use"] and m["active_case_id"] == case_id and m["recording_running"]
    # No blocker: the system finds the old case and ends it there.
    r = _session(client, alarm, other["id"], monitor)
    assert r.status_code == 201, r.json()
    assert _panel(client, alarm, other["id"])["session"]["device"]["id"] == str(monitor)
    old = _panel(client, alarm, case_id)
    assert old["session"] is None
    rec = next(x for x in old["recordings"] if x["id"] == rid)
    assert rec["status"] == "STOPPED"  # VR-08: recording stops with the moved session
    events = client.get(f"/v1/cases/{case_id}/events", headers=alarm).json()["data"]
    ended = [e for e in events if e["event_type"] == "MONITOR_SESSION_ENDED"]
    assert ended and other["case_no"] in (ended[-1]["reason"] or "")


def test_patient_on_another_monitor_gets_the_new_one(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID, case_id: str, monitor: uuid.UUID
) -> None:
    """B on monitor 2; AC puts monitor 1 (on A) onto B: A and B's old session both end."""
    dev2 = db.execute(
        text("INSERT INTO devices (vendor, model, type, external_id) "
             "VALUES ('Contec', 'X', 'MONITOR', :x) RETURNING id"), {"x": uuid.uuid4().hex},
    ).scalar_one()  # fmt: skip
    db.execute(
        text("INSERT INTO device_assignments (device_id, vessel_id, installed_at) "
             "VALUES (:d, :v, now() - interval '1 day')"), {"d": dev2, "v": vessel},
    )  # fmt: skip
    b = make_case(client, alarm, vessel, vessel_id=str(vessel), claim=True)["id"]
    assert _session(client, alarm, case_id, monitor).status_code == 201
    assert _session(client, alarm, b, dev2).status_code == 201
    r = _session(client, alarm, b, monitor)
    assert r.status_code == 201, r.json()
    assert _panel(client, alarm, b)["session"]["device"]["id"] == str(monitor)
    assert _panel(client, alarm, case_id)["session"] is None
    free = next(m for m in _panel(client, alarm, b)["monitors"] if m["id"] == str(dev2))
    assert free["in_use"] is False


def test_monitor_left_on_a_closed_case_is_released(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID, case_id: str, monitor: uuid.UUID
) -> None:
    assert _session(client, alarm, case_id, monitor).status_code == 201
    db.execute(
        text("UPDATE cases SET operational_status = 'CLOSED', workflow = 'CLOSED' WHERE id = :c"),
        {"c": case_id},
    )
    other = make_case(client, alarm, vessel, vessel_id=str(vessel), claim=True)["id"]
    assert _session(client, alarm, other, monitor).status_code == 201


# ---------------------------------------------------------------- who may record


def test_alarm_center_records_before_any_doctor_and_doctor_reads_it_after_assign(
    client: TestClient, db: Session, medic: H, alarm: H, case_id: str, monitor: uuid.UUID
) -> None:
    """User decision 9 Dec: Alarm Center may record first, so the history exists for the doctor."""
    assert err(_start(client, alarm, case_id)) == (422, "MONITOR_SESSION_REQUIRED")
    _session(client, medic, case_id, monitor)
    r = _start(client, alarm, case_id, 30, note="Pantau SpO2")
    assert r.status_code == 201, r.json()
    rec = r.json()["data"]
    assert rec["status"] == "RUNNING" and rec["started_role"] == "ALARM_CENTER"
    assert rec["interval_seconds"] == 60
    started = datetime.fromisoformat(rec["started_at"])
    assert datetime.fromisoformat(rec["planned_end_at"]) - started == timedelta(minutes=30)

    doc, dh = doctor(db)
    _escalated_to(client, alarm, case_id, doc)
    # ASSIGNED (not yet accepted) doctor already sees the running recording.
    rows = _panel(client, dh, case_id)["recordings"]
    assert [x["id"] for x in rows] == [rec["id"]] and rows[0]["status"] == "RUNNING"
    aid = rec["id"]
    assert (
        "VITAL_RECORDING_STARTED"
        in db.scalars(select(AuditEvent.action).where(AuditEvent.entity_id == uuid.UUID(aid))).all()
    )
    payloads = db.scalars(
        select(OutboxEvent.payload).where(OutboxEvent.aggregate_id == uuid.UUID(aid))
    ).all()
    assert payloads and "Pantau" not in str(payloads)  # ids only, never clinical text


def test_doctor_records_only_after_accepting(
    client: TestClient, db: Session, medic: H, alarm: H, case_id: str, monitor: uuid.UUID
) -> None:
    _session(client, medic, case_id, monitor)
    doc, dh = doctor(db)
    aid = _escalated_to(client, alarm, case_id, doc)
    assert err(_start(client, dh, case_id)) == (403, "NOT_ASSIGNED")  # ASSIGNED, not accepted

    r = client.post(f"/v1/doctor-assignments/{aid}/actions", json={"action": "ACCEPT"}, headers=dh)
    assert r.status_code == 200, r.json()
    r = _start(client, dh, case_id, 15)
    assert r.status_code == 201 and r.json()["data"]["started_role"] == "DOCTOR"

    other, oh = doctor(db, name="dr. Lain")  # never assigned: the case does not exist for them
    assert err(_start(client, oh, case_id)) == (404, "NOT_FOUND")


def test_other_roles_cannot_record(
    client: TestClient, db: Session, medic: H, vessel: uuid.UUID, case_id: str, monitor: uuid.UUID
) -> None:
    _session(client, medic, case_id, monitor)
    for role in ("SITE_MEDIC", "PJ_KLINIK", "ADMIN", "VIEWER"):
        assert err(_start(client, auth(db, role, vessel), case_id)) == (403, "FORBIDDEN_ROLE"), role


def test_admin_and_viewer_cannot_read_the_panel(
    client: TestClient, db: Session, vessel: uuid.UUID, case_id: str
) -> None:
    for role in ("ADMIN", "VIEWER"):
        r = client.get(f"/v1/cases/{case_id}/vital-panel", headers=auth(db, role, vessel))
        assert err(r) == (403, "FORBIDDEN_ROLE"), role


def test_alarm_center_out_of_scope_gets_404(
    client: TestClient, db: Session, medic: H, case_id: str, monitor: uuid.UUID
) -> None:
    _session(client, medic, case_id, monitor)
    outsider = auth(db, "ALARM_CENTER", vessel_row(db))
    assert err(_start(client, outsider, case_id)) == (404, "NOT_FOUND")


# ---------------------------------------------------------------- rules


@pytest.mark.parametrize("minutes", [0, -5, 4, 241])
def test_duration_outside_bounds_is_422(
    client: TestClient, medic: H, alarm: H, case_id: str, monitor: uuid.UUID, minutes: int
) -> None:
    _session(client, medic, case_id, monitor)
    assert err(_start(client, alarm, case_id, minutes)) == (422, "DURATION_OUT_OF_RANGE")


def test_second_running_recording_is_409(
    client: TestClient, medic: H, alarm: H, case_id: str, monitor: uuid.UUID
) -> None:
    _session(client, medic, case_id, monitor)
    assert _start(client, alarm, case_id).status_code == 201
    assert err(_start(client, alarm, case_id)) == (409, "RECORDING_ACTIVE")


def test_stop_needs_reason_and_is_final(
    client: TestClient, medic: H, alarm: H, case_id: str, monitor: uuid.UUID
) -> None:
    _session(client, medic, case_id, monitor)
    rid = _start(client, alarm, case_id).json()["data"]["id"]
    assert err(_stop(client, alarm, rid, None)) == (422, "REASON_REQUIRED")
    assert err(_stop(client, alarm, rid, "  ")) == (422, "REASON_REQUIRED")
    r = _stop(client, alarm, rid)
    assert r.status_code == 200
    assert (
        r.json()["data"]["status"] == "STOPPED"
        and r.json()["data"]["stop_reason"] == "Pasien dipindah"
    )
    assert err(_stop(client, alarm, rid)) == (422, "INVALID_TRANSITION")
    assert _start(client, alarm, case_id).status_code == 201  # a new one may start after


def test_ending_the_session_auto_stops_the_recording(
    client: TestClient, medic: H, alarm: H, case_id: str, monitor: uuid.UUID
) -> None:
    sid = _session(client, medic, case_id, monitor).json()["data"]["id"]
    rid = _start(client, alarm, case_id).json()["data"]["id"]
    r = client.post(
        f"/v1/monitor-sessions/{sid}/end", json={"reason": "Monitor dilepas"}, headers=medic
    )
    assert r.status_code == 200, r.json()
    rec = next(x for x in _panel(client, alarm, case_id)["recordings"] if x["id"] == rid)
    assert rec["status"] == "STOPPED" and rec["stop_reason"] == "Sesi monitor diakhiri"
    assert _panel(client, alarm, case_id)["session"] is None
    assert err(_start(client, alarm, case_id)) == (422, "MONITOR_SESSION_REQUIRED")


def test_recording_completes_at_planned_end_by_the_system(
    client: TestClient, db: Session, medic: H, alarm: H, case_id: str, monitor: uuid.UUID
) -> None:
    _session(client, medic, case_id, monitor)
    rid = _start(client, alarm, case_id, 5).json()["data"]["id"]
    # Move the recording into the past (the CHECK keeps planned_end_at = started_at + duration).
    db.execute(
        text("UPDATE vital_recordings SET started_at = started_at - interval '10 minutes', "
             "planned_end_at = planned_end_at - interval '10 minutes' WHERE id = :r"), {"r": rid},
    )  # fmt: skip
    rec = _panel(client, alarm, case_id)["recordings"][0]
    assert rec["status"] == "COMPLETED" and rec["ended_at"] == rec["planned_end_at"]
    ev = db.scalars(
        select(CaseEvent).where(CaseEvent.event_type == "VITAL_RECORDING_COMPLETED")
        .where(CaseEvent.case_id == uuid.UUID(case_id))
    ).one()  # fmt: skip
    assert ev.actor_id == SYSTEM_USER_ID and ev.time_source == "SYSTEM"
    assert err(_stop(client, alarm, rid)) == (422, "INVALID_TRANSITION")


def test_system_user_cannot_log_in_and_is_hidden_from_admin(
    client: TestClient, db: Session
) -> None:
    r = client.post("/v1/auth/login", json={"username": "system", "password": "!"})
    assert r.status_code == 401
    users = client.get("/v1/users", headers=auth(db, "ADMIN")).json()["data"]
    assert "system" not in [u["username"] for u in users]


# ---------------------------------------------------------------- DB constraints (rule 11)


def test_db_allows_one_running_recording_per_patient(
    client: TestClient, db: Session, medic: H, alarm: H, case_id: str, monitor: uuid.UUID
) -> None:
    _session(client, medic, case_id, monitor)
    _start(client, alarm, case_id)
    with pytest.raises(DBAPIError), db.begin_nested():
        db.execute(
            text("INSERT INTO vital_recordings (encounter_id, monitor_session_id, "
                 "duration_minutes, interval_seconds, started_at, planned_end_at, started_by, "
                 "started_role) SELECT encounter_id, monitor_session_id, 10, 60, now(), "
                 "now() + interval '10 min', started_by, 'ALARM_CENTER' "
                 "FROM vital_recordings LIMIT 1"),
        )  # fmt: skip


def test_db_requires_reason_when_stopped(
    client: TestClient, db: Session, medic: H, alarm: H, case_id: str, monitor: uuid.UUID
) -> None:
    _session(client, medic, case_id, monitor)
    rid = _start(client, alarm, case_id).json()["data"]["id"]
    with pytest.raises(DBAPIError), db.begin_nested():
        db.execute(
            text("UPDATE vital_recordings SET status = 'STOPPED', ended_at = now(), "
                 "stopped_by = started_by WHERE id = :r"), {"r": rid},
        )  # fmt: skip


# ---------------------------------------------------------------- concurrency (real commits)


def test_two_users_pressing_start_at_once_leave_one_recording(engine: Engine) -> None:
    """VR-UAT-06: both pass the "nothing running" check; case lock + unique index let one win."""
    with engine.begin() as c:
        v = vessel_row(c)
        ops = [scope_row(c, "ALARM_CENTER", v) for _ in range(2)]
        dev = c.execute(
            text("INSERT INTO devices (vendor, model, type, external_id) "
                 "VALUES ('Contec', 'X', 'MONITOR', :x) RETURNING id"), {"x": uuid.uuid4().hex},
        ).scalar_one()  # fmt: skip
        c.execute(
            text("INSERT INTO device_assignments (device_id, vessel_id, installed_at) "
                 "VALUES (:d, :v, now() - interval '1 day')"), {"d": dev, "v": v},
        )  # fmt: skip
        cid = c.execute(
            text("INSERT INTO cases (vessel_id, operational_status, workflow, pic_user_id, "
                 "created_by, submitted_at) VALUES (:v, 'ASSIGNED', 'ALARM_REVIEW', :u, :u, now()) "
                 "RETURNING id"), {"v": v, "u": ops[0][0]},
        ).scalar_one()  # fmt: skip
        pid = c.execute(
            text("INSERT INTO patients (full_name, created_by) VALUES ('[P]', :u) RETURNING id"),
            {"u": ops[0][0]},
        ).scalar_one()
        enc = c.execute(
            text("INSERT INTO encounters (case_id, patient_id) VALUES (:c, :p) RETURNING id"),
            {"c": cid, "p": pid},
        ).scalar_one()
        c.execute(
            text("INSERT INTO monitor_sessions (encounter_id, device_id, started_at, time_source, "
                 "confirmed_by) VALUES (:e, :d, now(), 'SYSTEM', :u)"),
            {"e": enc, "d": dev, "u": ops[0][0]},
        )  # fmt: skip

    barrier = threading.Barrier(2)
    results: list[str] = []

    def go(op: tuple[uuid.UUID, uuid.UUID]) -> None:
        with Session(engine) as s:
            p = Principal(s.get_one(User, op[0]), uuid.uuid4(), s.get_one(UserRoleScope, op[1]))
            barrier.wait()
            try:
                vital_recording_service.start_recording(s, p, cid, 30, None)
                results.append("ok")
            except AppError as e:
                results.append(e.code)

    threads = [threading.Thread(target=go, args=(op,)) for op in ops]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == ["RECORDING_ACTIVE", "ok"]
    with engine.connect() as c:
        n = c.execute(
            text("SELECT count(*) FROM vital_recordings WHERE encounter_id = :e"), {"e": enc}
        ).scalar_one()
        ev = c.execute(
            text("SELECT count(*) FROM case_events WHERE case_id = :c "
                 "AND event_type = 'VITAL_RECORDING_STARTED'"), {"c": cid},
        ).scalar_one()  # fmt: skip
    assert n == 1 and ev == 1  # the loser wrote no event either


def test_two_opposite_moves_at_once_do_not_deadlock(engine: Engine) -> None:
    """A has monitor 1, B has monitor 2; one user moves 1 to B while another moves 2 to A.
    Cases are locked in id order, so one waits for the other instead of a deadlock abort."""
    with engine.begin() as c:
        v = vessel_row(c)
        ops = [scope_row(c, "ALARM_CENTER", v) for _ in range(2)]
        devs, cases = [], []
        for _ in range(2):
            d = c.execute(
                text("INSERT INTO devices (vendor, model, type, external_id) "
                     "VALUES ('Contec', 'X', 'MONITOR', :x) RETURNING id"), {"x": uuid.uuid4().hex},
            ).scalar_one()  # fmt: skip
            c.execute(
                text("INSERT INTO device_assignments (device_id, vessel_id, installed_at) "
                     "VALUES (:d, :v, now() - interval '1 day')"), {"d": d, "v": v},
            )  # fmt: skip
            cid = c.execute(
                text("INSERT INTO cases (vessel_id, operational_status, workflow, pic_user_id, "
                     "created_by, submitted_at) VALUES (:v, 'ASSIGNED', 'ALARM_REVIEW', :u, :u, "
                     "now()) RETURNING id"), {"v": v, "u": ops[0][0]},
            ).scalar_one()  # fmt: skip
            pid = c.execute(
                text(
                    "INSERT INTO patients (full_name, created_by) VALUES ('[P]', :u) RETURNING id"
                ),
                {"u": ops[0][0]},
            ).scalar_one()
            enc = c.execute(
                text("INSERT INTO encounters (case_id, patient_id) VALUES (:c, :p) RETURNING id"),
                {"c": cid, "p": pid},
            ).scalar_one()
            c.execute(
                text("INSERT INTO monitor_sessions (encounter_id, device_id, started_at, "
                     "time_source, confirmed_by) VALUES (:e, :d, now(), 'SYSTEM', :u)"),
                {"e": enc, "d": d, "u": ops[0][0]},
            )  # fmt: skip
            devs.append(d)
            cases.append(cid)

    barrier = threading.Barrier(2)
    results: list[str] = []

    def go(op: tuple[uuid.UUID, uuid.UUID], target: uuid.UUID, dev: uuid.UUID) -> None:
        with Session(engine) as s:
            p = Principal(s.get_one(User, op[0]), uuid.uuid4(), s.get_one(UserRoleScope, op[1]))
            when = EventTime(datetime.now().astimezone(), "SYSTEM")
            barrier.wait()
            try:
                vital_recording_service.start_session(s, p, target, dev, when)
                results.append("ok")
            except AppError as e:
                results.append(e.code)

    jobs = [(ops[0], cases[1], devs[0]), (ops[1], cases[0], devs[1])]
    threads = [threading.Thread(target=go, args=j) for j in jobs]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert results == ["ok", "ok"]  # one waited for the other, no deadlock abort
    with engine.connect() as c:
        active = c.execute(
            text("SELECT count(*) FROM monitor_sessions WHERE ended_at IS NULL "
                 "AND device_id = ANY(:d)"), {"d": devs},
        ).scalar_one()  # fmt: skip
    assert active == 2  # monitor 1 on B, monitor 2 on A
