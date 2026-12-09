"""Intake reports, case creation and case actions (TECHNICAL.md §6, §7).

Every status change runs in one transaction: lock row -> validate state machine -> update ->
case_event -> audit -> outbox -> commit (CLAUDE.md rule 7). Services commit; on error nothing is
committed and the request session rolls back.
"""

import uuid
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth.deps import Principal
from app.core.config import settings
from app.core.errors import AppError
from app.core.request_id import request_id_ctx
from app.domain.state_machines import REASON_REQUIRED, case_transition
from app.models.access import Vessel
from app.models.cases import Case, CaseEvent, CasePositionSnapshot, IntakeReport
from app.repositories import access as access_repo
from app.repositories import assignments as assign_repo
from app.repositories import cases as repo
from app.repositories import positions as pos_repo

CLOCK_SKEW = timedelta(minutes=2)


@dataclass(frozen=True)
class EventTime:
    """When it happened (`event_at`) and how we know; `entered_at` is always the DB's now()."""

    at: datetime
    source: str

    @staticmethod
    def resolve(at: datetime | None, source: str | None, field: str = "event_at") -> "EventTime":
        now = datetime.now(UTC)
        if at is None:
            return EventTime(now, "SYSTEM")
        if at > now + CLOCK_SKEW:
            raise AppError(422, "VALIDATION_ERROR", f"{field} tidak boleh di masa depan")
        return EventTime(at, source or "REPORTED")


@dataclass(frozen=True)
class IntakeData:
    channel: str
    vessel_id: uuid.UUID | None
    case_id: uuid.UUID | None
    condition: str | None
    incident_types: list[str]
    complaint: str | None
    patient_hint: str | None
    reporter_name: str | None
    callback_phone: str | None
    incident_at: datetime | None
    reported: EventTime


@dataclass(frozen=True)
class ActionData:
    action: str
    reason: str | None
    when: EventTime
    vessel_id: uuid.UUID | None = None
    priority_code: str | None = None
    follow_up: str | None = None


def _role(p: Principal) -> str:
    assert p.scope is not None
    return p.scope.role_code


def _check_vessel(db: Session, p: Principal, vessel_id: uuid.UUID) -> None:
    if not p.can_see_vessel(vessel_id):
        raise AppError(403, "FORBIDDEN_SCOPE", "Kapal di luar cakupan Anda")
    if db.get(Vessel, vessel_id) is None:
        raise AppError(422, "VALIDATION_ERROR", "Kapal tidak ditemukan")


def _check_priority(db: Session, code: str) -> None:
    if not repo.is_ref_code(db, "PRIORITY", code):
        raise AppError(422, "VALIDATION_ERROR", "Kode prioritas tidak dikenal")


def visible_case(db: Session, p: Principal, case_id: uuid.UUID, *, lock: bool = False) -> Case:
    """404 for both missing and out-of-scope cases, so existence is not leaked.

    A DOCTOR is not scoped by vessel but by assignment (TECHNICAL.md §3): they see only cases they
    are or were assigned to. Writes still go through the assignment service, never through here.
    """
    case = repo.get_case(db, case_id, for_update=lock)
    assert p.scope is not None
    if p.scope.role_code == "DOCTOR":
        ok = case is not None and assign_repo.doctor_has_case(db, p.user.id, case_id)
    else:
        ok = case is not None and p.can_see_vessel(case.vessel_id)
    if case is None or not ok:
        raise AppError(404, "NOT_FOUND", "Kasus tidak ditemukan")
    return case


# ---------------------------------------------------------------- intake


def _same_intake(r: IntakeReport, d: IntakeData, actor: uuid.UUID) -> bool:
    return (
        r.entered_by,
        r.channel,
        r.vessel_id,
        r.case_id,
        r.condition,
        tuple(r.incident_types),
        r.complaint,
        r.patient_hint,
        r.reporter_name,
        r.callback_phone,
        r.incident_at,
    ) == (
        actor,
        d.channel,
        d.vessel_id,
        d.case_id,
        d.condition,
        tuple(d.incident_types),
        d.complaint,
        d.patient_hint,
        d.reporter_name,
        d.callback_phone,
        d.incident_at,
    ) and (d.reported.source == "SYSTEM" or r.reported_at == d.reported.at)


def _replay(db: Session, key: str, d: IntakeData, actor: uuid.UUID) -> IntakeReport:
    existing = repo.get_intake_by_key(db, key)
    assert existing is not None
    if not _same_intake(existing, d, actor):
        raise AppError(409, "DUPLICATE_REQUEST", "Idempotency-Key sudah dipakai untuk laporan lain")
    return existing


