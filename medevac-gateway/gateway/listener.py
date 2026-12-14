"""Contec gateway: MLLP listener, checks, ACK, local queue, delivery to MEDSA
(docs/specs/GATEWAY_CONTEC.md B2-B11).

    python -m gateway.listener

No database: the registry (vessel IPs, monitors, code map) comes from `GET /v1/ingest/registry`
and is cached in memory and in the data dir (so a restart while the API is down still validates).
Each accepted message is committed to the local queue before ACK AA (B8-B9), then a sender task
posts it as JSON to `POST /v1/ingest/monitor` with backoff (B10-B11). Logs never carry HL7
content or vital values (rule 5).
"""

import asyncio
import base64
import collections
import hashlib
import ipaddress
import json
import logging
import signal
import time
import urllib.error
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

from gateway.mllp import FrameTooLarge, Message, ack, hl7_time, parse, problem, read_frame
from gateway.store import Row, Store

log = logging.getLogger("medevac.gateway")


class JsonFormatter(logging.Formatter):
    """One JSON object per line; `event()` fields are merged in. Never pass payloads."""

    def format(self, record: logging.LogRecord) -> str:
        entry: dict[str, Any] = {
            "ts": datetime.fromtimestamp(record.created, UTC).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
            **getattr(record, "fields", {}),
        }
        if record.exc_info:
            entry["exc"] = self.formatException(record.exc_info)
        return json.dumps(entry, ensure_ascii=False)


def setup_logging(level: str) -> None:
    handler = logging.StreamHandler()
    handler.setFormatter(JsonFormatter())
    logging.basicConfig(level=level, handlers=[handler], force=True)


def event(level: int, name: str, **fields: Any) -> None:
    log.log(level, name, extra={"fields": {"event": name, **fields}})


class Settings(BaseSettings):
    """INGEST_* env (spec "Konfigurasi gateway"). No defaults: missing = fail at startup."""

    model_config = SettingsConfigDict(env_prefix="INGEST_", env_file=".env", extra="ignore")

    gateway_id: str  # GW-01
    api_url: str  # http://api:8000 on the same server, https://<host> from another one
    api_key: SecretStr  # gateway token; the API stores only its SHA-256
    api_timeout_sec: float
    listen_host: str
    mllp_port: int
    max_message_bytes: int
    max_connections: int
    idle_timeout_sec: float
    registry_refresh_sec: float
    clock_skew_warn_sec: int  # GW-10: MSH-7 vs received time
    data_dir: str  # queue + registry cache (a Docker volume)
    log_level: str
    # ponytail: testing aid for monitors behind dynamic IPs (SIM/Starlink). When true, an unknown
    # sender IP is resolved by the registered MSH-4 instead of being closed. Keep false in
    # production; real fix = static IP/VPN per vessel (spec A2).
    trust_device_id: bool = False
    # Raw HL7 copies of DELIVERED messages are kept this long in queue.sqlite3 (MON-17). The data
    # itself is in MEDSA by then. 0 would delete at once, so the minimum is 1.
    archive_hours: int = Field(48, ge=1)
    # The monitor stamps its clock with a fixed offset (Contec CMS: +0800) whatever the vessel zone.
    # true = ignore it and read the wall clock as the vessel's own time zone (Master data → Kapal).
    ignore_device_offset: bool = False
    # Messages posted to the API at the same time (the screens' "live" depends on this keeping up
    # with the monitor, ~3 messages/s). Order inside one batch is not guaranteed; the API places
    # every reading and packet by its own measured time, so it does not matter.
    deliver_workers: int = Field(4, ge=1, le=16)


# ---------------------------------------------------------------- registry


