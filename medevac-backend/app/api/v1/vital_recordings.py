"""Monitor sessions and timed vital recordings (docs/specs/VITAL_RECORDING.md, VR-04/05).

Paths are case-based (`/cases/{id}/...`, decision G-3): the encounter is created on the first
monitor session. Role + vessel scope + assignment are checked in `vital_recording_service`.
"""

import hashlib
import hmac
import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Header, Query
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, IPvAnyAddress

from app.auth.deps import DbDep, Principal, require_role
from app.core.config import settings
from app.core.errors import AppError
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


# ---------------------------------------------------------------- gateway ingest (VR-00)


def _gateway(x_api_key: Annotated[str | None, Header(alias="X-Api-Key")] = None) -> None:
    """Machine caller, not a user session: constant-time compare of the key's SHA-256."""
    digest = hashlib.sha256((x_api_key or "").encode()).hexdigest()
    if not x_api_key or not hmac.compare_digest(digest, settings.gateway_api_key_sha256):
        raise AppError(401, "UNAUTHENTICATED", "API key gateway tidak valid")


class ReadingValueIn(BaseModel):
    measure_code: str = Field(max_length=20, examples=["SPO2"], description="ref_codes MEASURE")
    value: Decimal = Field(examples=["96"])
    unit: str | None = Field(None, max_length=20, examples=["%"])


class MonitorMessageIn(BaseModel):
    vendor: str = Field(max_length=60, examples=["Contec"])
    external_id: str = Field(max_length=100, examples=["VSL-001-MONITOR"])
    source_event_id: str = Field(min_length=1, max_length=100, description="ID pesan (dedup)")
    measured_at: AwareDatetime = Field(description="Waktu ukur di alat")
    values: list[ReadingValueIn] = Field(min_length=1, max_length=50)


class IngestOut(BaseModel):
    stored: int = Field(description="Nilai baru tersimpan; 0 = pesan kiriman ulang")


@router.post(
    "/ingest/monitor-readings",
    summary="Gateway: hasil ukur monitor pasien (staging, belum RME)",
    responses={401: {"description": "API key salah"}, 422: {"description": "DEVICE_UNKNOWN"}},
    dependencies=[Depends(_gateway)],
)
def ingest_monitor(body: MonitorMessageIn, db: DbDep) -> ApiResponse[IngestOut]:
    values = [svc.ReadingIn(v.measure_code, v.value, v.unit) for v in body.values]
    n = svc.ingest(
        db, body.vendor, body.external_id, body.source_event_id, body.measured_at, values
    )
    return ok(IngestOut(stored=n))


class RawMessageIn(BaseModel):
    """One device message as the Ingest Gateway received it (docs/INGEST_GATEWAY.md D-5)."""

    model_config = ConfigDict(extra="forbid")

    protocol: Literal["HL7_MLLP"] = "HL7_MLLP"
    source_ref: str = Field(
        min_length=1, max_length=200, examples=["CONTEC^BED1"],
        description="Pengirim dari header pesan (MSH-3^MSH-4) atau ip:<alamat>",
    )  # fmt: skip
    source_event_id: str = Field(
        min_length=1, max_length=200, examples=["CONTEC1-9999"], description="HL7 MSH-10 (dedup)"
    )
    schema_version: str | None = Field(None, max_length=20, examples=["2.4"])
    source_ip: IPvAnyAddress = Field(examples=["203.0.113.10"], description="IP asli pengirim")
    payload_raw: str = Field(min_length=1, max_length=4_194_304, description="Pesan HL7 mentah")


class RawStoredOut(BaseModel):
    stored: bool = Field(description="false = pesan kiriman ulang, sudah tersimpan sebelumnya")


@router.post(
    "/ingest/raw",
    summary="Ingest Gateway: simpan pesan perangkat mentah (sebelum ACK ke alat)",
    responses={401: {"description": "API key salah"}},
    dependencies=[Depends(_gateway)],
)
def ingest_raw(body: RawMessageIn, db: DbDep) -> ApiResponse[RawStoredOut]:
    new = svc.store_raw(db, body.protocol, body.source_ref, body.source_event_id,
                        body.schema_version, str(body.source_ip), body.payload_raw)  # fmt: skip
    return ok(RawStoredOut(stored=new))


# ---------------------------------------------------------------- vitals series and history


class ObservationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: Uuid
    measure_code: str = Field(examples=["SPO2"])
    value: Decimal
    unit: str | None
    source_type: Literal["MANUAL", "DEVICE"]
    measured_at: datetime = Field(description="Waktu ukur")
    entered_at: datetime = Field(description="Waktu input")
    recording_id: Uuid | None
    bucket_start: datetime | None


HistoryKind = Literal[
    "ASSESSMENT", "DOCTOR_DECISION", "RECORDING", "MONITOR_SESSION", "CASE_EVENT", "WORK_LOG"
]


class HistoryItemOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: Uuid
    kind: HistoryKind
    title: str = Field(description="Kode (event_type / entry_type); label di UI")
    event_at: datetime = Field(description="Waktu kejadian")
    entered_at: datetime = Field(description="Waktu input")
    actor_name: str
    role_code: str | None
    status: str | None
    detail: str | None
    recording_id: Uuid | None
    until: datetime | None = Field(description="Perekaman: akhir sebenarnya atau rencana")


Since = Annotated[datetime | None, Query(alias="from", description="Mulai (inklusif)")]
Until = Annotated[datetime | None, Query(alias="to", description="Sampai (eksklusif)")]


@router.get(
    "/cases/{case_id}/observations",
    summary="Deret waktu vital kasus (grafik dan tabel, VR-07)",
    responses=ERRORS,
)
def list_observations(
    case_id: Uuid,
    p: Reader,
    db: DbDep,
    since: Since = None,
    until: Until = None,
    recording_id: Annotated[Uuid | None, Query()] = None,
) -> ApiResponse[list[ObservationOut]]:
    now = datetime.now(UTC)
    start, end = since or now - timedelta(hours=1), until or now + timedelta(minutes=1)
    if start >= end:
        raise AppError(422, "VALIDATION_ERROR", "Rentang waktu tidak valid")
    rows = svc.observations(db, p, case_id, start, end, recording_id)
    return ok([ObservationOut.model_validate(o) for o in rows])


@router.get(
    "/cases/{case_id}/history",
    summary="Riwayat assessment: garis waktu gabungan, terbaru dulu (VR-08)",
    responses=ERRORS,
)
def list_history(
    case_id: Uuid,
    p: Reader,
    db: DbDep,
    since: Since = None,
    until: Until = None,
    kinds: Annotated[list[HistoryKind] | None, Query(alias="kind")] = None,
) -> ApiResponse[list[HistoryItemOut]]:
    rows = svc.history(db, p, case_id, since, until, set(kinds) if kinds else None)
    return ok([HistoryItemOut.model_validate(i) for i in rows])
