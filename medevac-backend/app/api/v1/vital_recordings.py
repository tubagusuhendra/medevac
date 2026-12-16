"""Monitor sessions and timed vital recordings (docs/specs/VITAL_RECORDING.md, VR-04/05).

Paths are case-based (`/cases/{id}/...`, decision G-3): the encounter is created on the first
monitor session. Role + vessel scope + assignment are checked in `vital_recording_service`.
"""

import base64
import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query
from fastapi.responses import StreamingResponse
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from app.auth.deps import DbDep, Principal, gateway_key, require_role
from app.core.config import settings
from app.core.errors import AppError
from app.core.response import ApiResponse, ok
from app.domain.state_machines import RecordingStatus
from app.services import vital_recording_service as svc
from app.services import vitals_stream as vitals_stream_svc
from app.services.case_service import EventTime

router = APIRouter(prefix="/v1", tags=["vital-recordings"])
Uuid = uuid.UUID

# Viewer and Admin never read vitals (rule 3, VITAL_RECORDING.md hak akses).
Reader = Annotated[
    Principal, Depends(require_role("ALARM_CENTER", "SITE_MEDIC", "PJ_KLINIK", "DOCTOR"))
]
SiteMedic = Annotated[Principal, Depends(require_role("SITE_MEDIC"))]
# Alarm Center may confirm/move a monitor too, so it can pick the case without asking Site Medic.
Confirmer = Annotated[Principal, Depends(require_role("SITE_MEDIC", "ALARM_CENTER"))]
Recorder = Annotated[Principal, Depends(require_role("ALARM_CENTER", "DOCTOR"))]

