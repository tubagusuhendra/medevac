"""Shared setup for gateway API tests (GATEWAY_CONTEC.md). Synthetic data."""

import hashlib
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.db import get_db
from app.main import create_app
from tests.api.helpers import vessel_row

KEY = "test-gateway-key"
AUTH = {"Authorization": f"Bearer {KEY}"}
NOW = datetime.now(UTC).replace(microsecond=0)


def gateway_client(db: Session, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    monkeypatch.setattr(
        settings, "gateway_api_key_sha256", hashlib.sha256(KEY.encode()).hexdigest()
    )
    app = create_app()

    def _db() -> Iterator[Session]:
        yield db

    app.dependency_overrides[get_db] = _db
    with TestClient(app) as c:
        yield c


def monitor_on(db: Session, gateway: bool = True) -> dict[str, Any]:
    """Vessel with two gateway IPs and one monitor placed there a day ago."""
    vessel = vessel_row(db)
    code = db.execute(text("SELECT code FROM vessels WHERE id = :v"), {"v": vessel}).scalar()
    db.execute(text("INSERT INTO gateway_vessels (vessel_id) VALUES (:v)"), {"v": vessel})
    n = uuid.uuid4().int
    db.execute(
        text("INSERT INTO gateway_vessel_ips (ip, vessel_id) VALUES (:a, :v), (:b, :v)"),
        {
            "a": f"10.{n % 250}.{n // 250 % 250}.1",
            "b": f"10.{n % 250}.{n // 250 % 250}.2",
            "v": vessel,
        },
    )
    ext = f"CMS-{uuid.uuid4().hex[:6]}"
    dev = db.execute(
        text("INSERT INTO devices (vendor, model, type, external_id) "
             "VALUES ('Contec', 'CMS8000', 'MONITOR', :x) RETURNING id"), {"x": ext},
    ).scalar_one()  # fmt: skip
    if gateway:
        db.execute(text("INSERT INTO gateway_devices (device_id) VALUES (:d)"), {"d": dev})
    placement = db.execute(
        text("INSERT INTO device_assignments (device_id, vessel_id, installed_at) "
             "VALUES (:d, :v, now() - interval '1 day') RETURNING id"), {"d": dev, "v": vessel},
    ).scalar_one()  # fmt: skip
    db.execute(
        text("INSERT INTO ref_codes (code_group, code, label, sort_order) VALUES "
             "('MEASURE', 'HR', 'Nadi', 1), ('MEASURE', 'SPO2', 'SpO2', 2) ON CONFLICT DO NOTHING")
    )  # fmt: skip
    return {"vessel": vessel, "code": code, "ext": ext, "dev": dev, "placement": placement}


def msg(s: dict[str, Any], eid: str = "MSG-1", at: datetime = NOW, **kw: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "schema_version": "1.0", "source": "CONTEC_HL7", "gateway_id": "GW-01",
        "received_at": (NOW + timedelta(seconds=1)).isoformat(), "sender_ip": "203.0.113.45",
        "vessel_code": s["code"], "vessel_resolved_by": "PUBLIC_IP_AND_DEVICE_ID",
        "device_external_id": s["ext"], "device_model": "CMS8000", "source_event_id": eid,
        "message_type": "ORU^R01", "hl7_version": "2.3.1", "sent_at": NOW.isoformat(),
        "readings": [
            {"seq": 1, "measure_code": "HR", "source_code": "8867-4", "value": 112, "unit": "/min",
             "result_status": "F", "measured_at": at.isoformat()},
            {"seq": 2, "measure_code": "SPO2", "source_code": "59408-5", "value": 96, "unit": "%",
             "result_status": "F", "measured_at": at.isoformat()},
        ],
        "unmapped_codes": [], "raw_ref": f"gw-archive/{eid}.hl7", "raw_sha256": "0" * 64,
    }  # fmt: skip
    return body | kw
