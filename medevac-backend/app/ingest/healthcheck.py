"""Docker healthcheck for the gateway (IG-10): DB reachable as ingest_writer + port listening.

    python -m app.ingest.healthcheck   # exit 0 = healthy

Sends PROXY UNKNOWN so the listener treats it as a probe, not a device (no log, no row).
"""

import socket
import sys

from sqlalchemy import text

from app.ingest.listener import IngestSettings, make_engine


def main() -> int:
    cfg = IngestSettings()  # values come from env
    try:
        with make_engine(cfg.database_url).connect() as c:
            c.execute(text("SELECT 1"))  # needs no table privilege
        with socket.create_connection(("127.0.0.1", cfg.mllp_port), timeout=3) as s:
            if cfg.proxy_protocol:
                s.sendall(b"PROXY UNKNOWN\r\n")
    except Exception as e:
        print(f"unhealthy: {type(e).__name__}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
