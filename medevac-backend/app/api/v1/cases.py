"""Master lookups, intake reports, cases and case actions (TECHNICAL.md §7)."""

import base64
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any, Literal, Protocol

from fastapi import APIRouter, Depends, Header, Query, Response
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from app.auth.deps import DbDep, Principal, require_role
from app.core.config import settings
from app.core.errors import AppError
from app.core.response import ApiResponse, PageMeta, ok
from app.domain.geo import distance_km
from app.domain.state_machines import CaseAction, CaseStatus, EvacuationStatus, Workflow
from app.models.cases import Case, CaseEvent, CasePositionSnapshot
from app.repositories import assignments as assign_repo
from app.repositories import cases as repo
from app.repositories import positions as pos_repo
from app.services import case_service as svc
from app.services.case_service import ActionData, EventTime, IntakeData

router = APIRouter(prefix="/v1", tags=["cases"])

TimeSource = Literal["SYSTEM", "REPORTED", "ESTIMATED"]
Uuid = uuid.UUID

# Doctors get case access through assignments (D7); Admin never reads case content.
CASE_READERS = ("ALARM_CENTER", "SITE_MEDIC", "PJ_KLINIK", "VIEWER")
AlarmCenter = Annotated[Principal, Depends(require_role("ALARM_CENTER"))]
SiteMedic = Annotated[Principal, Depends(require_role("SITE_MEDIC"))]
# Alarm Center may also start a Site Medic case (ACS-01); the service checks the Site Medic role.
DraftCreator = Annotated[Principal, Depends(require_role("SITE_MEDIC", "ALARM_CENTER"))]
Reporter = Annotated[Principal, Depends(require_role("SITE_MEDIC", "ALARM_CENTER"))]
CaseReader = Annotated[Principal, Depends(require_role(*CASE_READERS))]
# Doctors read only the cases assigned to them (visible_case checks the assignment).
DetailReader = Annotated[Principal, Depends(require_role(*CASE_READERS, "DOCTOR"))]
EventsReader = Annotated[
    Principal, Depends(require_role("ALARM_CENTER", "SITE_MEDIC", "PJ_KLINIK", "DOCTOR"))
]
Limit = Annotated[int, Query(ge=1, le=100)]
Cursor = Annotated[str | None, Query(description="next_cursor dari halaman sebelumnya")]


def decode_cursor(raw: str | None) -> tuple[datetime, uuid.UUID] | None:
    if not raw:
        return None
    try:
        at, id_ = base64.urlsafe_b64decode(raw.encode()).decode().split("|")
        return datetime.fromisoformat(at), uuid.UUID(id_)
    except ValueError as e:
        raise AppError(422, "VALIDATION_ERROR", "cursor tidak valid") from e


class _Row(Protocol):
    id: uuid.UUID


def page_of[T: _Row](rows: list[T], at: str, limit: int) -> tuple[list[T], PageMeta]:
    """`rows` holds up to `limit + 1` items. An extra item means another page exists, so a cursor
    is only handed out then (no empty last page when the total is a multiple of `limit`)."""
    page = rows[:limit]
    if len(rows) <= limit:
        return page, PageMeta(next_cursor=None, limit=limit)
    last = page[-1]
    raw = f"{getattr(last, at).isoformat()}|{last.id}"
    return page, PageMeta(next_cursor=base64.urlsafe_b64encode(raw.encode()).decode(), limit=limit)


# ---------------------------------------------------------------- master


class VesselOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: Uuid
    code: str = Field(examples=["VSL-003"])
    name: str


# ---------------------------------------------------------------- intake


