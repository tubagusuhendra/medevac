"""Doctor on duty, assignment and the assigned doctor's responses (TECHNICAL.md §6, §7)."""

import uuid
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from app.auth.deps import DbDep, Principal, require_role
from app.core.response import ApiResponse, ok
from app.domain.state_machines import AssignmentAction
from app.models.cases import DoctorAssignment
from app.repositories import assignments as repo
from app.repositories import cases as cases_repo
from app.services import assignment_service as svc
from app.services.case_service import EventTime

router = APIRouter(prefix="/v1", tags=["doctors"])

Status = Literal["ASSIGNED", "ACCEPTED", "IN_CONSULTATION", "COMPLETED", "REASSIGNED", "REJECTED"]
AlarmCenter = Annotated[Principal, Depends(require_role("ALARM_CENTER"))]
DoctorRole = Annotated[Principal, Depends(require_role("DOCTOR"))]
AssignmentReader = Annotated[Principal, Depends(require_role("ALARM_CENTER", "DOCTOR"))]
# Doctor names only (no RME): Admin lists them on /admin (HANDOFF §6.7).
DutyReader = Annotated[Principal, Depends(require_role("ALARM_CENTER", "ADMIN"))]
Actor = Annotated[Principal, Depends(require_role("ALARM_CENTER", "DOCTOR"))]


class OnDutyOut(BaseModel):
    id: uuid.UUID
    full_name: str = Field(examples=["dr. Andi"])
    duty_type: Literal["MAIN", "BACKUP"]
    busy: bool = Field(description="Sudah menangani kasus aktif lain (informasi, bukan larangan)")


class AssignmentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    case_id: uuid.UUID
    doctor_id: uuid.UUID
    status: Status
    previous_assignment_id: uuid.UUID | None
    assigned_at: AwareDatetime = Field(description="Waktu penugasan (waktu kejadian)")
    responded_at: AwareDatetime | None
    ended_at: AwareDatetime | None
    reason: str | None
    created_at: AwareDatetime = Field(description="Waktu input")


class AssignIn(BaseModel):
    doctor_id: uuid.UUID
    event_at: AwareDatetime | None = Field(None, description="null = sekarang (SYSTEM)")
    time_source: Literal["REPORTED", "ESTIMATED"] | None = None


class AssignmentActionIn(BaseModel):
    action: AssignmentAction
    reason: str | None = Field(None, max_length=1000, description="Wajib: DECLINE, REASSIGN")
    replacement_doctor_id: uuid.UUID | None = Field(None, description="Wajib untuk REASSIGN")
    event_at: AwareDatetime | None = None
    time_source: Literal["REPORTED", "ESTIMATED"] | None = None

    model_config = ConfigDict(
        json_schema_extra={
            "examples": [
                {"action": "ACCEPT"},
                {
                    "action": "REASSIGN",
                    "reason": "Tidak merespons dalam 10 menit",
                    "replacement_doctor_id": "0193a1f2-0000-7000-8000-0000000000d2",
                },
            ]
        }
    )


class MyCaseOut(BaseModel):
    """Doctor's queue row (§6.4 Escalated queue). The doctor reads only cases assigned to them."""

    assignment: AssignmentOut
    case_no: str
    vessel_name: str | None
    case_status: str
    priority_code: str
    severity_code: str
    patient_name: str | None
    site_name: str | None
    clinical_submitted: bool


@router.get("/doctors/on-duty", summary="Dokter jaga sekarang (utama dulu, lalu cadangan)")
def doctors_on_duty(
    p: DutyReader,
    db: DbDep,
    vessel_id: Annotated[uuid.UUID | None, Query(description="Kapal kasus")] = None,
) -> ApiResponse[list[OnDutyOut]]:
    if vessel_id is not None and not p.can_see_vessel(vessel_id):
        return ok([])
    rows = repo.on_duty(db, vessel_id, datetime.now(UTC))
    busy = repo.busy_doctor_ids(db, [u.id for u, _ in rows])
    return ok(
        [OnDutyOut(id=u.id, full_name=u.full_name, duty_type=t, busy=u.id in busy) for u, t in rows]
    )


@router.post(
    "/cases/{case_id}/doctor-assignments",
    status_code=201,
    summary="Tugaskan dokter jaga ke kasus",
    responses={409: {"description": "ACTIVE_DOCTOR_EXISTS"}, 422: {"description": "Syarat tugas"}},
)
def assign_doctor(
    case_id: uuid.UUID, body: AssignIn, p: AlarmCenter, db: DbDep
) -> ApiResponse[AssignmentOut]:
    when = EventTime.resolve(body.event_at, body.time_source)
    return ok(AssignmentOut.model_validate(svc.assign(db, p, case_id, body.doctor_id, when)))


@router.get("/cases/{case_id}/doctor-assignments", summary="Riwayat penugasan dokter kasus")
def list_assignments(
    case_id: uuid.UUID, p: AssignmentReader, db: DbDep
) -> ApiResponse[list[AssignmentOut]]:
    return ok([AssignmentOut.model_validate(a) for a in svc.history(db, p, case_id)])


@router.post(
    "/doctor-assignments/{assignment_id}/actions",
    summary="Dokter: ACCEPT/DECLINE/START_CONSULT/COMPLETE · Alarm Center: REASSIGN",
)
def assignment_action(
    assignment_id: uuid.UUID, body: AssignmentActionIn, p: Actor, db: DbDep
) -> ApiResponse[AssignmentOut]:
    when = EventTime.resolve(body.event_at, body.time_source)
    a = svc.act(db, p, assignment_id, body.action, body.reason, body.replacement_doctor_id, when)
    return ok(AssignmentOut.model_validate(a))


@router.get("/doctors/me/cases", summary="Kasus penugasan saya (aktif dan riwayat)")
def my_cases(p: DoctorRole, db: DbDep) -> ApiResponse[list[MyCaseOut]]:
    rows: list[DoctorAssignment] = repo.for_doctor(db, p.user.id)
    cases = {c.id: c for c in cases_repo.get_cases(db, [a.case_id for a in rows])}
    out: list[MyCaseOut] = []
    for a in rows:
        c = cases[a.case_id]
        out.append(
            MyCaseOut(
                assignment=AssignmentOut.model_validate(a),
                case_no=c.case_no,
                vessel_name=c.vessel.name if c.vessel else None,
                case_status=c.operational_status,
                priority_code=c.priority_code,
                severity_code=c.severity_code,
                patient_name=c.patient.get("name"),
                site_name=c.geo.get("site_name"),
                clinical_submitted=c.clinical_submitted_at is not None,
            )
        )
    return ok(out)