ERRORS: dict[int | str, dict[str, Any]] = {
    403: {"description": "FORBIDDEN_ROLE / NOT_ASSIGNED (dokter belum menerima penugasan)"},
    404: {"description": "NOT_FOUND (kasus di luar cakupan juga 404)"},
    409: {"description": "RECORDING_ACTIVE / MONITOR_SESSION_ACTIVE / MONITOR_IN_USE"},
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


class PanelMonitorOut(MonitorOut):
    in_use: bool = Field(False, description="Monitor sedang dikonfirmasi pada sebuah kasus")
    active_case_id: Uuid | None = Field(None, description="null bila tidak dipakai/di luar cakupan")
    active_case_no: str | None = Field(None, examples=["MDV-2026-0001"])
    recording_running: bool = Field(False, description="Perekaman vital berjalan di kasus itu")


class VitalPanelOut(BaseModel):
    """Everything the Perekaman vital panel needs in one poll."""

    session: MonitorSessionOut | None = Field(description="Sesi monitor aktif; null = belum ada")
    recordings: list[RecordingOut] = Field(description="Terbaru dulu; RUNNING paling atas")
    monitors: list[PanelMonitorOut] = Field(description="Monitor terpasang di kapal kasus")
    config: RecordingConfigOut


class SessionIn(BaseModel):
    device_id: Uuid
    started_at: AwareDatetime | None = Field(None, description="null = sekarang (SYSTEM)")
    time_source: Literal["REPORTED", "ESTIMATED"] | None = None
    move: bool = Field(
        False,
        description="true = user sudah konfirmasi pindah monitor yang masih aktif di kasus lain",
    )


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


def _panel_monitor(m: Any, held: tuple[Any, bool] | None, p: Principal) -> PanelMonitorOut:
    """Which case holds the monitor. Case id/no only for readers who see that vessel (not doctors,
    who are scoped by assignment)."""
    case, running = held if held else (None, False)
    out = PanelMonitorOut.model_validate(m).model_copy(
        update={"in_use": case is not None, "recording_running": running}
    )
    assert p.scope is not None
    if case is not None and p.scope.role_code != "DOCTOR" and p.can_see_vessel(case.vessel_id):
        out.active_case_id, out.active_case_no = case.id, case.case_no
    return out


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
    active = svc.active_cases_of(db, [m.id for m in monitors])
    return ok(
        VitalPanelOut(
            session=MonitorSessionOut.model_validate(session) if session else None,
            recordings=[RecordingOut.model_validate(r) for r in rows],
            monitors=[_panel_monitor(m, active.get(m.id), p) for m in monitors],
            config=_config(),
        )
    )


@router.post(
    "/cases/{case_id}/monitor-sessions",
    status_code=201,
    summary="SM/AC: konfirmasi monitor terpasang (pindah bila aktif di kasus lain)",
    responses=ERRORS,
)
def start_session(
    case_id: Uuid, body: SessionIn, p: Confirmer, db: DbDep
) -> ApiResponse[MonitorSessionOut]:
    when = EventTime.resolve(body.started_at, body.time_source, "started_at")
    return ok(
        MonitorSessionOut.model_validate(
            svc.start_session(db, p, case_id, body.device_id, when, move=body.move)
        )
    )


@router.post(
    "/monitor-sessions/{session_id}/end",
    summary="SM/AC: akhiri sesi monitor (perekaman berjalan ikut berhenti, VR-08)",
    responses=ERRORS,
)
def end_session(
    session_id: Uuid, body: SessionEndIn, p: Confirmer, db: DbDep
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
    dependencies=[Depends(gateway_key)],
)
def ingest_monitor(body: MonitorMessageIn, db: DbDep) -> ApiResponse[IngestOut]:
    values = [svc.ReadingIn(v.measure_code, v.value, v.unit) for v in body.values]
    n = svc.ingest(
        db, body.vendor, body.external_id, body.source_event_id, body.measured_at, values
    )
    return ok(IngestOut(stored=n))


# ---------------------------------------------------------------- live monitor data (Contec spec)


class SavedOut(BaseModel):
    entered_at: datetime = Field(description="Jam simpan ke assessment")
    entered_by_name: str


class LatestValueOut(BaseModel):
    reading_id: Uuid
    measure_code: str = Field(examples=["HR"])
    value: Decimal = Field(examples=["112"])
    unit: str | None = Field(examples=["/min"])
    measured_at: datetime = Field(description="Waktu ukur di monitor (UTC)")
    saved: SavedOut | None = Field(description="Sudah tersimpan di assessment (tanda Tersimpan)")


class MonitorFeedOut(BaseModel):
    device: MonitorOut
    last_received_at: datetime
    linked: bool = Field(description="true = monitor sesi aktif pasien ini (bukan pratinjau)")
    values: list[LatestValueOut] = Field(description="Nilai terbaru per parameter")


class MonitorFeedPanelOut(BaseModel):
    """Assessment states 1-5 (spec "Tampilan dan proses di Assessment")."""

    state: Literal["NO_DATA", "UNLINKED", "LINKED", "STALE"]
    stale_after_seconds: int
    session_id: Uuid | None
    session_started_at: datetime | None = Field(
        description="Hanya nilai yang diukur sejak waktu ini yang bisa disimpan ke assessment"
    )
    monitors: list[MonitorFeedOut]


@router.get(
    "/cases/{case_id}/monitor-feed",
    summary="Data monitor terbaru untuk Assessment / Detail Kasus (pratinjau: Site Medic saja)",
    responses=ERRORS,
)
def monitor_feed(case_id: Uuid, p: Reader, db: DbDep) -> ApiResponse[MonitorFeedPanelOut]:
    feeds, session = svc.monitor_feed(db, p, case_id)
    stale = settings.monitor_stale_after_seconds
    linked = next((f for f in feeds if f.linked), None)
    now = datetime.now(UTC)
    if linked is not None:
        state = "STALE" if (now - linked.last_received_at).total_seconds() > stale else "LINKED"
    elif session is not None:
        state = "STALE"  # linked monitor has never sent or stopped long ago
    else:
        state = "UNLINKED" if feeds else "NO_DATA"
    users = svc.user_names(db, [v.saved.entered_by for f in feeds for v in f.values if v.saved])
    return ok(
        MonitorFeedPanelOut(
            state=state,
            stale_after_seconds=stale,
            session_id=session.id if session else None,
            session_started_at=session.started_at if session else None,
            monitors=[
                MonitorFeedOut(
                    device=MonitorOut.model_validate(f.device),
                    last_received_at=f.last_received_at,
                    linked=f.linked,
                    values=[
                        LatestValueOut(
                            reading_id=v.reading_id,
                            measure_code=v.measure_code,
                            value=v.value,
                            unit=v.unit,
                            measured_at=v.measured_at,
                            saved=SavedOut(
                                entered_at=v.saved.entered_at,
                                entered_by_name=users.get(v.saved.entered_by, "-"),
                            )
                            if v.saved
                            else None,
                        )
                        for v in f.values
                    ],
                )
                for f in feeds
            ],
        )  # fmt: skip
    )


class WaveformPacketOut(BaseModel):
    channel: str = Field(examples=["15"], description="14 RESP, 15 PLETH, 16/17/19/20 ABP")
    label: str = Field(examples=["Pleth"])
    measured_at: datetime = Field(description="Awal paket, waktu monitor (UTC)")
    data: str = Field(description="Base64 dari sampel 8-bit tanpa tanda; belum terkalibrasi")


class WaveformsOut(BaseModel):
    calibrated: Literal[False] = Field(
        False, description="Laju sampel dan skala amplitudo belum diverifikasi vendor"
    )
    device_id: Uuid | None = Field(description="Monitor tertaut ke pasien; null = belum ada sesi")
    last_received_at: datetime | None = Field(
        description="Paket terbaru tiba di server; null = tidak ada paket baru"
    )
    packets: list[WaveformPacketOut]


@router.get(
    "/cases/{case_id}/monitor-waveforms",
    summary="Gelombang monitor yang tertaut (Pleth, RESP, ABP), sampel mentah belum terkalibrasi",
    responses=ERRORS,
)
def monitor_waveforms(
    case_id: Uuid, p: Reader, db: DbDep, seconds: Annotated[int, Query(ge=1, le=30)] = 10
) -> ApiResponse[WaveformsOut]:
    device_id, last, packets = svc.monitor_waveforms(db, p, case_id, seconds)
    return ok(WaveformsOut(
        device_id=device_id,
        last_received_at=last,
        packets=[
            WaveformPacketOut(channel=w.channel, label=w.label, measured_at=w.measured_at,
                              data=base64.b64encode(w.data).decode())
            for w in packets
        ],
    ))  # fmt: skip


class ImportIn(BaseModel):
    monitor_session_id: Uuid
    mode: Literal["LATEST_PER_MEASURE"] = "LATEST_PER_MEASURE"
    note: str | None = Field(None, max_length=500, examples=["Vital saat assessment awal"])


class ImportOut(BaseModel):
    status: Literal["created"] = "created"
    observations_created: int
    skipped_already_saved: int
    oldest_measured_at: datetime | None
    newest_measured_at: datetime | None


@router.post(
    "/cases/{case_id}/import-monitor",
    status_code=201,
    summary="Site Medic: simpan vital monitor terbaru ke assessment (rekam medis)",
    responses={**ERRORS, 422: {"description": "MONITOR_SESSION_REQUIRED / NO_MONITOR_DATA"}},
)
def import_monitor(
    case_id: Uuid, body: ImportIn, p: SiteMedic, db: DbDep
) -> ApiResponse[ImportOut]:
    n, skipped, rows = svc.import_monitor(db, p, case_id, body.monitor_session_id, body.note)
    times = [o.measured_at for o in rows]
    return ok(ImportOut(observations_created=n, skipped_already_saved=skipped,
                        oldest_measured_at=min(times, default=None),
                        newest_measured_at=max(times, default=None)))  # fmt: skip


@router.get(
    "/cases/{case_id}/vitals/stream",
    summary="SSE: tanda bahwa data vital kasus berubah (layar lalu memuat ulang)",
    description=(
        "Server-Sent Events, bukan amplop JSON. Event `ready` saat tersambung, `vitals` saat data "
        "monitor, sesi, perekaman, atau vital tersimpan berubah (maks. 1/detik), komentar "
        "`: keepalive` tiap 15 detik. Tanpa isi data (ambil lewat endpoint biasa). Stream ditutup "
        "server setelah 5 menit; klien menyambung lagi (akses dicek ulang)."
    ),
    response_class=StreamingResponse,
    responses={200: {"content": {"text/event-stream": {"example": "event: vitals\ndata: {}\n\n"}}},
               **ERRORS},
)  # fmt: skip
def vitals_stream(case_id: Uuid, p: Reader, db: DbDep) -> StreamingResponse:
    wanted = svc.stream_keys(db, p, case_id)
    dsn = vitals_stream_svc.conninfo(db.get_bind().engine.url.render_as_string(hide_password=False))
    db.close()  # no pooled connection held for the life of the stream
    return StreamingResponse(
        vitals_stream_svc.events(dsn, wanted, STREAM_MAX_SECONDS),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},  # nginx: do not buffer
    )