@dataclass(frozen=True)
class Registry:
    vessel_by_ip: dict[str, str]  # public IP -> vessel code
    timezone: dict[str, str]  # vessel code -> IANA zone
    devices: dict[str, tuple[str, str, int]]  # MSH-4 -> (model, vessel code, max msg/min)
    codes: dict[str, tuple[str, str]]  # OBX-3 code -> (measure_code, unit)

    @staticmethod
    def from_api(d: dict[str, Any]) -> "Registry":
        return Registry(
            {ip: v["vessel_code"] for v in d["vessels"] for ip in v["allowed_public_ips"]},
            {v["vessel_code"]: v["timezone"] for v in d["vessels"]},
            {x["device_external_id"]: (x["model"], x["vessel_code"], x["max_msg_per_min"])
             for x in d["devices"]},
            {c["source_code"]: (c["measure_code"], c["unit"]) for c in d["measure_codes"]
             if c["source"] == "CONTEC_HL7"},
        )  # fmt: skip


def api_call(cfg: Settings, method: str, path: str, body: Any = None, rid: str | None = None) -> Any:
    """JSON request to the API; raises HTTPError on 4xx/5xx, URLError when unreachable.
    `rid` (a UUID) is sent as X-Request-ID: grep it in the API log to follow one delivery."""
    url = cfg.api_url.rstrip("/") + path
    if not url.startswith(("http://", "https://")):
        raise ValueError("INGEST_API_URL must be http(s)")
    req = urllib.request.Request(  # noqa: S310  # scheme checked above
        url, json.dumps(body).encode() if body is not None else None, method=method,
        headers={"Content-Type": "application/json",
                 "Authorization": f"Bearer {cfg.api_key.get_secret_value()}",
                 **({"X-Request-ID": rid} if rid else {})},
    )  # fmt: skip
    with urllib.request.urlopen(req, timeout=cfg.api_timeout_sec) as r:  # noqa: S310
        return json.loads(r.read())


# ---------------------------------------------------------------- HL7 -> JSON (B10)


# Contec waveform OBX (type ST, OBX-5 = Base64 of unsigned 8-bit samples).
# Source: docs/contec data grafik.docx.
# Type-ST codes seen on a real Contec CMS: 14 RESP, 15 PLETH, 16/17/19/20 ABP (named by the monitor)
# and 1, 2, 7, 9-13 (ECG candidates: their names arrive garbled and the vendor has not confirmed
# which lead is which, so the screen labels them CHn). Codes 1 and 2 also exist as numbers
# (1^HR, 2^PVC, type NM): only type ST is a waveform. Anything that is not valid Base64 of
# <= 4096 bytes stays "tak dikenal", never drawn as if it were 8-bit samples.
REPORT_EVERY_SEC = 60.0  # refused monitor: one review row + one raw sample per minute (MON-23)
WAVEFORM_CODES = frozenset(
    {"1", "2", "7", "9", "10", "11", "12", "13", "14", "15", "16", "17", "19", "20"}
)
MAX_WAVEFORMS = 20  # the API refuses more per message, which would lose its readings too
MAX_WAVE_BYTES = 4096

def _wave_bytes(o: Any) -> str | None:
    """OBX-5 when it is valid Base64 of 1..MAX_WAVE_BYTES bytes, else None (kept as unmapped)."""
    try:
        n = len(base64.b64decode(o.value, validate=True))
    except ValueError:
        return None
    return o.value if 0 < n <= MAX_WAVE_BYTES else None

