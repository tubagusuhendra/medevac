"""Monitor sessions and timed vital recordings (docs/specs/VITAL_RECORDING.md, VR-04/05).

Paths are case-based (`/cases/{id}/...`, decision G-3): the encounter is created on the first
monitor session. Role + vessel scope + assignment are checked in `vital_recording_service`.
"""

import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from app.auth.deps import DbDep, Principal, require_role
from app.core.config import settings
from app.core.response import ApiResponse, ok
from app.domain.state_machines import RecordingStatus
from app.services import vital_recording_service as svc
from app.services.case_service import EventTime

router = APIRouter(prefix="/v1", tags=["vital-recordings"])
Uuid = uuid.UUID

# Viewer and Admin never read vitals (rule 3, VITAL_RECORDING.md hak akses).
Reader = Annotated[
    Principal, Depends(require_role("ALARM_CENTER", "SITE_MEDIC", "PJ_KLINIK", "DOCTOR"))
]
SiteMedic = Annotated[Principal, Depends(require_role("SITE_MEDIC"))]
Recorder = Annotated[Principal, Depends(require_role("ALARM_CENTER", "DOCTOR"))]

ERRORS: dict[int | str, dict[str, Any]] = {
    403: {"description": "FORBIDDEN_ROLE / NOT_ASSIGNED (dokter belum menerima penugasan)"},
    404: {"description": "NOT_FOUND (kasus di luar cakupan juga 404)"},
    409: {"description": "RECORDING_ACTIVE / MONITOR_SESSION_ACTIVE"},
    422: {"description": "MONITOR_SESSION_REQUIRED / DURATION_OUT_OF_RANGE / REASON_REQUIRED"},
}


class UserRef(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: Uuid
    full_name: str


class MonitorOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: Uuid
    vendor: str = Field(examples=["Contec"])
    model: str = Field(examples=["CMS8000"])
    external_id: str = Field(examples=["KPL-001-MONITOR"])


class MonitorSessionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: Uuid
    device: MonitorOut
    started_at: datetime = Field(description="Waktu monitor dikonfirmasi terpasang")
    confirmer: UserRef
    ended_at: datetime | None


class RecordingOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: Uuid
    status: RecordingStatus
    duration_minutes: int = Field(examples=[60])
    interval_seconds: int = Field(examples=[60])
    started_at: datetime = Field(description="Waktu server saat Mulai rekam")
    planned_end_at: datetime
    ended_at: datetime | None
    starter: UserRef
    started_role: Literal["DOCTOR", "ALARM_CENTER"]
    stopper: UserRef | None
    stop_reason: str | None
    note: str | None
    points_recorded: int
    gap_intervals: int


class RecordingConfigOut(BaseModel):
    min_minutes: int = Field(examples=[5])
    max_minutes: int = Field(examples=[240])
    interval_seconds: int = Field(examples=[60])
    quick_options: list[int] = Field(examples=[[15, 30, 60, 120]])


class VitalPanelOut(BaseModel):
    """Everything the Perekaman vital panel needs in one poll."""

    session: MonitorSessionOut | None = Field(description="Sesi monitor aktif; null = belum ada")
    recordings: list[RecordingOut] = Field(description="Terbaru dulu; RUNNING paling atas")
    monitors: list[MonitorOut] = Field(description="Monitor terpasang di kapal kasus (pilihan SM)")
    config: RecordingConfigOut


class SessionIn(BaseModel):
    device_id: Uuid
    started_at: AwareDatetime | None = Field(None, description="null = sekarang (SYSTEM)")
    time_source: Literal["REPORTED", "ESTIMATED"] | None = None


class SessionEndIn(BaseModel):
    reason: str | None = Field(None, max_length=500, examples=["Monitor dilepas, pasien dijemput"])
    ended_at: AwareDatetime | None = Field(None, description="null = sekarang (SYSTEM)")
    time_source: Literal["REPORTED", "ESTIMATED"] | None = None


class RecordingIn(BaseModel):
    duration_minutes: int = Field(examples=[60], description="Batas di config (VR-02)")
    note: str | None = Field(None, max_length=500)


class StopIn(BaseModel):
    reason: str | None = Field(None, max_length=500, examples=["Pasien dipindah ke ruang lain"])


QUICK_OPTIONS = (15, 30, 60, 120)  # VR-02 quick picks; filtered to the configured bounds


def _config() -> RecordingConfigOut:
    lo, hi = settings.vital_recording_min_minutes, settings.vital_recording_max_minutes
    return RecordingConfigOut(
        min_minutes=lo,
        max_minutes=hi,
        interval_seconds=settings.vital_recording_interval_seconds,
        quick_options=[m for m in QUICK_OPTIONS if lo <= m <= hi],
    )


@router.get(
    "/cases/{case_id}/vital-panel",
    summary="Panel perekaman vital: sesi monitor, perekaman, monitor di kapal",
    responses=ERRORS,
)
def vital_panel(case_id: Uuid, p: Reader, db: DbDep) -> ApiResponse[VitalPanelOut]:
    _, session, rows, monitors = svc.overview(db, p, case_id)
    return ok(
        VitalPanelOut(
            session=MonitorSessionOut.model_validate(session) if session else None,
            recordings=[RecordingOut.model_validate(r) for r in rows],
            monitors=[MonitorOut.model_validate(m) for m in monitors],
            config=_config(),
        )
    )


@router.post(
    "/cases/{case_id}/monitor-sessions",
    status_code=201,
    summary="Site Medic: konfirmasi monitor terpasang pada pasien",
    responses=ERRORS,
)
def start_session(
    case_id: Uuid, body: SessionIn, p: SiteMedic, db: DbDep
) -> ApiResponse[MonitorSessionOut]:
    when = EventTime.resolve(body.started_at, body.time_source, "started_at")
    return ok(
        MonitorSessionOut.model_validate(svc.start_session(db, p, case_id, body.device_id, when))
    )


@router.post(
    "/monitor-sessions/{session_id}/end",
    summary="Site Medic: akhiri sesi monitor (perekaman berjalan ikut berhenti, VR-08)",
    responses=ERRORS,
)
def end_session(
    session_id: Uuid, body: SessionEndIn, p: SiteMedic, db: DbDep
) -> ApiResponse[MonitorSessionOut]:
    when = EventTime.resolve(body.ended_at, body.time_source, "ended_at")
    return ok(
        MonitorSessionOut.model_validate(svc.end_session(db, p, session_id, body.reason, when))
    )


@router.post(
    "/cases/{case_id}/vital-recordings",
    status_code=201,
    summary="Mulai rekam vital (Alarm Center, atau dokter yang sudah menerima)",
    responses=ERRORS,
)
def start_recording(
    case_id: Uuid, body: RecordingIn, p: Recorder, db: DbDep
) -> ApiResponse[RecordingOut]:
    r = svc.start_recording(db, p, case_id, body.duration_minutes, body.note)
    return ok(RecordingOut.model_validate(r))


@router.post(
    "/vital-recordings/{recording_id}/stop",
    summary="Hentikan perekaman lebih awal (wajib alasan)",
    responses=ERRORS,
)
def stop_recording(
    recording_id: Uuid, body: StopIn, p: Recorder, db: DbDep
) -> ApiResponse[RecordingOut]:
    return ok(RecordingOut.model_validate(svc.stop_recording(db, p, recording_id, body.reason)))