def create_intake(
    db: Session, p: Principal, d: IntakeData, idempotency_key: str | None
) -> tuple[IntakeReport, bool]:
    """Return (report, created). Same key + same payload replays the stored report."""
    if _role(p) == "SITE_MEDIC":
        assert p.scope is not None
        # A Site Medic reports for the vessel of their assignment; linking is Alarm Center's job.
        if d.case_id is not None:
            raise AppError(403, "FORBIDDEN_ROLE", "Hanya Alarm Center yang menautkan laporan")
        d = replace(d, vessel_id=d.vessel_id or p.scope.vessel_id)
    if idempotency_key and repo.get_intake_by_key(db, idempotency_key) is not None:
        return _replay(db, idempotency_key, d, p.user.id), False
    vessel_id = d.vessel_id
    if vessel_id is not None:
        _check_vessel(db, p, vessel_id)

    case: Case | None = None
    if d.case_id is not None:
        case = visible_case(db, p, d.case_id, lock=True)
        if case.operational_status == "CLOSED":
            raise AppError(422, "INVALID_TRANSITION", "Kasus sudah ditutup; buka kembali dulu")

    now = datetime.now(UTC)
    report = IntakeReport(
        idempotency_key=idempotency_key,
        case_id=d.case_id,
        vessel_id=vessel_id,
        channel=d.channel,
        condition=d.condition,
        incident_types=d.incident_types,
        complaint=d.complaint,
        patient_hint=d.patient_hint,
        reporter_name=d.reporter_name,
        callback_phone=d.callback_phone,
        incident_at=d.incident_at,
        reported_at=d.reported.at,
        received_at=now,
        time_source=d.reported.source,
        entered_by=p.user.id,
    )
    try:
        with db.begin_nested():
            db.add(report)
    except IntegrityError:
        if idempotency_key and repo.get_intake_by_key(db, idempotency_key) is not None:
            return _replay(db, idempotency_key, d, p.user.id), False  # lost a concurrent race
        raise

    if case is not None:
        _event(
            db,
            p,
            case,
            "LINK_INTAKE",
            EventTime(now, "SYSTEM"),
            None,
            {"intake_report_id": str(report.id)},
        )
    access_repo.add_audit(
        db,
        "INTAKE_CREATED",
        actor_id=p.user.id,
        ctx_scope_id=p.scope.id if p.scope else None,
        entity_type="intake_report",
        entity_id=report.id,
        details={"channel": d.channel},
    )
    repo.add_outbox(
        db,
        "intake.created",
        "intake_report",
        report.id,
        {
            "channel": d.channel,
            "condition": d.condition,
            "case_id": str(d.case_id) if d.case_id else None,
        },
    )
    db.commit()
    return report, True


INTAKE_EDITABLE = (
    "condition",
    "incident_types",
    "complaint",
    "patient_hint",
    "reporter_name",
    "callback_phone",
    "incident_at",
)


def visible_intake(
    db: Session, p: Principal, intake_id: uuid.UUID, *, lock: bool = False
) -> IntakeReport:
    """Reporter sees own reports; Alarm Center sees reports on vessels in scope. 404 otherwise."""
    r = repo.get_intake_for_update(db, intake_id) if lock else db.get(IntakeReport, intake_id)
    ok = r is not None and (
        r.entered_by == p.user.id or (_role(p) == "ALARM_CENTER" and p.can_see_vessel(r.vessel_id))
    )
    if r is None or not ok:
        raise AppError(404, "NOT_FOUND", "Laporan tidak ditemukan")
    return r


def _own_open_intake(db: Session, p: Principal, intake_id: uuid.UUID) -> IntakeReport:
    """Locked report that its reporter may still change: not cancelled, no case opened yet."""
    r = visible_intake(db, p, intake_id, lock=True)
    if r.entered_by != p.user.id:
        raise AppError(403, "NOT_REPORTER", "Hanya pelapor yang dapat mengubah laporan ini")
    if r.cancelled_at is not None:
        raise AppError(409, "INTAKE_CANCELLED", "Laporan sudah dibatalkan")
    if r.case_id is not None:
        raise AppError(409, "INTAKE_ALREADY_LINKED", "Kasus sudah dibuka dari laporan ini")
    return r