def to_json(cfg: Settings, reg: Registry, row: Row) -> dict[str, Any]:
    """Spec "JSON dari gateway ke MEDSA". Unknown codes, non-numeric values and units other than
    the mapped one go to unmapped_codes instead of being stored wrong."""
    m = parse(row.raw)
    assert m is not None  # only valid messages are queued
    tz = ZoneInfo(reg.timezone.get(row.vessel_code, "UTC"))
    received = datetime.fromisoformat(row.received_at)
    ign = cfg.ignore_device_offset
    sent = hl7_time(m.sent, tz, ign)
    fallback = hl7_time(m.obr_time, tz, ign) or sent or received
    readings: list[dict[str, Any]] = []
    unmapped: list[str] = []
    detail: dict[str, dict[str, str]] = {}  # code -> what the admin needs to map it (no values)
    waves: list[dict[str, str]] = []
    for seq, o in enumerate(m.obx, 1):
        if (
            o.value_type == "ST"
            and o.code in WAVEFORM_CODES
            and len(waves) < MAX_WAVEFORMS
            and (data := _wave_bytes(o))
        ):
            at = hl7_time(o.observed, tz, ign) or fallback
            waves.append(
                {"code": o.code, "name": o.name, "measured_at": at.isoformat(), "data": data}
            )
            continue
        mapped = reg.codes.get(o.code)
        # Contec "no value" = int16 max, scaled to the parameter: 32767 (NIBP/ABP after power-on,
        # sensor off), 327.67 (ST). Not a reading and not an unknown code: drop it.
        if o.value_type == "NM" and o.value.replace(".", "").lstrip("0") == "32767":
            continue
        try:
            value = Decimal(o.value)
        except InvalidOperation:
            value = None
        if (
            mapped is None
            or value is None
            or not value.is_finite()
            or (o.unit and o.unit != mapped[1])
        ):
            code = o.code or f"OBX-{seq}"
            unmapped.append(code)
            detail.setdefault(
                code, {"code": code, "name": o.name, "unit": o.unit, "type": o.value_type}
            )
            continue
        at = hl7_time(o.observed, tz, ign) or fallback
        readings.append({
            "seq": seq, "measure_code": mapped[0], "source_code": o.code, "value": str(value),
            "unit": mapped[1], "result_status": o.status, "measured_at": at.isoformat(),
        })  # fmt: skip
    return {
        "schema_version": "1.0", "source": "CONTEC_HL7", "gateway_id": cfg.gateway_id,
        "received_at": received.isoformat(), "sender_ip": row.sender_ip,
        "vessel_code": row.vessel_code, "vessel_resolved_by": "PUBLIC_IP_AND_DEVICE_ID",
        "device_external_id": row.device_external_id, "device_model": m.model,
        "source_event_id": row.source_event_id, "message_type": m.message_type,
        "hl7_version": m.version or None, "sent_at_device_local": m.sent or None,
        "sent_at": sent.isoformat() if sent else None, "readings": readings, "waveforms": waves,
        "unmapped_codes": sorted(set(unmapped)), "unmapped": [detail[c] for c in sorted(detail)],
        "raw_ref": f"gw-queue/{row.id}",
        "raw_sha256": row.sha256,
    }  # fmt: skip


# ---------------------------------------------------------------- gateway