class IntakeIn(BaseModel):
    channel: Literal["QUICK_REPORT", "PHONE", "RADIO"]
    vessel_id: Uuid | None = Field(None, description="null = kapal belum terkonfirmasi")
    case_id: Uuid | None = Field(None, description="Tautkan ke kasus aktif (Alarm Center)")
    condition: Literal["CRITICAL", "NEEDS_DOCTOR", "STABLE"] | None = None
    incident_types: list[Literal["INJURY", "ILLNESS", "POISONING", "OTHER"]] = Field(
        default_factory=list,
        max_length=4,
        description="Jenis kejadian (boleh lebih dari satu): INJURY, ILLNESS, POISONING, OTHER",
    )
    complaint: str | None = Field(None, max_length=2000)
    patient_hint: str | None = Field(None, max_length=200, description="Nama/ciri pasien")
    reporter_name: str | None = Field(
        None, max_length=200, description="Nama pelapor (telepon/radio); null = sama dengan akun"
    )
    callback_phone: str | None = Field(None, max_length=40)
    incident_at: AwareDatetime | None = Field(None, description="Waktu kejadian")
    reported_at: AwareDatetime | None = Field(
        None, description="Waktu laporan dari pelapor; null = waktu server (SYSTEM)"
    )
    time_source: Literal["REPORTED", "ESTIMATED"] | None = Field(
        None, description="Wajib bermakna bila reported_at diisi; default REPORTED"
    )

    model_config = ConfigDict(
        json_schema_extra={
            "examples": [
                {
                    "channel": "PHONE",
                    "vessel_id": "0193a1f2-0000-7000-8000-000000000003",
                    "condition": "NEEDS_DOCTOR",
                    "incident_types": ["INJURY", "POISONING"],
                    "complaint": "[Ringkasan sintetis] Kru jatuh dari tangga, nyeri paha kanan",
                    "reporter_name": "Site Medic Hendra",
                    "callback_phone": "+62-000-003",
                    "reported_at": "2026-11-29T15:02:00Z",
                    "time_source": "REPORTED",
                }
            ]
        }
    )


