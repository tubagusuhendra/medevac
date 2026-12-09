"""Monitor sessions and timed vital recordings (docs/specs/VITAL_RECORDING.md VR-01..13).

Every action is one transaction: lock the case row -> validate -> write -> case_event -> audit ->
outbox -> commit (CLAUDE.md rule 7). One RUNNING recording per patient and per monitor session is
enforced by partial unique indexes (migration 013); the pre-checks only give a clearer error.

Who records (user decision 9 Dec): Alarm Center at any time within its vessel scope, so the history
exists when the doctor accepts; a doctor only after accepting (ACCEPTED / IN_CONSULTATION). An
ASSIGNED doctor reads the recording Alarm Center started.
"""

import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth.deps import Principal
from app.core.config import settings
from app.core.errors import AppError
from app.core.request_id import request_id_ctx
from app.domain.state_machines import RECORDING_DOCTOR_STATUSES, recording_transition
from app.models.access import SYSTEM_USER_ID, Device, DeviceAssignment
from app.models.cases import Case, CaseEvent, Encounter, MonitorSession, Patient, VitalRecording
from app.repositories import access as access_repo
from app.repositories import assignments as assign_repo
from app.repositories import cases as cases_repo
from app.services.case_service import EventTime, _event, visible_case

AUTO_STOP_REASON = "Sesi monitor diakhiri"


def _role(p: Principal) -> str:
    assert p.scope is not None
    return p.scope.role_code


def _audit(db: Session, p: Principal, action: str, entity: str, eid: uuid.UUID, case: Case) -> None:
    access_repo.add_audit(
        db, action, actor_id=p.user.id, ctx_scope_id=p.scope.id if p.scope else None,
        entity_type=entity, entity_id=eid, details={"case_id": str(case.id)},
    )  # fmt: skip


def _outbox(db: Session, event: str, entity: str, eid: uuid.UUID, case: Case) -> None:
    """Ids and case_no only, never vitals (rule 5)."""
    cases_repo.add_outbox(
        db, event, entity, eid, {"case_id": str(case.id), "case_no": case.case_no}
    )


def _open_case(db: Session, p: Principal, case_id: uuid.UUID) -> Case:
    """Locked, submitted, not closed. Locking the case serializes every writer of this patient."""
    case = visible_case(db, p, case_id, lock=True)
    if case.submitted_at is None or case.operational_status == "CLOSED":
        raise AppError(
            422, "CASE_LOCKED", f"Kasus tidak dapat diubah (status: {case.operational_status})"
        )
    return case


def encounter_of(db: Session, case_id: uuid.UUID) -> Encounter | None:
    return db.scalar(select(Encounter).where(Encounter.case_id == case_id))


def _ensure_encounter(db: Session, p: Principal, case: Case) -> Encounter:
    """Satu kasus = satu encounter. Created on first need (caller holds the case lock)."""
    enc = encounter_of(db, case.id)
    if enc is not None:
        return enc
    name = (case.patient.get("name") or "").strip()
    # shortcut: identity stays in cases.patient; this row only satisfies encounters.patient_id.
    # Upgrade with the structured RME (P0.03): link a crew patient and merge temporaries (PJ-03).
    patient = Patient(full_name=name or "Pasien belum teridentifikasi", is_temporary=True,
                      created_by=p.user.id)  # fmt: skip
    db.add(patient)
    db.flush()
    enc = Encounter(case_id=case.id, patient_id=patient.id)
    db.add(enc)
    db.flush()
    return enc


def active_session(db: Session, encounter_id: uuid.UUID) -> MonitorSession | None:
    return db.scalar(
        select(MonitorSession).where(
            MonitorSession.encounter_id == encounter_id, MonitorSession.ended_at.is_(None)
        )
    )


def monitors_on_vessel(db: Session, vessel_id: uuid.UUID | None, now: datetime) -> list[Device]:
    """Patient monitors placed on the case's vessel right now (device_assignments)."""
    if vessel_id is None:
        return []
    return list(
        db.scalars(
            select(Device)
            .join(DeviceAssignment, DeviceAssignment.device_id == Device.id)
            .where(
                Device.type == "MONITOR",
                DeviceAssignment.vessel_id == vessel_id,
                DeviceAssignment.installed_at <= now,
                (DeviceAssignment.removed_at.is_(None)) | (DeviceAssignment.removed_at > now),
            )
            .order_by(Device.external_id)
        )
    )


# ---------------------------------------------------------------- monitor session (Site Medic)


