"""Doctor assignment (docs/schema/sm-penugasan-dokter.png, TECHNICAL.md §6).

Alarm Center assigns and reassigns; the assigned doctor responds. The system suggests the doctor on
duty but never chooses one and never escalates on its own (TODO(SOP): response time limit is open).

Every action is one transaction: lock the case row, then the assignment -> validate -> update ->
case event -> audit -> outbox -> commit. Locking the case first (always) means two operators
assigning at the same time queue up instead of deadlocking.
"""

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth.deps import Principal
from app.core.errors import AppError
from app.domain.state_machines import (
    ASSIGNMENT_REASON_REQUIRED,
    DOCTOR_ACTIONS,
    assignment_transition,
)
from app.models.access import DoctorProfile
from app.models.cases import Case, DoctorAssignment
from app.repositories import access as access_repo
from app.repositories import assignments as repo
from app.repositories import cases as cases_repo
from app.services.case_service import EventTime, _event, visible_case

# Needs a PIC (CLAIM done) and an open, decided-on case; not NEW / RESOLVED / CLOSED.
ASSIGNABLE = ("ASSIGNED", "ESCALATED", "IN_PROGRESS")


def _ids(a: DoctorAssignment) -> dict[str, Any]:
    return {"assignment_id": str(a.id), "doctor_id": str(a.doctor_id)}


def _check_assignable(case: Case) -> None:
    if case.operational_status not in ASSIGNABLE or case.pic_user_id is None:
        raise AppError(
            422,
            "CASE_NOT_ASSIGNABLE",
            "Dokter hanya dapat ditugaskan pada kasus ber-PIC yang masih dalam penanganan",
        )


def _check_on_duty(db: Session, case: Case, doctor_id: uuid.UUID, now: datetime) -> None:
    if doctor_id not in {u.id for u, _ in repo.on_duty(db, case.vessel_id, now)}:
        raise AppError(
            422, "DOCTOR_NOT_ON_DUTY", "Dokter tidak bertugas jaga untuk kapal ini saat ini"
        )


def _audit(db: Session, p: Principal, action: str, a: DoctorAssignment, case: Case) -> None:
    access_repo.add_audit(
        db,
        action,
        actor_id=p.user.id,
        ctx_scope_id=p.scope.id if p.scope else None,
        entity_type="doctor_assignment",
        entity_id=a.id,
        details={"case_id": str(case.id), "status": a.status},
    )


def _notify(db: Session, event: str, a: DoctorAssignment, case: Case) -> None:
    """Outbox row the worker turns into a notification. No patient data, only ids and case_no."""
    cases_repo.add_outbox(
        db, event, "doctor_assignment", a.id,
        {"case_id": str(case.id), "case_no": case.case_no, "doctor_id": str(a.doctor_id)},
    )  # fmt: skip


def _new(
    db: Session, p: Principal, case: Case, doctor_id: uuid.UUID, when: EventTime,
    previous: DoctorAssignment | None, reason: str | None,
) -> DoctorAssignment:  # fmt: skip
    a = DoctorAssignment(
        case_id=case.id,
        doctor_id=doctor_id,
        status="ASSIGNED",
        previous_assignment_id=previous.id if previous else None,
        assigned_by=p.user.id,
        assigned_at=when.at,
        reason=reason,
    )
    try:
        with db.begin_nested():
            db.add(a)
    except IntegrityError as e:  # uq_doctor_assignments_active: another request got there first
        raise AppError(409, "ACTIVE_DOCTOR_EXISTS", "Kasus sudah punya dokter aktif") from e
    return a


def assign(
    db: Session, p: Principal, case_id: uuid.UUID, doctor_id: uuid.UUID, when: EventTime
) -> DoctorAssignment:
    case = visible_case(db, p, case_id, lock=True)
    _check_assignable(case)
    if repo.active_for_case(db, case.id) is not None:
        raise AppError(409, "ACTIVE_DOCTOR_EXISTS", "Kasus sudah punya dokter aktif")
    if db.get(DoctorProfile, doctor_id) is None:
        raise AppError(422, "VALIDATION_ERROR", "Pengguna bukan dokter")
    _check_on_duty(db, case, doctor_id, datetime.now(UTC))
    a = _new(db, p, case, doctor_id, when, None, None)
    _event(db, p, case, "DOCTOR_ASSIGNED", when, None, _ids(a))
    _audit(db, p, "DOCTOR_ASSIGNED", a, case)
    _notify(db, "doctor.assigned", a, case)
    db.commit()
    return a


