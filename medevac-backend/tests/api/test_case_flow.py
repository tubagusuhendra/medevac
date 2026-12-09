"""Web flow (HANDOFF_FRONTEND §5, §8.9) on real PostgreSQL: draft -> submit -> claim -> request
info -> resubmit -> escalate -> clinical decision -> evacuation -> handover -> close."""

import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.main import create_app
from app.models.access import AuditEvent
from tests.api.helpers import H, auth, doctor, dual_role, err, vessel_row


@pytest.fixture
def client(db: Session) -> Iterator[TestClient]:
    app = create_app()

    def _db() -> Iterator[Session]:
        yield db

    app.dependency_overrides[get_db] = _db
    with TestClient(app) as c:
        yield c


@pytest.fixture
def vessel(db: Session) -> uuid.UUID:
    return vessel_row(db)


@pytest.fixture
def medic(db: Session, vessel: uuid.UUID) -> H:
    return auth(db, "SITE_MEDIC", vessel)


@pytest.fixture
def alarm(db: Session) -> H:
    return auth(db, "ALARM_CENTER")


def _act(client: TestClient, h: H, cid: str, **body: Any) -> Any:
    return client.post(f"/v1/cases/{cid}/actions", json=body, headers=h)


def _patch(client: TestClient, h: H, cid: str, **body: Any) -> Any:
    return client.patch(f"/v1/cases/{cid}", json=body, headers=h)


def _data(resp: Any) -> dict[str, Any]:
    assert resp.status_code in (200, 201), resp.json()
    data: dict[str, Any] = resp.json()["data"]
    return data


FILLED = {
    "patient": {"name": "[Pasien sintetis]", "employee_id": "PTM-0001", "company": "PHE"},
    "geo": {"site_name": "[Platform Alpha]", "facility_type": "OFFSHORE", "source": "MANUAL"},
    "vital": {"hr": "118", "bp": "90/60", "ekg": ["Normal"] * 6},
}


def _submitted(client: TestClient, medic: H) -> str:
    cid = _data(client.post("/v1/cases/drafts", headers=medic))["id"]
    _data(_patch(client, medic, cid, **FILLED))
    _data(_act(client, medic, cid, action="SUBMIT_ASSESSMENT"))
    return str(cid)


