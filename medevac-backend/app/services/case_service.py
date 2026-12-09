"""Intake reports, cases, form sections, work log and case actions (TECHNICAL.md §6, §7;
HANDOFF_FRONTEND.md §5).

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
from app.core.errors import AppError
from app.core.request_id import request_id_ctx
from app.domain.state_machines import (
    ACTION_ROLES,
    REASON_REQUIRED,
    case_transition,
    editable_by_site_medic,
)
from app.models.access import DoctorProfile, Vessel
from app.models.cases import (
    Case,
    CaseEvent,
    CasePositionSnapshot,
    CaseWorkLog,
    DoctorAssignment,
    IntakeReport,
)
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


def _role(p: Principal) -> str:
    assert p.scope is not None
    return p.scope.role_code


def _check_vessel(db: Session, p: Principal, vessel_id: uuid.UUID) -> None:
    if not p.can_see_vessel(vessel_id):
        raise AppError(403, "FORBIDDEN_SCOPE", "Kapal di luar cakupan Anda")
    if db.get(Vessel, vessel_id) is None:
        raise AppError(422, "VALIDATION_ERROR", "Kapal tidak ditemukan")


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

# Audit action per case action (web Audit Trail, REQUIREMENTS §0.1). Labels live in the UI.
AUDIT_ACTION = {
    "SUBMIT_ASSESSMENT": "UPDATE_STATUS",
    "CLAIM": "CLAIM_CASE",
    "RESOLVE": "ALARM_DECISION",
    "REQUEST_INFO": "ALARM_DECISION",
    "ESCALATE": "ALARM_DECISION",
    "PROCEED_EVACUATION": "ALARM_DECISION",
    "CLOSE": "CLOSE_CASE",
    "SUBMIT_CLINICAL": "SUBMIT_CLINICAL_DECISION",
    "UPDATE_EVACUATION": "UPDATE_EVACUATION",
    "CONFIRM_HANDOVER": "UPDATE_STATUS",
    "VERIFY_VESSEL": "VERIFY_VESSEL",
    "TAKEOVER": "TAKEOVER",
    "REOPEN": "REOPEN",
}
DECISION = {
    "RESOLVE": "RESOLVE_BY_ALARM_CENTER",
    "REQUEST_INFO": "REQUEST_MORE_INFORMATION",
    "ESCALATE": "ESCALATE_TO_DOCTOR",
    "PROCEED_EVACUATION": "PROCEED_TO_EVACUATION",
}
LATE_EVACUATION = ("PATIENT_PICKED_UP", "ARRIVED_AT_HOSPITAL")


@dataclass(frozen=True)
class ActionData:
    action: str
    reason: str | None
    when: EventTime
    vessel_id: uuid.UUID | None = None
    doctor_id: uuid.UUID | None = None
    evacuation_status: str | None = None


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


def _work_log(
    db: Session, p: Principal, case: Case, entry_type: str, notes: str, when: EventTime
) -> CaseWorkLog:
    row = CaseWorkLog(
        case_id=case.id,
        entry_type=entry_type,
        notes=notes,
        actor_id=p.user.id,
        role_code=_role(p),
        event_at=when.at,
        time_source=when.source,
    )
    db.add(row)
    return row


def _audit(db: Session, p: Principal, case: Case, action: str, details: dict[str, Any]) -> None:
    """`details` holds field names and status codes only, never clinical content (rule 5)."""
    access_repo.add_audit(
        db,
        action,
        actor_id=p.user.id,
        ctx_scope_id=p.scope.id if p.scope else None,
        entity_type="case",
        entity_id=case.id,
        details=details,
    )


def _check_ref(db: Session, group: str, code: str | None) -> None:
    if code is not None and not repo.is_ref_code(db, group, code):
        raise AppError(422, "VALIDATION_ERROR", f"Kode {group} tidak dikenal: {code}")


GEO_CLOCK_SKEW = timedelta(minutes=5)  # device clocks drift; a fix slightly ahead is accepted


def _check_geo(geo: dict[str, Any], now: datetime) -> None:
    """GEO-20..22 on the merged section, so a partial PATCH cannot leave half a coordinate."""
    if (geo.get("lat") is None) != (geo.get("lng") is None):
        raise AppError(422, "VALIDATION_ERROR", "Latitude dan longitude harus diisi bersama")
    if geo.get("lat") is not None and not (geo.get("source") and geo.get("measured_at")):
        raise AppError(422, "VALIDATION_ERROR", "Koordinat wajib disertai sumber dan waktu lokasi")
    at = geo.get("measured_at")
    if at and datetime.fromisoformat(at) > now + GEO_CLOCK_SKEW:
        raise AppError(422, "VALIDATION_ERROR", "Waktu lokasi tidak boleh di masa depan")


def visible_case(db: Session, p: Principal, case_id: uuid.UUID, *, lock: bool = False) -> Case:
    """404 for missing, deleted, out-of-scope cases and other people's drafts (no existence leak).

    A DOCTOR is scoped by assignment, not vessel (TECHNICAL.md §3): only cases they are or were
    assigned to.
    """
    case = repo.get_case(db, case_id, for_update=lock)
    assert p.scope is not None
    ok = case is not None and case.deleted_at is None
    if ok and case is not None:
        if p.scope.role_code == "DOCTOR":
            ok = assign_repo.doctor_has_case(db, p.user.id, case_id)
        else:
            ok = p.can_see_vessel(case.vessel_id) and (
                case.submitted_at is not None or case.created_by == p.user.id
            )
    if case is None or not ok:
        raise AppError(404, "NOT_FOUND", "Kasus tidak ditemukan")
    return case


def _escalate(db: Session, p: Principal, case: Case, doctor_id: uuid.UUID, when: EventTime) -> None:
    """Assign the chosen doctor in the same transaction, so they can read the case (A9)."""
    if db.get(DoctorProfile, doctor_id) is None:
        raise AppError(422, "VALIDATION_ERROR", "Pengguna bukan dokter")
    active = assign_repo.active_for_case(db, case.id)
    if active is not None:
        if active.doctor_id != doctor_id:
            raise AppError(
                409, "ACTIVE_DOCTOR_EXISTS", "Kasus sudah punya dokter aktif; alihkan dulu"
            )
        return
    db.add(
        DoctorAssignment(
            case_id=case.id, doctor_id=doctor_id, assigned_by=p.user.id, assigned_at=when.at
        )
    )


def _apply(db: Session, p: Principal, case: Case, a: ActionData) -> None:
    """Validate and apply one action to a locked case: status + timeline event + work log +
    audit + outbox (HANDOFF_FRONTEND §5)."""
    if a.action in REASON_REQUIRED and not (a.reason and a.reason.strip()):
        raise AppError(422, "REASON_REQUIRED", f"Aksi {a.action} wajib disertai alasan")

    if a.action == "CLAIM" and case.pic_user_id not in (None, p.user.id):
        raise AppError(409, "CASE_ALREADY_CLAIMED", "Kasus sudah diambil operator lain")

    before = case.operational_status
    after, workflow = case_transition(a.action, before, case.workflow)
    data: dict[str, Any] = {"from": before, "to": after}
    audit = AUDIT_ACTION[a.action]
    audit_details: dict[str, Any] = {"field": "status", "previous": before, "next": after}
    log: tuple[str, str] | None = None
    review = dict(case.review)

    match a.action:
        case "SUBMIT_ASSESSMENT":
            if not editable_by_site_medic(before, case.workflow):
                raise AppError(422, "CASE_LOCKED", f"Kasus tidak dapat diedit (status: {before})")
            if (
                not (case.patient.get("name") or "").strip()
                or not (case.geo.get("site_name") or "").strip()
            ):
                raise AppError(
                    422, "VALIDATION_ERROR", "Lengkapi Nama Karyawan dan Nama Lokasi sebelum submit"
                )
            resubmit = before == "PENDING_INFORMATION"
            if resubmit:
                case.info_returned_at = a.when.at
                audit = "RESUBMIT_ASSESSMENT"
            case.submitted_at = case.submitted_at or a.when.at
            data["resubmit"] = resubmit
            log = (
                "ASSESSMENT_UPDATE",
                "Informasi tambahan dikirim ke Alarm Center."
                if resubmit
                else "Assessment awal dikirim ke Alarm Center.",
            )
        case "CLAIM":
            if case.info_returned_at is not None:
                audit = "ACKNOWLEDGE_INFO_RETURN"
                data["info_returned"] = True
            case.info_returned_at = None
            case.pic_user_id = p.user.id
        case "RESOLVE" | "REQUEST_INFO" | "PROCEED_EVACUATION":
            if a.action == "PROCEED_EVACUATION" and case.evacuation_status in (
                "NOT_STARTED",
                "AWAITING_CLINICAL_DECISION",
            ):
                case.evacuation_status = "REQUESTED"
        case "ESCALATE":
            doctor_id = a.doctor_id or review.get("assigned_doctor_id")
            if doctor_id is None:
                raise AppError(
                    422, "DOCTOR_REQUIRED", "Pilih dokter di field Assigned Doctor sebelum Escalate"
                )
            doctor_id = uuid.UUID(str(doctor_id))
            _escalate(db, p, case, doctor_id, a.when)
            review["assigned_doctor_id"] = str(doctor_id)
            data["doctor_id"] = str(doctor_id)
            if case.evacuation_status == "NOT_STARTED":
                case.evacuation_status = "AWAITING_CLINICAL_DECISION"
        case "CLOSE":
            assert a.reason is not None
            review["closure_notes"] = a.reason.strip()
            log = ("CLOSURE", a.reason.strip())
        case "SUBMIT_CLINICAL":
            active = assign_repo.active_for_case(db, case.id)
            if active is None or active.doctor_id != p.user.id:
                raise AppError(403, "NOT_ASSIGNED", "Anda bukan dokter aktif kasus ini")
            if case.clinical_submitted_at is not None:
                raise AppError(422, "INVALID_TRANSITION", "Clinical Decision sudah dikirim")
            case.clinical_submitted_at = a.when.at
            if case.clinical.get("evacuation_recommendation"):
                case.evacuation_status = "REQUESTED"
            log = ("CLINICAL_DECISION", "Clinical Decision dikirim ke Alarm Center.")
        case "UPDATE_EVACUATION":
            if a.evacuation_status is None:
                raise AppError(422, "VALIDATION_ERROR", "evacuation_status wajib")
            audit_details = {
                "field": "evacuation_status",
                "previous": case.evacuation_status,
                "next": a.evacuation_status,
            }
            data["evacuation_status"] = case.evacuation_status = a.evacuation_status
            if a.evacuation_status in LATE_EVACUATION and before == "IN_PROGRESS":
                workflow = "HOSPITAL_HANDOVER"
            log = ("EVACUATION_COORDINATION", f"Status evakuasi: {a.evacuation_status}")
        case "CONFIRM_HANDOVER":
            case.evacuation_status = "HANDOVER_COMPLETED"
            log = ("HOSPITAL_HANDOVER", "Serah terima rumah sakit dikonfirmasi.")
        case "VERIFY_VESSEL":
            if a.vessel_id is None:
                raise AppError(422, "VALIDATION_ERROR", "vessel_id wajib untuk VERIFY_VESSEL")
            _check_vessel(db, p, a.vessel_id)
            case.vessel_id = a.vessel_id
            data["vessel_id"] = str(a.vessel_id)
            audit_details = {"field": "vessel_id"}
            # Position at the moment the vessel is known; opening never fails for lack of a fix.
            fix = pos_repo.latest_position(db, a.vessel_id)
            if fix is not None:
                pos_repo.add_snapshot(db, case.id, a.vessel_id, fix, "DEVICE", "SYSTEM", None)
            data["position"] = "SNAPSHOT" if fix is not None else "UNAVAILABLE"
        case "TAKEOVER":
            if case.pic_user_id is None:
                raise AppError(422, "INVALID_TRANSITION", "Kasus belum punya PIC; gunakan CLAIM")
            if case.pic_user_id == p.user.id:
                raise AppError(422, "INVALID_TRANSITION", "Anda sudah menjadi PIC kasus ini")
            data["previous_pic_id"] = str(case.pic_user_id)
            audit_details = {"field": "pic_user_id"}
            case.pic_user_id = p.user.id  # SLA timers are derived from events, never reset here

    if a.action in DECISION:
        review["decision"] = DECISION[a.action]
        log = ("ALARM_CENTER_REVIEW", f"Keputusan Alarm Center: {DECISION[a.action]}")
    case.review = review
    case.operational_status = after
    case.workflow = workflow
    case.updated_at = datetime.now(UTC)
    _event(db, p, case, a.action, a.when, a.reason, data)
    if log is not None:
        _work_log(db, p, case, log[0], log[1], a.when)
    _audit(db, p, case, audit, audit_details)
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
    """Alarm Center opens a case from an unlinked intake (already in the queue, not a draft);
    optionally VERIFY_VESSEL and CLAIM atomically."""
    intake = repo.get_intake_for_update(db, intake_report_id)
    if intake is None or not p.can_see_vessel(intake.vessel_id):
        raise AppError(404, "NOT_FOUND", "Laporan tidak ditemukan")
    if intake.cancelled_at is not None:
        raise AppError(409, "INTAKE_CANCELLED", "Laporan sudah dibatalkan pelapor")
    if intake.case_id is not None:
        raise AppError(409, "INTAKE_ALREADY_LINKED", "Laporan sudah ditautkan ke kasus")
    if related_case_id is not None:
        visible_case(db, p, related_case_id)

    now = EventTime(datetime.now(UTC), "SYSTEM")
    case = Case(
        priority_code=priority_code or "P3",
        related_case_id=related_case_id,
        created_by=p.user.id,
        source="SITE_MEDIC" if intake.channel == "QUICK_REPORT" else "ALARM_CENTER",
        workflow="ALARM_REVIEW",
        submitted_at=now.at,
    )
    db.add(case)
    db.flush()  # case_no comes from the DB sequence
    intake.case_id = case.id
    _event(db, p, case, "CREATE", now, None,
           {"intake_report_id": str(intake.id), "priority_code": case.priority_code})  # fmt: skip
    _audit(db, p, case, "CREATE_CASE", {})
    repo.add_outbox(db, "case.created", "case", case.id, {"case_no": case.case_no})

    if vessel_id is not None:
        _apply(db, p, case, ActionData("VERIFY_VESSEL", None, now, vessel_id=vessel_id))
    if claim:
        _apply(db, p, case, ActionData("CLAIM", None, now))
    db.commit()
    return case


def _holds_site_medic_scope(db: Session, p: Principal) -> bool:
    """ACS-01: an Alarm Center session may write Site Medic forms only if the same account also
    holds an active SITE_MEDIC scope (read from the DB scope rows, never from a token claim)."""
    scopes = access_repo.active_scopes(db, p.user.id, datetime.now(UTC))
    return any(s.role_code == "SITE_MEDIC" for s in scopes)


def _writes_assessment(db: Session, p: Principal, case: Case) -> bool:
    """Who may fill the Site Medic sections (and submit): a Site Medic, or an Alarm Center that
    also holds the Site Medic role and is the creator of this very case (ACS-02, ACS-04)."""
    role = _role(p)
    if role == "SITE_MEDIC":
        return True
    return (
        role == "ALARM_CENTER" and case.created_by == p.user.id and _holds_site_medic_scope(db, p)
    )


def create_draft(db: Session, p: Principal, vessel_id: uuid.UUID | None = None) -> Case:
    """A1: "New Emergency Case". A draft is visible only to its creator.

    Site Medic: vessel = their scope. Alarm Center that also holds Site Medic (ACS-01): the vessel
    defaults to the active scope's and may be changed to any vessel the scope covers (ACS-03); a
    scope for all vessels must name one, because a case without a vessel cannot be reported on."""
    assert p.scope is not None
    role = _role(p)
    if role == "ALARM_CENTER":
        if not _holds_site_medic_scope(db, p):
            raise AppError(403, "FORBIDDEN_ROLE", "Akun ini tidak memiliki role Site Medic")
        target = vessel_id or p.scope.vessel_id
        if target is None:
            raise AppError(422, "VALIDATION_ERROR", "Pilih kapal untuk kasus ini")
        _check_vessel(db, p, target)
    else:
        if vessel_id not in (None, p.scope.vessel_id):
            raise AppError(403, "FORBIDDEN_SCOPE", "Kapal di luar cakupan Anda")
        target = p.scope.vessel_id
    now = EventTime(datetime.now(UTC), "SYSTEM")
    case = Case(vessel_id=target, created_by=p.user.id, source=role)
    db.add(case)
    db.flush()
    _event(db, p, case, "CREATE", now, None, {"draft": True})
    _audit(db, p, case, "CREATE_CASE", {})
    db.commit()
    db.refresh(case)
    return case


def delete_draft(db: Session, p: Principal, case_id: uuid.UUID) -> None:
    """A4: soft delete, only drafts never sent (HANDOFF §9). TODO(SOP): confirm delete rule.
    An Alarm Center session may delete its own draft too (ACS-01), not any other case."""
    case = visible_case(db, p, case_id, lock=True)
    if _role(p) == "ALARM_CENTER" and not _writes_assessment(db, p, case):
        raise AppError(403, "FORBIDDEN_ROLE", "Role tidak berwenang untuk aksi ini")
    if case.created_by != p.user.id or case.submitted_at is not None:
        raise AppError(422, "CASE_LOCKED", "Hanya draft yang belum dikirim yang dapat dihapus")
    case.deleted_at = datetime.now(UTC)
    _audit(db, p, case, "DELETE_DRAFT", {})
    db.commit()


# Which role edits which section, and when (HANDOFF §5 A2, A6, A14; §6.4 clinical draft).
ASSESSMENT_SECTIONS = ("patient", "vital", "geo", "field_situation")


def update_case(db: Session, p: Principal, case_id: uuid.UUID, changes: dict[str, Any]) -> Case:
    """Save form sections. Sections merge key by key; the status never changes here."""
    role = _role(p)
    case = visible_case(db, p, case_id, lock=True)
    when = EventTime(datetime.now(UTC), "SYSTEM")
    sections = set(changes)
    assessment = {*ASSESSMENT_SECTIONS, "classification_code"}
    allowed = {
        "SITE_MEDIC": assessment,
        "ALARM_CENTER": {"review", "evacuation"},
        "DOCTOR": {"clinical"},
    }.get(role, set())
    # ACS-02/04: Alarm Center filling the form of its own draft (also holding the Site Medic role).
    own_assessment = (
        role == "ALARM_CENTER"
        and sections & assessment
        and editable_by_site_medic(case.operational_status, case.workflow)
        and _writes_assessment(db, p, case)
    )
    if own_assessment:
        allowed = allowed | assessment
    if not sections <= allowed:
        raise AppError(403, "FORBIDDEN_ROLE", "Role tidak berwenang mengubah bagian ini")

    if role == "SITE_MEDIC" or (own_assessment and not sections & {"review", "evacuation"}):
        if not editable_by_site_medic(case.operational_status, case.workflow):
            raise AppError(
                422, "CASE_LOCKED", f"Kasus tidak dapat diedit (status: {case.operational_status})"
            )
        _check_ref(db, "CASE_CLASSIFICATION", changes.get("classification_code"))
        _check_ref(db, "COMPANY", changes.get("patient", {}).get("company"))
        _check_ref(db, "SITE_FACILITY_TYPE", changes.get("geo", {}).get("facility_type"))
        _check_ref(db, "LOCATION_SOURCE", changes.get("geo", {}).get("source"))
        log = ("ASSESSMENT_UPDATE", "Draft disimpan.")
    elif role == "ALARM_CENTER":
        if case.operational_status in ("NEW", "CLOSED"):
            raise AppError(422, "CASE_LOCKED", "Klaim kasus dulu; kasus Closed tidak dapat diubah")
        review = changes.get("review", {})
        _check_ref(db, "CASE_CLASSIFICATION", review.get("classification"))
        if (
            review.get("assigned_doctor_id")
            and db.get(DoctorProfile, uuid.UUID(review["assigned_doctor_id"])) is None
        ):
            raise AppError(422, "VALIDATION_ERROR", "Pengguna bukan dokter")
        # Review values override the case values (prototype `syncReview`).
        case.classification_code = review.get("classification") or case.classification_code
        case.priority_code = review.get("priority") or case.priority_code
        case.severity_code = review.get("severity") or case.severity_code
        if "evacuation" in changes and "review" not in changes:
            evac_type = changes["evacuation"].get("type")
            notes = f"Request {evac_type}" if evac_type else "Detail evakuasi disimpan."
            log = ("EVACUATION_COORDINATION", notes)
        else:
            log = ("ALARM_CENTER_REVIEW", review.get("review_notes") or "Review disimpan.")
    else:  # DOCTOR: clinical draft until submitted (DB trigger locks it after)
        active = assign_repo.active_for_case(db, case.id)
        if active is None or active.doctor_id != p.user.id:
            raise AppError(403, "NOT_ASSIGNED", "Anda bukan dokter aktif kasus ini")
        if case.clinical_submitted_at is not None:
            raise AppError(422, "CASE_LOCKED", "Clinical Decision sudah dikirim")
        log = None

    if "geo" in changes:
        _check_geo({**case.geo, **changes["geo"]}, when.at)
    for key, value in changes.items():
        current = getattr(case, key)
        setattr(case, key, {**current, **value} if isinstance(current, dict) else value)
    case.updated_at = when.at
    if log is not None:
        _work_log(db, p, case, log[0], log[1], when)
    _audit(db, p, case, "UPDATE_CASE", {"fields": sorted(sections)})
    db.commit()
    return case


def add_work_log(
    db: Session, p: Principal, case_id: uuid.UUID, entry_type: str, notes: str, when: EventTime
) -> CaseWorkLog:
    """A17. A doctor writes only while assigned (active); others by case visibility."""
    if not notes.strip():
        raise AppError(422, "VALIDATION_ERROR", "Catatan work log tidak boleh kosong")
    case = visible_case(db, p, case_id)
    if _role(p) == "DOCTOR":
        active = assign_repo.active_for_case(db, case.id)
        if active is None or active.doctor_id != p.user.id:
            raise AppError(403, "NOT_ASSIGNED", "Anda bukan dokter aktif kasus ini")
    row = _work_log(db, p, case, entry_type, notes.strip(), when)
    _audit(db, p, case, "ADD_WORK_LOG", {"entry_type": entry_type})
    db.commit()
    return row


def run_action(db: Session, p: Principal, case_id: uuid.UUID, a: ActionData) -> Case:
    role = _role(p)
    # ACS-02: only the Alarm Center creator of a draft (who also holds the Site Medic role) may
    # submit it; every other action keeps the role check first, so a wrong role is 403, not 404.
    own_submit = a.action == "SUBMIT_ASSESSMENT" and role == "ALARM_CENTER"
    if not own_submit and ACTION_ROLES.get(a.action, "ALARM_CENTER") != role:
        raise AppError(403, "FORBIDDEN_ROLE", "Role tidak berwenang untuk aksi ini")
    case = visible_case(db, p, case_id, lock=True)
    if own_submit:
        if not _writes_assessment(db, p, case):
            raise AppError(403, "FORBIDDEN_ROLE", "Role tidak berwenang untuk aksi ini")
        _apply(db, p, case, a)
        # Every submit, also the resubmit after REQUEST_INFO (back in NEW), is claimed by the
        # creator at once: an emergency case must not wait in the shared queue.
        _apply(db, p, case, ActionData("CLAIM", None, a.when))
    else:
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