def act(
    db: Session,
    p: Principal,
    assignment_id: uuid.UUID,
    action: str,
    reason: str | None,
    replacement_id: uuid.UUID | None,
    when: EventTime,
) -> DoctorAssignment:
    probe = db.get(DoctorAssignment, assignment_id)
    if probe is None:
        raise AppError(404, "NOT_FOUND", "Penugasan tidak ditemukan")
    # Same lock order as assign(): case first, then the assignment row.
    case = db.get(Case, probe.case_id, with_for_update={"of": Case})
    assert case is not None
    a = repo.get_for_update(db, assignment_id)
    assert a is not None
    _authorize(p, a, case, action)
    if action in ASSIGNMENT_REASON_REQUIRED and not (reason and reason.strip()):
        raise AppError(422, "REASON_REQUIRED", f"Aksi {action} wajib disertai alasan")

    before = a.status
    after = assignment_transition(action, before)
    now = datetime.now(UTC)
    if action == "REASSIGN":  # validate everything first: nothing may change before this passes
        if replacement_id is None:
            raise AppError(422, "VALIDATION_ERROR", "Dokter pengganti wajib untuk REASSIGN")
        if replacement_id == a.doctor_id:
            raise AppError(422, "VALIDATION_ERROR", "Dokter pengganti harus berbeda")
        if db.get(DoctorProfile, replacement_id) is None:
            raise AppError(422, "VALIDATION_ERROR", "Pengguna bukan dokter")
        _check_on_duty(db, case, replacement_id, now)

    a.status = after
    a.updated_at = now
    if action in ("ACCEPT", "DECLINE"):
        a.responded_at = when.at
    if action in ("DECLINE", "REASSIGN", "COMPLETE"):
        a.ended_at = when.at
    if action in ("DECLINE", "REASSIGN"):
        a.reason = reason

    data = {**_ids(a), "from": before, "to": after}
    if action == "REASSIGN":
        assert replacement_id is not None
        db.flush()  # free the unique "one active" slot before inserting the replacement
        new = _new(db, p, case, replacement_id, when, a, reason)
        data["replacement_assignment_id"] = str(new.id)
        data["replacement_doctor_id"] = str(replacement_id)
        _notify(db, "doctor.assigned", new, case)
    _event(db, p, case, f"DOCTOR_{action}", when, reason, data)
    _audit(db, p, f"DOCTOR_{action}", a, case)
    _notify(db, f"doctor.{action.lower()}", a, case)
    db.commit()
    return a


def _authorize(p: Principal, a: DoctorAssignment, case: Case, action: str) -> None:
    assert p.scope is not None
    role = p.scope.role_code
    if action in DOCTOR_ACTIONS:
        if role != "DOCTOR":
            raise AppError(403, "FORBIDDEN_ROLE", "Hanya dokter yang bertugas yang dapat merespons")
        if a.doctor_id != p.user.id:
            raise AppError(403, "NOT_ASSIGNED", "Penugasan ini bukan untuk Anda")
    else:  # REASSIGN
        if role != "ALARM_CENTER":
            raise AppError(
                403, "FORBIDDEN_ROLE", "Hanya Alarm Center yang dapat mengalihkan dokter"
            )
        if not p.can_see_vessel(case.vessel_id):
            raise AppError(404, "NOT_FOUND", "Penugasan tidak ditemukan")


def history(db: Session, p: Principal, case_id: uuid.UUID) -> list[DoctorAssignment]:
    """Alarm Center sees all; a doctor sees only the case they are (or were) assigned to."""
    case = db.get(Case, case_id)
    assert p.scope is not None
    rows = repo.history(db, case_id) if case else []
    if p.scope.role_code == "DOCTOR":
        if not any(a.doctor_id == p.user.id for a in rows):
            raise AppError(403, "NOT_ASSIGNED", "Anda tidak ditugaskan pada kasus ini")
    elif case is None or not p.can_see_vessel(case.vessel_id):
        raise AppError(404, "NOT_FOUND", "Kasus tidak ditemukan")
    return rows
