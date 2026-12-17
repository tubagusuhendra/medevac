"""Monitor sessions and timed vital recordings (docs/specs/VITAL_RECORDING.md VR-01..13).

Every action is one transaction: lock the case row -> validate -> write -> case_event -> audit ->
outbox -> commit (CLAUDE.md rule 7). One RUNNING recording per patient and per monitor session is
enforced by partial unique indexes (migration 013); the pre-checks only give a clearer error.

Who records (user decision 9 Dec): Alarm Center at any time within its vessel scope, so the history
exists when the doctor accepts; a doctor only after accepting (ACCEPTED / IN_CONSULTATION). An
ASSIGNED doctor reads the recording Alarm Center started.
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from sqlalchemy import delete, func, select, text
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth.deps import Principal
from app.core.config import settings
from app.core.errors import AppError
from app.core.request_id import request_id_ctx
from app.domain.state_machines import RECORDING_DOCTOR_STATUSES, recording_transition
from app.models.access import SYSTEM_USER_ID, Device, DeviceAssignment, User
from app.models.cases import (
    Case,
    CaseEvent,
    Encounter,
    IngestEvent,
    MonitorReading,
    MonitorSession,
    MonitorWaveform,
    Observation,
    Patient,
    RefCode,
    VitalRecording,
)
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


def active_cases_of(db: Session, device_ids: list[uuid.UUID]) -> dict[uuid.UUID, tuple[Case, bool]]:
    """Monitor -> (case it is confirmed on now, recording running there), for the banner."""
    if not device_ids:
        return {}
    running = (
        select(VitalRecording.id)
        .where(
            VitalRecording.monitor_session_id == MonitorSession.id,
            VitalRecording.status == "RUNNING",
        )
        .exists()
    )
    rows = db.execute(
        select(MonitorSession.device_id, Case, running)
        .join(Encounter, Encounter.id == MonitorSession.encounter_id)
        .join(Case, Case.id == Encounter.case_id)
        .where(MonitorSession.device_id.in_(device_ids), MonitorSession.ended_at.is_(None))
    )
    return {d: (c, r) for d, c, r in rows}


# ---------------------------------------------------------------- monitor session (SM / AC)

MOVED_REASON = "Monitor dipindah ke kasus {case_no}"
REPLACED_REASON = "Diganti monitor lain"


def _device_session(db: Session, device_id: uuid.UUID) -> tuple[MonitorSession, uuid.UUID] | None:
    """Active session of a monitor and the case it is on."""
    row = db.execute(
        select(MonitorSession, Encounter.case_id)
        .join(Encounter, Encounter.id == MonitorSession.encounter_id)
        .where(MonitorSession.device_id == device_id, MonitorSession.ended_at.is_(None))
        .execution_options(populate_existing=True)
    ).first()
    return (row[0], row[1]) if row else None


def start_session(
    db: Session, p: Principal, case_id: uuid.UUID, device_id: uuid.UUID, when: EventTime
) -> MonitorSession:
    """Confirm monitor on this patient (Site Medic or Alarm Center). No blockers: the system finds
    where the monitor is still active and ends that session (\"Monitor dipindah ke kasus …\"), and
    ends this patient's session on another monitor, all in one transaction. Running recordings
    there auto-stop (VR-08). Same monitor already on this patient: returns that session.

    Locks: the device row first (all confirmations of one monitor queue up, so its holder cannot
    change underneath), then the cases in id order (no deadlock between opposite moves)."""
    if db.get(Device, device_id, with_for_update=True) is None:
        raise AppError(422, "VALIDATION_ERROR", "Monitor tidak terpasang di kapal kasus ini")
    held = _device_session(db, device_id)
    other = held[1] if held and held[1] != case_id else None
    for cid in sorted({case_id, *([other] if other else [])}):
        if cid == case_id:
            case = _open_case(db, p, case_id)
        else:
            # The monitor is on the caller's vessel now (checked below), so the caller may release
            # it from the case it was left on, even one outside the caller's view (no data read).
            cases_repo.get_case(db, cid, for_update=True)
    if device_id not in {d.id for d in monitors_on_vessel(db, case.vessel_id, when.at)}:
        raise AppError(422, "VALIDATION_ERROR", "Monitor tidak terpasang di kapal kasus ini")
    # Re-read under the locks: an end_session may have released it meanwhile; a new holder cannot
    # appear (every start of this monitor waits on the device lock).
    held = _device_session(db, device_id)
    if held and other is None:  # same monitor already on this patient: nothing to do
        return held[0]
    if held:
        _end_locked(db, p, held[0], MOVED_REASON.format(case_no=case.case_no), when)
    enc_now = encounter_of(db, case.id)
    mine = active_session(db, enc_now.id) if enc_now else None
    if mine is not None:  # this patient on another monitor: replaced
        _end_locked(db, p, mine, REPLACED_REASON, when)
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
    return _end(db, p, session_id, reason, when, commit=True)


def _end(
    db: Session, p: Principal, session_id: uuid.UUID, reason: str | None, when: EventTime,
    *, commit: bool,
) -> MonitorSession:  # fmt: skip
    probe = db.get(MonitorSession, session_id)
    enc = db.get(Encounter, probe.encounter_id) if probe else None
    if probe is None or enc is None:
        raise AppError(404, "NOT_FOUND", "Sesi monitor tidak ditemukan")
    visible_case(db, p, enc.case_id, lock=True)  # same lock order as every other writer
    s = db.get(
        MonitorSession, session_id, with_for_update={"of": MonitorSession}, populate_existing=True
    )
    assert s is not None
    if s.ended_at is not None:
        raise AppError(422, "INVALID_TRANSITION", "Sesi monitor sudah diakhiri")
    if when.at < s.started_at:
        raise AppError(422, "VALIDATION_ERROR", "Waktu akhir sebelum sesi dimulai")
    _end_locked(db, p, s, reason, when)
    if commit:
        db.commit()
    return s


def _end_locked(
    db: Session, p: Principal, s: MonitorSession, reason: str | None, when: EventTime
) -> None:
    """End an active session; caller holds the lock on its case."""
    enc = db.get(Encounter, s.encounter_id)
    case = db.get(Case, enc.case_id) if enc else None
    assert enc is not None and case is not None
    at = max(when.at, s.started_at)  # move/replace: never end before it started (no blocker)
    running = _running(db, enc.id, lock=True)
    if running is not None:  # VR-08: the recording stops with the session
        _finish(db, p, case, running, "AUTO_STOP", AUTO_STOP_REASON, at)
    s.ended_at, s.ended_by, s.end_reason = at, p.user.id, (reason or "").strip() or None
    _event(db, p, case, "MONITOR_SESSION_ENDED", EventTime(at, when.source), s.end_reason,
           {"monitor_session_id": str(s.id)})  # fmt: skip
    _audit(db, p, "MONITOR_SESSION_ENDED", "monitor_session", s.id, case)
    _outbox(db, "monitor_session.ended", "monitor_session", s.id, case)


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

    The recording job does this every interval; it also runs on read/write of the case so the
    status is right even when the worker is down.
    """
    enc = encounter_of(db, case.id)
    r = _running(db, enc.id, lock=True) if enc else None
    if r is not None and r.planned_end_at <= now:
        copy_readings(db, r, now)  # last values before it closes
        _finish(db, None, case, r, "COMPLETE", None, r.planned_end_at)


# ---------------------------------------------------------------- recording job (VR-06)


def _bucket(r: VitalRecording, at: datetime) -> datetime:
    """Start of the interval `at` falls in, counted from the recording start."""
    step = r.interval_seconds
    return r.started_at + timedelta(seconds=step * int((at - r.started_at).total_seconds() // step))


def _window_end(r: VitalRecording) -> datetime:
    return r.ended_at or r.planned_end_at


def copy_readings(db: Session, r: VitalRecording, now: datetime) -> None:
    """Copy the monitor's readings inside the recording window into observations, one value per
    measure per interval (last value in the interval, VITAL_RECORDING.md value_rule), then refresh
    `points_recorded` / `gap_intervals`. Idempotent: the unique (recording, measure, bucket) index
    makes a rerun or a resent message a no-op (VR-11); a late reading whose measured_at is inside
    the window fills its bucket on the next run (VR-10). Gaps are never filled or bridged (VR-09).
    """
    session = db.get(MonitorSession, r.monitor_session_id)
    assert session is not None
    end = min(_window_end(r), now)
    readings = db.scalars(
        select(MonitorReading)
        .where(
            MonitorReading.device_id == session.device_id,
            MonitorReading.measured_at >= r.started_at,
            MonitorReading.measured_at < end,
        )
        .order_by(MonitorReading.measured_at, MonitorReading.received_at)
    ).all()
    last: dict[tuple[str, datetime], MonitorReading] = {}
    for m in readings:  # ordered by time: the later one in a bucket wins
        last[(m.measure_code, _bucket(r, m.measured_at))] = m
    if last:
        rows = [
            {
                "encounter_id": r.encounter_id,
                "measure_code": code,
                "value": m.value,
                "unit": m.unit,
                "source_type": "DEVICE",
                "measured_at": m.measured_at,
                "time_source": "SYSTEM",
                "entered_by": SYSTEM_USER_ID,
                "recording_id": r.id,
                "bucket_start": bucket,
                "monitor_reading_id": m.id,
            }  # fmt: skip
            for (code, bucket), m in last.items()
        ]
        stmt = (
            pg_insert(Observation)
            .values(rows)
            .on_conflict_do_nothing(
                index_elements=["recording_id", "measure_code", "bucket_start"],
                index_where=Observation.recording_id.is_not(None),
            )
        )
        db.execute(stmt)
    buckets = set(
        db.scalars(
            select(Observation.bucket_start).where(Observation.recording_id == r.id).distinct()
        )
    )
    elapsed = int((end - r.started_at).total_seconds() // r.interval_seconds)
    r.points_recorded = len(buckets)
    # Only finished intervals count as gaps; the one running now may still get data.
    done = _bucket(r, end)
    r.gap_intervals = max(0, elapsed - sum(1 for b in buckets if b is not None and b < done))
    r.updated_at = datetime.now(UTC)


# Late readings are accepted this long after a recording ended (VR-10).
LATE_WINDOW = timedelta(minutes=30)


def run_recordings(db: Session, now: datetime) -> int:
    """One job tick: copy for every RUNNING recording and recently ended ones, close expired ones.
    Each recording is its own transaction under the case lock (same order as the API)."""
    ids = list(
        db.scalars(
            select(VitalRecording.id).where(
                (VitalRecording.status == "RUNNING") | (VitalRecording.ended_at > now - LATE_WINDOW)
            )
        )
    )
    db.rollback()
    for rid in ids:
        r = db.get(VitalRecording, rid)
        enc = db.get(Encounter, r.encounter_id) if r else None
        if r is None or enc is None:
            continue
        case = db.get(Case, enc.case_id, with_for_update={"of": Case})
        assert case is not None
        r = db.get(
            VitalRecording, rid, with_for_update={"of": VitalRecording}, populate_existing=True
        )
        assert r is not None
        copy_readings(db, r, now)
        if r.status == "RUNNING" and r.planned_end_at <= now:
            _finish(db, None, case, r, "COMPLETE", None, r.planned_end_at)
        db.commit()
    return len(ids)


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


# ---------------------------------------------------------------- gateway ingest (VR-00, MON-02)

GATEWAY_CLOCK_SKEW = timedelta(minutes=5)


@dataclass(frozen=True)
class ReadingIn:
    measure_code: str
    value: Decimal
    unit: str | None


def ingest(
    db: Session, vendor: str, external_id: str, source_event_id: str, measured_at: datetime,
    values: list[ReadingIn],
) -> int:  # fmt: skip
    """Store one monitor message in staging. Returns how many values were new (0 = resent message).

    The device must be placed on a vessel at `measured_at` (device_assignments); values outside the
    RME until a recording copies them. Never logs the values (rule 5).
    """
    if measured_at > datetime.now(UTC) + GATEWAY_CLOCK_SKEW:
        raise AppError(422, "VALIDATION_ERROR", "measured_at tidak boleh di masa depan")
    device = db.scalar(
        select(Device).where(
            Device.vendor == vendor, Device.external_id == external_id, Device.type == "MONITOR"
        )
    )
    placement = (
        db.scalar(
            select(DeviceAssignment).where(
                DeviceAssignment.device_id == device.id,
                DeviceAssignment.installed_at <= measured_at,
                (DeviceAssignment.removed_at.is_(None))
                | (DeviceAssignment.removed_at > measured_at),
            )
        )
        if device
        else None
    )
    if device is None or placement is None:
        raise AppError(
            422, "DEVICE_UNKNOWN", "Monitor tidak terdaftar atau tidak terpasang di kapal"
        )
    unknown = sorted({v.measure_code for v in values} - _measure_codes(db))
    if unknown:
        raise AppError(422, "VALIDATION_ERROR", f"Kode ukur tidak dikenal: {', '.join(unknown)}")
    rows = [
        {
            "device_id": device.id,
            "device_assignment_id": placement.id,
            "source_event_id": source_event_id,
            "measure_code": v.measure_code,
            "value": v.value,
            "unit": v.unit,
            "measured_at": measured_at,
        }  # fmt: skip
        for v in values
    ]
    stmt = (
        pg_insert(MonitorReading).values(rows).on_conflict_do_nothing().returning(MonitorReading.id)
    )
    new = len(db.execute(stmt).all())
    db.commit()
    return new


def _measure_codes(db: Session) -> set[str]:
    return set(
        db.scalars(select(RefCode.code).where(RefCode.code_group == "MEASURE", RefCode.active))
    )


# ---------------------------------------------------------------- reads: vitals and history


def _read_audit(db: Session, p: Principal, action: str, case: Case) -> None:
    """RA-06: every opening of clinical history / vitals is audited (ids only)."""
    access_repo.add_audit(
        db, action, actor_id=p.user.id, ctx_scope_id=p.scope.id if p.scope else None,
        entity_type="case", entity_id=case.id, details={},
    )  # fmt: skip
    db.commit()


def observations(
    db: Session, p: Principal, case_id: uuid.UUID, start: datetime, end: datetime,
    recording_id: uuid.UUID | None,
) -> list[Observation]:  # fmt: skip
    """Vital points of the case in [start, end), oldest first (VR-07). Read is audited."""
    case = visible_case(db, p, case_id)
    enc = encounter_of(db, case.id)
    _read_audit(db, p, "VIEW_VITALS", case)
    if enc is None:
        return []
    q = select(Observation).where(
        Observation.encounter_id == enc.id,
        Observation.measured_at >= start,
        Observation.measured_at < end,
    )
    if recording_id is not None:
        q = q.where(Observation.recording_id == recording_id)
    # shortcut: capped instead of per-minute aggregation; 240 min x 6 measures = 1440 points max.
    # Upgrade with granularity=1m (min/avg/max) when ranges longer than one recording are charted.
    return list(
        db.scalars(q.order_by(Observation.measured_at, Observation.measure_code).limit(5000))
    )


@dataclass(frozen=True)
class HistoryItem:
    """One row of the Riwayat timeline (RA-01/02). `kind` drives the icon and the filter."""

    id: uuid.UUID
    kind: str  # ASSESSMENT | DOCTOR_DECISION | RECORDING | MONITOR_SESSION | CASE_EVENT | WORK_LOG
    title: str
    event_at: datetime
    entered_at: datetime
    actor_name: str
    role_code: str | None
    status: str | None  # e.g. recording status; notes are SIGNED-only in phase 1
    detail: str | None
    recording_id: uuid.UUID | None = None
    until: datetime | None = None  # recording: actual or planned end (chart range)


EVENT_KIND = {
    "SUBMIT_ASSESSMENT": "ASSESSMENT",
    "SUBMIT_CLINICAL": "DOCTOR_DECISION",
    "MONITOR_SESSION_STARTED": "MONITOR_SESSION",
    "MONITOR_SESSION_ENDED": "MONITOR_SESSION",
    "VITALS_IMPORTED": "ASSESSMENT",
}
# Recording start/stop/complete come from vital_recordings rows (one item each); skip the events.
RECORDING_EVENTS = {
    "VITAL_RECORDING_STARTED",
    "VITAL_RECORDING_STOPPED",
    "VITAL_RECORDING_COMPLETED",
}
WORK_LOG_KIND = {"ASSESSMENT_UPDATE": "ASSESSMENT", "CLINICAL_DECISION": "DOCTOR_DECISION"}


def history(
    db: Session, p: Principal, case_id: uuid.UUID, start: datetime | None, end: datetime | None,
    kinds: set[str] | None,
) -> list[HistoryItem]:  # fmt: skip
    """Phase 1 (VITAL_RECORDING.md K-5): case events, work log and recordings in one timeline,
    newest first. Read only; the opening is audited (RA-06). Clinical notes (DRAFT/SIGNED, RA-05)
    join when the structured RME exists."""
    case = visible_case(db, p, case_id)
    _read_audit(db, p, "VIEW_HISTORY", case)
    items: list[HistoryItem] = []
    for e in cases_repo.list_case_events(db, case.id):
        if e.event_type in RECORDING_EVENTS:
            continue
        items.append(HistoryItem(
            id=e.id, kind=EVENT_KIND.get(e.event_type, "CASE_EVENT"), title=e.event_type,
            event_at=e.event_at, entered_at=e.entered_at, actor_name=e.actor.full_name,
            role_code=None, status=None, detail=e.reason,
        ))  # fmt: skip
    for w in cases_repo.list_work_logs(db, case.id):
        items.append(HistoryItem(
            id=w.id, kind=WORK_LOG_KIND.get(w.entry_type, "WORK_LOG"), title=w.entry_type,
            event_at=w.event_at, entered_at=w.entered_at, actor_name=w.actor.full_name,
            role_code=w.role_code, status=None, detail=w.notes,
        ))  # fmt: skip
    enc = encounter_of(db, case.id)
    recs = (
        db.scalars(select(VitalRecording).where(VitalRecording.encounter_id == enc.id)).all()
        if enc
        else []
    )
    for r in recs:
        summary = (
            f"{r.duration_minutes} menit · {r.points_recorded} titik · {r.gap_intervals} celah"
        )
        items.append(HistoryItem(
            id=r.id, kind="RECORDING", title="VITAL_RECORDING", event_at=r.started_at,
            entered_at=r.created_at, actor_name=r.starter.full_name, role_code=r.started_role,
            status=r.status, detail=summary + (f" · {r.stop_reason}" if r.stop_reason else ""),
            recording_id=r.id, until=r.ended_at or r.planned_end_at,
        ))  # fmt: skip
    out = [
        i
        for i in items
        if (start is None or i.event_at >= start)
        and (end is None or i.event_at < end)
        and (not kinds or i.kind in kinds)
    ]
    out.sort(key=lambda i: (i.event_at, i.entered_at), reverse=True)
    # shortcut: no cursor paging; one case has tens to a few hundred items. Add a keyset cursor on
    # (event_at, id) when a case passes ~1000 items.
    return out


# ---------------------------------------------------------------- live monitor data
# (GATEWAY_CONTEC.md "Tampilan dan proses di Assessment", D2-D4, E1)


@dataclass(frozen=True)
class LatestValue:
    reading_id: uuid.UUID
    measure_code: str
    value: Decimal
    unit: str | None
    measured_at: datetime
    saved: Observation | None  # saved to the assessment (E1) with this reading


@dataclass(frozen=True)
class MonitorFeed:
    device: Device
    last_received_at: datetime
    linked: bool  # this monitor is in the patient's active session
    values: list[LatestValue]


def _latest(db: Session, device_id: uuid.UUID, enc_id: uuid.UUID | None) -> list[LatestValue]:
    rows = db.scalars(
        select(MonitorReading)
        .where(MonitorReading.device_id == device_id)
        .ext(distinct_on(MonitorReading.measure_code))
        .order_by(MonitorReading.measure_code, MonitorReading.measured_at.desc(),
                  MonitorReading.received_at.desc())
    ).all()  # fmt: skip
    saved = (
        {
            o.monitor_reading_id: o
            for o in db.scalars(
                select(Observation).where(
                    Observation.encounter_id == enc_id,
                    Observation.recording_id.is_(None),
                    Observation.monitor_reading_id.in_([r.id for r in rows]),
                )
            )
        }
        if enc_id and rows
        else {}
    )
    return [LatestValue(r.id, r.measure_code, r.value, r.unit, r.measured_at, saved.get(r.id))
            for r in rows]  # fmt: skip


def monitor_feed(
    db: Session, p: Principal, case_id: uuid.UUID
) -> tuple[list[MonitorFeed], MonitorSession | None]:
    """Monitors of the case's vessel that sent data in the last `monitor_stale_after_seconds`, plus
    the linked one whatever its age (state 5 "Data lama"). Values of an unlinked monitor are a
    preview for the Site Medic only (state 2): other roles get them only once a session links the
    monitor to this patient (spec: preview never in Detail Kasus)."""
    case = visible_case(db, p, case_id)
    now = datetime.now(UTC)
    enc = encounter_of(db, case.id)
    session = active_session(db, enc.id) if enc else None
    recent = now - timedelta(seconds=settings.monitor_stale_after_seconds)
    feeds = []
    for d in monitors_on_vessel(db, case.vessel_id, now):
        linked = session is not None and session.device_id == d.id
        last = db.scalar(select(func.max(MonitorReading.received_at))
                         .where(MonitorReading.device_id == d.id))  # fmt: skip
        if last is None or (last < recent and not linked):
            continue
        if not linked and (_role(p) != "SITE_MEDIC" or session is not None):
            continue  # preview only for the Site Medic while no monitor is linked
        feeds.append(MonitorFeed(d, last, linked, _latest(db, d.id, enc.id if enc else None)))
    return feeds, session


@dataclass(frozen=True)
class TrendPoint:
    measure_code: str
    minute: datetime
    value: Decimal  # average of the monitor's values in that minute


def monitor_trend(
    db: Session, p: Principal, case_id: uuid.UUID, start: datetime, end: datetime
) -> list[TrendPoint]:
    """Live trend for the chart before anything is recorded: the linked monitor's staging values
    (not RME), one average per measure per minute, from the moment the Site Medic confirmed the
    monitor on this patient. Same access as the Live Monitor; nothing is written."""
    case = visible_case(db, p, case_id)
    enc = encounter_of(db, case.id)
    session = active_session(db, enc.id) if enc else None
    if session is None:
        return []
    since = max(start, session.started_at.replace(microsecond=0))
    # Wall-clock minutes, so points line up with the chart's axis (date_trunc uses the session zone;
    # only zones off by a fraction of a minute would differ, none in use).
    minute = func.date_trunc("minute", MonitorReading.measured_at).label("minute")
    rows = db.execute(
        select(MonitorReading.measure_code, minute, func.avg(MonitorReading.value))
        .where(MonitorReading.device_id == session.device_id, MonitorReading.measured_at >= since,
               MonitorReading.measured_at < end)
        .group_by(MonitorReading.measure_code, minute)
        .order_by(minute, MonitorReading.measure_code)
        .limit(5000)
    ).all()  # fmt: skip
    return [TrendPoint(c, m, Decimal(v).quantize(Decimal("0.1"))) for c, m, v in rows]


@dataclass(frozen=True)
class WaveformPacket:
    channel: str
    label: str
    measured_at: datetime
    data: bytes


def monitor_waveforms(
    db: Session, p: Principal, case_id: uuid.UUID, seconds: int
) -> tuple[uuid.UUID | None, datetime | None, list[WaveformPacket]]:
    """Waveform packets of the monitor linked to this case: the last `seconds` of what arrived,
    oldest first, plus when the newest packet arrived. The window ends at the newest packet, not at
    the clock: data that reaches the server a few seconds late (queue, slow API) still draws, and
    the screen shows the delay. Older than `monitor_stale_after_seconds` = nothing. Same rule as
    the Live Monitor (not audited either): only a monitor a Site Medic confirmed on this patient,
    never a preview. Clinical data (rule 3): the route is Reader-only."""
    case = visible_case(db, p, case_id)
    enc = encounter_of(db, case.id)
    session = active_session(db, enc.id) if enc else None
    if session is None:
        return None, None, []
    floor = max(
        datetime.now(UTC) - timedelta(seconds=settings.monitor_stale_after_seconds),
        session.started_at.replace(microsecond=0),
    )
    # received_at = gateway receive time (indexed), not the monitor clock: a wrong monitor offset
    # (Contec +0800 on a WIB vessel) would otherwise leave the strip empty.
    newest = db.scalar(
        select(func.max(MonitorWaveform.received_at)).where(
            MonitorWaveform.device_id == session.device_id, MonitorWaveform.received_at >= floor
        )
    )
    if newest is None:
        return session.device_id, None, []
    rows = db.scalars(
        select(MonitorWaveform)
        .outerjoin(IngestEvent, IngestEvent.id == MonitorWaveform.ingest_event_id)
        .where(MonitorWaveform.device_id == session.device_id,
               MonitorWaveform.received_at > newest - timedelta(seconds=seconds),
               MonitorWaveform.received_at >= floor)
        # The monitor stamps whole seconds and sends a bit over one packet per second, so two can
        # share a time: the gateway's receive time keeps the trace continuous.
        .order_by(MonitorWaveform.measured_at, IngestEvent.received_at, MonitorWaveform.id)
    ).all()  # fmt: skip
    return (
        session.device_id,
        newest,
        [WaveformPacket(r.channel, r.label, r.measured_at, r.data) for r in rows],
    )


def purge_waveforms(db: Session, now: datetime) -> int:
    """Retention: waveform is a screen buffer, not RME. Called by the worker."""
    cutoff = now - timedelta(hours=settings.waveform_retention_hours)
    gone = db.execute(
        delete(MonitorWaveform)
        .where(MonitorWaveform.received_at < cutoff)
        .returning(MonitorWaveform.id)
    ).all()
    db.commit()
    return len(gone)


RETENTION_BATCH = 10_000  # rows per table per tick: short locks, ±14 M rows/day at a 60 s tick
# Order matters: readings first (a message is kept while it still has readings or waveforms).
RETENTION_SQL = {
    "readings": """DELETE FROM monitor_readings WHERE id IN (
        SELECT r.id FROM monitor_readings r WHERE r.received_at < :cutoff
          AND NOT EXISTS (SELECT 1 FROM observations o WHERE o.monitor_reading_id = r.id)
        LIMIT :n)""",
    "messages": """DELETE FROM ingest_events WHERE id IN (
        SELECT e.id FROM ingest_events e WHERE e.received_at < :cutoff
          AND NOT EXISTS (SELECT 1 FROM monitor_readings r WHERE r.ingest_event_id = e.id)
          AND NOT EXISTS (SELECT 1 FROM monitor_waveforms w WHERE w.ingest_event_id = e.id)
        LIMIT :n)""",
    "rejections": """DELETE FROM gateway_rejections WHERE id IN (
        SELECT id FROM gateway_rejections WHERE received_at < :cutoff LIMIT :n)""",
}


def purge_monitor_data(db: Session, now: datetime) -> dict[str, int]:
    """MON-22 retention, called by the worker. Deletes raw monitor data older than
    MONITOR_RETENTION_DAYS in batches: readings not saved into observations (the record keeps its
    origin), then messages left without readings or waveforms, then gateway rejections.
    Returns counts only (rule 5). 0 days = nothing is deleted."""
    if settings.monitor_retention_days <= 0:
        return {}
    p = {"cutoff": now - timedelta(days=settings.monitor_retention_days), "n": RETENTION_BATCH}
    db.execute(text("SET LOCAL medevac.retention = 'on'"))  # opens the append-only trigger (023)
    counts = {k: db.execute(text(sql), p).rowcount for k, sql in RETENTION_SQL.items()}  # type: ignore[attr-defined]
    db.execute(text("SET LOCAL medevac.retention = 'off'"))  # closed before anything else runs
    db.commit()
    return counts


def import_monitor(
    db: Session, p: Principal, case_id: uuid.UUID, session_id: uuid.UUID, note: str | None
) -> tuple[int, int, list[Observation]]:
    """E1 "Simpan vital ke assessment": the latest reading per measure of the linked monitor goes
    into observations (source DEVICE, saved by this Site Medic). A reading already saved is skipped
    (AS-03, unique index). Returns (created, skipped, rows created)."""
    case = _open_case(db, p, case_id)
    enc = encounter_of(db, case.id)
    session = active_session(db, enc.id) if enc else None
    if enc is None or session is None or session.id != session_id:
        raise AppError(
            422, "MONITOR_SESSION_REQUIRED", "Monitor belum dikonfirmasi terpasang pada pasien"
        )
    # HL7 TS has whole seconds: a reading measured in the second of the confirmation counts.
    since = session.started_at.replace(microsecond=0)
    latest = [v for v in _latest(db, session.device_id, enc.id) if v.measured_at >= since]
    if not latest:
        raise AppError(422, "NO_MONITOR_DATA", "Belum ada data monitor sejak sesi dikonfirmasi")
    fresh = [v for v in latest if v.saved is None]
    created: list[Observation] = []
    if fresh:
        stmt = (
            pg_insert(Observation)
            .values([
                {"encounter_id": enc.id, "measure_code": v.measure_code, "value": v.value,
                 "unit": v.unit, "source_type": "DEVICE", "measured_at": v.measured_at,
                 "time_source": "SYSTEM", "entered_by": p.user.id,
                 "monitor_reading_id": v.reading_id}
                for v in fresh
            ])
            .on_conflict_do_nothing(
                index_elements=["encounter_id", "monitor_reading_id"],
                index_where=Observation.recording_id.is_(None)
                & Observation.monitor_reading_id.is_not(None),
            )
            .returning(Observation)
        )  # fmt: skip
        created = list(db.scalars(stmt))
    if created:
        now = EventTime(datetime.now(UTC), "SYSTEM")
        _event(db, p, case, "VITALS_IMPORTED", now, (note or "").strip() or None,
               {"monitor_session_id": str(session.id), "count": len(created)})  # fmt: skip
        _audit(db, p, "VITALS_IMPORTED", "monitor_session", session.id, case)
        _outbox(db, "vitals.imported", "monitor_session", session.id, case)
    db.commit()
    return len(created), len(latest) - len(created), created


def user_names(db: Session, ids: list[uuid.UUID]) -> dict[uuid.UUID, str]:
    rows = db.execute(select(User.id, User.full_name).where(User.id.in_(ids))).all() if ids else []
    return {uid: name for uid, name in rows}


def stream_keys(db: Session, p: Principal, case_id: uuid.UUID) -> set[str]:
    """NOTIFY payloads one case screen listens to: the case itself, and every monitor on its
    vessel (a new reading may start the Site Medic preview). Same access rule as the reads."""
    case = visible_case(db, p, case_id)
    devices = monitors_on_vessel(db, case.vessel_id, datetime.now(UTC))
    return {f"c:{case.id}"} | {f"d:{d.id}" for d in devices}
