"""Reports screen (HANDOFF §6.6, REQUIREMENTS §11): scope, Viewer redaction, export audit."""

import hashlib
import io
import uuid
from collections.abc import Iterator
from datetime import datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.db import get_db
from app.main import create_app
from app.models.access import AuditEvent
from tests.api.helpers import H
from tests.api.helpers import auth as _auth
from tests.api.helpers import make_case as _case
from tests.api.helpers import vessel_row as _vessel


@pytest.fixture
def client(db: Session) -> Iterator[TestClient]:
    app = create_app()

    def _db() -> Iterator[Session]:
        yield db

    app.dependency_overrides[get_db] = _db
    with TestClient(app) as c:
        yield c


@pytest.fixture
def alarm(db: Session) -> H:
    return _auth(db, "ALARM_CENTER")


@pytest.fixture
def vessel(db: Session) -> uuid.UUID:
    return _vessel(db)


def test_summary_counts_by_scope(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    mine = _case(client, alarm, vessel, vessel_id=str(vessel))
    other_vessel = _vessel(db)
    _case(client, alarm, other_vessel, vessel_id=str(other_vessel))
    scoped = _auth(db, "ALARM_CENTER", vessel)

    summary = client.get("/v1/reports/summary", headers=scoped).json()["data"]
    assert summary["total"] == 1 and summary["new"] == 1

    rows = client.get("/v1/reports/cases", headers=scoped).json()["data"]
    assert [r["case_no"] for r in rows] == [mine["case_no"]]


def test_viewer_sees_no_patient_identity_or_hospital(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    case = _case(client, alarm, vessel, vessel_id=str(vessel), claim=True)
    client.patch(f"/v1/cases/{case['id']}", json={"patient": {"name": "Sintetis"}}, headers=alarm)
    viewer = _auth(db, "VIEWER")
    rows = client.get("/v1/reports/cases", headers=viewer).json()["data"]
    assert rows[0]["patient_name"] is None and rows[0]["nip"] is None


def test_priority_filter(client: TestClient, alarm: H, vessel: uuid.UUID) -> None:
    _case(client, alarm, vessel, vessel_id=str(vessel), priority_code="P1")
    _case(client, alarm, vessel, vessel_id=str(vessel), priority_code="P3")
    rows = client.get("/v1/reports/cases?priority_code=P1", headers=alarm).json()["data"]
    assert len(rows) == 1 and rows[0]["priority_code"] == "P1"


def test_evacuation_and_referral_reports_only_list_cases_with_data(
    client: TestClient, alarm: H, vessel: uuid.UUID
) -> None:
    case = _case(client, alarm, vessel, vessel_id=str(vessel), claim=True)
    assert client.get("/v1/reports/evacuations", headers=alarm).json()["data"] == []
    assert client.get("/v1/reports/referrals", headers=alarm).json()["data"] == []
    client.patch(
        f"/v1/cases/{case['id']}", json={"evacuation": {"hospital": "RS Uji"}}, headers=alarm
    )
    evac = client.get("/v1/reports/evacuations", headers=alarm).json()["data"]
    ref = client.get("/v1/reports/referrals", headers=alarm).json()["data"]
    assert evac == [] and ref[0]["hospital"] == "RS Uji"


def test_export_is_recorded_in_audit(client: TestClient, db: Session, alarm: H) -> None:
    r = client.post("/v1/reports/export", json={"report": "cases", "format": "PDF"}, headers=alarm)
    assert r.status_code == 201
    audit = db.scalars(select(AuditEvent).where(AuditEvent.action == "EXPORT_REPORT")).all()
    assert audit and audit[-1].details == {"report": "cases", "format": "PDF"}


@pytest.mark.parametrize("role", ["SITE_MEDIC", "DOCTOR", "PJ_KLINIK", "ADMIN"])
def test_only_alarm_center_and_viewer_read_reports(
    client: TestClient, db: Session, role: str
) -> None:
    h = _auth(db, role)
    assert client.get("/v1/reports/summary", headers=h).status_code == 403
    assert client.get("/v1/reports/cases", headers=h).status_code == 403


def test_reports_skip_drafts_and_deleted_drafts(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    sent = _case(client, alarm, vessel, vessel_id=str(vessel))
    medic = _auth(db, "SITE_MEDIC", vessel)
    draft = client.post("/v1/cases/drafts", headers=medic).json()["data"]
    gone = client.post("/v1/cases/drafts", headers=medic).json()["data"]
    assert client.delete(f"/v1/cases/{gone['id']}", headers=medic).status_code == 200
    scoped = _auth(db, "ALARM_CENTER", vessel)
    body = client.get("/v1/reports/cases", headers=scoped).json()
    assert [r["case_no"] for r in body["data"]] == [sent["case_no"]]
    assert body["meta"]["total"] == 1
    assert client.get("/v1/reports/summary", headers=scoped).json()["data"]["total"] == 1
    assert draft["case_no"] not in [r["case_no"] for r in body["data"]]


def test_report_pages_with_total_and_search(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    made = [_case(client, alarm, vessel, vessel_id=str(vessel)) for _ in range(3)]
    scoped = _auth(db, "ALARM_CENTER", vessel)
    p1 = client.get("/v1/reports/cases?limit=2", headers=scoped).json()
    assert len(p1["data"]) == 2 and p1["meta"]["total"] == 3 and p1["meta"]["next_cursor"]
    p2 = client.get(
        f"/v1/reports/cases?limit=2&cursor={p1['meta']['next_cursor']}", headers=scoped
    ).json()
    got = [r["case_no"] for r in p1["data"] + p2["data"]]
    assert sorted(got) == sorted(c["case_no"] for c in made) and p2["meta"]["next_cursor"] is None
    assert p2["meta"]["total"] is None  # count only on the first page
    one = client.get(f"/v1/reports/cases?q={made[1]['case_no']}", headers=scoped).json()
    assert [r["case_no"] for r in one["data"]] == [made[1]["case_no"]] and one["meta"]["total"] == 1


def test_referral_filter_runs_before_paging(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    """Old bug: the hospital filter ran in Python after LIMIT, so older referrals vanished."""
    old = _case(client, alarm, vessel, vessel_id=str(vessel), claim=True)
    client.patch(f"/v1/cases/{old['id']}", json={"evacuation": {"hospital": "RS"}}, headers=alarm)
    for _ in range(3):
        _case(client, alarm, vessel, vessel_id=str(vessel))
    scoped = _auth(db, "ALARM_CENTER", vessel)
    body = client.get("/v1/reports/referrals?limit=1", headers=scoped).json()
    assert [r["case_no"] for r in body["data"]] == [old["case_no"]]
    assert body["meta"]["total"] == 1 and body["meta"]["next_cursor"] is None


def test_viewer_report_search_matches_case_number_only(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    case = _case(client, alarm, vessel, vessel_id=str(vessel), claim=True)
    client.patch(f"/v1/cases/{case['id']}", json={"review": {"review_notes": "x"}}, headers=alarm)
    db.execute(
        text("UPDATE cases SET patient = CAST(:p AS jsonb) WHERE id = :c"),
        {"p": '{"name": "Rahasia"}', "c": case["id"]},
    )
    viewer = _auth(db, "VIEWER")
    assert client.get("/v1/reports/cases?q=Rahasia", headers=viewer).json()["meta"]["total"] == 0
    assert client.get("/v1/reports/cases?q=Rahasia", headers=alarm).json()["meta"]["total"] == 1


def _patient(db: Session, case_id: str, name: str) -> None:
    db.execute(
        text(
            "UPDATE cases SET patient = jsonb_build_object('name', CAST(:n AS text)) WHERE id = :c"
        ),
        {"n": name, "c": case_id},
    )


def _xlsx(r: Any) -> dict[str, list[tuple[Any, ...]]]:
    wb = load_workbook(io.BytesIO(r.content))
    return {ws.title: list(ws.iter_rows(values_only=True)) for ws in wb.worksheets}


def test_export_xlsx_has_all_rows_labels_and_audit(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    made = [
        _case(client, alarm, vessel, vessel_id=str(vessel), priority_code="P1") for _ in range(3)
    ]
    _patient(db, made[0]["id"], "=HYPERLINK(1)")
    scoped = _auth(db, "ALARM_CENTER", vessel)
    r = client.get("/v1/reports/export/cases?priority_code=P1", headers=scoped)
    assert r.status_code == 200 and r.headers["cache-control"] == "private, no-store"
    assert "medevac-cases-semua_semua-" in r.headers["content-disposition"]
    sheets = _xlsx(r)
    head, *rows = sheets["cases"]
    assert head[:3] == ("Case #", "Patient", "NIP") and len(rows) == 3  # all rows, not one page
    assert {row[6] for row in rows} == {"P1 Critical"} and {row[8] for row in rows} == {"New"}
    assert isinstance(rows[0][12], datetime)  # Excel date, not text
    assert dict(sheets["_filter"])["rows"] == "3"
    wb = load_workbook(io.BytesIO(r.content))
    cell = next(c for c in wb["cases"]["B"] if c.value == "=HYPERLINK(1)")
    assert cell.data_type == "s" and cell.quotePrefix  # RX-06: text, never a formula
    a = db.scalars(select(AuditEvent).where(AuditEvent.action == "EXPORT_REPORT")).all()[-1]
    assert a.details["rows"] == 3 and a.details["format"] == "XLSX"
    assert a.details["sha256"] == hashlib.sha256(r.content).hexdigest()


def test_viewer_export_has_no_identity_columns(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID
) -> None:
    case = _case(client, alarm, vessel, vessel_id=str(vessel), claim=True)
    client.patch(
        f"/v1/cases/{case['id']}", json={"evacuation": {"hospital": "RS Uji"}}, headers=alarm
    )
    _patient(db, case["id"], "Sintetis")
    viewer = _auth(db, "VIEWER")
    for report, gone in (("cases", {"Patient", "NIP", "Assigned Doctor", "Hospital"}),
                         ("referrals", {"Patient"})):  # fmt: skip
        sheets = _xlsx(client.get(f"/v1/reports/export/{report}", headers=viewer))
        head, *rows = sheets[report]
        assert not gone & set(head) and rows
        assert "Sintetis" not in str(sheets)


def test_export_too_large_and_roles(
    client: TestClient, db: Session, alarm: H, vessel: uuid.UUID, monkeypatch: Any
) -> None:
    for _ in range(2):
        _case(client, alarm, vessel, vessel_id=str(vessel))
    monkeypatch.setattr(settings, "report_export_max_rows", 1)
    r = client.get("/v1/reports/export/cases", headers=alarm)
    assert r.status_code == 422 and r.json()["error"]["code"] == "EXPORT_TOO_LARGE"
    assert client.get("/v1/reports/export/summary", headers=alarm).status_code == 200
    assert client.get("/v1/reports/export/cases", headers=_auth(db, "ADMIN")).status_code == 403
