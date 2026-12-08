"""Shared builders for API tests: users with a scope, bearer headers, cases, doctors on duty."""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.security import create_access_token

H = dict[str, str]


def vessel_row(db: Session | Any) -> uuid.UUID:
    vid: uuid.UUID = db.execute(
        text("INSERT INTO vessels (code, name, timezone) VALUES (:c, '[Kapal T]', 'Asia/Jakarta') "
             "RETURNING id"), {"c": f"V-{uuid.uuid4().hex[:6]}"},
    ).scalar_one()  # fmt: skip
    return vid


def scope_row(
    db: Session | Any, role: str, vessel: uuid.UUID | None, name: str = "[Petugas]"
) -> tuple[uuid.UUID, uuid.UUID]:
    uid = db.execute(
        text("INSERT INTO users (username, full_name, password_hash) "
             "VALUES (:u, :n, 'x') RETURNING id"), {"u": f"u-{uuid.uuid4().hex[:8]}", "n": name},
    ).scalar_one()  # fmt: skip
    sid = db.execute(
        text("INSERT INTO user_role_scopes (user_id, role_code, vessel_id, starts_at) "
             "VALUES (:u, :r, :v, :s) RETURNING id"),
        {"u": uid, "r": role, "v": vessel, "s": datetime.now(UTC) - timedelta(days=1)},
    ).scalar_one()  # fmt: skip
    return uid, sid


def bearer(uid: uuid.UUID, sid: uuid.UUID, role: str) -> H:
    token, _ = create_access_token(uid, 0, uuid.uuid4(), sid, role)
    return {"Authorization": f"Bearer {token}"}


def auth(db: Session, role: str, vessel: uuid.UUID | None = None) -> H:
    uid, sid = scope_row(db, role, vessel)
    return bearer(uid, sid, role)


def dual_role(
    db: Session | Any,
    *,
    ac_vessel: uuid.UUID | None,
    sm_vessel: uuid.UUID | None,
    name: str = "[Petugas Ganda]",
) -> tuple[uuid.UUID, H, H]:
    """One account holding Alarm Center (vessel `ac_vessel`, None = all) and Site Medic scopes."""
    uid, ac_sid = scope_row(db, "ALARM_CENTER", ac_vessel, name)
    sm_sid = db.execute(
        text("INSERT INTO user_role_scopes (user_id, role_code, vessel_id, starts_at) "
             "VALUES (:u, 'SITE_MEDIC', :v, :s) RETURNING id"),
        {"u": uid, "v": sm_vessel, "s": datetime.now(UTC) - timedelta(days=1)},
    ).scalar_one()  # fmt: skip
    return uid, bearer(uid, ac_sid, "ALARM_CENTER"), bearer(uid, sm_sid, "SITE_MEDIC")


def doctor(
    db: Session,
    *,
    duty: str | None = "MAIN",
    vessel: uuid.UUID | None = None,
    name: str = "dr. Uji",
) -> tuple[uuid.UUID, H]:
    """A doctor with a role scope and, unless `duty` is None, a shift covering now."""
    uid, sid = scope_row(db, "DOCTOR", None, name)
    db.execute(text("INSERT INTO doctor_profiles (user_id) VALUES (:u)"), {"u": uid})
    if duty:
        db.execute(
            text("INSERT INTO duty_shifts (doctor_id, vessel_id, starts_at, ends_at, duty_type) "
                 "VALUES (:d, :v, :s, :e, :t)"),
            {"d": uid, "v": vessel, "t": duty, "s": datetime.now(UTC) - timedelta(hours=1),
             "e": datetime.now(UTC) + timedelta(hours=6)},
        )  # fmt: skip
    return uid, bearer(uid, sid, "DOCTOR")


def err(resp: Any) -> tuple[int, str]:
    return resp.status_code, resp.json()["error"]["code"]


def make_case(client: TestClient, h: H, vessel: uuid.UUID | None, **body: Any) -> dict[str, Any]:
    r = client.post(
        "/v1/intake-reports",
        json={"channel": "PHONE", "vessel_id": str(vessel) if vessel else None},
        headers=h,
    )
    assert r.status_code == 201, r.json()
    r = client.post(
        "/v1/cases", json={"intake_report_id": r.json()["data"]["id"], **body}, headers=h
    )
    assert r.status_code == 201, r.json()
    data: dict[str, Any] = r.json()["data"]
    return data