def test_full_web_flow(client: TestClient, db: Session, medic: H, alarm: H) -> None:
    doc_id, doc_h = doctor(db)

    # A1 draft: defaults from the web, visible only to its creator.
    draft = _data(client.post("/v1/cases/drafts", headers=medic))
    cid = draft["id"]
    assert draft["case_no"].startswith("MED-") and draft["submitted_at"] is None
    assert (draft["operational_status"], draft["workflow"]) == ("NEW", "ASSESSMENT")
    assert (draft["priority_code"], draft["severity_code"], draft["classification_code"]) == (
        "P3", "OBSERVATION", "TRAUMA",
    )  # fmt: skip
    assert err(client.get(f"/v1/cases/{cid}", headers=alarm)) == (404, "NOT_FOUND")

    # A3 needs employee name + site name.
    assert err(_act(client, medic, cid, action="SUBMIT_ASSESSMENT")) == (422, "VALIDATION_ERROR")
    _data(_patch(client, medic, cid, **FILLED))
    sent = _data(_act(client, medic, cid, action="SUBMIT_ASSESSMENT"))
    assert (sent["operational_status"], sent["workflow"]) == ("NEW", "ALARM_REVIEW")
    assert err(_patch(client, medic, cid, patient={"age": 30})) == (422, "CASE_LOCKED")

    # A5 claim; A8 request info -> Site Medic may edit again.
    assert _data(_act(client, alarm, cid, action="CLAIM"))["operational_status"] == "ASSIGNED"
    _data(_patch(client, alarm, cid, review={"notes_for_site_medic": "Lengkapi vital"}))
    r = _data(_act(client, alarm, cid, action="REQUEST_INFO"))
    assert (r["operational_status"], r["workflow"]) == ("PENDING_INFORMATION", "ASSESSMENT")
    _data(_patch(client, medic, cid, vital={"spo2": "93"}))

    # A3 resubmit -> Info Returned; A5 acknowledges it.
    back = _data(_act(client, medic, cid, action="SUBMIT_ASSESSMENT"))
    assert back["operational_status"] == "NEW" and back["info_returned_at"] is not None
    ack = _data(_act(client, alarm, cid, action="CLAIM"))
    assert ack["operational_status"] == "ASSIGNED" and ack["info_returned_at"] is None

    # A9 escalate: doctor required, then assigned in the same transaction.
    assert err(_act(client, alarm, cid, action="ESCALATE")) == (422, "DOCTOR_REQUIRED")
    _data(_patch(client, alarm, cid, review={"assigned_doctor_id": str(doc_id), "priority": "P1"}))
    esc = _data(_act(client, alarm, cid, action="ESCALATE"))
    assert (esc["operational_status"], esc["workflow"]) == ("ESCALATED", "CLINICAL_DECISION")
    assert esc["evacuation_status"] == "AWAITING_CLINICAL_DECISION"
    assert esc["priority_code"] == "P1" and esc["doctor"]["doctor_id"] == str(doc_id)

    # A13 doctor: draft, recommend evacuation, submit -> locked.
    clinical = {
        "diagnosis_primary": "[Sintetis] Trauma toraks",
        "evacuation_recommendation": "Heli",
    }
    _data(_patch(client, doc_h, cid, clinical=clinical))
    dec = _data(_act(client, doc_h, cid, action="SUBMIT_CLINICAL"))
    assert (dec["operational_status"], dec["workflow"]) == ("IN_PROGRESS", "EVACUATION")
    assert dec["evacuation_status"] == "REQUESTED"
    assert err(_patch(client, doc_h, cid, clinical={"dose": "x"})) == (422, "CASE_LOCKED")

    # A14/A15/A16 evacuation.
    _data(_patch(client, alarm, cid, evacuation={"type": "HELICOPTER", "hospital": "[RS 1]"}))
    up = _data(_act(client, alarm, cid, action="UPDATE_EVACUATION",
                    evacuation_status="PATIENT_PICKED_UP"))  # fmt: skip
    assert (up["operational_status"], up["workflow"]) == ("IN_PROGRESS", "HOSPITAL_HANDOVER")
    assert err(_act(client, alarm, cid, action="CLOSE", reason="x")) == (422, "INVALID_TRANSITION")
    ho = _data(_act(client, alarm, cid, action="CONFIRM_HANDOVER"))
    assert (ho["operational_status"], ho["workflow"]) == ("RESOLVED", "HOSPITAL_HANDOVER")
    assert ho["evacuation_status"] == "HANDOVER_COMPLETED"

    # A11 close with closure notes.
    closed = _data(_act(client, alarm, cid, action="CLOSE", reason="[Sintetis] Selesai"))
    assert (closed["operational_status"], closed["workflow"]) == ("CLOSED", "CLOSED")
    assert err(_patch(client, alarm, cid, review={"review_notes": "x"})) == (422, "CASE_LOCKED")

    # Timeline, work log and audit all recorded.
    events = [e["event_type"] for e in _data_list(client, alarm, f"/v1/cases/{cid}/events")]
    assert events == ["CREATE", "SUBMIT_ASSESSMENT", "CLAIM", "REQUEST_INFO", "SUBMIT_ASSESSMENT",
                      "CLAIM", "ESCALATE", "SUBMIT_CLINICAL", "UPDATE_EVACUATION",
                      "CONFIRM_HANDOVER", "CLOSE"]  # fmt: skip
    logs = {w["entry_type"] for w in _data_list(client, alarm, f"/v1/cases/{cid}/work-logs")}
    assert {"ASSESSMENT_UPDATE", "ALARM_CENTER_REVIEW", "CLINICAL_DECISION",
            "EVACUATION_COORDINATION", "HOSPITAL_HANDOVER", "CLOSURE"} <= logs  # fmt: skip
    audit = _data_list(client, alarm, f"/v1/cases/{cid}/audit")
    actions = [a["action"] for a in audit]
    for a in ("CLAIM_CASE", "RESUBMIT_ASSESSMENT", "ACKNOWLEDGE_INFO_RETURN", "ALARM_DECISION",
              "SUBMIT_CLINICAL_DECISION", "UPDATE_EVACUATION", "CLOSE_CASE"):  # fmt: skip
        assert a in actions, a
    claim = next(a for a in audit if a["action"] == "CLAIM_CASE")
    assert (claim["field"], claim["previous"], claim["next"]) == ("status", "NEW", "ASSIGNED")
    # No clinical content in audit details (CLAUDE.md rule 5).
    details = db.scalars(select(AuditEvent.details).where(AuditEvent.entity_id == uuid.UUID(cid)))
    assert "Trauma toraks" not in str(details.all())