STREAM_MAX_SECONDS = 300.0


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


class TrendPointOut(BaseModel):
    measure_code: str = Field(examples=["HR"])
    minute: datetime = Field(description="Awal menit (UTC)")
    value: Decimal = Field(description="Rata-rata nilai monitor dalam menit itu", examples=["84.5"])


@router.get(
    "/cases/{case_id}/monitor-trend",
    summary="Tren live monitor tertaut per menit (belum tersimpan di rekam medis)",
    description=(
        "Rata-rata per parameter per menit dari data monitor (staging), sejak monitor dikonfirmasi "
        "pada pasien. Tidak menulis apa pun: yang masuk rekam medis tetap hanya lewat Mulai rekam "
        "atau Simpan vital. Kosong bila belum ada sesi monitor."
    ),
    responses=ERRORS,
)
def monitor_trend(
    case_id: Uuid, p: Reader, db: DbDep, since: Since = None, until: Until = None
) -> ApiResponse[list[TrendPointOut]]:
    now = datetime.now(UTC)
    start, end = since or now - timedelta(hours=1), until or now + timedelta(minutes=1)
    if start >= end:
        raise AppError(422, "VALIDATION_ERROR", "Rentang waktu tidak valid")
    pts = svc.monitor_trend(db, p, case_id, start, end)
    return ok(
        [TrendPointOut(measure_code=t.measure_code, minute=t.minute, value=t.value) for t in pts]
    )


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
