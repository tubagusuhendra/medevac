"""Docker healthcheck for the gateway (IG-10): port listening + API reachable.

    python -m gateway.healthcheck   # exit 0 = healthy

Sends PROXY UNKNOWN so the listener treats it as a probe, not a device (no log, no row).
"""

import socket
import sys
import urllib.request

from gateway.listener import IngestSettings


def main() -> int:
    cfg = IngestSettings()  # values come from env
    try:
        with socket.create_connection(("127.0.0.1", cfg.mllp_port), timeout=3) as s:
            if cfg.proxy_protocol:
                s.sendall(b"PROXY UNKNOWN\r\n")
        url = cfg.api_url.rstrip("/") + "/health"
        if not url.startswith(("http://", "https://")):
            raise ValueError("INGEST_API_URL must be http(s)")
        urllib.request.urlopen(url, timeout=3).close()  # noqa: S310  # scheme checked above
    except Exception as e:
        print(f"unhealthy: {type(e).__name__}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
