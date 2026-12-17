"""Reports screen (HANDOFF_FRONTEND §6.6, REQUIREMENTS §11). Read-only, scoped by vessel.

Excel = `GET /reports/export/{report}`, audited by the backend when the file is built (RX-05);
PDF/Print stay `window.print()` recorded via `POST /reports/export` (RPT-01).
Viewer never gets patient identity or clinical content (CLAUDE.md rule 3).
"""

import uuid
from datetime import datetime
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from app.api.v1.cases import Cursor, Limit, decode_cursor, page_of
from app.auth.deps import DbDep, Principal, require_role
from app.core.config import settings
from app.core.errors import AppError
from app.core.response import ApiResponse, ok
from app.models.cases import Case
from app.repositories import access as access_repo
from app.repositories import reports as repo
from app.services import report_export

router = APIRouter(prefix="/v1/reports", tags=["reports"])

Reader = Annotated[Principal, Depends(require_role("ALARM_CENTER", "VIEWER"))]
Uuid = uuid.UUID
SearchQ = Annotated[
    str | None,
    Query(max_length=40, description="No. kasus, nama pasien, atau site (Viewer: no. kasus saja)"),
]


class ReportFilter(BaseModel):
    vessel_id: Uuid | None = None
    since: AwareDatetime | None = None
    until: AwareDatetime | None = None
    priority_code: Literal["P1", "P2", "P3", "P4"] | None = None


class SummaryOut(BaseModel):
    total: int
    new: int
    pending_information: int
    escalated: int
    resolved: int
    closed: int
    critical_p1: int
    evacuations_running: int


@router.get("/summary", summary="14 KPI Reports (RPT-02)")
def get_summary(
    p: Reader,
    db: DbDep,
    vessel_id: Uuid | None = None,
    since: AwareDatetime | None = None,
    until: AwareDatetime | None = None,
) -> ApiResponse[SummaryOut]:
    assert p.scope is not None
    return ok(SummaryOut(**repo.summary(db, p.scope, vessel_id, since, until)))


class CaseReportRow(BaseModel):
    """RPT-03. `patient_name`/`nip` null for Viewer (CLAUDE.md rule 3)."""

    model_config = ConfigDict(from_attributes=True)

    case_no: str
    patient_name: str | None = Field(None, examples=["Ahmad Suryanto"])
    nip: str | None = None
    site_name: str | None = None
    facility_type: str | None = None
    lat: float | None = None
    lng: float | None = None
    location_source: str | None = None
    classification_code: str
    priority_code: str
    severity_code: str
    operational_status: str
    assigned_doctor: str | None = None
    alarm_decision: str | None = None
    hospital: str | None = None
    created_at: datetime
    closed_at: datetime | None


def _case_row(c: Case, viewer: bool, doctor_names: dict[uuid.UUID, str]) -> CaseReportRow:
    r = c.review or {}
    doctor_id = r.get("assigned_doctor_id")
    doctor_name = None if viewer or not doctor_id else doctor_names.get(uuid.UUID(doctor_id))
    return CaseReportRow(
        case_no=c.case_no,
        patient_name=None if viewer else c.patient.get("name"),
        nip=None if viewer else c.patient.get("employee_id"),
        site_name=c.geo.get("site_name"),
        facility_type=c.geo.get("facility_type"),
        lat=c.geo.get("lat"),
        lng=c.geo.get("lng"),
        location_source=c.geo.get("source"),
        classification_code=c.classification_code,
        priority_code=c.priority_code,
        severity_code=c.severity_code,
        operational_status=c.operational_status,
        assigned_doctor=doctor_name,
        alarm_decision=r.get("decision"),
        hospital=None if viewer else c.evacuation.get("hospital"),
        created_at=c.created_at,
        closed_at=c.closed_at,
    )  # fmt: skip


def _case_rows(db: DbDep, cases: list[Case], viewer: bool) -> list[CaseReportRow]:
    ids = {
        uuid.UUID(c.review["assigned_doctor_id"])
        for c in cases
        if c.review.get("assigned_doctor_id")
    }
    names = access_repo.full_names(db, ids) if ids and not viewer else {}  # one query, no N+1
    return [_case_row(c, viewer, names) for c in cases]


@router.get("/cases", summary="Tabel Case Report (RPT-03)")
def get_cases_report(
    p: Reader,
    db: DbDep,
    vessel_id: Uuid | None = None,
    since: AwareDatetime | None = None,
    until: AwareDatetime | None = None,
    priority_code: Literal["P1", "P2", "P3", "P4"] | None = None,
    q: SearchQ = None,
    cursor: Cursor = None,
    limit: Limit = 50,
) -> ApiResponse[list[CaseReportRow]]:
    assert p.scope is not None
    viewer = p.scope.role_code == "VIEWER"
    rows, total = repo.cases(
        db, p.scope, "cases", vessel_id, since, until, priority_code, q,
        decode_cursor(cursor), limit,
    )  # fmt: skip
    page, meta = page_of(rows, "created_at", limit)
    meta.total = total
    return ok(_case_rows(db, page, viewer), meta)


class EvacuationReportRow(BaseModel):
    """RPT-04."""

    model_config = ConfigDict(from_attributes=True)

    case_no: str
    evacuation_type: str | None
    evacuation_status: str
    from_location: str | None
    hospital: str | None
    eta: str | None
    handover_at: datetime | None


def _handover(c: Case) -> datetime | None:
    return c.closed_at if c.evacuation_status == "HANDOVER_COMPLETED" else None


