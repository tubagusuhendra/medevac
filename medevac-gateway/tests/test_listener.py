"""Gateway end to end on real sockets against a fake MEDSA API (GATEWAY_CONTEC.md "Skenario uji"
GW-01..GW-10 gateway side): checks + ACK codes, queue before ACK, JSON sent, retry while the API
is down, no vitals in logs. Synthetic messages only."""

import asyncio
import contextlib
import io
import json
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

from gateway import simulator
from gateway.listener import Gateway, Settings, serve
from gateway.store import Store

KEY = "test-gateway-key"
REGISTRY = {
    "vessels": [
        {"vessel_code": "VSL-001", "timezone": "Asia/Jakarta", "allowed_public_ips": ["127.0.0.2"]},
        {"vessel_code": "VSL-003", "timezone": "Asia/Jakarta", "allowed_public_ips": ["127.0.0.3"]},
    ],
    "devices": [
        {"device_external_id": "MON-1", "model": "CMS8000", "vessel_code": "VSL-001",
         "max_msg_per_min": 120},
        {"device_external_id": "MON-3", "model": "CMS8000", "vessel_code": "VSL-003",
         "max_msg_per_min": 2},
    ],
    "measure_codes": [
        {"source": "CONTEC_HL7", "source_code": c, "measure_code": m, "unit": u}
        for c, m, u in [("8867-4", "HR", "/min"), ("59408-5", "SPO2", "%"),
                        ("8480-6", "BP_SYS", "mmHg"), ("8462-4", "BP_DIA", "mmHg"),
                        ("9279-1", "RR", "/min"), ("8310-5", "TEMP", "Cel")]
    ],
}  # fmt: skip


class FakeApi:
    """GET registry and POST monitor; `status` sets the POST reply (200 = stored)."""

    def __init__(self) -> None:
        self.bodies: list[dict[str, Any]] = []
        self.rejections: list[dict[str, Any]] = []
        self.status = 200
        self.delay = 0.0  # seconds the API takes per POST
        self.fail_every = 0  # n > 0: every n-th POST is refused with 422
        self.seen = 0
        self.lock = threading.Lock()
        api = self

        class Handler(BaseHTTPRequestHandler):
            def _ok(self) -> bool:
                return self.headers["Authorization"] == f"Bearer {KEY}"

            def _reply(self, code: int, body: Any = None) -> None:
                self.send_response(code)
                self.end_headers()
                if body is not None:
                    self.wfile.write(json.dumps(body).encode())

            def do_GET(self) -> None:  # noqa: N802
                self._reply(200, {"data": REGISTRY}) if self._ok() else self._reply(401)

            def do_POST(self) -> None:  # noqa: N802
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                if not self._ok():
                    return self._reply(401)
                if self.path == "/v1/ingest/rejections":
                    api.rejections.append(body)
                    return self._reply(200, {"data": {"status": "accepted"}})
                time.sleep(api.delay)
                if api.fail_every:
                    with api.lock:
                        api.seen += 1
                        refuse = api.seen % api.fail_every == 0
                    if refuse:
                        return self._reply(422)
                if api.status != 200:
                    return self._reply(api.status)
                with api.lock:
                    dup = any(b["source_event_id"] == body["source_event_id"] for b in api.bodies)
                    if not dup:
                        api.bodies.append(body)
                self._reply(200, {"data": {"duplicate": dup}})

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


def settings(api: FakeApi, tmp: Path, **kw: Any) -> Settings:
    base: dict[str, Any] = dict(gateway_id="GW-T", api_url=api.url, api_key=KEY, api_timeout_sec=5,
        listen_host="127.0.0.1", mllp_port=0, max_message_bytes=4096, max_connections=5,
        idle_timeout_sec=5, registry_refresh_sec=60, clock_skew_warn_sec=300,
        data_dir=str(tmp), log_level="INFO")  # fmt: skip
    return Settings(**(base | kw))