def _data_list(client: TestClient, h: H, url: str) -> list[dict[str, Any]]:
    r = client.get(url, headers=h)
    assert r.status_code == 200, r.json()
    data: list[dict[str, Any]] = r.json()["data"]
    return data


def test_drafts_are_private_and_deletable_until_sent(
    client: TestClient, db: Session, medic: H, vessel: uuid.UUID
) -> None:
    other = auth(db, "SITE_MEDIC", vessel)
    cid = _data(client.post("/v1/cases/drafts", headers=medic))["id"]
    assert err(client.get(f"/v1/cases/{cid}", headers=other)) == (404, "NOT_FOUND")
    assert cid in [c["id"] for c in _data_list(client, medic, "/v1/cases?limit=100")]
    assert cid not in [c["id"] for c in _data_list(client, other, "/v1/cases?limit=100")]
    assert err(client.delete(f"/v1/cases/{cid}", headers=other)) == (404, "NOT_FOUND")
    assert client.delete(f"/v1/cases/{cid}", headers=medic).status_code == 200
    assert err(client.get(f"/v1/cases/{cid}", headers=medic)) == (404, "NOT_FOUND")

    sent = _submitted(client, medic)
    assert err(client.delete(f"/v1/cases/{sent}", headers=medic)) == (422, "CASE_LOCKED")


def test_claim_on_a_claimed_case_is_409(client: TestClient, db: Session, medic: H) -> None:
    cid = _submitted(client, medic)
    a, b = auth(db, "ALARM_CENTER"), auth(db, "ALARM_CENTER")
    _data(_act(client, a, cid, action="CLAIM"))
    # Request info + resubmit makes it NEW again but the PIC stays: another operator gets 409.
    _data(_act(client, a, cid, action="REQUEST_INFO"))
    _data(_act(client, medic, cid, action="SUBMIT_ASSESSMENT"))
    assert err(_act(client, b, cid, action="CLAIM")) == (409, "CASE_ALREADY_CLAIMED")
    assert _data(_act(client, a, cid, action="CLAIM"))["operational_status"] == "ASSIGNED"


@pytest.mark.parametrize(
    ("role", "action"),
    [("SITE_MEDIC", "CLAIM"), ("DOCTOR", "CLAIM"), ("ALARM_CENTER", "SUBMIT_ASSESSMENT"),
     ("ALARM_CENTER", "SUBMIT_CLINICAL"), ("VIEWER", "CLAIM"), ("ADMIN", "CLAIM")],
)  # fmt: skip
def test_each_action_belongs_to_one_role(
    client: TestClient, db: Session, medic: H, role: str, action: str
) -> None:
    cid = _submitted(client, medic)
    assert err(_act(client, auth(db, role), cid, action=action)) == (403, "FORBIDDEN_ROLE")


