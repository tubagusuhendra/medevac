"""Ingest Gateway: MLLP listener that stores raw device messages (docs/INGEST_GATEWAY.md §4.1).

    python -m gateway.listener

Behind Nginx stream (TLS, D-8) which sends a PROXY v1 header first (IG-13). Each valid message is
posted to the API (`POST /v1/ingest/raw`, X-Api-Key) and ACKed AA only after the API stored it
(IG-05). The gateway has no database (D-5). Payloads are never logged (IG-09, rule 5).
"""

import asyncio
import ipaddress
import json
import logging
import signal
import urllib.error
import urllib.request
import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

from gateway.mllp import FrameTooLarge, Header, ack, parse_header, read_frame

log = logging.getLogger("medevac.ingest")


class JsonFormatter(logging.Formatter):
    """One JSON object per line, same shape as the API logs. Never pass payloads in."""

    def format(self, record: logging.LogRecord) -> str:
        entry = {
            "ts": datetime.fromtimestamp(record.created, UTC).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
        }
        if record.exc_info:
            entry["exc"] = self.formatException(record.exc_info)
        return json.dumps(entry, ensure_ascii=False)


def setup_logging(level: str) -> None:
    handler = logging.StreamHandler()
    handler.setFormatter(JsonFormatter())
    logging.basicConfig(level=level, handlers=[handler], force=True)


class IngestSettings(BaseSettings):
    """INGEST_* env (§7). No defaults: missing = fail at startup."""

    model_config = SettingsConfigDict(env_prefix="INGEST_", env_file=".env", extra="ignore")

    api_url: str  # base URL of the API, e.g. http://api:8000 (same server) or https://host
    api_key: SecretStr  # gateway key; the API stores only its SHA-256 (GATEWAY_API_KEY_SHA256)
    api_timeout_sec: float
    listen_host: str
    mllp_port: int
    proxy_protocol: bool  # false only for local development without Nginx
    max_message_bytes: int
    max_connections: int
    idle_timeout_sec: float
    allowed_cidrs: str  # comma-separated, empty = off (IG-04)
    log_level: str

    def networks(self) -> list[ipaddress.IPv4Network | ipaddress.IPv6Network]:
        return [ipaddress.ip_network(c.strip()) for c in self.allowed_cidrs.split(",") if c.strip()]


Store = Callable[[Header, str, str], None]


def api_store(cfg: IngestSettings) -> Store:
    """POST one message to the API; raises on anything but 2xx, so the device gets AE."""
    url = cfg.api_url.rstrip("/") + "/v1/ingest/raw"
    if not url.startswith(("http://", "https://")):
        raise ValueError("INGEST_API_URL must be http(s)")

    def store(h: Header, ip: str, raw: str) -> None:
        body = {
            "source_ref": h.source_ref or f"ip:{ip}",
            "source_event_id": h.control_id,
            "schema_version": h.version or None,
            "source_ip": ip,
            "payload_raw": raw,
        }
        req = urllib.request.Request(  # noqa: S310  # scheme checked above
            url, json.dumps(body).encode(), method="POST",
            headers={"Content-Type": "application/json",
                     "X-Api-Key": cfg.api_key.get_secret_value()},
        )  # fmt: skip
        with urllib.request.urlopen(req, timeout=cfg.api_timeout_sec):  # noqa: S310
            pass  # urlopen raises HTTPError on 4xx/5xx

    return store


class Health(Exception):
    """PROXY UNKNOWN: a health probe, not a device. Closed quietly."""


async def read_proxy_ip(reader: asyncio.StreamReader) -> str | None:
    """Client IP from a PROXY protocol v1 line, None when missing or invalid."""
    try:
        if await reader.readexactly(6) != b"PROXY ":  # e.g. a device bypassing Nginx
            return None
        line = b"PROXY " + await reader.readuntil(b"\r\n")
    except (asyncio.IncompleteReadError, asyncio.LimitOverrunError):
        return None
    if len(line) > 107:  # v1 maximum
        return None
    parts = line.decode("ascii", "replace").split()
    if parts[:2] == ["PROXY", "UNKNOWN"]:
        raise Health
    if len(parts) != 6 or parts[0] != "PROXY" or parts[1] not in ("TCP4", "TCP6"):
        return None
    try:
        return str(ipaddress.ip_address(parts[2]))
    except ValueError:
        return None


