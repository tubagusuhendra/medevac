"""Doctor assignment on real PostgreSQL: state machine, one active doctor, authorization, atomic
REASSIGN, and two Alarm Center operators assigning at the same time."""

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
from app.domain.state_machines import ASSIGNMENT_TRANSITIONS, assignment_transition
from app.main import create_app
from app.models.access import AuditEvent, User, UserRoleScope
from app.models.cases import OutboxEvent
from app.services import assignment_service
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
def alarm(db: Session) -> H:
    return auth(db, "ALARM_CENTER")


def _open_case(client: TestClient, h: H, vessel: uuid.UUID) -> str:
    """A claimed (PIC set), in-progress case: the only state doctors can be assigned to."""
    case = make_case(client, h, vessel, vessel_id=str(vessel), claim=True)
    return str(case["id"])


def _assign(client: TestClient, h: H, case_id: str, doctor_id: uuid.UUID, **extra: Any) -> Any:
    return client.post(
        f"/v1/cases/{case_id}/doctor-assignments",
        json={"doctor_id": str(doctor_id), **extra},
        headers=h,
    )


def _reassign(
    client: TestClient, h: H, aid: str, *, reason: str | None = "x", to: uuid.UUID | None = None
) -> Any:
    body: dict[str, Any] = {"action": "REASSIGN"}
    if reason:
        body["reason"] = reason
    if to:
        body["replacement_doctor_id"] = str(to)
    return client.post(f"/v1/doctor-assignments/{aid}/actions", json=body, headers=h)


def _act(client: TestClient, h: H, assignment_id: str, **body: Any) -> Any:
    return client.post(f"/v1/doctor-assignments/{assignment_id}/actions", json=body, headers=h)


# ---------------------------------------------------------------- state machine (unit)


def test_assignment_machine_matches_the_diagram() -> None:
    assert assignment_transition("ACCEPT", "ASSIGNED") == "ACCEPTED"
    assert assignment_transition("START_CONSULT", "ACCEPTED") == "IN_CONSULTATION"
    assert assignment_transition("COMPLETE", "IN_CONSULTATION") == "COMPLETED"
    for status in ("ASSIGNED", "ACCEPTED", "IN_CONSULTATION"):
        assert assignment_transition("REASSIGN", status) == "REASSIGNED"
    # Not in the diagram: skipping a step, or acting on a finished assignment.
    for pair in [("START_CONSULT", "ASSIGNED"), ("COMPLETE", "ACCEPTED"), ("ACCEPT", "ACCEPTED"),
                 ("REASSIGN", "COMPLETED"), ("DECLINE", "ACCEPTED")]:  # fmt: skip
        assert pair not in ASSIGNMENT_TRANSITIONS
        with pytest.raises(AppError) as e:
            assignment_transition(*pair)
        assert e.value.code == "INVALID_TRANSITION"


# ---------------------------------------------------------------- on duty and assign