def update_intake(
    db: Session, p: Principal, intake_id: uuid.UUID, changes: dict[str, Any]
) -> IntakeReport:
    """Reporter corrects the report. Channel, vessel and the time fields stay as received."""
    r = _own_open_intake(db, p, intake_id)
    if r.channel == "QUICK_REPORT" and "condition" in changes and changes["condition"] is None:
        raise AppError(422, "VALIDATION_ERROR", "Kondisi pasien wajib diisi untuk Lapor Cepat")
    changed = sorted(k for k in INTAKE_EDITABLE if k in changes and getattr(r, k) != changes[k])
    if changed:
        for k in changed:
            setattr(r, k, changes[k])
        r.edited_at = datetime.now(UTC)
        # Field names only, never their content (CLAUDE.md rule 5).
        access_repo.add_audit(
            db,
            "INTAKE_UPDATED",
            actor_id=p.user.id,
            ctx_scope_id=p.scope.id if p.scope else None,
            entity_type="intake_report",
            entity_id=r.id,
            details={"fields": changed},
        )
        repo.add_outbox(db, "intake.updated", "intake_report", r.id, {"report_no": r.report_no})
    db.commit()
    return r


def cancel_intake(db: Session, p: Principal, intake_id: uuid.UUID, reason: str) -> IntakeReport:
    """Soft cancel: the row stays (SLA S1 start, audit trail) but leaves the queue."""
    if not reason.strip():
        raise AppError(422, "REASON_REQUIRED", "Alasan pembatalan wajib diisi")
    r = _own_open_intake(db, p, intake_id)
    r.cancelled_at = datetime.now(UTC)
    r.cancelled_by = p.user.id
    r.cancel_reason = reason.strip()
    access_repo.add_audit(
        db,
        "INTAKE_CANCELLED",
        actor_id=p.user.id,
        ctx_scope_id=p.scope.id if p.scope else None,
        entity_type="intake_report",
        entity_id=r.id,
    )
    repo.add_outbox(db, "intake.cancelled", "intake_report", r.id, {"report_no": r.report_no})
    db.commit()
    return r


# ---------------------------------------------------------------- cases


def _event(
    db: Session,
    p: Principal,
    case: Case,
    event_type: str,
    when: EventTime,
    reason: str | None,
    data: dict[str, Any],
) -> None:
    db.add(
        CaseEvent(
            case_id=case.id,
            event_type=event_type,
            event_at=when.at,
            time_source=when.source,
            actor_id=p.user.id,
            reason=reason,
            data=data,
            request_id=request_id_ctx.get(),
        )
    )


def _apply(db: Session, p: Principal, case: Case, a: ActionData) -> None:
    """Validate and apply one action to a locked case; writes event + audit + outbox."""
    if a.action in REASON_REQUIRED and not (a.reason and a.reason.strip()):
        raise AppError(422, "REASON_REQUIRED", f"Aksi {a.action} wajib disertai alasan")
    if a.action == "CLAIM" and case.pic_user_id is not None:
        raise AppError(409, "CASE_ALREADY_CLAIMED", "Kasus sudah diambil operator lain")

    before = case.operational_status
    after = case_transition(a.action, before)
    data: dict[str, Any] = {"from": before, "to": after}

    match a.action:
        case "VERIFY_VESSEL":
            if a.vessel_id is None:
                raise AppError(422, "VALIDATION_ERROR", "vessel_id wajib untuk VERIFY_VESSEL")
            _check_vessel(db, p, a.vessel_id)
            case.vessel_id = a.vessel_id
            data["vessel_id"] = str(a.vessel_id)
            # Position at the moment the vessel is known; opening never fails for lack of a fix.
            fix = pos_repo.latest_position(db, a.vessel_id)
            if fix is not None:
                pos_repo.add_snapshot(db, case.id, a.vessel_id, fix, "DEVICE", "SYSTEM", None)
            data["position"] = "SNAPSHOT" if fix is not None else "UNAVAILABLE"
        case "CLAIM":
            case.pic_user_id = p.user.id
        case "TAKEOVER":
            if case.pic_user_id == p.user.id:
                raise AppError(422, "INVALID_TRANSITION", "Anda sudah menjadi PIC kasus ini")
            data["previous_pic_id"] = str(case.pic_user_id) if case.pic_user_id else None
            case.pic_user_id = p.user.id  # SLA timers are derived from events, never reset here
        case "CHANGE_PRIORITY":
            if a.priority_code is None:
                raise AppError(422, "VALIDATION_ERROR", "priority_code wajib untuk CHANGE_PRIORITY")
            _check_priority(db, a.priority_code)
            data["previous_priority"] = case.priority_code
            data["priority_code"] = case.priority_code = a.priority_code
        case "MARK_READY":
            if case.pic_user_id != p.user.id:
                raise AppError(403, "NOT_PIC", "Hanya PIC kasus yang dapat menandai siap ditutup")
            if repo.has_running_medevac(db, case.id):
                raise AppError(422, "MEDEVAC_RUNNING", "Masih ada medevac yang berjalan")
            # TODO(SOP): MARK_READY guard is provisional; switch via env until SOP is decided.
            if settings.mark_ready_requires_consultation_done and repo.has_active_assignment(
                db, case.id
            ):
                raise AppError(422, "CONSULTATION_ACTIVE", "Konsultasi dokter belum selesai")
        case "CLOSE":
            if not (a.follow_up and a.follow_up.strip()):
                raise AppError(422, "VALIDATION_ERROR", "Keputusan tindak lanjut wajib diisi")
            data["follow_up"] = a.follow_up

    case.operational_status = after
    case.updated_at = datetime.now(UTC)
    _event(db, p, case, a.action, a.when, a.reason, data)
    access_repo.add_audit(
        db,
        f"CASE_{a.action}",
        actor_id=p.user.id,
        ctx_scope_id=p.scope.id if p.scope else None,
        entity_type="case",
        entity_id=case.id,
        details={"from": before, "to": after},
    )
    repo.add_outbox(
        db,
        f"case.{a.action.lower()}",
        "case",
        case.id,
        {"case_no": case.case_no, "from": before, "to": after},
    )


