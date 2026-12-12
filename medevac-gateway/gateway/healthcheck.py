"""Docker healthcheck (python -m gateway.healthcheck, exit 0 = healthy): the MLLP port accepts
and the API answers /health. A loopback connection is treated as a probe by the listener."""

import socket
import sys
import urllib.request

from gateway.listener import Settings


def main() -> int:
    cfg = Settings()  # values come from env
    try:
        socket.create_connection(("127.0.0.1", cfg.mllp_port), timeout=3).close()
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
