"""Intake + cases + actions on real PostgreSQL: state machine, scope, roles, CLAIM race."""

import re
import threading
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from app.auth.deps import Principal
from app.core.db import get_db
from app.core.errors import AppError
from app.domain.state_machines import CASE_TRANSITIONS, case_transition
from app.main import create_app
from app.models.access import AuditEvent, User, UserRoleScope
from app.models.cases import CaseEvent, OutboxEvent
from app.services import case_service
from app.services.case_service import ActionData, EventTime
from tests.api.helpers import H
from tests.api.helpers import auth as _auth
from tests.api.helpers import scope_row as _scope
from tests.api.helpers import vessel_row as _vessel


@pytest.fixture
def client(db: Session) -> Iterator[TestClient]:
    app = create_app()

    def _db() -> Iterator[Session]:
        yield db

    app.dependency_overrides[get_db] = _db
    with TestClient(app) as c:
        yield c


@pytest.fixture
def ref(db: Session) -> None:
    db.execute(text("INSERT INTO ref_codes (code_group, code, label) VALUES "
                    "('PRIORITY', 'RED', 'Merah'), ('PRIORITY', 'GREEN', 'Hijau') "
                    "ON CONFLICT DO NOTHING"))  # fmt: skip


@pytest.fixture
def vessel(db: Session) -> uuid.UUID:
    return _vessel(db)


@pytest.fixture
def alarm(db: Session) -> H:
    return _auth(db, "ALARM_CENTER")


def _intake(client: TestClient, h: H, **body: Any) -> dict[str, Any]:
    body.setdefault("channel", "PHONE")
    resp = client.post("/v1/intake-reports", json=body, headers=h)
    assert resp.status_code == 201, resp.json()
    data: dict[str, Any] = resp.json()["data"]
    return data


def _case(client: TestClient, h: H, vessel: uuid.UUID | None, **body: Any) -> dict[str, Any]:
    intake = _intake(client, h, vessel_id=str(vessel) if vessel else None)
    resp = client.post("/v1/cases", json={"intake_report_id": intake["id"], **body}, headers=h)
    assert resp.status_code == 201, resp.json()
    data: dict[str, Any] = resp.json()["data"]
    return data


def _act(client: TestClient, h: H, case_id: str, **body: Any) -> Any:
    return client.post(f"/v1/cases/{case_id}/actions", json=body, headers=h)


def _err(resp: Any) -> tuple[int, str]:
    return resp.status_code, resp.json()["error"]["code"]


# ---------------------------------------------------------------- state machine (unit)


def test_state_machine_rejects_unknown_pairs() -> None:
    assert case_transition("CLAIM", "AWAITING_PIC") == "IN_PROGRESS"
    assert ("CLAIM", "NEW_REPORT") not in CASE_TRANSITIONS
    with pytest.raises(AppError) as e:
        case_transition("CLOSE", "IN_PROGRESS")
    assert e.value.status == 422 and e.value.code == "INVALID_TRANSITION"


# ---------------------------------------------------------------- happy path


def test_full_lifecycle_writes_events_audit_outbox(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID, ref: None
) -> None:
    reported = datetime.now(UTC) - timedelta(minutes=10)
    intake = _intake(client, alarm, callback_phone="+62-000-1",
                     reported_at=reported.isoformat(), time_source="REPORTED")  # fmt: skip
    assert intake["time_source"] == "REPORTED" and intake["reported_at"] != intake["entered_at"]

    resp = client.post("/v1/cases", json={"intake_report_id": intake["id"]}, headers=alarm)
    case = resp.json()["data"]
    assert case["operational_status"] == "NEW_REPORT" and case["case_no"].startswith("MDS-")
    assert datetime.fromisoformat(case["reported_at"]) == reported
    assert case["created_at"].endswith("Z") or case["created_at"].endswith("+00:00")

    cid = case["id"]
    steps: list[dict[str, Any]] = [
        {"action": "VERIFY_VESSEL", "vessel_id": str(vessel)},
        {"action": "CLAIM"},
        {"action": "CHANGE_PRIORITY", "priority_code": "RED", "reason": "Memburuk"},
        {"action": "MARK_READY"},
        {"action": "RESUME", "reason": "Pasien kembali mengeluh"},
        {"action": "MARK_READY"},
        {"action": "CLOSE", "reason": "Selesai", "follow_up": "Kontrol di pelabuhan berikut"},
        {"action": "REOPEN", "reason": "Gejala muncul lagi"},
    ]
    for step in steps:
        r = _act(client, alarm, cid, **step)
        assert r.status_code == 200, (step, r.json())
    final = r.json()["data"]
    assert final["operational_status"] == "IN_PROGRESS" and final["priority_code"] == "RED"
    assert final["pic"] is not None and final["vessel"]["id"] == str(vessel)

    events = client.get(f"/v1/cases/{cid}/events", headers=alarm).json()["data"]
    assert [e["event_type"] for e in events] == ["CREATE"] + [s["action"] for s in steps]
    case_uuid = uuid.UUID(cid)
    audits = db.scalars(select(AuditEvent.action).where(AuditEvent.entity_id == case_uuid)).all()
    assert "CASE_CLAIM" in audits and "CASE_CLOSE" in audits
    outbox = db.scalars(select(OutboxEvent.event_type).where(OutboxEvent.aggregate_id == case_uuid))
    assert "case.claim" in outbox.all()


def test_create_case_with_vessel_and_claim(client: TestClient, alarm: H, vessel: uuid.UUID) -> None:
    case = _case(client, alarm, None, vessel_id=str(vessel), claim=True)
    assert case["operational_status"] == "IN_PROGRESS" and case["pic"] is not None