def run(gw: Gateway, *runs: tuple[str, list[str]]) -> list[list[str]]:
    """Each run = (client source IP, simulator args); returns the printed ACK lines per run."""

    async def go() -> list[list[str]]:
        server = await serve(gw)
        port = str(server.sockets[0].getsockname()[1])
        out = []
        for ip, args in runs:
            lines: list[str] = []

            def sim(ip: str = ip, args: list[str] = args, lines: list[str] = lines) -> None:
                out = io.StringIO()
                with contextlib.redirect_stdout(out):
                    simulator.main(["--port", port, "--source-ip", ip, *args])
                lines.extend(out.getvalue().splitlines())

            await asyncio.to_thread(sim)
            out.append(lines)
        server.close()
        return out

    return asyncio.run(go())


@pytest.fixture
def gw(api: FakeApi, tmp_path: Path) -> Gateway:
    g = Gateway(settings(api, tmp_path), Store(str(tmp_path / "q.sqlite3")))
    g.refresh()
    return g


def codes(lines: list[str]) -> list[str]:
    return [line.split(" ", 1)[1] for line in lines]


def test_gw01_valid_message_acked_queued_and_delivered(
    gw: Gateway, api: FakeApi, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level("INFO", "medevac.gateway")
    [lines] = run(gw, ("127.0.0.2", ["--device", "MON-1"]))
    assert codes(lines) == ["AA"]
    assert gw.store.count("PENDING") == 1  # B8: on disk before the ACK
    assert gw.deliver_due() == 1 and gw.store.count("DELIVERED") == 1
    body = api.bodies[0]
    assert (body["vessel_code"], body["device_external_id"], body["sender_ip"]) == (
        "VSL-001", "MON-1", "127.0.0.2")  # fmt: skip
    assert [r["measure_code"] for r in body["readings"]] == [
        "HR", "SPO2", "BP_SYS", "BP_DIA", "RR", "TEMP"]  # fmt: skip
    assert body["readings"][0]["measured_at"].endswith("+00:00")  # local WIB -> UTC (B10)
    assert body["unmapped_codes"] == [] and len(body["raw_sha256"]) == 64
    assert "8867-4^Heart" not in caplog.text and '"OBX' not in caplog.text  # rule 5


def test_gw02_unknown_ip_is_closed(gw: Gateway) -> None:
    [lines] = run(gw, ("127.0.0.9", ["--device", "MON-1"]))
    assert codes(lines) == ["closed"] and gw.store.count("PENDING") == 0


def test_trust_device_id_accepts_unknown_ip(api: FakeApi, tmp_path: Path) -> None:
    gw = Gateway(settings(api, tmp_path, trust_device_id=True), Store(str(tmp_path / "q.sqlite3")))
    gw.refresh()
    ok, unknown = run(
        gw, ("127.0.0.9", ["--device", "MON-1"]), ("127.0.0.9", ["--device", "MON-X"])
    )
    assert codes(ok)[0].startswith("AA") and codes(unknown)[0].startswith("AR")
    assert gw.store.count("PENDING") == 1


def test_gw03_unknown_device_ar_and_kept_for_review(gw: Gateway, api: FakeApi) -> None:
    [lines] = run(gw, ("127.0.0.2", ["--device", "MON-X"]))
    assert codes(lines) == ["AR Perangkat tidak terdaftar"]
    assert gw.store.count("UNKNOWN_DEVICE") == 1 and gw.store.count("PENDING") == 0
    assert [(r["reason"], r["device_external_id"]) for r in api.rejections] == [
        ("UNKNOWN_DEVICE", "MON-X")
    ]


def test_gw04_device_from_other_vessel_ip(
    gw: Gateway, api: FakeApi, caplog: pytest.LogCaptureFixture
) -> None:
    [lines] = run(gw, ("127.0.0.3", ["--device", "MON-1"]))
    assert codes(lines) == ["AR Perangkat tidak terdaftar untuk IP pengirim"]
    assert "DEVICE_IP_MISMATCH" in caplog.text and gw.store.count("PENDING") == 0
    assert [(r["reason"], r["vessel_code"]) for r in api.rejections] == [
        ("DEVICE_IP_MISMATCH", "VSL-003")
    ]


def test_gw05_resend_is_aa_and_api_dedups(gw: Gateway, api: FakeApi) -> None:
    [lines] = run(gw, ("127.0.0.2", ["--device", "MON-1", "--resend"]))
    assert codes(lines) == ["AA", "AA"]
    gw.deliver_due()
    assert len(api.bodies) == 1 and gw.store.count("DELIVERED") == 2


def test_gw06_missing_msh10_is_ae(gw: Gateway) -> None:
    [lines] = run(gw, ("127.0.0.2", ["--device", "MON-1", "--no-msh10"]))
    assert codes(lines) == ["AE Pesan tidak memiliki MSH-10"]
    assert gw.store.count("PENDING") == 0


def test_gw07_oversize_closes(gw: Gateway) -> None:
    [lines] = run(gw, ("127.0.0.2", ["--oversize", "10000"]))
    assert lines == ["oversize: closed"]


def test_gw08_api_down_then_up(gw: Gateway, api: FakeApi) -> None:
    run(gw, ("127.0.0.2", ["--device", "MON-1", "--count", "3", "--every", "0"]))
    api.status = 503
    gw.deliver_due()
    assert gw.store.count("PENDING") == 3 and api.bodies == []
    api.status = 200
    gw.store.db.execute("UPDATE messages SET next_at = 0")  # skip the backoff wait
    gw.deliver_due()
    assert gw.store.count("DELIVERED") == 3 and len(api.bodies) == 3


def test_api_422_is_not_retried(gw: Gateway, api: FakeApi) -> None:
    run(gw, ("127.0.0.2", ["--device", "MON-1"]))
    api.status = 422
    gw.deliver_due()
    assert gw.store.count("FAILED") == 1


def test_gw09_unmapped_code_still_accepted(gw: Gateway, api: FakeApi) -> None:
    [lines] = run(gw, ("127.0.0.2", ["--device", "MON-1", "--unmapped"]))
    assert codes(lines) == ["AA"]
    gw.deliver_due()
    assert api.bodies[0]["unmapped_codes"] == ["99999-9"] and len(api.bodies[0]["readings"]) == 6
    assert api.bodies[0]["unmapped"] == [
        {"code": "99999-9", "name": "Unknown", "unit": "x", "type": "NM"}]  # fmt: skip
    assert "value" not in api.bodies[0]["unmapped"][0]  # never vital values (rule 3)


def test_gw10_clock_skew_flagged(gw: Gateway, caplog: pytest.LogCaptureFixture) -> None:
    [lines] = run(gw, ("127.0.0.2", ["--device", "MON-1", "--skew", "1200"]))
    assert codes(lines) == ["AA"] and "CLOCK_SKEW" in caplog.text


def test_rate_limit(gw: Gateway) -> None:
    [lines] = run(gw, ("127.0.0.3", ["--device", "MON-3", "--count", "3", "--every", "0"]))
    assert codes(lines) == ["AA", "AA", "AR Batas frekuensi pesan terlampaui"]


def test_queue_survives_restart(api: FakeApi, tmp_path: Path) -> None:
    """Accepted while the API was down, the gateway restarts, the message still goes out."""
    g1 = Gateway(settings(api, tmp_path), Store(str(tmp_path / "q.sqlite3")))
    g1.refresh()
    run(g1, ("127.0.0.2", ["--device", "MON-1"]))
    g1.store.db.close()
    g2 = Gateway(settings(api, tmp_path), Store(str(tmp_path / "q.sqlite3")))  # registry from cache
    assert g2.reg is not None and g2.deliver_due() == 1 and len(api.bodies) == 1


def test_forgotten_monitor_reports_once_per_minute_not_per_message(
    gw: Gateway, api: FakeApi, monkeypatch: pytest.MonkeyPatch
) -> None:
    """MON-23: a monitor turned off in MEDSA but still sending. Every message is still refused
    (AR), but only the first per minute is kept (raw sample) and reported; before, each message
    added a queue row and a gateway_rejections row (±86.400/day). No sockets: runs on macOS too."""
    from gateway.mllp import parse

    clock = [1000.0]
    monkeypatch.setattr("gateway.listener.time.monotonic", lambda: clock[0])

    def decide(i: int) -> tuple[str, str]:
        raw = (f"MSH|^~\\&|CMS8000|MON-OFF|||20261213141922||ORU^R01|M-{i}|P|2.3.1\r"
               "OBX|1|NM|8867-4^HR^LN||80|/min|||||F\r")  # fmt: skip
        return asyncio.run(gw._decide("c", "127.0.0.2", "VSL-001", raw, parse(raw)))

    assert {decide(i) for i in range(30)} == {("AR", "Perangkat tidak terdaftar")}
    clock[0] += 61
    decide(30)
    assert gw.store.count("UNKNOWN_DEVICE") == 2  # first of each minute, not 31
    deadline = time.time() + 5  # reports are posted from a worker thread
    while len(api.rejections) < 2 and time.time() < deadline:
        time.sleep(0.05)
    assert [r["source_event_id"] for r in api.rejections] == ["M-0", "M-30"]


def test_archive_prune_keeps_everything_that_is_not_delivered(gw: Gateway, tmp_path: Path) -> None:
    """MON-17: raw HL7 of DELIVERED messages older than INGEST_ARCHIVE_HOURS is deleted; undelivered
    and review rows are never touched; fresh delivered rows stay. No sockets: runs on macOS too."""
    from datetime import UTC, datetime, timedelta

    from gateway.store import Row

    now = datetime.now(UTC)

    def add(age_h: float, status: str, eid: str) -> None:
        row = Row(
            0,
            (now - timedelta(hours=age_h)).isoformat(),
            "1.1.1.1",
            "V",
            "M",
            eid,
            "raw",
            "0" * 64,
            0,
        )
        gw.store.add(row, status)

    for i in range(5):
        add(100, "DELIVERED", f"old{i}")  # past 48 h: pruned
    add(10, "DELIVERED", "fresh")  # inside the window: kept
    add(100, "PENDING", "old-pending")  # not delivered yet: never pruned
    add(100, "FAILED", "old-failed")  # API refused it: kept for the admin
    add(100, "UNKNOWN_DEVICE", "old-sample")  # review sample: kept
    assert gw.prune_archive() == 5
    assert [gw.store.count(s) for s in ("DELIVERED", "PENDING", "FAILED", "UNKNOWN_DEVICE")] == [
        1,
        1,
        1,
        1,
    ]
    assert gw.prune_archive() == 0  # nothing left to prune, no endless loop


def test_archive_hours_cannot_be_zero(api: FakeApi, tmp_path: Path) -> None:
    with pytest.raises(ValueError):
        settings(api, tmp_path, archive_hours=0)


def test_delivery_runs_several_messages_at_once(gw: Gateway, api: FakeApi) -> None:
    """A slow API must not cap delivery at one message at a time (the live screens fall behind)."""
    run(gw, ("127.0.0.2", ["--device", "MON-1", "--count", "8", "--every", "0"]))
    api.delay = 0.2
    t = time.perf_counter()
    assert gw.deliver_due() == 8
    took = time.perf_counter() - t
    assert gw.store.count("DELIVERED") == 8 and len(api.bodies) == 8
    assert took < 8 * 0.2 * 0.6, f"serial would be 1.6 s, took {took:.2f} s"


def test_delivery_one_failure_does_not_hold_back_the_rest(gw: Gateway, api: FakeApi) -> None:
    run(gw, ("127.0.0.2", ["--device", "MON-1", "--count", "4", "--every", "0"]))
    api.fail_every = 2  # the API refuses every second message (422)
    gw.deliver_due()
    assert (gw.store.count("DELIVERED"), gw.store.count("FAILED")) == (2, 2)
    assert len(api.bodies) == 2
