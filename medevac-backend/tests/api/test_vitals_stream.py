"""SSE for live vitals (GATEWAY_CONTEC.md "Pembaruan layar": polling then SSE). The trigger and
LISTEN need committed rows, so this test commits to the test DB and cleans up after itself."""

import asyncio
import uuid
from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from app.services import vitals_stream
from tests.api.gateway_helpers import gateway_client, monitor_on
from tests.api.helpers import auth, err, make_case, vessel_row


def dsn(engine: Engine) -> str:
    return vitals_stream.conninfo(engine.url.render_as_string(hide_password=False))


def test_stream_yields_on_matching_change_only(engine: Engine) -> None:
    async def run() -> list[str]:
        out: list[str] = []
        gen = vitals_stream.events(dsn(engine), {"d:wanted"}, max_seconds=30)
        out.append(await anext(gen))  # ready: listening
        with engine.begin() as c:
            c.execute(text("SELECT pg_notify('vitals', 'd:other')"))
            c.execute(text("SELECT pg_notify('vitals', 'd:wanted')"))
            c.execute(text("SELECT pg_notify('vitals', 'd:wanted')"))  # same burst, one event
        out.append(await asyncio.wait_for(anext(gen), 10))
        await gen.aclose()
        return out

    assert asyncio.run(run()) == ["event: ready\ndata: {}\n\n", "event: vitals\ndata: {}\n\n"]


def test_stream_keepalive_and_end(engine: Engine, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(vitals_stream, "KEEPALIVE_SEC", 0.2)

    async def run() -> list[str]:
        return [e async for e in vitals_stream.events(dsn(engine), {"d:x"}, max_seconds=0.5)]

    out = asyncio.run(run())
    assert out[0].startswith("event: ready") and ": keepalive\n\n" in out[1:]


@pytest.fixture
def committed(engine: Engine) -> Iterator[dict[str, uuid.UUID]]:
    """A monitor reading must be committed for the trigger to fire; rows removed afterwards."""
    ext = f"CMS-{uuid.uuid4().hex[:6]}"
    with engine.begin() as c:
        v = c.execute(text("INSERT INTO vessels (code, name, timezone) VALUES (:c, '[K]', 'Asia/Jakarta') "
                           "RETURNING id"), {"c": f"V-{uuid.uuid4().hex[:6]}"}).scalar_one()  # fmt: skip
        d = c.execute(text("INSERT INTO devices (vendor, model, type, external_id) VALUES "
                           "('Contec', 'CMS8000', 'MONITOR', :x) RETURNING id"), {"x": ext}).scalar_one()  # fmt: skip
        a = c.execute(text("INSERT INTO device_assignments (device_id, vessel_id, installed_at) "
                           "VALUES (:d, :v, now() - interval '1 day') RETURNING id"), {"d": d, "v": v}).scalar_one()  # fmt: skip
    yield {"vessel": v, "device": d, "assignment": a}
    with engine.begin() as c:
        c.execute(
            text("ALTER TABLE monitor_readings DISABLE TRIGGER trg_monitor_readings_append_only")
        )
        c.execute(text("DELETE FROM monitor_readings WHERE device_id = :d"), {"d": d})
        c.execute(
            text("ALTER TABLE monitor_readings ENABLE TRIGGER trg_monitor_readings_append_only")
        )
        c.execute(text("DELETE FROM device_assignments WHERE id = :a"), {"a": a})
        c.execute(text("DELETE FROM devices WHERE id = :d"), {"d": d})
        c.execute(text("DELETE FROM vessels WHERE id = :v"), {"v": v})


def test_trigger_notifies_device_on_reading(
    engine: Engine, committed: dict[str, uuid.UUID]
) -> None:
    async def run() -> str:
        gen = vitals_stream.events(dsn(engine), {f"d:{committed['device']}"}, max_seconds=30)
        await anext(gen)
        with engine.begin() as c:
            c.execute(text(
                "INSERT INTO monitor_readings (device_id, device_assignment_id, source_event_id, "
                "measure_code, value, unit, measured_at) VALUES (:d, :a, 'S-1', 'HR', 80, '/min', now())"),
                {"d": committed["device"], "a": committed["assignment"]})  # fmt: skip
        e = await asyncio.wait_for(anext(gen), 10)
        await gen.aclose()
        return e

    assert asyncio.run(run()) == "event: vitals\ndata: {}\n\n"


@pytest.fixture
def client(db: Session, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    yield from gateway_client(db, monkeypatch)


def test_stream_endpoint_access(client: TestClient, db: Session) -> None:
    """Same access rule as the other vital reads; checked before the stream opens."""
    v = vessel_row(db)
    alarm = auth(db, "ALARM_CENTER", v)
    cid = make_case(client, alarm, v, vessel_id=str(v), claim=True)["id"]
    assert (
        err(client.get(f"/v1/cases/{cid}/vitals/stream", headers=auth(db, "VIEWER", v)))[0] == 403
    )
    other = vessel_row(db)
    assert err(client.get(f"/v1/cases/{cid}/vitals/stream",
                          headers=auth(db, "ALARM_CENTER", other)))[0] == 404  # fmt: skip
    assert err(client.get(f"/v1/cases/{cid}/vitals/stream", headers={}))[0] == 401


def test_stream_keys_cover_case_and_vessel_monitors(client: TestClient, db: Session) -> None:
    from app.auth.deps import Principal
    from app.models.access import User, UserRoleScope
    from app.services import vital_recording_service as svc

    s = monitor_on(db)
    alarm = auth(db, "ALARM_CENTER", s["vessel"])
    cid = make_case(client, alarm, s["vessel"], vessel_id=str(s["vessel"]), claim=True)["id"]
    scope = db.scalars(
        select(UserRoleScope).where(
            UserRoleScope.role_code == "ALARM_CENTER", UserRoleScope.vessel_id == s["vessel"]
        )
    ).first()
    assert scope is not None
    user = db.get(User, scope.user_id)
    assert user is not None
    keys = svc.stream_keys(db, Principal(user, uuid.uuid4(), scope), uuid.UUID(cid))
    assert keys == {f"c:{cid}", f"d:{s['dev']}"}