def test_section_ownership(client: TestClient, db: Session, medic: H, alarm: H) -> None:
    cid = _submitted(client, medic)
    _data(_act(client, alarm, cid, action="CLAIM"))
    assert err(_patch(client, alarm, cid, patient={"age": 1})) == (403, "FORBIDDEN_ROLE")
    assert err(_patch(client, medic, cid, review={"review_notes": "x"})) == (403, "FORBIDDEN_ROLE")
    _, doc_h = doctor(db)
    # A doctor without an assignment cannot even see the case.
    assert err(_patch(client, doc_h, cid, clinical={"dose": "x"})) == (404, "NOT_FOUND")
    assert err(_patch(client, alarm, cid, review={"classification": "NOPE"})) == (
        422, "VALIDATION_ERROR",
    )  # fmt: skip
    assert err(_patch(client, alarm, cid, review={"priority": "RED"})) == (422, "VALIDATION_ERROR")


def test_alarm_center_cannot_review_before_claim(client: TestClient, medic: H, alarm: H) -> None:
    cid = _submitted(client, medic)
    assert err(_patch(client, alarm, cid, review={"review_notes": "x"})) == (422, "CASE_LOCKED")


def test_viewer_sees_status_without_identity_or_clinical(
    client: TestClient, db: Session, medic: H
) -> None:
    cid = _submitted(client, medic)
    viewer = auth(db, "VIEWER")
    detail = _data(client.get(f"/v1/cases/{cid}", headers=viewer))
    assert detail["operational_status"] == "NEW" and detail["patient_name"] is None
    assert detail["patient"] is None and detail["clinical"] is None
    row = next(c for c in _data_list(client, viewer, "/v1/cases?limit=100") if c["id"] == cid)
    assert row["patient_name"] is None
    # Viewer search does not match on the patient name.
    assert _data_list(client, viewer, "/v1/cases?q=Pasien") == []
    assert err(client.get(f"/v1/cases/{cid}/audit", headers=viewer)) == (403, "FORBIDDEN_ROLE")


def test_search_by_patient_and_site(client: TestClient, medic: H, alarm: H) -> None:
    cid = _submitted(client, medic)
    for q in ("Pasien sintetis", "Platform Alpha"):
        assert cid in [c["id"] for c in _data_list(client, alarm, f"/v1/cases?q={q}&limit=100")]


def test_work_log_add_and_rules(client: TestClient, db: Session, medic: H, alarm: H) -> None:
    cid = _submitted(client, medic)
    body = {"entry_type": "ALARM_CENTER_REVIEW", "notes": "[Sintetis] dipantau"}
    r = client.post(f"/v1/cases/{cid}/work-logs", json=body, headers=alarm)
    assert r.status_code == 201 and r.json()["data"]["role_code"] == "ALARM_CENTER"
    blank = client.post(f"/v1/cases/{cid}/work-logs", json={**body, "notes": " "}, headers=alarm)
    assert err(blank) == (422, "VALIDATION_ERROR")
    viewer = auth(db, "VIEWER")
    assert err(client.post(f"/v1/cases/{cid}/work-logs", json=body, headers=viewer)) == (
        403, "FORBIDDEN_ROLE",
    )  # fmt: skip


def test_submitted_clinical_decision_is_locked_in_the_db(
    client: TestClient, db: Session, medic: H, alarm: H
) -> None:
    doc_id, doc_h = doctor(db)
    cid = _submitted(client, medic)
    _data(_act(client, alarm, cid, action="CLAIM"))
    _data(_act(client, alarm, cid, action="ESCALATE", doctor_id=str(doc_id)))
    _data(_act(client, doc_h, cid, action="SUBMIT_CLINICAL"))
    assert err(_act(client, doc_h, cid, action="SUBMIT_CLINICAL")) == (422, "INVALID_TRANSITION")
    with pytest.raises(Exception, match="locked"):
        with db.begin_nested():
            db.execute(text("UPDATE cases SET clinical = '{\"dose\": \"x\"}' WHERE id = :c"),
                       {"c": cid})  # fmt: skip


def test_other_doctor_cannot_submit(client: TestClient, db: Session, medic: H, alarm: H) -> None:
    doc_id, _ = doctor(db)
    _, other_h = doctor(db, name="dr. Lain")
    cid = _submitted(client, medic)
    _data(_act(client, alarm, cid, action="CLAIM"))
    _data(_act(client, alarm, cid, action="ESCALATE", doctor_id=str(doc_id)))
    assert err(_act(client, other_h, cid, action="SUBMIT_CLINICAL")) == (404, "NOT_FOUND")


def test_db_rejects_inconsistent_case_rows(db: Session, medic: H) -> None:
    uid = db.scalar(text("SELECT id FROM users LIMIT 1"))
    for sql in (
        # A draft (not submitted) can only be NEW in Assessment.
        "INSERT INTO cases (created_by, operational_status) VALUES (:u, 'ASSIGNED')",
        "INSERT INTO cases (created_by, priority_code) VALUES (:u, 'RED')",
        "INSERT INTO cases (created_by, severity_code) VALUES (:u, 'HIGH')",
        "INSERT INTO cases (created_by, operational_status, workflow, submitted_at) "
        "VALUES (:u, 'CLOSED', 'ALARM_REVIEW', now())",
    ):
        with pytest.raises(Exception, match="violates check constraint"):
            with db.begin_nested():
                db.execute(text(sql), {"u": uid})


def test_work_log_is_append_only(client: TestClient, db: Session, medic: H) -> None:
    cid = _submitted(client, medic)
    for sql in ("UPDATE case_work_logs SET notes = 'x'", "DELETE FROM case_work_logs"):
        with pytest.raises(Exception, match="append-only"):
            with db.begin_nested():
                db.execute(text(f"{sql} WHERE case_id = :c"), {"c": cid})  # noqa: S608


def test_geo_coordinates_validated_on_merged_section(
    client: TestClient, db: Session, medic: H
) -> None:
    cid = _data(client.post("/v1/cases/drafts", headers=medic))["id"]
    fix = {"source": "BROWSER_GPS", "measured_at": "2026-01-01T00:00:00Z"}
    # GEO-20: half a coordinate is rejected, completing it in a later PATCH is fine.
    assert err(_patch(client, medic, cid, geo={"lat": -5.4, **fix})) == (422, "VALIDATION_ERROR")
    _data(_patch(client, medic, cid, geo={"lat": -5.4, "lng": 112.7, **fix}))
    geo = _data(_patch(client, medic, cid, geo={"lng": 112.8}))["geo"]
    assert (geo["lat"], geo["lng"]) == (-5.4, 112.8)
    # GEO-21: coordinates need source + time.
    bare = client.post("/v1/cases/drafts", headers=medic).json()["data"]["id"]
    assert err(_patch(client, medic, bare, geo={"lat": 1, "lng": 1})) == (422, "VALIDATION_ERROR")
    # GEO-22: a fix in the future is rejected.
    future = {"measured_at": "2999-01-01T00:00:00Z"}
    assert err(_patch(client, medic, cid, geo=future)) == (422, "VALIDATION_ERROR")
    # GEO-31: Viewer never receives the coordinates.
    _data(_patch(client, medic, cid, **FILLED))
    _data(_act(client, medic, cid, action="SUBMIT_ASSESSMENT"))
    assert _data(client.get(f"/v1/cases/{cid}", headers=auth(db, "VIEWER")))["geo"] is None


def test_geo_check_flags_location_far_from_vessel(
    client: TestClient, db: Session, medic: H, alarm: H
) -> None:
    from app.core.config import settings

    cid = _submitted(client, medic)
    _data(_act(client, alarm, cid, action="CLAIM"))
    pos = {"lat": "-5.400000", "lon": "112.700000", "measured_at": "2026-01-01T00:00:00Z"}
    pos["time_source"] = "REPORTED"
    assert client.post(f"/v1/cases/{cid}/position", json=pos, headers=alarm).status_code == 201
    # Geo of a submitted case is locked for the Site Medic; set it the way a resubmit would.
    db.execute(
        text("UPDATE cases SET geo = geo || CAST(:g AS jsonb) WHERE id = :c"),
        {"g": '{"lat": -5.5, "lng": 112.7, "source": "IP_LOCATION"}', "c": cid},
    )
    check = _data(client.get(f"/v1/cases/{cid}", headers=alarm))["geo_check"]
    # 0.1 degree of latitude ~ 11.1 km.
    assert check["distance_km"] == pytest.approx(11.1, abs=0.1)
    assert check["mismatch"] is (11.1 > settings.geo_mismatch_km)
    assert check["threshold_km"] == settings.geo_mismatch_km and check["source"] == "IP_LOCATION"
    assert _data(client.get(f"/v1/cases/{cid}", headers=auth(db, "VIEWER")))["geo_check"] is None


def test_distance_km_haversine() -> None:
    from app.domain.geo import distance_km

    assert distance_km(0, 0, 0, 0) == 0
    assert distance_km(0, 0, 0, 1) == pytest.approx(111.2, abs=0.1)  # 1 degree at the equator
    assert distance_km(-6.2, 106.8, -7.25, 112.75) == pytest.approx(665, abs=5)  # Jakarta-Surabaya


def _meta(client: TestClient, h: H, url: str) -> dict[str, Any]:
    r = client.get(url, headers=h)
    assert r.status_code == 200, r.json()
    meta: dict[str, Any] = r.json()["meta"]
    return meta


def test_my_cases_counts_match_group_lists(
    client: TestClient, db: Session, medic: H, alarm: H
) -> None:
    """Badge/chip numbers come from the same filter as the lists, so they always agree."""
    _data(client.post("/v1/cases/drafts", headers=medic))  # editable (own draft)
    pending = _submitted(client, medic)  # pending (Alarm Center review)
    info = _submitted(client, medic)
    _data(_act(client, alarm, info, action="CLAIM"))
    _data(_act(client, alarm, info, action="REQUEST_INFO"))  # editable again
    closed = _submitted(client, medic)
    db.execute(text("UPDATE cases SET operational_status='CLOSED', workflow='CLOSED' WHERE id=:c"),
               {"c": closed})  # fmt: skip

    counts = _meta(client, medic, "/v1/cases")["counts"]
    assert counts == {"all": 4, "editable": 2, "pending": 1, "locked": 1}
    for group in ("EDITABLE", "PENDING", "LOCKED"):
        rows = _data_list(client, medic, f"/v1/cases?group={group}&limit=100")
        meta = _meta(client, medic, f"/v1/cases?group={group}")
        assert len(rows) == counts[group.lower()] == meta["total"]
        assert meta["counts"] == counts  # chip badges stay the same whichever chip is open
    assert pending in [c["id"] for c in _data_list(client, medic, "/v1/cases?group=PENDING")]
    assert len(_data_list(client, medic, "/v1/cases?limit=100")) == counts["all"]
    # Another Site Medic's draft on the same vessel is not counted (drafts are private).
    other = auth(db, "SITE_MEDIC", db.scalar(text("SELECT vessel_id FROM cases LIMIT 1")))
    _data(client.post("/v1/cases/drafts", headers=other))
    assert _meta(client, medic, "/v1/cases")["counts"]["all"] == 4
    # Later pages skip the count query.
    page2 = _meta(
        client,
        medic,
        f"/v1/cases?limit=1&cursor={_meta(client, medic, '/v1/cases?limit=1')['next_cursor']}",
    )
    assert page2["counts"] is None and page2["total"] is None
    assert err(client.get("/v1/cases?group=BAD", headers=medic))[0] == 422


def test_my_cases_search_case_no_with_matching_counts(client: TestClient, medic: H) -> None:
    a, b = _submitted(client, medic), _submitted(client, medic)
    no = _data(client.get(f"/v1/cases/{a}", headers=medic))["case_no"]
    rows = _data_list(client, medic, f"/v1/cases?q={no}")
    assert [c["id"] for c in rows] == [a] and b not in [c["id"] for c in rows]
    counts = _meta(client, medic, f"/v1/cases?q={no}")["counts"]
    assert counts == {"all": 1, "editable": 0, "pending": 1, "locked": 0}
    assert len(_data_list(client, medic, f"/v1/cases?q={no.lower()}&group=PENDING")) == 1


# ------------------------------------------------ Alarm Center as Site Medic (ACS-01..04)


def test_alarm_center_without_site_medic_role_cannot_start_a_case(
    client: TestClient, alarm: H
) -> None:
    assert err(client.post("/v1/cases/drafts", headers=alarm)) == (403, "FORBIDDEN_ROLE")


def test_alarm_center_with_site_medic_role_creates_fills_submits_and_owns_the_case(
    client: TestClient, db: Session, vessel: uuid.UUID
) -> None:
    uid, ac, _ = dual_role(db, ac_vessel=vessel, sm_vessel=vessel)
    draft = _data(client.post("/v1/cases/drafts", headers=ac))
    cid = draft["id"]
    assert draft["source"] == "ALARM_CENTER" and draft["vessel"]["id"] == str(
        vessel
    )  # default vessel
    assert draft["creator"]["id"] == str(uid) and draft["submitted_at"] is None

    # Full Site Medic form from the Alarm Center session; review stays Alarm Center's own part.
    _data(_patch(client, ac, cid, **FILLED, classification_code="TRAUMA"))
    assert _act(client, ac, cid, action="SUBMIT_ASSESSMENT").status_code == 200
    case = _data(client.get(f"/v1/cases/{cid}", headers=ac))
    # Submitted and claimed in one step: straight to ASSIGNED, owned by the creator.
    assert (case["operational_status"], case["workflow"]) == ("ASSIGNED", "ALARM_REVIEW")
    assert case["pic"]["id"] == str(uid) and case["submitted_at"] is not None
    ev = client.get(f"/v1/cases/{cid}/events", headers=ac).json()["data"]
    events = [e["event_type"] for e in ev]
    assert events[:1] == ["CREATE"] and "SUBMIT_ASSESSMENT" in events and "CLAIM" in events
    # After submit the Site Medic sections lock again (same rule as a Site Medic).
    assert err(_patch(client, ac, cid, patient={"age": 30})) == (403, "FORBIDDEN_ROLE")
    # The case now follows the normal Alarm Center flow.
    _data(_patch(client, ac, cid, review={"notes_for_site_medic": "ok"}))


def test_alarm_center_submit_needs_name_and_site_like_a_site_medic(
    client: TestClient, db: Session, vessel: uuid.UUID
) -> None:
    _, ac, _ = dual_role(db, ac_vessel=vessel, sm_vessel=vessel)
    cid = _data(client.post("/v1/cases/drafts", headers=ac))["id"]
    assert err(_act(client, ac, cid, action="SUBMIT_ASSESSMENT")) == (422, "VALIDATION_ERROR")


def test_alarm_center_picks_another_vessel_inside_its_scope(
    client: TestClient, db: Session
) -> None:
    v1, v2 = vessel_row(db), vessel_row(db)
    _, all_ac, _ = dual_role(db, ac_vessel=None, sm_vessel=None)
    # Scope = all vessels: a vessel must be named (a case without one cannot be reported on).
    assert err(client.post("/v1/cases/drafts", headers=all_ac)) == (422, "VALIDATION_ERROR")
    d = _data(client.post("/v1/cases/drafts", json={"vessel_id": str(v2)}, headers=all_ac))
    assert d["vessel"]["id"] == str(v2)
    # Scope = one vessel: default is that vessel; a vessel outside the scope is refused.
    _, one_ac, _ = dual_role(db, ac_vessel=v1, sm_vessel=v1)
    assert _data(client.post("/v1/cases/drafts", headers=one_ac))["vessel"]["id"] == str(v1)
    other = client.post("/v1/cases/drafts", json={"vessel_id": str(v2)}, headers=one_ac)
    assert err(other) == (403, "FORBIDDEN_SCOPE")
    # The pick is not limited by the Site Medic scope (emergency: do not block the report).
    _, ac2, _ = dual_role(db, ac_vessel=None, sm_vessel=v1)
    assert _data(client.post("/v1/cases/drafts", json={"vessel_id": str(v2)}, headers=ac2))["id"]


def test_alarm_center_cannot_touch_site_medic_sections_of_someone_elses_case(
    client: TestClient, db: Session, vessel: uuid.UUID, medic: H
) -> None:
    _, ac, _ = dual_role(db, ac_vessel=vessel, sm_vessel=vessel)
    theirs = _submitted(client, medic)
    _data(_act(client, ac, theirs, action="CLAIM"))
    assert err(_patch(client, ac, theirs, patient={"age": 30})) == (403, "FORBIDDEN_ROLE")
    submit = _act(client, ac, theirs, action="SUBMIT_ASSESSMENT")
    assert err(submit) == (403, "FORBIDDEN_ROLE")
    # A plain Alarm Center cannot write sections even on a draft id it cannot see (404, no leak).
    own_draft = _data(client.post("/v1/cases/drafts", headers=ac))["id"]
    plain = auth(db, "ALARM_CENTER", vessel)
    assert err(_patch(client, plain, own_draft, patient={"age": 30})) == (404, "NOT_FOUND")


def test_alarm_center_resubmit_after_request_info_keeps_its_owner(
    client: TestClient, db: Session, vessel: uuid.UUID
) -> None:
    uid, ac, _ = dual_role(db, ac_vessel=vessel, sm_vessel=vessel)
    cid = _data(client.post("/v1/cases/drafts", headers=ac))["id"]
    _data(_patch(client, ac, cid, **FILLED))
    _data(_act(client, ac, cid, action="SUBMIT_ASSESSMENT"))
    other = auth(db, "ALARM_CENTER", vessel)
    # Another operator cannot just take it (CLAIM 409 for non-owner); takeover needs a reason.
    assert err(_act(client, other, cid, action="CLAIM")) == (409, "CASE_ALREADY_CLAIMED")
    _data(_act(client, ac, cid, action="REQUEST_INFO"))
    _data(_patch(client, ac, cid, vital={"spo2": "91"}))
    back = _data(_act(client, ac, cid, action="SUBMIT_ASSESSMENT"))
    # Resubmit goes through the same submit+claim: back to ASSIGNED for its owner, no wait in NEW.
    assert back["pic"]["id"] == str(uid) and back["operational_status"] == "ASSIGNED"
    assert back["info_returned_at"] is None


def test_alarm_center_deletes_only_its_own_unsent_draft(
    client: TestClient, db: Session, vessel: uuid.UUID, medic: H
) -> None:
    _, ac, _ = dual_role(db, ac_vessel=vessel, sm_vessel=vessel)
    cid = _data(client.post("/v1/cases/drafts", headers=ac))["id"]
    assert client.delete(f"/v1/cases/{cid}", headers=ac).status_code == 200
    assert err(client.get(f"/v1/cases/{cid}", headers=ac)) == (404, "NOT_FOUND")  # soft deleted

    # A sent case cannot be deleted by its Alarm Center owner (append-only history).
    sent = _data(client.post("/v1/cases/drafts", headers=ac))["id"]
    _data(_patch(client, ac, sent, **FILLED))
    _data(_act(client, ac, sent, action="SUBMIT_ASSESSMENT"))
    assert err(client.delete(f"/v1/cases/{sent}", headers=ac)) == (422, "CASE_LOCKED")

    # A draft is private to its creator: others get 404 (existence not leaked), never a delete.
    other = auth(db, "ALARM_CENTER", vessel)
    mine = _data(client.post("/v1/cases/drafts", headers=ac))["id"]
    assert err(client.delete(f"/v1/cases/{mine}", headers=other)) == (404, "NOT_FOUND")
    theirs = _data(client.post("/v1/cases/drafts", headers=medic))["id"]
    assert err(client.delete(f"/v1/cases/{theirs}", headers=ac)) == (404, "NOT_FOUND")
    # A submitted case of a Site Medic that the Alarm Center can see: not deletable (not its draft).
    sm_sent = _submitted(client, medic)
    assert err(client.delete(f"/v1/cases/{sm_sent}", headers=ac)) == (403, "FORBIDDEN_ROLE")
    assert client.delete(f"/v1/cases/{mine}", headers=ac).status_code == 200
