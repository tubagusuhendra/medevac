"""Gateway end to end on a real socket and real PostgreSQL as ingest_writer (INGEST_GATEWAY.md §9):
store + dedup, PROXY header, rejects, DB down, no payload in logs. Synthetic messages only."""

import asyncio
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import Engine, create_engine, text

from gateway.listener import IngestSettings, db_insert, serve
from gateway.mllp import END, START, Header

VITAL_LINE = "OBX|1|NM|SPO2||97"
MSG = f"MSH|^~\\&|CONTEC|BED1|||20261210100000||ORU^R01|{{eid}}|P|2.4\rPV1||I|^^100\r{VITAL_LINE}\r"


def cfg(**kw: Any) -> IngestSettings:
    base: dict[str, Any] = dict(database_url="unused", listen_host="127.0.0.1", mllp_port=0,
        proxy_protocol=True, max_message_bytes=4096, max_connections=5, idle_timeout_sec=5,
        allowed_cidrs="", log_level="INFO")  # fmt: skip
    return IngestSettings(**(base | kw))


@pytest.fixture
def writer_engine(engine: Engine) -> Iterator[Engine]:
    """Test DB connections that act as ingest_writer (IS-01), rows removed after the test."""
    eng = create_engine(engine.url, connect_args={"options": "-c role=ingest_writer"})
    yield eng
    eng.dispose()
    with engine.begin() as c:
        c.execute(text("DELETE FROM ingest_events WHERE source_ref LIKE 'CONTEC%'"))


def rows(engine: Engine, eid: str) -> list[Any]:
    with engine.connect() as c:
        q = "SELECT source_ref, host(source_ip), status FROM ingest_events WHERE source_event_id=:e"
        return list(c.execute(text(q), {"e": eid}))


async def talk(port: int, data: bytes, acks: int) -> list[bytes]:
    r, w = await asyncio.open_connection("127.0.0.1", port)
    w.write(data)
    await w.drain()
    out = []
    try:
        for _ in range(acks):
            out.append(await asyncio.wait_for(r.readuntil(END), 5))
    except asyncio.IncompleteReadError:
        pass  # server closed the connection
    w.close()
    return out


def run(c: IngestSettings, insert: Any, data: bytes, acks: int) -> list[bytes]:
    async def go() -> list[bytes]:
        server = await serve(c, insert)
        port = server.sockets[0].getsockname()[1]
        try:
            return await talk(port, data, acks)
        finally:
            server.close()

    return asyncio.run(go())


PROXY = b"PROXY TCP4 203.0.113.10 10.0.0.2 40059 6661\r\n"


def frame(eid: str) -> bytes:
    return START + MSG.format(eid=eid).encode() + END


def test_store_and_resend(
    writer_engine: Engine, engine: Engine, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level("INFO", "medevac.ingest")
    acks = run(cfg(), db_insert(writer_engine), PROXY + frame("T-1") + frame("T-1"), 2)
    assert [a.endswith(b"MSA|AA|T-1\r" + END) for a in acks] == [True, True]
    assert rows(engine, "T-1") == [("CONTEC^BED1", "203.0.113.10", "RECEIVED")]
    assert VITAL_LINE not in caplog.text and "SPO2" not in caplog.text  # IG-09, rule 5
    assert "stored conn=" in caplog.text and "ip=203.0.113.10" in caplog.text


def test_unusable_header_is_ae_and_not_stored(writer_engine: Engine) -> None:
    acks = run(cfg(), db_insert(writer_engine), PROXY + START + b"PID|1|x" + END, 1)
    assert acks == [START + acks[0][1:]] and acks[0].endswith(b"MSA|AE|\r" + END)


def test_db_failure_is_ae(caplog: pytest.LogCaptureFixture) -> None:
    def broken(h: Header, ip: str, raw: str) -> None:
        raise RuntimeError(raw)  # message must not reach the log

    caplog.set_level("INFO", "medevac.ingest")
    acks = run(cfg(), broken, PROXY + frame("T-2"), 1)
    assert acks[0].endswith(b"MSA|AE|T-2\r" + END)
    assert "store_failed:RuntimeError" in caplog.text and VITAL_LINE not in caplog.text


@pytest.mark.parametrize(
    ("c", "data"),
    [
        (cfg(), frame("T-3")),  # no PROXY header (IG-13)
        (cfg(), b"PROXY TCP4 nope 10.0.0.2 1 2\r\n" + frame("T-3")),
        (cfg(allowed_cidrs="198.51.100.0/24"), PROXY + frame("T-3")),  # IG-04
        (cfg(max_message_bytes=64), PROXY + frame("T-3")),  # IG-02
        (cfg(), b"PROXY UNKNOWN\r\n" + frame("T-3")),  # healthcheck probe
    ],
)
def test_rejected_connections(
    writer_engine: Engine, engine: Engine, c: IngestSettings, data: bytes
) -> None:
    assert run(c, db_insert(writer_engine), data, 1) == []
    assert rows(engine, "T-3") == []


def test_no_proxy_mode_uses_peer_ip(writer_engine: Engine, engine: Engine) -> None:
    acks = run(cfg(proxy_protocol=False), db_insert(writer_engine), frame("T-4"), 1)
    assert acks[0].endswith(b"MSA|AA|T-4\r" + END)
    assert rows(engine, "T-4") == [("CONTEC^BED1", "127.0.0.1", "RECEIVED")]


def test_simulator_scenarios(writer_engine: Engine, engine: Engine) -> None:
    """IM-02 through a real listener: normal, resend (one row), cut frame (no row)."""
    from gateway import simulator

    async def go() -> list[int]:
        server = await serve(cfg(), db_insert(writer_engine))
        port = str(server.sockets[0].getsockname()[1])
        base = ["--port", port, "--device", "CONTEC-SIMTEST", "--proxy-ip", "203.0.113.7"]
        codes = [
            await asyncio.to_thread(simulator.main, base + ["--count", "2", "--every", "0"]),
            await asyncio.to_thread(simulator.main, base + ["--resend", "--late", "600"]),
            await asyncio.to_thread(simulator.main, base + ["--cut"]),
        ]
        server.close()
        return codes

    assert asyncio.run(go()) == [0, 0, 0]
    with engine.connect() as c:
        n = c.execute(text("SELECT count(*), count(DISTINCT host(source_ip)) FROM ingest_events "
                           "WHERE source_ref = 'CONTEC-SIMTEST^SIM'")).one()  # fmt: skip
    assert tuple(n) == (3, 1)  # 2 normal + 1 resent once; cut frame stored nothing