def create_case(
    db: Session,
    p: Principal,
    intake_report_id: uuid.UUID,
    vessel_id: uuid.UUID | None,
    priority_code: str | None,
    related_case_id: uuid.UUID | None,
    claim: bool,
) -> Case:
    """Open a case from an unlinked intake; optionally VERIFY_VESSEL and CLAIM atomically."""
    intake = repo.get_intake_for_update(db, intake_report_id)
    if intake is None or not p.can_see_vessel(intake.vessel_id):
        raise AppError(404, "NOT_FOUND", "Laporan tidak ditemukan")
    if intake.cancelled_at is not None:
        raise AppError(409, "INTAKE_CANCELLED", "Laporan sudah dibatalkan pelapor")
    if intake.case_id is not None:
        raise AppError(409, "INTAKE_ALREADY_LINKED", "Laporan sudah ditautkan ke kasus")
    if priority_code is not None:
        _check_priority(db, priority_code)
    if related_case_id is not None:
        visible_case(db, p, related_case_id)

    now = EventTime(datetime.now(UTC), "SYSTEM")
    case = Case(
        operational_status="NEW_REPORT",
        priority_code=priority_code,
        related_case_id=related_case_id,
        created_by=p.user.id,
    )
    db.add(case)
    db.flush()  # case_no comes from the DB sequence
    intake.case_id = case.id
    _event(
        db,
        p,
        case,
        "CREATE",
        now,
        None,
        {"intake_report_id": str(intake.id), "priority_code": priority_code},
    )
    access_repo.add_audit(
        db,
        "CASE_CREATED",
        actor_id=p.user.id,
        ctx_scope_id=p.scope.id if p.scope else None,
        entity_type="case",
        entity_id=case.id,
    )
    repo.add_outbox(db, "case.created", "case", case.id, {"case_no": case.case_no})

    if vessel_id is not None:
        _apply(db, p, case, ActionData("VERIFY_VESSEL", None, now, vessel_id=vessel_id))
    if claim:
        _apply(db, p, case, ActionData("CLAIM", None, now))
    db.commit()
    return case


def run_action(db: Session, p: Principal, case_id: uuid.UUID, a: ActionData) -> Case:
    case = visible_case(db, p, case_id, lock=True)
    _apply(db, p, case, a)
    db.commit()
    return case


def record_position(
    db: Session, p: Principal, case_id: uuid.UUID, lat: Decimal, lon: Decimal, when: EventTime
) -> CasePositionSnapshot:
    """Manual position for a case (Alarm Center) while no GPS feed exists. Adds a snapshot row."""
    case = visible_case(db, p, case_id)
    if case.vessel_id is None:
        raise AppError(422, "VESSEL_REQUIRED", "Konfirmasi kapal dulu sebelum mencatat posisi")
    snap = pos_repo.add_snapshot(
        db,
        case.id,
        case.vessel_id,
        pos_repo.Fix(lat, lon, when.at),
        "MANUAL",
        when.source,
        p.user.id,
    )
    _event(db, p, case, "POSITION_RECORDED", when, None, {"source": "MANUAL"})
    access_repo.add_audit(
        db,
        "CASE_POSITION_RECORDED",
        actor_id=p.user.id,
        ctx_scope_id=p.scope.id if p.scope else None,
        entity_type="case",
        entity_id=case.id,
    )
    db.commit()
    return snap