class Gateway:
    def __init__(self, cfg: Settings, store: Store) -> None:
        self.cfg, self.store = cfg, store
        self.reg: Registry | None = None
        self.cache = Path(cfg.data_dir) / "registry.json"
        self.active = 0
        self.pending: set[asyncio.Future[None]] = set()
        self.sent: dict[str, collections.deque[float]] = collections.defaultdict(collections.deque)
        # Refusals are reported once per (reason, monitor) per REPORT_EVERY_SEC, not per message:
        # a monitor left sending after it was turned off must not fill gateway_rejections (MON-23).
        self.reported: dict[tuple[str, str], float] = {}
        if self.cache.exists():
            self.reg = Registry.from_api(json.loads(self.cache.read_text()))

    # ---- registry refresh

    def refresh(self) -> None:
        data = api_call(self.cfg, "GET", "/v1/ingest/registry")["data"]
        self.reg = Registry.from_api(data)
        tmp = self.cache.with_suffix(".tmp")
        tmp.write_text(json.dumps(data))
        tmp.replace(self.cache)

    async def refresh_loop(self) -> None:
        while True:
            try:
                await asyncio.to_thread(self.refresh)
            except Exception as e:
                event(logging.ERROR, "REGISTRY_REFRESH_FAILED", error=_err(e))
            await asyncio.sleep(self.cfg.registry_refresh_sec)

    # ---- receive (B2-B9)

    async def handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        ip = str(ipaddress.ip_address(writer.get_extra_info("peername")[0]))
        cid = uuid.uuid4().hex[:8]
        self.active += 1
        try:
            if ip in ("127.0.0.1", "::1"):
                return  # healthcheck probe from inside the container
            if self.active > self.cfg.max_connections:
                event(logging.WARNING, "TOO_MANY_CONNECTIONS", sender_ip=ip)
                return
            vessel = self.reg.vessel_by_ip.get(ip) if self.reg else None
            if vessel is None:  # B2
                event(logging.WARNING, "UNKNOWN_SENDER_IP", sender_ip=ip, correlation_id=cid,
                      trust_device_id=self.cfg.trust_device_id)  # fmt: skip
                if not self.cfg.trust_device_id or self.reg is None:
                    return
                vessel = ""  # resolved per message from MSH-4 in _decide
            await self._messages(cid, ip, vessel, reader, writer)
        except (ConnectionError, TimeoutError):
            pass
        finally:
            self.active -= 1
            writer.close()

    async def _messages(
        self, cid: str, ip: str, vessel: str, reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
    ) -> None:  # fmt: skip
        while True:
            try:
                frame = await asyncio.wait_for(read_frame(reader), self.cfg.idle_timeout_sec)
            except FrameTooLarge:  # B3
                event(logging.WARNING, "FRAME_TOO_LARGE", sender_ip=ip, correlation_id=cid)
                return
            if frame is None:
                return
            raw = frame.decode("utf-8", errors="replace")
            m = parse(raw)
            code, text = await self._decide(cid, ip, vessel, raw, m)
            writer.write(ack(code, m, uuid.uuid4().hex[:16].upper(), text))
            await writer.drain()

    async def _decide(
        self, cid: str, ip: str, vessel: str, raw: str, m: Message | None
    ) -> tuple[str, str]:
        """ACK code and text for one message; stores it when accepted (or unknown, for review)."""
        base = {"sender_ip": ip, "ip_vessel": vessel, "correlation_id": cid}
        if (why := problem(m)) is not None or m is None:  # B4
            event(logging.WARNING, "INVALID_MESSAGE", reason=why, **base)
            return "AE", why or ""
        base |= {"device_external_id": m.device_id, "source_event_id": m.event_id}
        assert self.reg is not None
        device = self.reg.devices.get(m.device_id)
        if not vessel:  # unknown IP + trust_device_id: vessel comes from the registered monitor
            if device is None:
                event(logging.WARNING, "UNKNOWN_DEVICE", ack="AR", **base)
                return "AR", "Perangkat tidak terdaftar"
            vessel = base["ip_vessel"] = device[1]
            event(logging.WARNING, "VESSEL_BY_DEVICE_ID", **base)
        row = Row(0, datetime.now(UTC).isoformat(), ip, vessel, m.device_id, m.event_id, raw,
                  hashlib.sha256(raw.encode()).hexdigest(), 0)  # fmt: skip
        if not self._within_rate(m.device_id, device[2] if device else 120):  # B7, before storing
            event(logging.WARNING, "RATE_LIMITED", ack="AR", **base)
            return "AR", "Batas frekuensi pesan terlampaui"
        if device is None:  # B5: Admin told, one sample kept per minute (raw for vendor analysis)
            if self._first_in_window("UNKNOWN_DEVICE", m.device_id):
                await self._add(row, "UNKNOWN_DEVICE")
                self._report("UNKNOWN_DEVICE", row)
            event(logging.WARNING, "UNKNOWN_DEVICE", ack="AR", **base)
            return "AR", "Perangkat tidak terdaftar"
        if device[1] != vessel:  # B6
            event(logging.WARNING, "DEVICE_IP_MISMATCH", ack="AR", device_vessel=device[1], **base)
            if self._first_in_window("DEVICE_IP_MISMATCH", m.device_id):
                self._report("DEVICE_IP_MISMATCH", row)
            return "AR", "Perangkat tidak terdaftar untuk IP pengirim"
        try:
            await self._add(row, "PENDING")  # B8: committed before the ACK
        except Exception as e:
            event(logging.ERROR, "QUEUE_WRITE_FAILED", error=_err(e), **base)
            raise ConnectionError from e  # no ACK: the monitor resends
        sent = hl7_time(
            m.sent, ZoneInfo(self.reg.timezone.get(vessel, "UTC")), self.cfg.ignore_device_offset
        )
        skew = int((sent - datetime.fromisoformat(row.received_at)).total_seconds()) if sent else 0
        if abs(skew) > self.cfg.clock_skew_warn_sec:  # GW-10
            event(logging.WARNING, "CLOCK_SKEW", skew_seconds=skew, **base)
        event(logging.INFO, "ACCEPTED", ack="AA", **base)
        return "AA", ""

    def _report(self, reason: str, r: Row) -> None:
        """Tinjauan data perangkat: metadata of a refusal to the API, best effort (not queued)."""
        body = {"gateway_id": self.cfg.gateway_id, "reason": reason,
                "device_external_id": r.device_external_id, "source_event_id": r.source_event_id,
                "sender_ip": r.sender_ip, "vessel_code": r.vessel_code,
                "received_at": r.received_at}  # fmt: skip

        rid = str(uuid.uuid4())

        def post() -> None:
            try:
                api_call(self.cfg, "POST", "/v1/ingest/rejections", body, rid)
            except Exception as e:
                event(logging.WARNING, "REJECTION_REPORT_FAILED", error=_err(e),
                      source_event_id=r.source_event_id, request_id=rid)  # fmt: skip

        task = asyncio.get_running_loop().run_in_executor(None, post)
        self.pending.add(task)
        task.add_done_callback(self.pending.discard)

    async def _add(self, row: Row, status: str) -> None:
        await asyncio.to_thread(self.store.add, row, status)

    def _first_in_window(self, reason: str, device: str) -> bool:
        """True for the first refusal of this kind from this monitor in REPORT_EVERY_SEC. Before:
        every refused message stored its raw HL7 and added a gateway_rejections row (±86.400/day
        for one forgotten monitor); the raw was never reprocessed. Now: one sample per minute."""
        now = time.monotonic()
        if now - self.reported.get((reason, device), -REPORT_EVERY_SEC) < REPORT_EVERY_SEC:
            return False
        self.reported[(reason, device)] = now
        return True

    def _within_rate(self, device: str, per_min: int) -> bool:
        now, q = time.monotonic(), self.sent[device]
        while q and now - q[0] > 60:
            q.popleft()
        if len(q) >= per_min:
            return False
        q.append(now)
        return True

    # ---- deliver (B10-B11)

    def deliver_due(self) -> int:
        """Post due queue rows; returns how many were tried. Backoff 2^n s, capped at 5 min.
        Up to `deliver_workers` rows are in flight at once. One at a time, an API needing 250 ms
        per message caps delivery at ~4/s, about what a monitor sends: screens fall behind."""
        if self.reg is None:
            return 0
        rows = self.store.due(time.time(), 50)
        if len(rows) > 1 and self.cfg.deliver_workers > 1:
            with ThreadPoolExecutor(self.cfg.deliver_workers) as pool:
                list(pool.map(self._deliver_one, rows))
        else:
            for r in rows:
                self._deliver_one(r)
        return len(rows)

    def _deliver_one(self, r: Row) -> None:
        if self.reg is None:
            return
        rid = str(uuid.uuid4())
        try:
            body = to_json(self.cfg, self.reg, r)
            d = api_call(self.cfg, "POST", "/v1/ingest/monitor", body, rid)
            self.store.delivered(r.id)
            event(logging.INFO, "DELIVERED", source_event_id=r.source_event_id,
                  device_external_id=r.device_external_id, request_id=rid,
                  duplicate=d["data"]["duplicate"])  # fmt: skip
        except urllib.error.HTTPError as e:
            if e.code == 422:  # the API refuses the content: retrying cannot help
                self.store.failed(r.id, _err(e))
                event(logging.ERROR, "DELIVERY_REJECTED", error=_err(e), **_api_error(e),
                      source_event_id=r.source_event_id, request_id=rid)  # fmt: skip
            else:  # 401 (wrong token: alert), 5xx: keep in the queue
                self._retry(r, e, rid)
        except Exception as e:
            self._retry(r, e, rid)

    def _retry(self, r: Row, e: Exception, rid: str) -> None:
        self.store.retry(r.id, _err(e), time.time() + min(2 ** (r.attempts + 1), 300))
        level = (
            logging.ERROR
            if isinstance(e, urllib.error.HTTPError) and e.code == 401
            else logging.WARNING
        )
        event(level, "DELIVERY_RETRY", error=_err(e), attempts=r.attempts + 1,
              source_event_id=r.source_event_id, request_id=rid)  # fmt: skip

    def prune_archive(self) -> int:
        """One pass of retention; returns how many rows were deleted (counts only, rule 5)."""
        cutoff = (datetime.now(UTC) - timedelta(hours=self.cfg.archive_hours)).isoformat()
        total = 0
        while (n := self.store.prune(cutoff)) > 0:
            total += n
        return total

    async def prune_loop(self) -> None:
        while True:
            try:
                gone = await asyncio.to_thread(self.prune_archive)
                if gone:
                    event(logging.INFO, "ARCHIVE_PRUNED", rows=gone, keep_hours=self.cfg.archive_hours)
            except Exception as e:
                event(logging.ERROR, "ARCHIVE_PRUNE_FAILED", error=_err(e))
            await asyncio.sleep(600)

    async def deliver_loop(self) -> None:
        while True:
            try:
                tried = await asyncio.to_thread(self.deliver_due)
            except Exception as e:
                event(logging.ERROR, "DELIVERY_LOOP_FAILED", error=_err(e))
                tried = 0
            await asyncio.sleep(0.2 if tried else 1.0)