def test_on_duty_lists_main_before_backup_and_only_those_on_shift(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    backup, _ = doctor(db, duty="BACKUP", name="dr. Cadangan")
    main, _ = doctor(db, duty="MAIN", name="dr. Utama")
    off, _ = doctor(db, duty=None, name="dr. Libur")  # no shift
    other_vessel, _ = doctor(db, duty="MAIN", vessel=vessel_row(db), name="dr. Kapal Lain")
    rows = client.get(f"/v1/doctors/on-duty?vessel_id={vessel}", headers=alarm).json()["data"]
    ids = [r["id"] for r in rows]
    assert ids.index(str(main)) < ids.index(str(backup))
    assert str(off) not in ids and str(other_vessel) not in ids
    assert next(r for r in rows if r["id"] == str(main))["duty_type"] == "MAIN"


def test_assign_creates_row_event_audit_and_outbox(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    doc, _ = doctor(db)
    cid = _open_case(client, alarm, vessel)
    r = _assign(client, alarm, cid, doc)
    assert r.status_code == 201 and r.json()["data"]["status"] == "ASSIGNED"
    events = client.get(f"/v1/cases/{cid}/events", headers=alarm).json()["data"]
    assert events[-1]["event_type"] == "DOCTOR_ASSIGNED"
    aid = uuid.UUID(r.json()["data"]["id"])
    assert (
        "DOCTOR_ASSIGNED"
        in db.scalars(select(AuditEvent.action).where(AuditEvent.entity_id == aid)).all()
    )
    payloads = db.scalars(select(OutboxEvent.payload).where(OutboxEvent.aggregate_id == aid)).all()
    assert payloads and "complaint" not in str(payloads)  # ids + case_no only, no clinical content
    case = client.get(f"/v1/cases/{cid}", headers=alarm).json()["data"]
    assert case["doctor"]["full_name"] == "dr. Uji" and case["doctor"]["status"] == "ASSIGNED"


def test_event_at_is_kept_apart_from_entered_at(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    doc, _ = doctor(db)
    at = datetime.now(UTC) - timedelta(minutes=20)
    r = _assign(
        client,
        alarm,
        _open_case(client, alarm, vessel),
        doc,
        event_at=at.isoformat(),
        time_source="REPORTED",
    )
    data = r.json()["data"]
    assert datetime.fromisoformat(data["assigned_at"]) == at
    assert datetime.fromisoformat(data["created_at"]) > at


def test_second_active_doctor_is_409(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    first, _ = doctor(db, name="dr. A")
    second, _ = doctor(db, name="dr. B")
    cid = _open_case(client, alarm, vessel)
    assert _assign(client, alarm, cid, first).status_code == 201
    assert err(_assign(client, alarm, cid, second)) == (409, "ACTIVE_DOCTOR_EXISTS")


def test_needs_a_pic_and_an_open_case(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    doc, _ = doctor(db)
    unclaimed = str(make_case(client, alarm, vessel, vessel_id=str(vessel))["id"])  # no PIC yet
    assert err(_assign(client, alarm, unclaimed, doc)) == (422, "CASE_NOT_ASSIGNABLE")
    cid = _open_case(client, alarm, vessel)
    client.post(f"/v1/cases/{cid}/actions", json={"action": "RESOLVE"}, headers=alarm)
    assert err(_assign(client, alarm, cid, doc)) == (422, "CASE_NOT_ASSIGNABLE")


def test_only_doctors_on_duty_for_the_vessel_can_be_assigned(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    cid = _open_case(client, alarm, vessel)
    off, _ = doctor(db, duty=None)
    assert err(_assign(client, alarm, cid, off)) == (422, "DOCTOR_NOT_ON_DUTY")
    not_a_doctor, _ = scope_row(db, "SITE_MEDIC", vessel)
    assert err(_assign(client, alarm, cid, not_a_doctor)) == (422, "VALIDATION_ERROR")


# ---------------------------------------------------------------- doctor responds


def test_full_consultation_path_and_who_may_act(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    doc, dh = doctor(db)
    _, other_dh = doctor(db, name="dr. Lain")
    cid = _open_case(client, alarm, vessel)
    aid = _assign(client, alarm, cid, doc).json()["data"]["id"]

    assert err(_act(client, alarm, aid, action="ACCEPT")) == (
        403,
        "FORBIDDEN_ROLE",
    )  # not the doctor
    assert err(_act(client, other_dh, aid, action="ACCEPT")) == (
        403,
        "NOT_ASSIGNED",
    )  # someone else's
    assert err(_act(client, dh, aid, action="START_CONSULT")) == (
        422,
        "INVALID_TRANSITION",
    )  # skipped ACCEPT

    for action, status in [
        ("ACCEPT", "ACCEPTED"),
        ("START_CONSULT", "IN_CONSULTATION"),
        ("COMPLETE", "COMPLETED"),
    ]:
        r = _act(client, dh, aid, action=action)
        assert r.status_code == 200 and r.json()["data"]["status"] == status
    done = r.json()["data"]
    assert done["responded_at"] and done["ended_at"]
    # A completed assignment frees the slot: the case shows no active doctor.
    assert client.get(f"/v1/cases/{cid}", headers=alarm).json()["data"]["doctor"] is None


def test_decline_needs_a_reason_and_returns_the_case_to_waiting(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    doc, dh = doctor(db, name="dr. A")
    nxt, _ = doctor(db, name="dr. B")
    cid = _open_case(client, alarm, vessel)
    aid = _assign(client, alarm, cid, doc).json()["data"]["id"]
    assert err(_act(client, dh, aid, action="DECLINE")) == (422, "REASON_REQUIRED")
    r = _act(client, dh, aid, action="DECLINE", reason="Sedang konsultasi lain")
    assert (
        r.json()["data"]["status"] == "REJECTED"
        and r.json()["data"]["reason"] == "Sedang konsultasi lain"
    )
    # No automatic fallback to the backup doctor: the case simply has no doctor again.
    assert client.get(f"/v1/cases/{cid}", headers=alarm).json()["data"]["doctor"] is None
    assert _assign(client, alarm, cid, nxt).status_code == 201


# ---------------------------------------------------------------- reassign


def test_reassign_is_atomic_keeps_history_and_needs_reason_and_replacement(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    old, old_h = doctor(db, name="dr. Lama")
    new, new_h = doctor(db, name="dr. Baru")
    cid = _open_case(client, alarm, vessel)
    aid = _assign(client, alarm, cid, old).json()["data"]["id"]
    _act(client, old_h, aid, action="ACCEPT")

    assert err(_reassign(client, old_h, aid, to=new)) == (403, "FORBIDDEN_ROLE")
    assert err(_reassign(client, alarm, aid, reason=None, to=new)) == (422, "REASON_REQUIRED")
    assert err(_reassign(client, alarm, aid)) == (422, "VALIDATION_ERROR")  # no replacement
    assert err(_reassign(client, alarm, aid, to=old)) == (422, "VALIDATION_ERROR")  # same doctor
    off, _ = doctor(db, duty=None)
    assert err(_reassign(client, alarm, aid, to=off)) == (422, "DOCTOR_NOT_ON_DUTY")
    # Every refusal above left the original assignment untouched (nothing half-applied).
    assert (
        client.get(f"/v1/cases/{cid}", headers=alarm).json()["data"]["doctor"]["status"]
        == "ACCEPTED"
    )

    r = _act(
        client,
        alarm,
        aid,
        action="REASSIGN",
        reason="Tidak merespons 10 menit",
        replacement_doctor_id=str(new),
    )
    assert r.status_code == 200 and r.json()["data"]["status"] == "REASSIGNED"
    history = client.get(f"/v1/cases/{cid}/doctor-assignments", headers=alarm).json()["data"]
    assert [h["status"] for h in history] == [
        "REASSIGNED",
        "ASSIGNED",
    ]  # old row kept, new row added
    assert history[1]["previous_assignment_id"] == history[0]["id"]
    assert (
        client.get(f"/v1/cases/{cid}", headers=alarm).json()["data"]["doctor"]["full_name"]
        == "dr. Baru"
    )

    # The old doctor can no longer act on the old assignment; the new one can respond to theirs.
    assert err(_act(client, old_h, aid, action="START_CONSULT")) == (422, "INVALID_TRANSITION")
    assert _act(client, new_h, history[1]["id"], action="ACCEPT").status_code == 200


# ---------------------------------------------------------------- doctor access


def test_doctor_sees_only_their_cases_and_loses_access_after_reassign(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    mine, mine_h = doctor(db, name="dr. Saya")
    other, _ = doctor(db, name="dr. Lain")
    cid = _open_case(client, alarm, vessel)
    unrelated = _open_case(client, alarm, vessel)
    aid = _assign(client, alarm, cid, mine).json()["data"]["id"]

    rows = client.get("/v1/doctors/me/cases", headers=mine_h).json()["data"]
    assert [r["assignment"]["case_id"] for r in rows] == [cid]
    assert rows[0]["priority_code"] == "P3" and rows[0]["clinical_submitted"] is False
    assert client.get(f"/v1/cases/{cid}/doctor-assignments", headers=mine_h).status_code == 200
    assert err(client.get(f"/v1/cases/{unrelated}/doctor-assignments", headers=mine_h)) == (
        403,
        "NOT_ASSIGNED",
    )

    _act(
        client, alarm, aid, action="REASSIGN", reason="Dialihkan", replacement_doctor_id=str(other)
    )
    # No write access: cannot respond to the reassigned (old) assignment any more.
    assert err(_act(client, mine_h, aid, action="ACCEPT")) == (422, "INVALID_TRANSITION")


@pytest.mark.parametrize("role", ["SITE_MEDIC", "DOCTOR", "PJ_KLINIK", "ADMIN", "VIEWER"])
def test_only_alarm_center_assigns_and_admin_also_lists_on_duty(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID, role: str
) -> None:
    doc, _ = doctor(db)
    cid = _open_case(client, alarm, vessel)
    h = auth(db, role, vessel if role == "SITE_MEDIC" else None)
    assert err(_assign(client, h, cid, doc)) == (403, "FORBIDDEN_ROLE")
    on_duty = client.get("/v1/doctors/on-duty", headers=h)
    if role == "ADMIN":  # names for /admin, no RME
        assert on_duty.status_code == 200
    else:
        assert err(on_duty) == (403, "FORBIDDEN_ROLE")


@pytest.mark.parametrize("role", ["ALARM_CENTER", "SITE_MEDIC", "PJ_KLINIK", "ADMIN", "VIEWER"])
def test_only_doctors_have_my_cases(client: TestClient, db: Session, role: str) -> None:
    assert err(client.get("/v1/doctors/me/cases", headers=auth(db, role))) == (
        403,
        "FORBIDDEN_ROLE",
    )


def test_admin_and_viewer_cannot_read_assignments(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    cid = _open_case(client, alarm, vessel)
    for role in ("ADMIN", "VIEWER", "SITE_MEDIC"):
        assert err(client.get(f"/v1/cases/{cid}/doctor-assignments", headers=auth(db, role))) == (
            403,
            "FORBIDDEN_ROLE",
        )


def test_assignment_respects_the_vessel_scope(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    doc, _ = doctor(db)
    cid = _open_case(client, alarm, vessel)
    outsider = auth(db, "ALARM_CENTER", vessel_row(db))
    assert err(_assign(client, outsider, cid, doc)) == (404, "NOT_FOUND")
    assert err(client.get(f"/v1/cases/{cid}/doctor-assignments", headers=outsider)) == (
        404,
        "NOT_FOUND",
    )


def test_queue_list_carries_the_doctor_without_extra_queries(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    doc, _ = doctor(db, name="dr. Andi")
    with_doc, without = _open_case(client, alarm, vessel), _open_case(client, alarm, vessel)
    _assign(client, alarm, with_doc, doc)
    rows = {r["id"]: r for r in client.get("/v1/cases?limit=100", headers=alarm).json()["data"]}
    assert rows[with_doc]["doctor"]["full_name"] == "dr. Andi"
    assert rows[without]["doctor"] is None


# ---------------------------------------------------------------- doctor reads the case


def test_doctor_reads_detail_and_history_only_of_cases_assigned_to_them(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    mine, mine_h = doctor(db, name="dr. Saya")
    mine_case, other_case = _open_case(client, alarm, vessel), _open_case(client, alarm, vessel)
    _assign(client, alarm, mine_case, mine)

    detail = client.get(f"/v1/cases/{mine_case}", headers=mine_h)
    assert detail.status_code == 200 and detail.json()["data"]["doctor"]["full_name"] == "dr. Saya"
    assert client.get(f"/v1/cases/{mine_case}/events", headers=mine_h).status_code == 200
    # Another case on the very same vessel is invisible: scope is the assignment, not the vessel.
    assert err(client.get(f"/v1/cases/{other_case}", headers=mine_h)) == (404, "NOT_FOUND")
    assert err(client.get(f"/v1/cases/{other_case}/events", headers=mine_h)) == (404, "NOT_FOUND")


def test_doctor_keeps_read_but_not_write_access_after_reassign(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    old, old_h = doctor(db, name="dr. Lama")
    new, _ = doctor(db, name="dr. Baru")
    cid = _open_case(client, alarm, vessel)
    aid = _assign(client, alarm, cid, old).json()["data"]["id"]
    _reassign(client, alarm, aid, reason="Dialihkan", to=new)
    assert (
        client.get(f"/v1/cases/{cid}", headers=old_h).status_code == 200
    )  # history stays readable
    for action in ("ACCEPT", "START_CONSULT", "COMPLETE"):
        assert err(_act(client, old_h, aid, action=action)) == (422, "INVALID_TRANSITION")
    # Doctors never run case actions or touch the position: those stay with Alarm Center.
    assert err(
        client.post(f"/v1/cases/{cid}/actions", json={"action": "CLAIM"}, headers=old_h)
    ) == (
        403,
        "FORBIDDEN_ROLE",
    )
    pos = {"lat": "-1.1", "lon": "117.1"}
    assert err(client.post(f"/v1/cases/{cid}/position", json=pos, headers=old_h)) == (
        403,
        "FORBIDDEN_ROLE",
    )


def test_doctor_cannot_list_the_whole_queue(client: TestClient, db: Session) -> None:
    _, dh = doctor(db)
    assert err(client.get("/v1/cases", headers=dh)) == (403, "FORBIDDEN_ROLE")


# ---------------------------------------------------------------- concurrency (real commits)


def test_two_operators_assigning_at_once_leave_exactly_one_active_doctor(engine: Engine) -> None:
    """Both pass the 'no active doctor' check; the DB constraint + case lock let only one win."""
    with engine.begin() as c:
        v = vessel_row(c)
        ops = [scope_row(c, "ALARM_CENTER", None) for _ in range(2)]
        docs = []
        for n in ("dr. X", "dr. Y"):
            uid, _ = scope_row(c, "DOCTOR", None, n)
            c.execute(text("INSERT INTO doctor_profiles (user_id) VALUES (:u)"), {"u": uid})
            c.execute(
                text(
                    "INSERT INTO duty_shifts (doctor_id, starts_at, ends_at, duty_type) VALUES "
                    "(:u, now() - interval '1 hour', now() + interval '2 hours', 'MAIN')"
                ),
                {"u": uid},
            )
            docs.append(uid)
        cid = c.execute(
            text(
                "INSERT INTO cases (vessel_id, operational_status, workflow, pic_user_id, "
                "created_by, submitted_at) VALUES (:v, 'IN_PROGRESS', 'EVACUATION', :u, :u, now()) "
                "RETURNING id"
            ),
            {"v": v, "u": ops[0][0]},
        ).scalar_one()

    barrier = threading.Barrier(2)
    results: list[str] = []

    def go(op: tuple[uuid.UUID, uuid.UUID], doc: uuid.UUID) -> None:
        with Session(engine) as s:
            p = Principal(s.get_one(User, op[0]), uuid.uuid4(), s.get_one(UserRoleScope, op[1]))
            barrier.wait()
            try:
                assignment_service.assign(s, p, cid, doc, EventTime(datetime.now(UTC), "SYSTEM"))
                results.append("ok")
            except AppError as e:
                results.append(e.code)

    threads = [threading.Thread(target=go, args=a) for a in zip(ops, docs, strict=True)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == ["ACTIVE_DOCTOR_EXISTS", "ok"]
    count = "SELECT count(*) FROM {} WHERE case_id = :c AND {}"
    with engine.connect() as c:
        n = c.execute(
            text(count.format("doctor_assignments", "status = 'ASSIGNED'")), {"c": cid}
        ).scalar_one()
        ev = c.execute(
            text(count.format("case_events", "event_type = 'DOCTOR_ASSIGNED'")), {"c": cid}
        ).scalar_one()
    assert n == 1 and ev == 1  # the loser wrote no event either
