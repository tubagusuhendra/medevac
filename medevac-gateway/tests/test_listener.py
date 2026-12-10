"""Gateway end to end on real sockets against a fake API (INGEST_GATEWAY.md §9): stored + ACK
AA, resend, PROXY header, rejects, API down/4xx/5xx = AE, no payload in logs. Synthetic only."""

import asyncio
import json
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest

from gateway.listener import IngestSettings, api_store, serve
from gateway.mllp import END, START

KEY = "test-gateway-key"
VITAL_LINE = "OBX|1|NM|SPO2||97"
MSG = f"MSH|^~\\&|CONTEC|BED1|||20261210100000||ORU^R01|{{eid}}|P|2.4\rPV1||I|^^100\r{VITAL_LINE}\r"
PROXY = b"PROXY TCP4 203.0.113.10 10.0.0.2 40059 6661\r\n"


class FakeApi:
    """Records POST /v1/ingest/raw bodies; `status` sets the reply (200 = stored)."""

    def __init__(self) -> None:
        self.bodies: list[dict[str, Any]] = []
        self.status = 200
        api = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                ok = self.path == "/v1/ingest/raw" and self.headers["X-Api-Key"] == KEY
                if ok and api.status == 200:
                    api.bodies.append(body)
                self.send_response(api.status if ok else 401)
                self.end_headers()

            def log_message(self, *a: Any) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()


@pytest.fixture
def api() -> Iterator[FakeApi]:
    a = FakeApi()
    yield a
    a.server.shutdown()


def cfg(api_url: str, **kw: Any) -> IngestSettings:
    base: dict[str, Any] = dict(api_url=api_url, api_key=KEY, api_timeout_sec=5,
        listen_host="127.0.0.1", mllp_port=0, proxy_protocol=True, max_message_bytes=4096,
        max_connections=5, idle_timeout_sec=5, allowed_cidrs="", log_level="INFO")  # fmt: skip
    return IngestSettings(**(base | kw))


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


def run(c: IngestSettings, data: bytes, acks: int) -> list[bytes]:
    async def go() -> list[bytes]:
        server = await serve(c, api_store(c))
        try:
            return await talk(server.sockets[0].getsockname()[1], data, acks)
        finally:
            server.close()

    return asyncio.run(go())


def frame(eid: str) -> bytes:
    return START + MSG.format(eid=eid).encode() + END


def test_store_and_resend(api: FakeApi, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level("INFO", "medevac.ingest")
    acks = run(cfg(api.url), PROXY + frame("T-1") + frame("T-1"), 2)
    assert [a.endswith(b"MSA|AA|T-1\r" + END) for a in acks] == [True, True]
    assert api.bodies[0] == {
        "source_ref": "CONTEC^BED1", "source_event_id": "T-1", "schema_version": "2.4",
        "source_ip": "203.0.113.10", "payload_raw": MSG.format(eid="T-1"),
    }  # fmt: skip
    assert VITAL_LINE not in caplog.text and "SPO2" not in caplog.text  # IG-09, rule 5
    assert "stored conn=" in caplog.text and "ip=203.0.113.10" in caplog.text


def test_unusable_header_is_ae_and_not_sent(api: FakeApi) -> None:
    acks = run(cfg(api.url), PROXY + START + b"PID|1|x" + END, 1)
    assert acks[0].endswith(b"MSA|AE|\r" + END) and api.bodies == []


@pytest.mark.parametrize("status", [500, 503, 422])
def test_api_error_is_ae(api: FakeApi, status: int, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level("INFO", "medevac.ingest")
    api.status = status
    acks = run(cfg(api.url), PROXY + frame("T-2"), 1)
    assert acks[0].endswith(b"MSA|AE|T-2\r" + END)
    assert f"store_failed:HTTPError:{status}" in caplog.text and VITAL_LINE not in caplog.text


def test_api_down_or_wrong_key_is_ae(api: FakeApi) -> None:
    assert run(cfg("http://127.0.0.1:1"), PROXY + frame("T-5"), 1)[0].endswith(
        b"MSA|AE|T-5\r" + END
    )
    assert run(cfg(api.url, api_key="wrong"), PROXY + frame("T-5"), 1)[0].endswith(
        b"MSA|AE|T-5\r" + END
    )


@pytest.mark.parametrize(
    ("kw", "data"),
    [
        ({}, frame("T-3")),  # no PROXY header (IG-13)
        ({}, b"PROXY TCP4 nope 10.0.0.2 1 2\r\n" + frame("T-3")),
        ({"allowed_cidrs": "198.51.100.0/24"}, PROXY + frame("T-3")),  # IG-04
        ({"max_message_bytes": 64}, PROXY + frame("T-3")),  # IG-02
        ({}, b"PROXY UNKNOWN\r\n" + frame("T-3")),  # healthcheck probe
    ],
)
def test_rejected_connections(api: FakeApi, kw: dict[str, Any], data: bytes) -> None:
    assert run(cfg(api.url, **kw), data, 1) == []
    assert api.bodies == []


def test_no_proxy_mode_uses_peer_ip(api: FakeApi) -> None:
    acks = run(cfg(api.url, proxy_protocol=False), frame("T-4"), 1)
    assert acks[0].endswith(b"MSA|AA|T-4\r" + END)
    assert api.bodies[0]["source_ip"] == "127.0.0.1"


def test_simulator_scenarios(api: FakeApi) -> None:
    """IM-02 through a real listener: normal, resend, late, cut frame (nothing sent)."""
    from gateway import simulator

    async def go() -> list[int]:
        c = cfg(api.url)
        server = await serve(c, api_store(c))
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
    assert len(api.bodies) == 4  # 2 + resend twice (API dedups); cut frame never sent
    assert {b["source_ref"] for b in api.bodies} == {"CONTEC-SIMTEST^SIM"}
    assert len({b["source_event_id"] for b in api.bodies}) == 3