def start_session(
    db: Session, p: Principal, case_id: uuid.UUID, device_id: uuid.UUID, when: EventTime
) -> MonitorSession:
    case = _open_case(db, p, case_id)
    if device_id not in {d.id for d in monitors_on_vessel(db, case.vessel_id, when.at)}:
        raise AppError(422, "VALIDATION_ERROR", "Monitor tidak terpasang di kapal kasus ini")
    enc = _ensure_encounter(db, p, case)
    s = MonitorSession(encounter_id=enc.id, device_id=device_id, started_at=when.at,
                       time_source=when.source, confirmed_by=p.user.id)  # fmt: skip
    try:
        with db.begin_nested():
            db.add(s)
    except IntegrityError as e:  # uq_monitor_sessions_active_device / _encounter
        raise AppError(
            409, "MONITOR_SESSION_ACTIVE", "Monitor atau pasien sudah punya sesi monitor aktif"
        ) from e
    _event(db, p, case, "MONITOR_SESSION_STARTED", when, None,
           {"monitor_session_id": str(s.id), "device_id": str(device_id)})  # fmt: skip
    _audit(db, p, "MONITOR_SESSION_STARTED", "monitor_session", s.id, case)
    _outbox(db, "monitor_session.started", "monitor_session", s.id, case)
    db.commit()
    return s


def end_session(
    db: Session, p: Principal, session_id: uuid.UUID, reason: str | None, when: EventTime
) -> MonitorSession:
    probe = db.get(MonitorSession, session_id)
    enc = db.get(Encounter, probe.encounter_id) if probe else None
    if probe is None or enc is None:
        raise AppError(404, "NOT_FOUND", "Sesi monitor tidak ditemukan")
    case = visible_case(db, p, enc.case_id, lock=True)  # same lock order as every other writer
    s = db.get(
        MonitorSession, session_id, with_for_update={"of": MonitorSession}, populate_existing=True
    )
    assert s is not None
    if s.ended_at is not None:
        raise AppError(422, "INVALID_TRANSITION", "Sesi monitor sudah diakhiri")
    if when.at < s.started_at:
        raise AppError(422, "VALIDATION_ERROR", "Waktu akhir sebelum sesi dimulai")
    running = _running(db, enc.id, lock=True)
    if running is not None:  # VR-08: the recording stops with the session
        _finish(db, p, case, running, "AUTO_STOP", AUTO_STOP_REASON, when.at)
    s.ended_at, s.ended_by, s.end_reason = when.at, p.user.id, (reason or "").strip() or None
    _event(
        db, p, case, "MONITOR_SESSION_ENDED", when, s.end_reason, {"monitor_session_id": str(s.id)}
    )
    _audit(db, p, "MONITOR_SESSION_ENDED", "monitor_session", s.id, case)
    _outbox(db, "monitor_session.ended", "monitor_session", s.id, case)
    db.commit()
    return s


# ---------------------------------------------------------------- recording


def _running(db: Session, encounter_id: uuid.UUID, *, lock: bool = False) -> VitalRecording | None:
    q = select(VitalRecording).where(
        VitalRecording.encounter_id == encounter_id, VitalRecording.status == "RUNNING"
    )
    if lock:
        q = q.with_for_update(of=VitalRecording)
    return db.scalar(q)


def _check_recorder(db: Session, p: Principal, case: Case) -> None:
    """Alarm Center: vessel scope (already checked by visible_case). Doctor: accepted assignment."""
    role = _role(p)
    if role == "ALARM_CENTER":
        return
    if role != "DOCTOR":
        raise AppError(403, "FORBIDDEN_ROLE", "Hanya Alarm Center atau dokter yang dapat merekam")
    a = assign_repo.active_for_case(db, case.id)
    if a is None or a.doctor_id != p.user.id:
        raise AppError(403, "NOT_ASSIGNED", "Anda bukan dokter aktif kasus ini")
    if a.status not in RECORDING_DOCTOR_STATUSES:
        raise AppError(403, "NOT_ASSIGNED", "Terima penugasan dulu sebelum merekam")


def _finish(
    db: Session, p: Principal | None, case: Case, r: VitalRecording, action: str,
    reason: str | None, at: datetime,
) -> None:  # fmt: skip
    """End a RUNNING recording. `p` None = the system (planned end reached)."""
    r.status = recording_transition(action, r.status)
    r.ended_at = at
    r.updated_at = datetime.now(UTC)
    if r.status == "STOPPED":
        assert p is not None
        r.stopped_by, r.stop_reason = p.user.id, reason
    event = "VITAL_RECORDING_COMPLETED" if r.status == "COMPLETED" else "VITAL_RECORDING_STOPPED"
    data: dict[str, str | bool] = {"recording_id": str(r.id), "auto": action != "STOP"}
    if p is None:
        _system_event(db, case, event, at, data)
    else:
        _event(db, p, case, event, EventTime(at, "SYSTEM"), reason, data)
        _audit(db, p, event, "vital_recording", r.id, case)
    _outbox(db, f"vital_recording.{r.status.lower()}", "vital_recording", r.id, case)


def _system_event(
    db: Session, case: Case, event: str, at: datetime, data: dict[str, str | bool]
) -> None:
    """Event done by the system itself: actor = the inactive `system` user (migration 013)."""
    db.add(
        CaseEvent(
            case_id=case.id,
            event_type=event,
            event_at=at,
            time_source="SYSTEM",
            actor_id=SYSTEM_USER_ID,
            data=data,
            request_id=request_id_ctx.get(),
        )
    )
    access_repo.add_audit(
        db,
        event,
        actor_id=SYSTEM_USER_ID,
        entity_type="case",
        entity_id=case.id,
        details={"recording_id": data["recording_id"]},
    )


