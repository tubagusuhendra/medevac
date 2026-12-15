import logging
import os
import time
import uuid
from contextvars import ContextVar

from starlette.types import ASGIApp, Message, Receive, Scope, Send

request_id_ctx: ContextVar[str] = ContextVar("request_id", default="-")
HEADER = "x-request-id"
MAX_LEN = 64
log = logging.getLogger("app.request")
access = logging.getLogger("app.access")


def uuid7() -> str:
    """RFC 9562 UUIDv7 (Python 3.12 has no uuid.uuid7)."""
    ms = time.time_ns() // 1_000_000
    rand = int.from_bytes(os.urandom(10))
    rand_a, rand_b = rand >> 68, rand & ((1 << 62) - 1)
    value = (ms << 80) | (0x7 << 76) | (rand_a << 64) | (0b10 << 62) | rand_b
    return str(uuid.UUID(int=value))


def resolve_request_id(raw: str | None) -> str:
    """Use client X-Request-ID only if it is a valid UUID of <= 64 chars."""
    if raw and len(raw) <= MAX_LEN:
        try:
            return str(uuid.UUID(raw))
        except ValueError:
            pass
    return uuid7()


class RequestIdMiddleware:
    """Pure ASGI: set request_id contextvar, echo X-Request-ID, turn uncaught errors into 500."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        raw = dict(scope["headers"]).get(HEADER.encode())
        rid = resolve_request_id(raw.decode("latin-1") if raw else None)
        token = request_id_ctx.set(rid)
        started = False
        status = 500  # stays 500 when the app dies before sending a response
        t0 = time.perf_counter()

        async def send_with_id(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                nonlocal status
                started = True
                status = message["status"]
                headers = [h for h in message.get("headers", []) if h[0].lower() != HEADER.encode()]
                message = {**message, "headers": [*headers, (HEADER.encode(), rid.encode())]}
            await send(message)

        try:
            await self.app(scope, receive, send_with_id)
        except Exception:
            log.exception("unhandled error")
            if started:
                raise
            from app.core.errors import internal_error_response

            await internal_error_response()(scope, receive, send_with_id)
        finally:
            if scope["path"] != "/health":  # Docker healthcheck noise
                # path only: query strings can carry patient identifiers
                ms = (time.perf_counter() - t0) * 1000
                access.info("%s %s %s %dms", scope["method"], scope["path"], status, ms)
            request_id_ctx.reset(token)