def test_event_at_separate_from_entered_at(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    case = _case(client, alarm, None, vessel_id=str(vessel))
    at = datetime.now(UTC) - timedelta(minutes=30)
    _act(client, alarm, case["id"], action="CLAIM", event_at=at.isoformat(),
         time_source="ESTIMATED")  # fmt: skip
    ev = db.scalar(select(CaseEvent).where(CaseEvent.event_type == "CLAIM",
                                           CaseEvent.case_id == uuid.UUID(case["id"])))  # fmt: skip
    assert ev is not None and ev.event_at == at and ev.time_source == "ESTIMATED"
    assert ev.entered_at > at


def test_future_event_at_rejected(client: TestClient, alarm: H, vessel: uuid.UUID) -> None:
    case = _case(client, alarm, None, vessel_id=str(vessel))
    future = (datetime.now(UTC) + timedelta(hours=1)).isoformat()
    assert _err(_act(client, alarm, case["id"], action="CLAIM", event_at=future)) == (
        422, "VALIDATION_ERROR",
    )  # fmt: skip


# ---------------------------------------------------------------- guards


def test_invalid_transition_and_reason_required(
    client: TestClient, alarm: H, vessel: uuid.UUID
) -> None:
    case = _case(client, alarm, None)
    assert _err(_act(client, alarm, case["id"], action="CLAIM")) == (422, "INVALID_TRANSITION")
    _act(client, alarm, case["id"], action="VERIFY_VESSEL", vessel_id=str(vessel))
    _act(client, alarm, case["id"], action="CLAIM")
    assert _err(_act(client, alarm, case["id"], action="TAKEOVER")) == (422, "REASON_REQUIRED")
    assert _err(_act(client, alarm, case["id"], action="CLOSE", reason="x")) == (
        422, "INVALID_TRANSITION",
    )  # fmt: skip


def test_claim_twice_is_409(client: TestClient, db: Session, vessel: uuid.UUID) -> None:
    a, b = _auth(db, "ALARM_CENTER"), _auth(db, "ALARM_CENTER")
    case = _case(client, a, None, vessel_id=str(vessel))
    assert _act(client, a, case["id"], action="CLAIM").status_code == 200
    assert _err(_act(client, b, case["id"], action="CLAIM")) == (409, "CASE_ALREADY_CLAIMED")


def test_takeover_moves_pic_and_mark_ready_only_by_pic(
    client: TestClient, db: Session, vessel: uuid.UUID
) -> None:
    a, b = _auth(db, "ALARM_CENTER"), _auth(db, "ALARM_CENTER")
    case = _case(client, a, None, vessel_id=str(vessel), claim=True)
    assert _err(_act(client, b, case["id"], action="MARK_READY")) == (403, "NOT_PIC")
    r = _act(client, b, case["id"], action="TAKEOVER", reason="Serah terima shift")
    assert r.status_code == 200 and r.json()["data"]["pic"]["id"] != case["pic"]["id"]
    assert _act(client, b, case["id"], action="MARK_READY").status_code == 200


def test_mark_ready_blocked_by_active_doctor_and_medevac(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    case = _case(client, alarm, None, vessel_id=str(vessel), claim=True)
    uid, _ = _scope(db, "DOCTOR", None)
    db.execute(text("INSERT INTO doctor_profiles (user_id) VALUES (:u)"), {"u": uid})
    db.execute(
        text("INSERT INTO doctor_assignments (case_id, doctor_id, assigned_by, assigned_at) "
             "VALUES (:c, :d, :d, now())"), {"c": case["id"], "d": uid},
    )  # fmt: skip
    assert _err(_act(client, alarm, case["id"], action="MARK_READY")) == (
        422, "CONSULTATION_ACTIVE",
    )  # fmt: skip
    db.execute(text("UPDATE doctor_assignments SET status = 'COMPLETED' WHERE case_id = :c"),
               {"c": case["id"]})  # fmt: skip
    db.execute(text("INSERT INTO medevac_requests (case_id, recommended_by) VALUES (:c, :d)"),
               {"c": case["id"], "d": uid})  # fmt: skip
    assert _err(_act(client, alarm, case["id"], action="MARK_READY")) == (422, "MEDEVAC_RUNNING")


def test_unknown_priority_rejected(client: TestClient, alarm: H, vessel: uuid.UUID) -> None:
    case = _case(client, alarm, None, vessel_id=str(vessel), claim=True)
    r = _act(client, alarm, case["id"], action="CHANGE_PRIORITY", priority_code="PURPLE",
             reason="x")  # fmt: skip
    assert _err(r) == (422, "VALIDATION_ERROR")


def test_close_requires_follow_up(client: TestClient, alarm: H, vessel: uuid.UUID) -> None:
    case = _case(client, alarm, None, vessel_id=str(vessel), claim=True)
    _act(client, alarm, case["id"], action="MARK_READY")
    assert _err(_act(client, alarm, case["id"], action="CLOSE", reason="ok")) == (
        422, "VALIDATION_ERROR",
    )  # fmt: skip


def test_intake_cannot_be_linked_twice(client: TestClient, alarm: H) -> None:
    intake = _intake(client, alarm)
    body = {"intake_report_id": intake["id"]}
    assert client.post("/v1/cases", json=body, headers=alarm).status_code == 201
    assert _err(client.post("/v1/cases", json=body, headers=alarm)) == (
        409, "INTAKE_ALREADY_LINKED",
    )  # fmt: skip


def test_link_intake_to_existing_case(client: TestClient, alarm: H, vessel: uuid.UUID) -> None:
    case = _case(client, alarm, None, vessel_id=str(vessel))
    second = _intake(client, alarm, vessel_id=str(vessel), case_id=case["id"])
    assert second["case_id"] == case["id"]
    events = client.get(f"/v1/cases/{case['id']}/events", headers=alarm).json()["data"]
    assert events[-1]["event_type"] == "LINK_INTAKE"
    unlinked = client.get("/v1/intake-reports?unlinked=true&limit=100", headers=alarm)
    assert second["id"] not in [r["id"] for r in unlinked.json()["data"]]


# ---------------------------------------------------------------- idempotency


def test_quick_report_idempotency(client: TestClient, db: Session, vessel: uuid.UUID) -> None:
    medic = _auth(db, "SITE_MEDIC", vessel)
    key = {**medic, "Idempotency-Key": str(uuid.uuid4())}
    body = {"channel": "QUICK_REPORT", "condition": "CRITICAL", "complaint": "[sintetis]"}
    first = client.post("/v1/intake-reports", json=body, headers=key)
    again = client.post("/v1/intake-reports", json=body, headers=key)
    assert first.status_code == 201 and again.status_code == 200
    assert first.json()["data"]["id"] == again.json()["data"]["id"]
    # Site Medic report defaults to their own vessel.
    assert first.json()["data"]["vessel"]["id"] == str(vessel)

    other = client.post("/v1/intake-reports", json={**body, "condition": "STABLE"}, headers=key)
    assert _err(other) == (409, "DUPLICATE_REQUEST")
    no_key = client.post("/v1/intake-reports", json=body, headers=medic)
    assert _err(no_key) == (422, "VALIDATION_ERROR")


# ---------------------------------------------------------------- authorization matrix


@pytest.mark.parametrize("role", ["DOCTOR", "PJ_KLINIK", "ADMIN", "VIEWER"])
def test_only_reporters_create_intake(client: TestClient, db: Session, role: str) -> None:
    resp = client.post("/v1/intake-reports", json={"channel": "PHONE"}, headers=_auth(db, role))
    assert _err(resp) == (403, "FORBIDDEN_ROLE")


@pytest.mark.parametrize("role", ["SITE_MEDIC", "DOCTOR", "PJ_KLINIK", "ADMIN", "VIEWER"])
def test_only_alarm_center_runs_case_actions(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID, role: str
) -> None:
    case = _case(client, alarm, None, vessel_id=str(vessel))
    h = _auth(db, role, vessel if role == "SITE_MEDIC" else None)
    assert _err(_act(client, h, case["id"], action="CLAIM")) == (403, "FORBIDDEN_ROLE")
    assert _err(client.post("/v1/cases", json={"intake_report_id": str(uuid.uuid4())},
                            headers=h)) == (403, "FORBIDDEN_ROLE")  # fmt: skip


def test_admin_cannot_read_cases(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    case = _case(client, alarm, None, vessel_id=str(vessel))
    h = _auth(db, "ADMIN")
    assert _err(client.get(f"/v1/cases/{case['id']}", headers=h)) == (403, "FORBIDDEN_ROLE")
    assert _err(client.get("/v1/cases", headers=h)) == (403, "FORBIDDEN_ROLE")


def test_unassigned_doctor_cannot_read_a_case_or_the_queue(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    """A doctor reads only assigned cases: 404 (not 403) on detail so existence is not leaked,
    and no access to the queue list at all."""
    case = _case(client, alarm, None, vessel_id=str(vessel))
    h = _auth(db, "DOCTOR")
    assert _err(client.get(f"/v1/cases/{case['id']}", headers=h)) == (404, "NOT_FOUND")
    assert _err(client.get(f"/v1/cases/{case['id']}/events", headers=h)) == (404, "NOT_FOUND")
    assert _err(client.get("/v1/cases", headers=h)) == (403, "FORBIDDEN_ROLE")


def test_viewer_cannot_read_case_events(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    case = _case(client, alarm, None, vessel_id=str(vessel))
    h = _auth(db, "VIEWER")
    assert client.get(f"/v1/cases/{case['id']}", headers=h).status_code == 200
    assert _err(client.get(f"/v1/cases/{case['id']}/events", headers=h)) == (
        403, "FORBIDDEN_ROLE",
    )  # fmt: skip


def test_vessel_scope_on_detail_list_and_actions(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    other = _vessel(db)
    mine, theirs = (_case(client, alarm, None, vessel_id=str(v)) for v in (vessel, other))
    scoped = _auth(db, "ALARM_CENTER", vessel)

    assert _err(client.get(f"/v1/cases/{theirs['id']}", headers=scoped)) == (404, "NOT_FOUND")
    assert _err(_act(client, scoped, theirs["id"], action="CLAIM")) == (404, "NOT_FOUND")
    listed = client.get("/v1/cases?limit=100", headers=scoped).json()["data"]
    ids = {c["id"] for c in listed}
    assert mine["id"] in ids and theirs["id"] not in ids
    assert all(c["vessel"]["id"] == str(vessel) for c in listed)

    # Unverified-vessel cases are visible only to all-vessel scopes.
    unknown = _case(client, alarm, None)
    assert _err(client.get(f"/v1/cases/{unknown['id']}", headers=scoped)) == (404, "NOT_FOUND")
    # Cannot record an intake for a vessel outside one's scope.
    resp = client.post("/v1/intake-reports", json={"channel": "PHONE", "vessel_id": str(other)},
                       headers=scoped)  # fmt: skip
    assert _err(resp) == (403, "FORBIDDEN_SCOPE")
    vessels = client.get("/v1/vessels", headers=scoped).json()["data"]
    assert [v["id"] for v in vessels] == [str(vessel)]


def test_site_medic_cannot_report_for_other_vessel(
    client: TestClient, db: Session, vessel: uuid.UUID
) -> None:
    medic = _auth(db, "SITE_MEDIC", vessel)
    body = {"channel": "PHONE", "vessel_id": str(_vessel(db))}
    resp = client.post("/v1/intake-reports", json=body, headers=medic)
    assert _err(resp) == (403, "FORBIDDEN_SCOPE")


def test_list_filters_and_cursor(client: TestClient, db: Session, alarm: H) -> None:
    v = _vessel(db)
    scoped = _auth(db, "ALARM_CENTER", v)
    made = [_case(client, alarm, None, vessel_id=str(v)) for _ in range(3)]
    _act(client, alarm, made[0]["id"], action="CLAIM")

    page1 = client.get("/v1/cases?limit=2", headers=scoped).json()
    page2 = client.get(f"/v1/cases?limit=2&cursor={page1['meta']['next_cursor']}",
                       headers=scoped).json()  # fmt: skip
    got = [c["id"] for c in page1["data"] + page2["data"]]
    assert sorted(got) == sorted(c["id"] for c in made) and len(set(got)) == 3
    assert page2["meta"]["next_cursor"] is None

    waiting = client.get("/v1/cases?status=AWAITING_PIC", headers=scoped).json()["data"]
    assert {c["id"] for c in waiting} == {made[1]["id"], made[2]["id"]}
    assert _err(client.get("/v1/cases?cursor=bad", headers=scoped)) == (422, "VALIDATION_ERROR")


def test_cursor_ends_exactly_on_last_row(client: TestClient, db: Session, alarm: H) -> None:
    """When the rows are an exact multiple of `limit`, the last page must not hand out a cursor
    that leads to an empty page."""
    v = _vessel(db)
    scoped = _auth(db, "ALARM_CENTER", v)
    made = [_case(client, alarm, None, vessel_id=str(v)) for _ in range(4)]

    page1 = client.get("/v1/cases?limit=2", headers=scoped).json()
    assert len(page1["data"]) == 2 and page1["meta"]["next_cursor"]
    page2 = client.get(f"/v1/cases?limit=2&cursor={page1['meta']['next_cursor']}",
                       headers=scoped).json()  # fmt: skip
    assert len(page2["data"]) == 2
    assert page2["meta"]["next_cursor"] is None  # no empty third page
    got = [c["id"] for c in page1["data"] + page2["data"]]
    assert sorted(got) == sorted(c["id"] for c in made)

    # Fewer rows than the limit, and exactly `limit` rows: both end without a cursor.
    assert client.get("/v1/cases?limit=5", headers=scoped).json()["meta"]["next_cursor"] is None
    assert client.get("/v1/cases?limit=4", headers=scoped).json()["meta"]["next_cursor"] is None
    assert client.get("/v1/cases?limit=3", headers=scoped).json()["meta"]["next_cursor"]


def test_intake_cursor_ends_exactly_on_last_row(client: TestClient, db: Session, alarm: H) -> None:
    v = _vessel(db)
    scoped = _auth(db, "ALARM_CENTER", v)
    for _ in range(2):
        resp = client.post("/v1/intake-reports", json={"channel": "PHONE", "vessel_id": str(v)},
                           headers=alarm)  # fmt: skip
        assert resp.status_code == 201
    page = client.get("/v1/intake-reports?limit=2", headers=scoped).json()
    assert len(page["data"]) == 2 and page["meta"]["next_cursor"] is None


def test_vessel_suggestion_by_phone(client: TestClient, db: Session, alarm: H) -> None:
    v = _vessel(db)
    phone = f"+62-{uuid.uuid4().hex[:6]}"
    db.execute(text("INSERT INTO vessel_contacts (vessel_id, label, phone) VALUES (:v, 'A', :p)"),
               {"v": v, "p": phone})  # fmt: skip
    found = client.get("/v1/vessels", params={"phone": phone}, headers=alarm).json()["data"]
    assert [x["id"] for x in found] == [str(v)]


# ---------------------------------------------------------------- concurrency (real commits)


def test_parallel_claim_one_wins(engine: Engine) -> None:
    """Two operators CLAIM at once on separate connections: exactly one 200, one 409."""
    with engine.begin() as c:
        v = _vessel(c)
        actors = [_scope(c, "ALARM_CENTER", None) for _ in range(2)]
        creator = actors[0][0]
        cid = c.execute(text("INSERT INTO cases (vessel_id, operational_status, created_by) "
                             "VALUES (:v, 'AWAITING_PIC', :u) RETURNING id"),
                        {"v": v, "u": creator}).scalar_one()  # fmt: skip

    barrier = threading.Barrier(2)
    results: list[str] = []

    def claim(uid: uuid.UUID, sid: uuid.UUID) -> None:
        with Session(engine) as s:
            p = Principal(s.get_one(User, uid), uuid.uuid4(), s.get_one(UserRoleScope, sid))
            barrier.wait()
            try:
                case_service.run_action(
                    s, p, cid, ActionData("CLAIM", None, EventTime(datetime.now(UTC), "SYSTEM"))
                )
                results.append("ok")
            except AppError as e:
                results.append(e.code)

    threads = [threading.Thread(target=claim, args=a) for a in actors]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == ["CASE_ALREADY_CLAIMED", "ok"]
    with engine.connect() as c:
        n = c.execute(text("SELECT count(*) FROM case_events WHERE case_id = :c "
                           "AND event_type = 'CLAIM'"), {"c": cid}).scalar_one()  # fmt: skip
    assert n == 1


# ---------------------------------------------------------------- queue duration stops at CLOSE


def test_closed_at_stops_the_duration_and_reopen_restarts_it(
    client: TestClient, alarm: H, vessel: uuid.UUID
) -> None:
    case = _case(client, alarm, None, vessel_id=str(vessel), claim=True)
    cid = case["id"]
    assert case["closed_at"] is None
    assert client.get(f"/v1/cases/{cid}", headers=alarm).json()["data"]["closed_at"] is None

    _act(client, alarm, cid, action="MARK_READY")
    closed_at = datetime.now(UTC) - timedelta(minutes=3)  # operator reports it closed 3 min ago
    r = _act(client, alarm, cid, action="CLOSE", reason="Selesai", follow_up="Kontrol",
             event_at=closed_at.isoformat(), time_source="REPORTED")  # fmt: skip
    assert r.status_code == 200
    # The CLOSE response itself already carries the stop time, not the pre-close value.
    assert datetime.fromisoformat(r.json()["data"]["closed_at"]) == closed_at
    for url in (f"/v1/cases/{cid}", "/v1/cases?status=CLOSED&limit=100"):
        body = client.get(url, headers=alarm).json()["data"]
        got = body if isinstance(body, dict) else next(c for c in body if c["id"] == cid)
        assert datetime.fromisoformat(got["closed_at"]) == closed_at

    reopened = _act(client, alarm, cid, action="REOPEN", reason="Gejala muncul lagi").json()["data"]
    assert reopened["closed_at"] is None  # open again: the duration runs again
    assert client.get(f"/v1/cases/{cid}", headers=alarm).json()["data"]["closed_at"] is None

    # Closing a second time uses the latest CLOSE, not the first one.
    _act(client, alarm, cid, action="MARK_READY")
    _act(client, alarm, cid, action="CLOSE", reason="Selesai lagi", follow_up="Kontrol")
    second = client.get(f"/v1/cases/{cid}", headers=alarm).json()["data"]["closed_at"]
    assert datetime.fromisoformat(second) > closed_at


# ---------------------------------------------------------------- position snapshot


def _pos(lat: str = "-1.274100", lon: str = "117.392000", **extra: Any) -> dict[str, Any]:
    return {"lat": lat, "lon": lon, **extra}


def test_case_opens_without_a_position_and_says_so(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    """No GPS feed exists yet: opening a case must still work, with position = null."""
    case = _case(client, alarm, None, vessel_id=str(vessel), claim=True)
    detail = client.get(f"/v1/cases/{case['id']}", headers=alarm).json()["data"]
    assert detail["position"] is None
    events = client.get(f"/v1/cases/{case['id']}/events", headers=alarm).json()["data"]
    verify = next(e for e in events if e["event_type"] == "VERIFY_VESSEL")
    assert verify["data"]["position"] == "UNAVAILABLE"
    assert db.scalar(text("SELECT count(*) FROM case_position_snapshots")) == 0


def test_device_fix_is_snapshotted_when_the_vessel_is_confirmed(
    client: TestClient,
    db: Session,
    alarm: H,
    vessel: uuid.UUID,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from decimal import Decimal

    from app.repositories import positions

    fix_time = datetime.now(UTC) - timedelta(minutes=3)
    monkeypatch.setattr(
        positions,
        "latest_position",
        lambda _db, _v: positions.Fix(Decimal("-1.2741"), Decimal("117.392"), fix_time),
    )
    case = _case(client, alarm, None, vessel_id=str(vessel))
    pos = client.get(f"/v1/cases/{case['id']}", headers=alarm).json()["data"]["position"]
    assert pos["source_type"] == "DEVICE" and float(pos["lat"]) == -1.2741
    assert datetime.fromisoformat(pos["measured_at"]) == fix_time  # event time, not entry time
    assert datetime.fromisoformat(pos["entered_at"]) > fix_time


def test_manual_position_is_recorded_and_the_latest_measured_wins(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    case = _case(client, alarm, None, vessel_id=str(vessel), claim=True)
    url = f"/v1/cases/{case['id']}/position"
    assert client.post(url, json=_pos("-1.1", "117.1"), headers=alarm).status_code == 201
    two_min_ago = (datetime.now(UTC) - timedelta(minutes=2)).isoformat()
    body = _pos("-1.2", "117.2", measured_at=two_min_ago, time_source="REPORTED")
    r = client.post(url, json=body,
                    headers=alarm)  # fmt: skip
    assert r.status_code == 201 and r.json()["data"]["source_type"] == "MANUAL"
    # The second fix was entered later but measured EARLIER, so it must not replace the first.
    latest = client.get(f"/v1/cases/{case['id']}", headers=alarm).json()["data"]["position"]
    assert float(latest["lat"]) == -1.1
    # Append-only: both rows are kept, the history is not overwritten.
    assert db.scalar(text("SELECT count(*) FROM case_position_snapshots WHERE case_id = :c"),
                     {"c": case["id"]}) == 2  # fmt: skip
    events = client.get(f"/v1/cases/{case['id']}/events", headers=alarm).json()["data"]
    assert [e["event_type"] for e in events].count("POSITION_RECORDED") == 2
    audit = db.scalars(
        select(AuditEvent.action).where(AuditEvent.entity_id == uuid.UUID(case["id"]))
    )
    assert "CASE_POSITION_RECORDED" in audit.all()


@pytest.mark.parametrize(
    ("body", "code"),
    [(_pos("91", "117"), "VALIDATION_ERROR"), (_pos("-1", "181"), "VALIDATION_ERROR"),
     (_pos("abc", "117"), "VALIDATION_ERROR"),
     (_pos(measured_at=(datetime.now(UTC) + timedelta(hours=2)).isoformat()), "VALIDATION_ERROR")],
)  # fmt: skip
def test_manual_position_validation(
    client: TestClient, alarm: H, vessel: uuid.UUID, body: dict[str, Any], code: str
) -> None:
    case = _case(client, alarm, None, vessel_id=str(vessel))
    assert _err(client.post(f"/v1/cases/{case['id']}/position", json=body, headers=alarm)) == (
        422,
        code,
    )


def test_manual_position_needs_a_confirmed_vessel(client: TestClient, alarm: H) -> None:
    case = _case(client, alarm, None)  # vessel not yet verified
    resp = client.post(f"/v1/cases/{case['id']}/position", json=_pos(), headers=alarm)
    assert _err(resp) == (422, "VESSEL_REQUIRED")


@pytest.mark.parametrize("role", ["SITE_MEDIC", "DOCTOR", "PJ_KLINIK", "ADMIN", "VIEWER"])
def test_only_alarm_center_records_a_position(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID, role: str
) -> None:
    case = _case(client, alarm, None, vessel_id=str(vessel))
    h = _auth(db, role, vessel if role == "SITE_MEDIC" else None)
    assert _err(client.post(f"/v1/cases/{case['id']}/position", json=_pos(), headers=h)) == (
        403, "FORBIDDEN_ROLE",
    )  # fmt: skip


def test_position_respects_vessel_scope(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    case = _case(client, alarm, None, vessel_id=str(vessel))
    outsider = _auth(db, "ALARM_CENTER", _vessel(db))
    assert _err(client.post(f"/v1/cases/{case['id']}/position", json=_pos(), headers=outsider)) == (
        404, "NOT_FOUND",
    )  # fmt: skip


def test_list_does_not_carry_the_position(client: TestClient, alarm: H, vessel: uuid.UUID) -> None:
    """Only the detail view loads the snapshot, so the 50-row queue costs no extra queries."""
    _case(client, alarm, None, vessel_id=str(vessel))
    row = client.get("/v1/cases?limit=1", headers=alarm).json()["data"][0]
    assert "position" not in row


# ---------------------------------------------------------------- Lapor Cepat (Site Medic)


def _quick(**over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "channel": "QUICK_REPORT",
        "condition": "NEEDS_DOCTOR",
        "incident_types": ["INJURY"],
        "complaint": "Sintetis: jatuh dari tangga",
        "callback_phone": "+62-000-1",
    }
    return {**body, **over}


def _key(h: H) -> H:
    return {**h, "Idempotency-Key": str(uuid.uuid4())}


def test_several_incident_types_are_stored_and_returned_sorted(
    client: TestClient, db: Session, vessel: uuid.UUID
) -> None:
    medic = _key(_auth(db, "SITE_MEDIC", vessel))
    r = client.post(
        "/v1/intake-reports",
        json=_quick(incident_types=["POISONING", "INJURY", "POISONING"]),
        headers=medic,
    )
    assert r.status_code == 201
    assert r.json()["data"]["incident_types"] == ["INJURY", "POISONING"]  # deduplicated, ordered
    stored = db.scalar(
        text("SELECT incident_types FROM intake_reports WHERE id = :i"),
        {"i": r.json()["data"]["id"]},
    )
    assert stored == ["INJURY", "POISONING"]


def test_idempotent_replay_ignores_the_order_the_boxes_were_ticked(
    client: TestClient, db: Session, vessel: uuid.UUID
) -> None:
    medic = _key(_auth(db, "SITE_MEDIC", vessel))
    a = client.post(
        "/v1/intake-reports", json=_quick(incident_types=["INJURY", "ILLNESS"]), headers=medic
    )
    b = client.post(
        "/v1/intake-reports", json=_quick(incident_types=["ILLNESS", "INJURY"]), headers=medic
    )
    assert a.status_code == 201 and b.status_code == 200
    assert a.json()["data"]["id"] == b.json()["data"]["id"]
    c = client.post("/v1/intake-reports", json=_quick(incident_types=["ILLNESS"]), headers=medic)
    assert _err(c) == (409, "DUPLICATE_REQUEST")  # a different set under the same key


def test_no_incident_type_is_allowed_and_unknown_codes_are_not(
    client: TestClient, db: Session, vessel: uuid.UUID
) -> None:
    medic = _auth(db, "SITE_MEDIC", vessel)
    ok = client.post("/v1/intake-reports", json=_quick(incident_types=[]), headers=_key(medic))
    assert ok.status_code == 201 and ok.json()["data"]["incident_types"] == []
    bad = client.post(
        "/v1/intake-reports", json=_quick(incident_types=["FIRE"]), headers=_key(medic)
    )
    assert _err(bad) == (422, "VALIDATION_ERROR")


def test_db_rejects_an_unknown_incident_type_even_if_the_api_is_bypassed(db: Session) -> None:
    uid, _ = _scope(db, "SITE_MEDIC", None)
    with pytest.raises(Exception, match="ck_intake_reports_incident_types"):
        db.execute(
            text(
                "INSERT INTO intake_reports "
                "(channel, reported_at, received_at, time_source, entered_by, incident_types) "
                "VALUES ('QUICK_REPORT', now(), now(), 'SYSTEM', :u, ARRAY['FIRE'])"
            ),
            {"u": uid},
        )


def test_quick_report_needs_a_condition(client: TestClient, db: Session, vessel: uuid.UUID) -> None:
    medic = _auth(db, "SITE_MEDIC", vessel)
    r = client.post("/v1/intake-reports", json=_quick(condition=None), headers=_key(medic))
    assert _err(r) == (422, "VALIDATION_ERROR")
    # A phone call logged by Alarm Center may still leave it open (operator asks later).
    phone = client.post(
        "/v1/intake-reports",
        json={"channel": "PHONE", "complaint": "x"},
        headers=_auth(db, "ALARM_CENTER"),
    )
    assert phone.status_code == 201


def test_incident_time_cannot_be_in_the_future_and_is_kept_apart_from_sending_time(
    client: TestClient, db: Session, vessel: uuid.UUID
) -> None:
    medic = _auth(db, "SITE_MEDIC", vessel)
    future = (datetime.now(UTC) + timedelta(hours=1)).isoformat()
    assert _err(
        client.post("/v1/intake-reports", json=_quick(incident_at=future), headers=_key(medic))
    ) == (
        422,
        "VALIDATION_ERROR",
    )
    earlier = datetime.now(UTC) - timedelta(minutes=40)
    r = client.post(
        "/v1/intake-reports", json=_quick(incident_at=earlier.isoformat()), headers=_key(medic)
    )
    data = r.json()["data"]
    assert datetime.fromisoformat(data["incident_at"]) == earlier  # when it happened
    assert datetime.fromisoformat(data["received_at"]) > earlier  # when the server got it


def test_site_medic_report_lands_in_the_alarm_center_queue_as_unlinked(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    medic = _key(_auth(db, "SITE_MEDIC", vessel))
    sent = client.post("/v1/intake-reports", json=_quick(), headers=medic).json()["data"]
    queue = client.get("/v1/intake-reports?unlinked=true&limit=100", headers=alarm).json()["data"]
    row = next(r for r in queue if r["id"] == sent["id"])
    assert row["vessel"]["id"] == str(vessel) and row["condition"] == "NEEDS_DOCTOR"
    assert (
        row["incident_types"] == ["INJURY"] and row["case_id"] is None
    )  # Alarm Center opens the case


# ---------------------------------------------------------------- Lapor Cepat CRUD (SPEC §15)


def _medic_report(client: TestClient, db: Session, vessel: uuid.UUID) -> tuple[H, dict[str, Any]]:
    medic = _auth(db, "SITE_MEDIC", vessel)
    r = client.post("/v1/intake-reports", json=_quick(patient_hint="Agus"), headers=_key(medic))
    assert r.status_code == 201, r.json()
    return medic, r.json()["data"]


def test_report_has_a_number_reporter_and_patient_in_the_alarm_center_queue(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    _, sent = _medic_report(client, db, vessel)
    assert re.fullmatch(r"LPR-\d{4}-\d{6,}", sent["report_no"])
    queue = client.get("/v1/intake-reports?limit=100", headers=alarm).json()["data"]
    row = next(r for r in queue if r["id"] == sent["id"])
    assert row["report_no"] == sent["report_no"]
    assert row["patient_hint"] == "Agus" and row["reporter"]["full_name"] == "[Petugas]"
    other = client.post(
        "/v1/intake-reports", json=_quick(), headers=_key(_auth(db, "SITE_MEDIC", vessel))
    )
    assert other.json()["data"]["report_no"] != sent["report_no"]  # unique


def test_report_no_is_unique_and_formatted_in_the_db(db: Session) -> None:
    uid, _ = _scope(db, "SITE_MEDIC", None)
    with pytest.raises(Exception, match="ck_intake_reports_report_no"):
        db.execute(
            text("INSERT INTO intake_reports (report_no, channel, reported_at, received_at, "
                 "time_source, entered_by) VALUES ('X-1', 'PHONE', now(), now(), 'SYSTEM', :u)"),
            {"u": uid},
        )  # fmt: skip


def test_reporter_lists_reads_and_edits_own_report(
    client: TestClient, db: Session, vessel: uuid.UUID
) -> None:
    medic, sent = _medic_report(client, db, vessel)
    mine = client.get("/v1/intake-reports/mine", headers=medic).json()["data"]
    assert [r["id"] for r in mine] == [sent["id"]]
    assert client.get(f"/v1/intake-reports/{sent['id']}", headers=medic).status_code == 200

    r = client.put(
        f"/v1/intake-reports/{sent['id']}",
        json={"complaint": "Sintetis: nyeri bertambah", "incident_types": ["ILLNESS", "INJURY"]},
        headers=medic,
    )
    data = r.json()["data"]
    assert r.status_code == 200 and data["edited_at"] is not None
    assert data["complaint"] == "Sintetis: nyeri bertambah"
    assert data["incident_types"] == ["ILLNESS", "INJURY"]
    assert data["reported_at"] == sent["reported_at"] and data["channel"] == "QUICK_REPORT"
    audit = db.scalars(
        select(AuditEvent).where(
            AuditEvent.entity_id == uuid.UUID(sent["id"]), AuditEvent.action == "INTAKE_UPDATED"
        )
    ).one()
    assert audit.details == {"fields": ["complaint", "incident_types"]}  # names, never content


def test_edit_rules(client: TestClient, db: Session, alarm: H, vessel: uuid.UUID) -> None:
    medic, sent = _medic_report(client, db, vessel)
    url = f"/v1/intake-reports/{sent['id']}"
    assert _err(client.put(url, json={"condition": None}, headers=medic)) == (
        422, "VALIDATION_ERROR",
    )  # fmt: skip
    assert _err(client.put(url, json={"complaint": "  "}, headers=medic)) == (
        422, "VALIDATION_ERROR",
    )  # fmt: skip
    future = (datetime.now(UTC) + timedelta(hours=1)).isoformat()
    assert _err(client.put(url, json={"incident_at": future}, headers=medic)) == (
        422, "VALIDATION_ERROR",
    )  # fmt: skip
    # Another Site Medic on the same vessel cannot see it; Alarm Center sees but cannot edit.
    stranger = _auth(db, "SITE_MEDIC", vessel)
    assert _err(client.get(url, headers=stranger)) == (404, "NOT_FOUND")
    assert client.get(url, headers=alarm).status_code == 200
    assert _err(client.put(url, json={"complaint": "x"}, headers=alarm)) == (403, "NOT_REPORTER")
    # Once Alarm Center opens a case, the report is frozen.
    client.post("/v1/cases", json={"intake_report_id": sent["id"]}, headers=alarm)
    assert _err(client.put(url, json={"complaint": "x"}, headers=medic)) == (
        409, "INTAKE_ALREADY_LINKED",
    )  # fmt: skip
    assert _err(client.post(f"{url}/cancel", json={"reason": "x"}, headers=medic)) == (
        409, "INTAKE_ALREADY_LINKED",
    )  # fmt: skip


def test_cancel_keeps_the_row_and_removes_it_from_the_queue(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    medic, sent = _medic_report(client, db, vessel)
    url = f"/v1/intake-reports/{sent['id']}"
    assert _err(client.post(f"{url}/cancel", json={"reason": ""}, headers=medic))[0] == 422
    r = client.post(f"{url}/cancel", json={"reason": "Laporan ganda"}, headers=medic)
    assert r.status_code == 200 and r.json()["data"]["cancel_reason"] == "Laporan ganda"
    queue = client.get("/v1/intake-reports?limit=100", headers=alarm).json()["data"]
    assert sent["id"] not in [q["id"] for q in queue]
    assert client.get("/v1/intake-reports/mine", headers=medic).json()["data"][0]["cancelled_at"]
    assert _err(client.put(url, json={"complaint": "x"}, headers=medic)) == (
        409, "INTAKE_CANCELLED",
    )  # fmt: skip
    assert _err(client.post("/v1/cases", json={"intake_report_id": sent["id"]}, headers=alarm)) == (
        409, "INTAKE_CANCELLED",
    )  # fmt: skip


def test_db_refuses_a_cancelled_report_linked_to_a_case(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    _, sent = _medic_report(client, db, vessel)
    case = _case(client, alarm, None)
    with pytest.raises(Exception, match="ck_intake_reports_cancel"):
        db.execute(
            text("UPDATE intake_reports SET cancelled_at = now(), cancelled_by = entered_by, "
                 "cancel_reason = 'x', case_id = :c WHERE id = :i"),
            {"c": case["id"], "i": sent["id"]},
        )  # fmt: skip


@pytest.mark.parametrize("role", ["DOCTOR", "ADMIN", "VIEWER", "PJ_KLINIK"])
def test_only_reporters_use_report_crud(client: TestClient, db: Session, role: str) -> None:
    h = _auth(db, role)
    some = uuid.uuid4()
    assert client.get("/v1/intake-reports/mine", headers=h).status_code == 403
    assert client.get(f"/v1/intake-reports/{some}", headers=h).status_code == 403
    assert client.put(f"/v1/intake-reports/{some}", json={}, headers=h).status_code == 403
    assert (
        client.post(
            f"/v1/intake-reports/{some}/cancel", json={"reason": "x"}, headers=h
        ).status_code
        == 403
    )


def test_phone_report_carries_the_caller_name_separate_from_the_entering_operator(
    client: TestClient, alarm: H, vessel: uuid.UUID
) -> None:
    """Main.html: "Nama pelapor" is who called, which is usually not the Alarm Center operator
    typing the report (`entered_by`/`reporter`)."""
    r = client.post(
        "/v1/intake-reports",
        json={
            "channel": "PHONE",
            "vessel_id": str(vessel),
            "reporter_name": "Site Medic Hendra",
            "callback_phone": "+62-000-1",
            "complaint": "x",
        },
        headers=alarm,
    )
    assert r.status_code == 201
    data = r.json()["data"]
    assert data["reporter_name"] == "Site Medic Hendra"
    assert (
        data["reporter"]["full_name"] == "[Petugas]"
    )  # entered_by stays the operator, not the caller


def test_reporter_name_is_editable_like_other_report_fields(
    client: TestClient, db: Session, vessel: uuid.UUID
) -> None:
    medic, sent = _medic_report(client, db, vessel)
    r = client.put(
        f"/v1/intake-reports/{sent['id']}",
        json={"reporter_name": "Hendra Site Medic"},
        headers=medic,
    )
    assert r.status_code == 200 and r.json()["data"]["reporter_name"] == "Hendra Site Medic"


def test_report_carries_the_case_once_alarm_center_opens_one(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    """IntakeOut.case: so the UI can say "this report became case X" instead of the row just
    moving in the list (frontend QuickReportPage toast)."""
    medic, sent = _medic_report(client, db, vessel)
    before = client.get(f"/v1/intake-reports/{sent['id']}", headers=medic).json()["data"]
    assert before["case"] is None

    opened = client.post("/v1/cases", json={"intake_report_id": sent["id"]}, headers=alarm).json()[
        "data"
    ]
    after = client.get(f"/v1/intake-reports/{sent['id']}", headers=medic).json()["data"]
    assert after["case"] == {"id": opened["id"], "case_no": opened["case_no"]}