class Gateway:
    def __init__(self, cfg: IngestSettings, store: Store) -> None:
        self.cfg, self.store = cfg, store
        self.nets = cfg.networks()
        self.active = 0

    async def handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        cid = uuid.uuid4().hex[:8]
        ip: str | None = "-"
        self.active += 1
        try:
            if self.active > self.cfg.max_connections:
                log.warning(f"rejected conn={cid} reason=max_connections")
                return
            ip = await self._client_ip(reader, writer)
            if ip is None:
                log.warning(f"rejected conn={cid} reason=proxy_header")
                return
            if self.nets and not any(ipaddress.ip_address(ip) in n for n in self.nets):
                log.warning(f"rejected conn={cid} ip={ip} reason=not_allowed")
                return
            await self._messages(cid, ip, reader, writer)
        except Health:
            pass
        except (ConnectionError, TimeoutError):
            log.info(f"disconnected conn={cid} ip={ip}")
        finally:
            self.active -= 1
            writer.close()

    async def _client_ip(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> str | None:
        if self.cfg.proxy_protocol:
            return await asyncio.wait_for(read_proxy_ip(reader), self.cfg.idle_timeout_sec)
        return str(writer.get_extra_info("peername")[0])

    async def _messages(
        self, cid: str, ip: str, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        while True:
            try:
                frame = await asyncio.wait_for(read_frame(reader), self.cfg.idle_timeout_sec)
            except FrameTooLarge:
                log.warning(f"rejected conn={cid} ip={ip} reason=frame_too_large")
                return
            if frame is None:
                return
            raw = frame.decode("utf-8", errors="replace")
            h = parse_header(raw)
            code, result = "AE", "rejected"  # IG-07: unusable header, not stored
            if h is not None:
                try:
                    await asyncio.to_thread(self.store, h, ip, raw)
                    code, result = "AA", "stored"  # a resend is AA too (IG-06)
                except Exception as e:
                    # Type and HTTP status only: never the message or the response body (rule 5).
                    status = f":{e.code}" if isinstance(e, urllib.error.HTTPError) else ""
                    code, result = "AE", f"store_failed:{type(e).__name__}{status}"
            ref = h.source_ref if h else "-"
            eid = h.control_id if h else "-"
            log.info(f"{result} conn={cid} ip={ip} source_ref={ref} event={eid}")
            writer.write(ack(code, h, uuid.uuid4().hex[:16]))
            await writer.drain()


async def serve(cfg: IngestSettings, store: Store, **kw: Any) -> asyncio.Server:
    gw = Gateway(cfg, store)
    return await asyncio.start_server(
        gw.handle, cfg.listen_host, cfg.mllp_port, limit=cfg.max_message_bytes, **kw
    )


async def run(cfg: IngestSettings) -> None:
    server = await serve(cfg, api_store(cfg))
    log.info(f"ingest listening port={cfg.mllp_port} proxy_protocol={cfg.proxy_protocol}")
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, stop.set)
    await stop.wait()
    # IG-11: stop accepting, then drop open connections. A POST already running in its thread
    # still completes (asyncio.run waits for the executor); if its ACK is lost the device resends
    # and the API dedup key absorbs it.
    server.close()
    for task in asyncio.all_tasks() - {asyncio.current_task()}:
        task.cancel()
    log.info("ingest stopped")


def main() -> None:
    cfg = IngestSettings()  # values come from env
    setup_logging(cfg.log_level)
    asyncio.run(run(cfg))


if __name__ == "__main__":
    main()