def close_expired(db: Session, case: Case, now: datetime) -> None:
    """COMPLETE a recording whose planned end has passed (VR-06). Caller holds the case lock.

    shortcut: run on every read/write of the case instead of by a worker, because the outbox worker
    does not exist yet (VITAL_RECORDING.md C-8). Upgrade: the recording job (VR-06) calls this
    per RUNNING recording each interval; keep this call as a safety net.
    """
    enc = encounter_of(db, case.id)
    r = _running(db, enc.id, lock=True) if enc else None
    if r is not None and r.planned_end_at <= now:
        _finish(db, None, case, r, "COMPLETE", None, r.planned_end_at)


def start_recording(
    db: Session, p: Principal, case_id: uuid.UUID, duration_minutes: int, note: str | None
) -> VitalRecording:
    case = _open_case(db, p, case_id)
    _check_recorder(db, p, case)
    lo, hi = settings.vital_recording_min_minutes, settings.vital_recording_max_minutes
    if not lo <= duration_minutes <= hi:
        raise AppError(
            422, "DURATION_OUT_OF_RANGE", f"Durasi harus {lo}–{hi} menit (diisi {duration_minutes})"
        )
    now = datetime.now(UTC)  # VR-03: server time, never the client's
    close_expired(db, case, now)
    enc = encounter_of(db, case.id)
    session = active_session(db, enc.id) if enc else None
    if enc is None or session is None:
        raise AppError(
            422,
            "MONITOR_SESSION_REQUIRED",
            "Monitor belum dikonfirmasi Site Medic untuk pasien ini",
        )
    if _running(db, enc.id) is not None:
        raise AppError(409, "RECORDING_ACTIVE", "Pasien ini sedang direkam")
    r = VitalRecording(
        encounter_id=enc.id, monitor_session_id=session.id, duration_minutes=duration_minutes,
        interval_seconds=settings.vital_recording_interval_seconds, started_at=now,
        planned_end_at=now + timedelta(minutes=duration_minutes), started_by=p.user.id,
        started_role=_role(p), note=(note or "").strip() or None,
    )  # fmt: skip
    try:
        with db.begin_nested():
            db.add(r)
    except IntegrityError as e:  # two Start presses at the same time (VR-UAT-06)
        raise AppError(409, "RECORDING_ACTIVE", "Pasien ini sedang direkam") from e
    when = EventTime(now, "SYSTEM")
    _event(db, p, case, "VITAL_RECORDING_STARTED", when, None,
           {"recording_id": str(r.id), "duration_minutes": duration_minutes})  # fmt: skip
    _audit(db, p, "VITAL_RECORDING_STARTED", "vital_recording", r.id, case)
    _outbox(db, "vital_recording.started", "vital_recording", r.id, case)
    db.commit()
    return r


def stop_recording(
    db: Session, p: Principal, recording_id: uuid.UUID, reason: str | None
) -> VitalRecording:
    probe = db.get(VitalRecording, recording_id)
    enc = db.get(Encounter, probe.encounter_id) if probe else None
    if probe is None or enc is None:
        raise AppError(404, "NOT_FOUND", "Perekaman tidak ditemukan")
    case = visible_case(db, p, enc.case_id, lock=True)
    _check_recorder(db, p, case)
    if not (reason and reason.strip()):
        raise AppError(422, "REASON_REQUIRED", "Menghentikan perekaman wajib disertai alasan")
    now = datetime.now(UTC)
    close_expired(db, case, now)  # already over: it is COMPLETED, and STOP below is a 422
    r = db.get(
        VitalRecording, recording_id, with_for_update={"of": VitalRecording}, populate_existing=True
    )
    assert r is not None
    _finish(db, p, case, r, "STOP", reason.strip(), now)
    db.commit()
    return r


def overview(
    db: Session, p: Principal, case_id: uuid.UUID
) -> tuple[Case, MonitorSession | None, list[VitalRecording], list[Device]]:
    """Panel data: active session, recordings (newest first), monitors on the vessel.

    Read without a lock; only when a recording is past its planned end, lock the case and close it
    (polled every few seconds by several screens, so the common path must not serialize)."""
    case = visible_case(db, p, case_id)
    now = datetime.now(UTC)
    enc = encounter_of(db, case.id)
    running = _running(db, enc.id) if enc else None
    if running is not None and running.planned_end_at <= now:
        case = visible_case(db, p, case_id, lock=True)
        close_expired(db, case, now)
        db.commit()
    if enc is None:
        return case, None, [], monitors_on_vessel(db, case.vessel_id, now)
    rows = list(
        db.scalars(
            select(VitalRecording)
            .where(VitalRecording.encounter_id == enc.id)
            .order_by(VitalRecording.started_at.desc())
            .execution_options(populate_existing=True)
        )
    )
    return case, active_session(db, enc.id), rows, monitors_on_vessel(db, case.vessel_id, now)