def _evac_row(c: Case) -> EvacuationReportRow:
    return EvacuationReportRow(
        case_no=c.case_no,
        evacuation_type=c.evacuation.get("type"),
        evacuation_status=c.evacuation_status,
        from_location=c.evacuation.get("from_location"),
        hospital=c.evacuation.get("hospital"),
        eta=c.evacuation.get("eta"),
        handover_at=_handover(c),
    )


@router.get("/evacuations", summary="Tabel Evacuation Report (RPT-04)")
def get_evacuations_report(
    p: Reader, db: DbDep, vessel_id: Uuid | None = None, since: AwareDatetime | None = None,
    until: AwareDatetime | None = None, q: SearchQ = None, cursor: Cursor = None,
    limit: Limit = 50,
) -> ApiResponse[list[EvacuationReportRow]]:  # fmt: skip
    assert p.scope is not None
    rows, total = repo.cases(
        db, p.scope, "evacuations", vessel_id, since, until, None, q, decode_cursor(cursor), limit
    )
    page, meta = page_of(rows, "created_at", limit)
    meta.total = total
    return ok([_evac_row(c) for c in page], meta)


class HospitalReferralRow(BaseModel):
    """RPT-08."""

    model_config = ConfigDict(from_attributes=True)

    case_no: str
    patient_name: str | None
    hospital: str | None
    hospital_contact: str | None
    evacuation_status: str
    handover_at: datetime | None


def _referral_row(c: Case, viewer: bool) -> HospitalReferralRow:
    return HospitalReferralRow(
        case_no=c.case_no,
        patient_name=None if viewer else c.patient.get("name"),
        hospital=c.evacuation.get("hospital"),
        hospital_contact=c.evacuation.get("hospital_contact"),
        evacuation_status=c.evacuation_status,
        handover_at=_handover(c),
    )


@router.get("/referrals", summary="Tabel Hospital Referral (RPT-08)")
def get_referrals_report(
    p: Reader, db: DbDep, vessel_id: Uuid | None = None, since: AwareDatetime | None = None,
    until: AwareDatetime | None = None, q: SearchQ = None, cursor: Cursor = None,
    limit: Limit = 50,
) -> ApiResponse[list[HospitalReferralRow]]:  # fmt: skip
    assert p.scope is not None
    viewer = p.scope.role_code == "VIEWER"
    rows, total = repo.cases(
        db, p.scope, "referrals", vessel_id, since, until, None, q, decode_cursor(cursor), limit
    )
    page, meta = page_of(rows, "created_at", limit)
    meta.total = total
    return ok([_referral_row(c, viewer) for c in page], meta)


class ExportIn(BaseModel):
    report: Literal["cases", "evacuations", "sla", "referrals", "summary"]
    format: Literal["PDF", "EXCEL", "PRINT"]


@router.post("/export", status_code=201, summary="Catat ekspor laporan ke audit (RPT-01)")
def record_export(body: ExportIn, p: Reader, db: DbDep) -> ApiResponse[None]:
    access_repo.add_audit(
        db,
        "EXPORT_REPORT",
        actor_id=p.user.id,
        ctx_scope_id=p.scope.id if p.scope else None,
        entity_type="report",
        details={"report": body.report, "format": body.format},
    )
    db.commit()
    return ok(None)


XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


@router.get(
    "/export/{report}",
    summary="Unduh laporan .xlsx sesuai filter + pencarian (RX-01..08)",
    responses={
        200: {"content": {XLSX: {}}, "description": "File .xlsx (bukan amplop JSON)"},
        422: {"description": "EXPORT_TOO_LARGE: lebih dari REPORT_EXPORT_MAX_ROWS baris"},
    },
)
def export_report(
    report: Literal["summary", "cases", "evacuations", "referrals"],
    p: Reader,
    db: DbDep,
    vessel_id: Uuid | None = None,
    since: AwareDatetime | None = None,
    until: AwareDatetime | None = None,
    priority_code: Literal["P1", "P2", "P3", "P4"] | None = None,
    q: SearchQ = None,
) -> Response:
    assert p.scope is not None
    viewer = p.scope.role_code == "VIEWER"
    priority = priority_code if report == "cases" else None  # the other tables have no priority
    filters: dict[str, object] = {"vessel_id": vessel_id, "since": since, "until": until}
    rows: list[BaseModel]
    if report == "summary":
        rows = [SummaryOut(**repo.summary(db, p.scope, vessel_id, since, until))]
    else:
        filters |= {"q": q} | ({"priority_code": priority} if priority else {})
        cap = settings.report_export_max_rows
        found, total = repo.cases(
            db, p.scope, report, vessel_id, since, until, priority, q,
            None, cap,
        )  # fmt: skip
        if (total or 0) > cap:
            raise AppError(
                422, "EXPORT_TOO_LARGE", f"Lebih dari {cap} baris. Persempit periode atau filter."
            )
        if report == "cases":
            rows = list(_case_rows(db, found, viewer))
        elif report == "evacuations":
            rows = [_evac_row(c) for c in found]
        else:
            rows = [_referral_row(c, viewer) for c in found]
    shown = {k: v for k, v in filters.items() if k != "q"} | {"search": q or None}
    name, data, sha = report_export.build(p, report, rows, shown)
    report_export.audit(p, db, report, filters, len(rows), sha)
    db.commit()
    return Response(
        data,
        media_type=XLSX,
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}",
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )
