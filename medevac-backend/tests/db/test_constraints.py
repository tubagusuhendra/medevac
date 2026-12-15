"""DB-level business constraints (CLAUDE.md rule 11). Each must hold even if service code is wrong."""

import re
import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError, IntegrityError

NOW = datetime.now(UTC)


def ins(conn: Connection, table: str, **cols: Any) -> uuid.UUID:
    cols.setdefault("id", uuid.uuid4())
    names = ", ".join(cols)
    params = ", ".join(f":{k}" for k in cols)
    conn.execute(text(f"INSERT INTO {table} ({names}) VALUES ({params})"), cols)  # noqa: S608
    return uuid.UUID(str(cols["id"]))


def raises(conn: Connection, exc: type[Exception], sql: str, **params: Any) -> None:
    """Run `sql` in a savepoint and assert it fails with `exc`."""
    sp = conn.begin_nested()
    with pytest.raises(exc):
        conn.execute(text(sql), params)
    sp.rollback()


@pytest.fixture
def base(conn: Connection) -> dict[str, uuid.UUID]:
    user = ins(conn, "users", username=f"u-{uuid.uuid4()}", full_name="Test", password_hash="x")
    vessel = ins(conn, "vessels", code=f"V-{uuid.uuid4()}", name="Kapal", timezone="Asia/Jakarta")
    case = ins(conn, "cases", created_by=user, vessel_id=vessel)
    patient = ins(conn, "patients", full_name="Pasien Sintetis", created_by=user)
    enc = ins(conn, "encounters", case_id=case, patient_id=patient)
    return {"user": user, "vessel": vessel, "case": case, "patient": patient, "enc": enc}


def test_case_no_format(conn: Connection, base: dict[str, uuid.UUID]) -> None:
    case_no = conn.execute(text("SELECT case_no FROM cases WHERE id = :id"), {"id": base["case"]})
    assert re.fullmatch(r"MED-\d{4}-\d{6}", case_no.scalar_one())


@pytest.mark.parametrize("op", ["UPDATE case_events SET reason = 'x'", "DELETE FROM case_events"])
def test_case_events_append_only(conn: Connection, base: dict[str, uuid.UUID], op: str) -> None:
    ins(conn, "case_events", case_id=base["case"], event_type="CLAIM", event_at=NOW,
        time_source="SYSTEM", actor_id=base["user"])  # fmt: skip
    raises(conn, DBAPIError, op)


def test_audit_events_append_only(conn: Connection, base: dict[str, uuid.UUID]) -> None:
    ins(conn, "audit_events", action="LOGIN", actor_id=base["user"])
    raises(conn, DBAPIError, "UPDATE audit_events SET action = 'X'")


def test_one_encounter_per_case(conn: Connection, base: dict[str, uuid.UUID]) -> None:
    raises(conn, IntegrityError, "INSERT INTO encounters (case_id, patient_id) VALUES (:c, :p)",
           c=base["case"], p=base["patient"])  # fmt: skip


def test_one_active_doctor_per_case(conn: Connection, base: dict[str, uuid.UUID]) -> None:
    conn.execute(text("INSERT INTO doctor_profiles (user_id) VALUES (:u)"), {"u": base["user"]})
    row = {"case_id": base["case"], "doctor_id": base["user"], "assigned_by": base["user"]}
    ins(conn, "doctor_assignments", assigned_at=NOW, **row)
    raises(conn, IntegrityError, "INSERT INTO doctor_assignments (case_id, doctor_id, assigned_by, "
           "assigned_at) VALUES (:case_id, :doctor_id, :assigned_by, now())", **row)  # fmt: skip
    # A REASSIGNED (inactive) row does not block a new active one.
    conn.execute(text("UPDATE doctor_assignments SET status = 'REASSIGNED'"))
    ins(conn, "doctor_assignments", assigned_at=NOW, **row)


def test_device_assignment_no_overlap(conn: Connection, base: dict[str, uuid.UUID]) -> None:
    dev = ins(conn, "devices", vendor="Contec", model="CMS", type="MONITOR",
              external_id=str(uuid.uuid4()))  # fmt: skip
    ins(conn, "device_assignments", device_id=dev, vessel_id=base["vessel"],
        installed_at="2026-01-01", removed_at="2026-03-01")  # fmt: skip
    raises(conn, IntegrityError, "INSERT INTO device_assignments (device_id, vessel_id, installed_at)"
           " VALUES (:d, :v, '2026-02-01')", d=dev, v=base["vessel"])  # fmt: skip
    # Adjacent period (starts when the previous ends) is allowed.
    ins(conn, "device_assignments", device_id=dev, vessel_id=base["vessel"],
        installed_at="2026-03-01")  # fmt: skip


def _note(conn: Connection, base: dict[str, uuid.UUID]) -> uuid.UUID:
    return ins(conn, "clinical_notes", encounter_id=base["enc"], note_type="DOCTOR_DECISION",
               author_id=base["user"])  # fmt: skip


