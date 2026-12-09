"""Reports screen (HANDOFF §6.6, REQUIREMENTS §11): scope, Viewer redaction, export audit."""

import uuid
from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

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
