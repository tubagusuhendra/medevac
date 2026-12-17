"""Reports as `.xlsx` (DATA_EXPORT_IMPORT §6, RX-01..08). Rows come already redacted from the router
(same builders as the JSON tables); here they become a workbook + `_filter` sheet + audit."""

import hashlib
import io
from datetime import UTC, datetime
from typing import Any
from zoneinfo import ZoneInfo

from openpyxl import Workbook
from pydantic import BaseModel

from app.auth.deps import Principal
from app.repositories import access as access_repo
from app.services.data_transfer import _write

WIB = ZoneInfo("Asia/Jakarta")

# Screen headers (ReportsPage.tsx); codes written with their UI label (TECHNICAL.md §5).
COLUMNS: dict[str, list[tuple[str, str]]] = {
    "summary": [
        ("total", "Total"), ("new", "New"), ("pending_information", "Pending Info"),
        ("escalated", "Escalated"), ("resolved", "Resolved"), ("closed", "Closed"),
        ("critical_p1", "Critical P1"), ("evacuations_running", "Evakuasi berjalan"),
    ],
    "cases": [
        ("case_no", "Case #"), ("patient_name", "Patient"), ("nip", "NIP"),
        ("site_name", "Location"), ("facility_type", "Facility"),
        ("classification_code", "Classification"), ("priority_code", "Priority"),
        ("severity_code", "Severity"), ("operational_status", "Status"),
        ("assigned_doctor", "Assigned Doctor"), ("alarm_decision", "Alarm Decision"),
        ("hospital", "Hospital"), ("created_at", "Created"), ("closed_at", "Closed"),
    ],
    "evacuations": [
        ("case_no", "Case #"), ("evacuation_type", "Type"), ("from_location", "From"),
        ("hospital", "Hospital"), ("eta", "ETA"), ("evacuation_status", "Status"),
        ("handover_at", "Handover"),
    ],
    "referrals": [
        ("case_no", "Case #"), ("patient_name", "Patient"), ("hospital", "Hospital"),
        ("hospital_contact", "Contact"), ("evacuation_status", "Referral Status"),
        ("handover_at", "Handover Time"),
    ],
}  # fmt: skip
# RX-03: these columns are absent from a Viewer's file, not just empty.
VIEWER_HIDDEN = {"cases": {"patient_name", "nip", "assigned_doctor", "hospital"},
                 "referrals": {"patient_name"}}  # fmt: skip
LABELS: dict[str, dict[str, str]] = {
    "operational_status": {
        "NEW": "New", "ASSIGNED": "Assigned", "PENDING_INFORMATION": "Pending Information",
        "ESCALATED": "Escalated", "IN_PROGRESS": "In Progress", "RESOLVED": "Resolved",
        "CLOSED": "Closed",
    },
    "evacuation_status": {
        "NOT_STARTED": "Belum Dimulai", "AWAITING_CLINICAL_DECISION": "Menunggu Keputusan Klinis",
        "REQUESTED": "Evakuasi Diminta", "ASSET_ASSIGNED": "Aset Ditugaskan",
        "EN_ROUTE": "Dalam Perjalanan", "PATIENT_PICKED_UP": "Pasien Dijemput",
        "ARRIVED_AT_HOSPITAL": "Tiba di Rumah Sakit", "HANDOVER_COMPLETED": "Serah Terima Selesai",
    },
    "priority_code": {"P1": "P1 Critical", "P2": "P2 High", "P3": "P3 Medium", "P4": "P4 Low"},
    "severity_code": {"CRITICAL": "Kritis", "OBSERVATION": "Observasi", "STABLE": "Stabil"},
}  # fmt: skip


def _value(key: str, v: Any) -> Any:
    if isinstance(v, datetime):
        return v.astimezone(WIB).replace(tzinfo=None)  # Excel dates have no zone: written as WIB
    return LABELS.get(key, {}).get(v, v) if isinstance(v, str) else v


def build(
    p: Principal, report: str, rows: list[BaseModel], filters: dict[str, Any]
) -> tuple[str, bytes, str]:
    """Workbook, file name (RX-07) and SHA-256 of the file."""
    assert p.scope is not None
    hidden = VIEWER_HIDDEN.get(report, set()) if p.scope.role_code == "VIEWER" else set()
    cols = [(k, h) for k, h in COLUMNS[report] if k not in hidden]
    now = datetime.now(UTC)
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = report
    _write(ws, [h for _, h in cols])
    for r in rows:
        d = r.model_dump()
        _write(ws, [_value(k, d.get(k)) for k, _ in cols])
        for c in ws[ws.max_row]:
            if isinstance(c.value, datetime):
                c.number_format = "yyyy-mm-dd hh:mm"
    f = wb.create_sheet("_filter")  # RX-04
    for k, v in (
        *filters.items(),
        ("exported_at_utc", now.isoformat()),
        ("exported_at_wib", now.astimezone(WIB).isoformat()),
        ("exported_by", p.user.username),
        ("role", p.scope.role_code),
        ("rows", len(rows)),
    ):
        _write(f, [k, "" if v is None else str(v)])
    buf = io.BytesIO()
    wb.save(buf)
    data = buf.getvalue()

    def day(v: Any) -> str:
        return v.astimezone(WIB).strftime("%Y%m%d") if v else "semua"

    since, until = filters.get("since"), filters.get("until")
    name = f"medevac-{report}-{day(since)}_{day(until)}-{now.astimezone(WIB):%Y%m%d-%H%M}.xlsx"
    return name, data, hashlib.sha256(data).hexdigest()


def audit(p: Principal, db: Any, report: str, filters: dict[str, Any], rows: int, sha: str) -> None:
    """RX-05. The search text may be a patient name: only whether a search was used (rule 5)."""
    safe = {k: (str(v) if v is not None else None) for k, v in filters.items() if k != "q"}
    access_repo.add_audit(
        db,
        "EXPORT_REPORT",
        actor_id=p.user.id,
        ctx_scope_id=p.scope.id if p.scope else None,
        entity_type="report",
        details={
            "report": report,
            "format": "XLSX",
            "filter": safe,
            "search": bool(filters.get("q")),
            "rows": rows,
            "sha256": sha,
        },  # fmt: skip
    )