def test_sign_requires_complete(conn: Connection, base: dict[str, uuid.UUID]) -> None:
    note = _note(conn, base)
    raises(conn, IntegrityError,
           "UPDATE clinical_notes SET status = 'SIGNED', signed_at = now() WHERE id = :id", id=note)  # fmt: skip


def test_signed_note_locked(conn: Connection, base: dict[str, uuid.UUID]) -> None:
    note = _note(conn, base)
    conn.execute(text("UPDATE clinical_notes SET completeness = 'COMPLETE', status = 'SIGNED', "
                      "signed_at = now() WHERE id = :id"), {"id": note})  # fmt: skip
    raises(conn, DBAPIError, "UPDATE clinical_notes SET payload = '{}' WHERE id = :id", id=note)
    raises(conn, DBAPIError, "DELETE FROM clinical_notes WHERE id = :id", id=note)


def test_addendum_requires_reason(conn: Connection, base: dict[str, uuid.UUID]) -> None:
    note = _note(conn, base)
    raises(conn, IntegrityError, "INSERT INTO clinical_notes (encounter_id, note_type, author_id, "
           "addendum_to_id) VALUES (:e, 'DOCTOR_DECISION', :u, :n)",
           e=base["enc"], u=base["user"], n=note)  # fmt: skip


def test_instruction_requires_signed_note(conn: Connection, base: dict[str, uuid.UUID]) -> None:
    note = _note(conn, base)
    raises(conn, DBAPIError, "INSERT INTO clinical_instructions (note_id, content, created_by) "
           "VALUES (:n, 'x', :u)", n=note, u=base["user"])  # fmt: skip


def test_intake_idempotency_key_unique(conn: Connection, base: dict[str, uuid.UUID]) -> None:
    row = {"idempotency_key": "k1", "channel": "QUICK_REPORT", "reported_at": NOW,
           "received_at": NOW, "time_source": "REPORTED", "entered_by": base["user"]}  # fmt: skip
    ins(conn, "intake_reports", **row)
    raises(conn, IntegrityError, "INSERT INTO intake_reports (idempotency_key, channel, reported_at,"
           " received_at, time_source, entered_by) VALUES ('k1', 'PHONE', now(), now(), 'SYSTEM', :u)",
           u=base["user"])  # fmt: skip


def test_patient_identifier_type_whitelist(conn: Connection, base: dict[str, uuid.UUID]) -> None:
    ins(
        conn,
        "patient_identifiers",
        patient_id=base["patient"],
        id_type="NIK",
        value="0000000000000001",
    )
    raises(conn, IntegrityError, "INSERT INTO patient_identifiers (patient_id, id_type, value) "
           "VALUES (:p, 'KTP', 'x')", p=base["patient"])  # fmt: skip


def test_case_position_snapshots_append_only(conn: Connection, base: dict[str, uuid.UUID]) -> None:
    ins(conn, "case_position_snapshots", case_id=base["case"], vessel_id=base["vessel"], lat=-6.1,
        lon=106.8, source_type="DEVICE", measured_at=NOW, time_source="SYSTEM")  # fmt: skip
    raises(conn, DBAPIError, "UPDATE case_position_snapshots SET lat = 0")
    raises(conn, IntegrityError, "INSERT INTO case_position_snapshots (case_id, vessel_id, lat, lon, "
           "source_type, measured_at, time_source) VALUES (:c, :v, 91, 0, 'DEVICE', now(), 'SYSTEM')",
           c=base["case"], v=base["vessel"])  # fmt: skip


def test_case_queue_indexes_exist(conn: Connection) -> None:
    """Queue paging and Case.reported_at depend on these (migration 005); a seq scan per row is 100x slower."""
    names = set(
        conn.execute(
            text("SELECT indexname FROM pg_indexes WHERE indexname IN "
                 "('ix_cases_created', 'ix_intake_reports_case_reported')")
        ).scalars()
    )  # fmt: skip
    assert names == {"ix_cases_created", "ix_intake_reports_case_reported"}


def test_gateway_registry_constraints(conn: Connection, base: dict[str, uuid.UUID]) -> None:
    """One public IP belongs to one vessel; English status codes only (GATEWAY_CONTEC.md)."""
    v2 = ins(conn, "vessels", code=f"V-{uuid.uuid4()}", name="Kapal 2", timezone="Asia/Makassar")
    for v in (base["vessel"], v2):
        conn.execute(text("INSERT INTO gateway_vessels (vessel_id) VALUES (:v)"), {"v": v})
    conn.execute(text("INSERT INTO gateway_vessel_ips VALUES ('203.0.113.45', :v)"),
                 {"v": base["vessel"]})  # fmt: skip
    raises(conn, IntegrityError, "INSERT INTO gateway_vessel_ips VALUES ('203.0.113.45', :v)", v=v2)
    raises(conn, IntegrityError, "UPDATE gateway_vessels SET status = 'AKTIF'")