class ReporterRef(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: Uuid
    full_name: str = Field(examples=["Hendra"])


class CaseRef(BaseModel):
    """Just enough to say "this report became case X" (CLAUDE.md rule 5: no clinical content)."""

    model_config = ConfigDict(from_attributes=True)

    id: Uuid
    case_no: str = Field(examples=["MDS-2026-000014"])


class IntakeOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: Uuid
    report_no: str = Field(examples=["LPR-2026-000042"])
    case_id: Uuid | None
    case: CaseRef | None = Field(
        None, description="Kasus yang dibuka dari laporan ini; null = belum"
    )
    vessel: VesselOut | None
    channel: str
    condition: str | None
    incident_types: list[str]
    complaint: str | None
    patient_hint: str | None
    reporter_name: str | None
    callback_phone: str | None
    incident_at: datetime | None
    reported_at: datetime
    received_at: datetime
    entered_at: datetime
    time_source: str
    reporter: ReporterRef = Field(description="Pengguna yang mengirim/mencatat laporan")
    edited_at: datetime | None = Field(description="Terakhir diubah pelapor; null = belum pernah")
    cancelled_at: datetime | None
    cancel_reason: str | None


class IntakeUpdateIn(BaseModel):
    """Only the fields sent are changed. Channel, vessel and report/receive times never change."""

    condition: Literal["CRITICAL", "NEEDS_DOCTOR", "STABLE"] | None = None
    incident_types: list[Literal["INJURY", "ILLNESS", "POISONING", "OTHER"]] | None = Field(
        None, max_length=4
    )
    complaint: str | None = Field(None, max_length=2000)
    patient_hint: str | None = Field(None, max_length=200)
    reporter_name: str | None = Field(None, max_length=200)
    callback_phone: str | None = Field(None, max_length=40)
    incident_at: AwareDatetime | None = None

    model_config = ConfigDict(
        json_schema_extra={
            "examples": [
                {"complaint": "[Ringkasan sintetis] Nyeri bertambah", "patient_hint": "Agus"}
            ]
        }
    )


class IntakeCancelIn(BaseModel):
    reason: str = Field(min_length=1, max_length=1000, examples=["Laporan ganda, sudah ditelepon"])


IdempotencyKey = Annotated[
    str | None,
    Header(alias="Idempotency-Key", max_length=100, description="Wajib untuk Lapor Cepat"),
]


@router.post(
    "/intake-reports",
    status_code=201,
    summary="Catat laporan masuk (Lapor Cepat, telepon, radio)",
    responses={200: {"description": "Replay: Idempotency-Key sama, laporan sudah ada"}},
)
def create_intake(
    body: IntakeIn, p: Reporter, db: DbDep, response: Response, key: IdempotencyKey = None
) -> ApiResponse[IntakeOut]:
    if body.channel == "QUICK_REPORT":
        if not key:
            raise AppError(
                422, "VALIDATION_ERROR", "Header Idempotency-Key wajib untuk Lapor Cepat"
            )
        # The Lapor Cepat form has no default for the patient condition; an unanswered report is
        # not sent (LaporCepat.html: "Kondisi pasien" is chosen by the Site Medic).
        if body.condition is None:
            raise AppError(422, "VALIDATION_ERROR", "Kondisi pasien wajib diisi untuk Lapor Cepat")
    if body.incident_at is not None:
        EventTime.resolve(body.incident_at, None, "incident_at")  # not in the future
    data = IntakeData(
        channel=body.channel,
        vessel_id=body.vessel_id,
        case_id=body.case_id,
        condition=body.condition,
        # Sorted set: idempotency must not depend on the order the boxes were ticked.
        incident_types=sorted(set(body.incident_types)),
        complaint=body.complaint,
        patient_hint=body.patient_hint,
        reporter_name=body.reporter_name,
        callback_phone=body.callback_phone,
        incident_at=body.incident_at,
        reported=EventTime.resolve(body.reported_at, body.time_source, "reported_at"),
    )
    report, created = svc.create_intake(db, p, data, key)
    if not created:
        response.status_code = 200
    return ok(IntakeOut.model_validate(report))


@router.get("/intake-reports", summary="Laporan yang belum ditautkan ke kasus")
def list_intakes(
    p: AlarmCenter,
    db: DbDep,
    unlinked: Annotated[bool, Query(description="Saat ini hanya true yang didukung")] = True,
    cursor: Cursor = None,
    limit: Limit = 50,
) -> ApiResponse[list[IntakeOut]]:
    assert p.scope is not None
    if not unlinked:
        raise AppError(422, "VALIDATION_ERROR", "Saat ini hanya unlinked=true yang didukung")
    rows, meta = page_of(
        repo.list_unlinked_intakes(db, p.scope, decode_cursor(cursor), limit), "received_at", limit
    )
    return ok([IntakeOut.model_validate(r) for r in rows], meta)


@router.get("/intake-reports/mine", summary="Laporan saya (pelapor)")
def list_my_intakes(
    p: Reporter, db: DbDep, cursor: Cursor = None, limit: Limit = 50
) -> ApiResponse[list[IntakeOut]]:
    rows, meta = page_of(
        repo.list_my_intakes(db, p.user.id, decode_cursor(cursor), limit), "received_at", limit
    )
    return ok([IntakeOut.model_validate(r) for r in rows], meta)


@router.get("/intake-reports/{intake_id}", summary="Detail laporan")
def get_intake(intake_id: Uuid, p: Reporter, db: DbDep) -> ApiResponse[IntakeOut]:
    return ok(IntakeOut.model_validate(svc.visible_intake(db, p, intake_id)))


@router.put(
    "/intake-reports/{intake_id}",
    summary="Ubah laporan (pelapor, selama kasus belum dibuka)",
    responses={
        403: {"description": "NOT_REPORTER"},
        409: {"description": "INTAKE_CANCELLED / INTAKE_ALREADY_LINKED"},
    },
)
def update_intake(
    intake_id: Uuid, body: IntakeUpdateIn, p: Reporter, db: DbDep
) -> ApiResponse[IntakeOut]:
    changes = body.model_dump(exclude_unset=True)
    if changes.get("incident_at") is not None:
        EventTime.resolve(changes["incident_at"], None, "incident_at")  # not in the future
    if changes.get("incident_types") is not None:
        changes["incident_types"] = sorted(set(changes["incident_types"]))
    elif "incident_types" in changes:
        changes["incident_types"] = []
    if "complaint" in changes and not (changes["complaint"] or "").strip():
        raise AppError(422, "VALIDATION_ERROR", "Keluhan tidak boleh kosong")
    return ok(IntakeOut.model_validate(svc.update_intake(db, p, intake_id, changes)))


@router.post(
    "/intake-reports/{intake_id}/cancel",
    summary="Batalkan laporan (pelapor, selama kasus belum dibuka). Data tidak dihapus",
    responses={
        403: {"description": "NOT_REPORTER"},
        409: {"description": "INTAKE_CANCELLED / INTAKE_ALREADY_LINKED"},
    },
)
def cancel_intake(
    intake_id: Uuid, body: IntakeCancelIn, p: Reporter, db: DbDep
) -> ApiResponse[IntakeOut]:
    return ok(IntakeOut.model_validate(svc.cancel_intake(db, p, intake_id, body.reason)))


# ---------------------------------------------------------------- cases

Priority = Literal["P1", "P2", "P3", "P4"]
Severity = Literal["CRITICAL", "OBSERVATION", "STABLE"]
Txt = Annotated[str, Field(max_length=200)]
Long = Annotated[str, Field(max_length=4000)]
# Roles that may run at least one case action; the service checks the action per role.
CaseActor = Annotated[Principal, Depends(require_role("SITE_MEDIC", "ALARM_CENTER", "DOCTOR"))]
AuditReader = Annotated[Principal, Depends(require_role("ALARM_CENTER", "PJ_KLINIK"))]


class _Section(BaseModel):
    """Form section stored as JSONB. Every field optional; PATCH merges the keys sent."""

    model_config = ConfigDict(extra="forbid")


class PatientSection(_Section):
    name: Txt | None = Field(None, description="Nama Karyawan")
    employee_id: Txt | None = Field(None, description="Nomor Induk Pekerja")
    company: Txt | None = Field(None, description="ref_codes COMPANY")
    age: int | None = Field(None, ge=0, le=120)
    has_allergies: bool | None = None
    allergies: Long | None = None
    has_medications: bool | None = None
    medications: Long | None = None
    past_history: Long | None = None
    last_meal: Txt | None = None
    events: Long | None = Field(None, description="Events / kronologi / mekanisme trauma")


class VitalSection(_Section):
    """Manual snapshot (live device data = TODO). Free text as typed, e.g. bp "90/60"."""

    hr: Txt | None = None
    bp: Txt | None = None
    spo2: Txt | None = None
    rr: Txt | None = None
    temp: Txt | None = None
    ekg: list[Txt] | None = Field(None, max_length=6, description="EKG channel 1-6")


class GeoSection(_Section):
    site_name: Txt | None = Field(None, description="Nama Lokasi / Site Name")
    facility_type: Txt | None = Field(None, description="ref_codes SITE_FACILITY_TYPE")
    source: Txt | None = Field(None, description="ref_codes LOCATION_SOURCE")
    lat: float | None = Field(None, ge=-90, le=90)
    lng: float | None = Field(None, ge=-180, le=180)
    accuracy_m: float | None = Field(None, ge=0)
    measured_at: AwareDatetime | None = Field(None, description="Waktu fix lokasi")


class FieldSituationSection(_Section):
    incident_at: AwareDatetime | None = Field(None, description="Waktu kejadian")
    condition: Long | None = None
    chronology: Long | None = None
    env_risk: Long | None = None
    evac_access: Long | None = None


class ReviewSection(_Section):
    classification: Txt | None = Field(None, description="ref_codes CASE_CLASSIFICATION")
    priority: Priority | None = None
    severity: Severity | None = None
    case_type: Txt | None = None
    decision: (
        Literal[
            "RESOLVE_BY_ALARM_CENTER",
            "REQUEST_MORE_INFORMATION",
            "ESCALATE_TO_DOCTOR",
            "PROCEED_TO_EVACUATION",
        ]
        | None
    ) = None
    review_notes: Long | None = None
    escalation_reason: Long | None = None
    assigned_doctor_id: Uuid | None = None
    notes_for_doctor: Long | None = None
    notes_for_site_medic: Long | None = None
    closure_notes: Long | None = None


class ClinicalSection(_Section):
    clinical_notes: Long | None = None
    remote_exam: Long | None = None
    diagnosis_primary: Long | None = None
    diagnosis_differential: Long | None = None
    risk_level: Literal["LOW", "MODERATE", "HIGH"] | None = None
    emergency_classification: Literal["IMMEDIATE", "URGENT", "DELAYED"] | None = None
    medication_instruction: Long | None = None
    dose: Txt | None = None
    administration_method: Txt | None = None
    drug_safety_notes: Long | None = None
    execution_instruction: Long | None = None
    monitoring_instruction: Long | None = None
    stabilization_instruction: Long | None = None
    evacuation_recommendation: Long | None = None
    hospital_referral_recommendation: Long | None = None
    priority_notes: Long | None = None


class EvacuationSection(_Section):
    type: Literal["AMBULANCE", "HELICOPTER", "MARINE_VESSEL"] | None = None
    from_location: Txt | None = None
    to_location: Txt | None = None
    hospital: Txt | None = None
    hospital_contact: Txt | None = None
    eta: Txt | None = None
    pic: Txt | None = None
    notes: Long | None = None


class UserRef(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: Uuid
    full_name: str


class DoctorRef(BaseModel):
    """Doctor currently handling the case (active assignment); null = none assigned."""

    model_config = ConfigDict(from_attributes=True)

    assignment_id: Uuid
    doctor_id: Uuid
    full_name: str = Field(examples=["dr. Andi"])
    status: Literal["ASSIGNED", "ACCEPTED", "IN_CONSULTATION"]
    duty_type: Literal["MAIN", "BACKUP"] | None = Field(description="Jaga utama atau cadangan")


class CaseOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: Uuid
    case_no: str = Field(examples=["MED-2026-000014"])
    source: Literal["SITE_MEDIC", "ALARM_CENTER"]
    vessel: VesselOut | None = Field(description="null = kapal belum terverifikasi")
    operational_status: CaseStatus
    workflow: Workflow
    priority_code: Priority
    severity_code: Severity
    classification_code: str = Field(examples=["TRAUMA"])
    evacuation_status: EvacuationStatus
    patient_name: str | None = Field(None, description="null untuk Viewer (tanpa identitas)")
    site_name: str | None = None
    pic: UserRef | None
    creator: UserRef = Field(description="Pembuat kasus (Created by)")
    related_case_id: Uuid | None
    submitted_at: datetime | None = Field(description="null = draft Site Medic")
    info_returned_at: datetime | None = Field(description="Terisi = tampil 'Info Returned'")
    clinical_submitted_at: datetime | None
    reported_at: datetime | None = Field(description="Laporan pertama; awal durasi antrean")
    closed_at: datetime | None = Field(
        description="Waktu kasus ditutup; akhir durasi antrean. null selama kasus belum ditutup"
    )
    created_at: datetime
    updated_at: datetime
    doctor: DoctorRef | None = Field(None, description="Dokter aktif; null = belum ditugaskan")


class PositionOut(BaseModel):
    """Vessel position when the case opened (snapshot). Vessel coordinates only, no patient data."""

    model_config = ConfigDict(from_attributes=True)

    lat: Decimal = Field(examples=["-1.274100"])
    lon: Decimal = Field(examples=["117.392000"])
    source_type: Literal["DEVICE", "MANUAL"]
    measured_at: datetime = Field(description="Waktu kejadian posisi (bukan waktu input)")
    entered_at: datetime


class GeoCheckOut(BaseModel):
    """Case geo versus the vessel's last known position (GEO-50). A flag, never a block."""

    distance_km: float = Field(examples=[12.4])
    threshold_km: float = Field(examples=[5.0], description="GEO_MISMATCH_KM")
    mismatch: bool = Field(description="distance_km > threshold_km")
    source: str | None = Field(
        description="geo.source saat dicek (IP_LOCATION/MANUAL = kurang andal)"
    )


class CaseDetailOut(CaseOut):
    """Sections are null for Viewer (no patient identity or clinical content, CLAUDE.md rule 3)."""

    position: PositionOut | None = Field(
        description="Snapshot posisi terakhir; null = posisi belum tersedia"
    )
    patient: PatientSection | None = None
    vital: VitalSection | None = None
    geo: GeoSection | None = None
    field_situation: FieldSituationSection | None = None
    review: ReviewSection | None = None
    clinical: ClinicalSection | None = None
    evacuation: EvacuationSection | None = None
    geo_check: GeoCheckOut | None = Field(
        None, description="null = koordinat kasus atau posisi kapal belum ada, atau Viewer"
    )


class CaseUpdateIn(BaseModel):
    """Site Medic: patient, vital, geo, field_situation, classification_code (while editable).
    Alarm Center: review, evacuation. Doctor: clinical (until submitted). Keys merge."""

    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra={
            "examples": [
                {
                    "patient": {"name": "[Pasien sintetis]", "age": 34},
                    "geo": {"site_name": "Alpha"},
                },
                {"review": {"priority": "P1", "severity": "CRITICAL", "review_notes": "x"}},
            ]
        },
    )

    patient: PatientSection | None = None
    vital: VitalSection | None = None
    geo: GeoSection | None = None
    field_situation: FieldSituationSection | None = None
    classification_code: Txt | None = None
    review: ReviewSection | None = None
    clinical: ClinicalSection | None = None
    evacuation: EvacuationSection | None = None


class PositionIn(BaseModel):
    lat: Decimal = Field(ge=-90, le=90, max_digits=9, decimal_places=6, examples=["-1.274100"])
    lon: Decimal = Field(ge=-180, le=180, max_digits=9, decimal_places=6, examples=["117.392000"])
    measured_at: AwareDatetime | None = Field(None, description="null = sekarang (SYSTEM)")
    time_source: Literal["REPORTED", "ESTIMATED"] | None = None


class DraftCreateIn(BaseModel):
    vessel_id: Uuid | None = Field(
        None,
        description="Kapal kasus. Site Medic: kapal scope-nya. Alarm Center (juga Site Medic): "
        "default kapal scope aktif, boleh diganti ke kapal dalam cakupannya; "
        "scope semua kapal wajib isi",
    )


class CaseCreateIn(BaseModel):
    intake_report_id: Uuid
    vessel_id: Uuid | None = Field(None, description="Diisi = VERIFY_VESSEL sekaligus")
    priority_code: Priority | None = Field(None, examples=["P2"], description="null = P3")
    related_case_id: Uuid | None = Field(None, description="Kasus lain dari kejadian yang sama")
    claim: bool = Field(False, description="Simpan dan ambil kasus (butuh vessel_id)")


class CaseActionIn(BaseModel):
    action: CaseAction
    reason: str | None = Field(
        None, max_length=4000, description="Wajib: CLOSE (= Closure Notes), TAKEOVER, REOPEN"
    )
    event_at: AwareDatetime | None = Field(None, description="null = sekarang (SYSTEM)")
    time_source: Literal["REPORTED", "ESTIMATED"] | None = None
    vessel_id: Uuid | None = Field(None, description="VERIFY_VESSEL")
    doctor_id: Uuid | None = Field(None, description="ESCALATE; null = review.assigned_doctor_id")
    evacuation_status: EvacuationStatus | None = Field(None, description="UPDATE_EVACUATION")

    model_config = ConfigDict(
        json_schema_extra={
            "examples": [
                {"action": "CLAIM"},
                {"action": "ESCALATE", "doctor_id": "0193a1f2-0000-7000-8000-0000000000d1"},
                {"action": "UPDATE_EVACUATION", "evacuation_status": "PATIENT_PICKED_UP"},
                {"action": "CLOSE", "reason": "[Sintetis] Pasien stabil, kembali bekerja"},
            ]
        }
    )


class CaseEventOut(BaseModel):
    """Timeline entry."""

    model_config = ConfigDict(from_attributes=True)

    id: Uuid
    event_type: str = Field(examples=["CLAIM"])
    event_at: datetime
    entered_at: datetime
    time_source: str
    actor: UserRef
    reason: str | None
    data: dict[str, Any]


WorkLogType = Literal[
    "ASSESSMENT_UPDATE",
    "ALARM_CENTER_REVIEW",
    "ESCALATION",
    "CLINICAL_DECISION",
    "EVACUATION_COORDINATION",
    "HOSPITAL_HANDOVER",
    "CLOSURE",
]


class WorkLogIn(BaseModel):
    entry_type: WorkLogType
    notes: str = Field(min_length=1, max_length=4000, examples=["[Sintetis] Pasien dipantau"])
    event_at: AwareDatetime | None = Field(None, description="null = sekarang (SYSTEM)")
    time_source: Literal["REPORTED", "ESTIMATED"] | None = None


class WorkLogOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: Uuid
    entry_type: WorkLogType
    notes: str
    actor: UserRef
    role_code: str
    event_at: datetime
    entered_at: datetime
    time_source: str


class AuditOut(BaseModel):
    """Audit Trail row. IP/device columns of the web are not recorded yet (null)."""

    id: Uuid
    occurred_at: datetime
    actor_name: str | None
    role_code: str | None
    action: str = Field(examples=["CLAIM_CASE"])
    field: str | None
    previous: str | None
    next: str | None
    ip: str | None


def _doctor(a: Any) -> DoctorRef | None:
    if a is None:
        return None
    return DoctorRef(
        assignment_id=a.id,
        doctor_id=a.doctor_id,
        full_name=a.doctor.full_name,
        status=a.status,
        duty_type=None,
    )


def _viewer(p: Principal) -> bool:
    return p.scope is not None and p.scope.role_code == "VIEWER"


def _case(c: Case, p: Principal, active: Any = None) -> CaseOut:
    out = CaseOut.model_validate(c)
    if not _viewer(p):
        out.patient_name = c.patient.get("name")
        out.site_name = c.geo.get("site_name")
    out.doctor = _doctor(active)
    return out


@router.post("/cases", status_code=201, summary="Buka kasus dari laporan masuk (Alarm Center)")
def create_case(body: CaseCreateIn, p: AlarmCenter, db: DbDep) -> ApiResponse[CaseOut]:
    if body.claim and body.vessel_id is None:
        raise AppError(422, "VALIDATION_ERROR", "Ambil kasus butuh kapal terverifikasi")
    case = svc.create_case(
        db, p, body.intake_report_id, body.vessel_id, body.priority_code, body.related_case_id,
        body.claim,
    )  # fmt: skip
    db.refresh(case)  # reload reported_at after linking the intake
    return ok(_case(case, p))


@router.post(
    "/cases/drafts",
    status_code=201,
    summary="New Emergency Case: draft Site Medic (A1; Alarm Center yang juga Site Medic, ACS-01)",
)
def create_draft(
    p: DraftCreator, db: DbDep, body: DraftCreateIn | None = None
) -> ApiResponse[CaseDetailOut]:
    return ok(_detail(db, p, svc.create_draft(db, p, body.vessel_id if body else None)))


CaseGroup = Literal["EDITABLE", "PENDING", "LOCKED"]
SearchQ = Annotated[
    str | None, Query(max_length=40, description="No. kasus, nama pasien, atau lokasi")
]


@router.get("/cases", summary="Antrean kasus dalam cakupan (+ draft milik sendiri)")
def list_cases(
    p: CaseReader,
    db: DbDep,
    status: Annotated[list[CaseStatus] | None, Query()] = None,
    q: SearchQ = None,
    group: Annotated[
        CaseGroup | None,
        Query(description="Grup chip My cases; jumlahnya ada di meta.counts (halaman pertama)"),
    ] = None,
    cursor: Cursor = None,
    limit: Limit = 50,
) -> ApiResponse[list[CaseOut]]:
    """`meta.counts` = all/editable/pending/locked for the same status + q (chip badges);
    `meta.total` = rows of this list (= counts of the chosen group)."""
    assert p.scope is not None
    statuses: list[str] = list(status or [])
    rows, meta = page_of(
        repo.list_cases(db, p.scope, statuses, q, decode_cursor(cursor), limit, group),
        "created_at",
        limit,
    )
    if cursor is None:
        meta.counts = repo.count_cases(db, p.scope, statuses, q)
        meta.total = meta.counts[(group or "all").lower()]
    active = assign_repo.active_for_cases(db, [c.id for c in rows])  # one query for the page
    return ok([_case(c, p, active.get(c.id)) for c in rows], meta)


def _geo_check(geo: dict[str, Any], snap: CasePositionSnapshot | None) -> GeoCheckOut | None:
    if snap is None or geo.get("lat") is None or geo.get("lng") is None:
        return None
    km = distance_km(geo["lat"], geo["lng"], float(snap.lat), float(snap.lon))
    limit = settings.geo_mismatch_km
    return GeoCheckOut(
        distance_km=round(km, 1), threshold_km=limit, mismatch=km > limit, source=geo.get("source")
    )


def _detail(db: DbDep, p: Principal, c: Case) -> CaseDetailOut:
    snap = pos_repo.latest_snapshot(db, c.id)
    out = CaseDetailOut(
        **_case(c, p, assign_repo.active_for_case(db, c.id)).model_dump(),
        position=PositionOut.model_validate(snap) if snap else None,
    )
    if not _viewer(p):
        out.patient = PatientSection.model_validate(c.patient)
        out.vital = VitalSection.model_validate(c.vital)
        out.geo = GeoSection.model_validate(c.geo)
        out.geo_check = _geo_check(c.geo, snap)
        out.field_situation = FieldSituationSection.model_validate(c.field_situation)
        out.review = ReviewSection.model_validate(c.review)
        out.clinical = ClinicalSection.model_validate(c.clinical)
        out.evacuation = EvacuationSection.model_validate(c.evacuation)
    return out


@router.get("/cases/{case_id}", summary="Detail kasus (+ bagian form, snapshot posisi)")
def get_case(case_id: Uuid, p: DetailReader, db: DbDep) -> ApiResponse[CaseDetailOut]:
    return ok(_detail(db, p, svc.visible_case(db, p, case_id)))


@router.patch(
    "/cases/{case_id}",
    summary="Simpan bagian form (Save Draft, Save Review, evakuasi, draft klinis)",
    responses={
        403: {"description": "FORBIDDEN_ROLE / NOT_ASSIGNED"},
        422: {"description": "CASE_LOCKED"},
    },
)
def update_case(
    case_id: Uuid, body: CaseUpdateIn, p: CaseActor, db: DbDep
) -> ApiResponse[CaseDetailOut]:
    changes = {
        k: v for k, v in body.model_dump(mode="json", exclude_unset=True).items() if v is not None
    }
    if not changes:
        raise AppError(422, "VALIDATION_ERROR", "Tidak ada perubahan")
    return ok(_detail(db, p, svc.update_case(db, p, case_id, changes)))


@router.delete(
    "/cases/{case_id}",
    summary="Hapus draft yang belum pernah dikirim (A4, soft delete)",
    responses={422: {"description": "CASE_LOCKED"}},
)
def delete_draft(case_id: Uuid, p: DraftCreator, db: DbDep) -> ApiResponse[None]:
    svc.delete_draft(db, p, case_id)
    return ok(None)


@router.post(
    "/cases/{case_id}/position",
    status_code=201,
    summary="Catat posisi kapal manual (selama belum ada data GPS)",
)
def record_position(
    case_id: Uuid, body: PositionIn, p: AlarmCenter, db: DbDep
) -> ApiResponse[PositionOut]:
    when = EventTime.resolve(body.measured_at, body.time_source, "measured_at")
    return ok(
        PositionOut.model_validate(svc.record_position(db, p, case_id, body.lat, body.lon, when))
    )


@router.get("/cases/{case_id}/events", summary="Timeline kasus (urut waktu kejadian)")
def list_case_events(case_id: Uuid, p: EventsReader, db: DbDep) -> ApiResponse[list[CaseEventOut]]:
    svc.visible_case(db, p, case_id)
    events: list[CaseEvent] = repo.list_case_events(db, case_id)
    return ok([CaseEventOut.model_validate(e) for e in events])


@router.get("/cases/{case_id}/work-logs", summary="Medical Work Log")
def list_work_logs(case_id: Uuid, p: EventsReader, db: DbDep) -> ApiResponse[list[WorkLogOut]]:
    svc.visible_case(db, p, case_id)
    return ok([WorkLogOut.model_validate(w) for w in repo.list_work_logs(db, case_id)])


@router.post("/cases/{case_id}/work-logs", status_code=201, summary="Add Work Log (A17)")
def add_work_log(
    case_id: Uuid, body: WorkLogIn, p: CaseActor, db: DbDep
) -> ApiResponse[WorkLogOut]:
    when = EventTime.resolve(body.event_at, body.time_source)
    row = svc.add_work_log(db, p, case_id, body.entry_type, body.notes, when)
    return ok(WorkLogOut.model_validate(row))


@router.get("/cases/{case_id}/audit", summary="Audit Trail kasus")
def list_audit(case_id: Uuid, p: AuditReader, db: DbDep) -> ApiResponse[list[AuditOut]]:
    svc.visible_case(db, p, case_id)
    return ok(
        [
            AuditOut(
                id=a.id,
                occurred_at=a.occurred_at,
                actor_name=name,
                role_code=role,
                action=a.action,
                field=a.details.get("field") or ",".join(a.details.get("fields", [])) or None,
                previous=a.details.get("previous"),
                next=a.details.get("next"),
                ip=str(a.ip) if a.ip else None,
            )
            for a, name, role in repo.list_audit(db, case_id)
        ]
    )


@router.post(
    "/cases/{case_id}/actions",
    summary="Aksi status kasus (state machine, HANDOFF §5)",
    description="SUBMIT_ASSESSMENT: Site Medic. SUBMIT_CLINICAL: dokter aktif. Lain: Alarm Center.",
    responses={
        403: {"description": "FORBIDDEN_ROLE / NOT_ASSIGNED"},
        409: {"description": "CASE_ALREADY_CLAIMED / ACTIVE_DOCTOR_EXISTS"},
        422: {
            "description": "INVALID_TRANSITION / CASE_LOCKED / DOCTOR_REQUIRED / REASON_REQUIRED"
        },
    },
)
def case_action(case_id: Uuid, body: CaseActionIn, p: CaseActor, db: DbDep) -> ApiResponse[CaseOut]:
    a = ActionData(
        action=body.action,
        reason=body.reason,
        when=EventTime.resolve(body.event_at, body.time_source),
        vessel_id=body.vessel_id,
        doctor_id=body.doctor_id,
        evacuation_status=body.evacuation_status,
    )
    case = svc.run_action(db, p, case_id, a)
    db.refresh(case)  # closed_at / reported_at are computed columns
    return ok(_case(case, p, assign_repo.active_for_case(db, case.id)))
