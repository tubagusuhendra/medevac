"""Live vital updates for one case (SSE): LISTEN on the "vitals" channel filled by the
notify_vitals() trigger (migration 015) and turn matching notifications into SSE events.

The stream carries no data, only "something changed"; screens refetch through the normal,
audited endpoints. One PostgreSQL connection per open stream.
shortcut: fine for tens of viewers; with hundreds, share one LISTEN connection per process and
fan out in memory.
"""

import asyncio
import time
from collections.abc import AsyncGenerator

import psycopg

KEEPALIVE_SEC = 15.0  # below nginx proxy_read_timeout (60 s) and typical idle timeouts


def conninfo(sqlalchemy_url: str) -> str:
    return sqlalchemy_url.replace("postgresql+psycopg://", "postgresql://", 1)


async def events(dsn: str, wanted: set[str], max_seconds: float) -> AsyncGenerator[str]:
    """`ready` once listening, `vitals` on a matching change (collapsed per second), comments as
    keepalive. Ends after `max_seconds`: the client reconnects with a fresh token, so access is
    rechecked at least that often."""
    async with await psycopg.AsyncConnection.connect(dsn, autocommit=True) as conn:
        await conn.execute("LISTEN vitals")
        yield "event: ready\ndata: {}\n\n"
        deadline = time.monotonic() + max_seconds
        while (left := deadline - time.monotonic()) > 0:
            hit = False
            async for n in conn.notifies(timeout=min(KEEPALIVE_SEC, left)):
                if n.payload in wanted:
                    hit = True
                    break
            if hit:
                await asyncio.sleep(
                    1.0
                )  # let the rest of a burst land: one event per second at most
                async for _ in conn.notifies(timeout=0.01):
                    pass  # drop what queued during the pause; this event covers it
                yield "event: vitals\ndata: {}\n\n"
            else:
                yield ": keepalive\n\n"