def _api_error(e: urllib.error.HTTPError) -> dict[str, Any]:
    """API error code and the names of invalid fields: enough to act on a 422. Messages are left
    out because they may echo the input (rule 5)."""
    try:
        err = json.loads(e.read())["error"]
        fields = [str(d.get("field"))[:80] for d in err.get("details") or []][:10]
        return {"api_code": str(err["code"])[:40], "fields": fields}
    except Exception:
        return {}

def _err(e: Exception) -> str:
    """Exception type and HTTP status only: never a message body that may echo input (rule 5)."""
    return type(e).__name__ + (f":{e.code}" if isinstance(e, urllib.error.HTTPError) else "")


async def serve(gw: Gateway, **kw: Any) -> asyncio.Server:
    return await asyncio.start_server(
        gw.handle, gw.cfg.listen_host, gw.cfg.mllp_port, limit=gw.cfg.max_message_bytes, **kw
    )


async def run(cfg: Settings) -> None:
    Path(cfg.data_dir).mkdir(parents=True, exist_ok=True)
    gw = Gateway(cfg, Store(str(Path(cfg.data_dir) / "queue.sqlite3")))
    tasks = [
        asyncio.create_task(gw.refresh_loop()),
        asyncio.create_task(gw.deliver_loop()),
        asyncio.create_task(gw.prune_loop()),
    ]
    server = await serve(gw)
    event(logging.INFO, "LISTENING", port=cfg.mllp_port, gateway_id=cfg.gateway_id)
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, stop.set)
    await stop.wait()
    # Stop accepting; queued messages are on disk and are sent after the restart.
    server.close()
    for t in asyncio.all_tasks() - {asyncio.current_task()}:
        t.cancel()
    del tasks
    event(logging.INFO, "STOPPED")


def main() -> None:
    cfg = Settings()  # values come from env
    setup_logging(cfg.log_level)
    asyncio.run(run(cfg))


if __name__ == "__main__":
    main()
