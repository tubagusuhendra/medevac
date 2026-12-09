"""Contec monitor simulator (VR-14): posts synthetic readings to the gateway ingest endpoint.

    GATEWAY_API_KEY=... python simulate_monitor.py VSL-001-MONITOR --minutes 10 --offline 3-5

One message per `--every` seconds with HR, SPO2, BP, RR, TEMP. Scenarios from the spec:
`--offline A-B` (no data from minute A to B, a gap), `--resend` (every message sent twice, no
duplicate expected), `--late N` (every message arrives N seconds after it was measured).
Synthetic values only (CLAUDE.md rule 13). Uses `API_BASE_URL` (default http://localhost:8000).
"""

import argparse
import os
import random
import time
import uuid
from datetime import UTC, datetime, timedelta

import httpx


def values(rng: random.Random) -> list[dict[str, object]]:
    return [
        {"measure_code": "HR", "value": rng.randint(70, 110), "unit": "x/mnt"},
        {"measure_code": "SPO2", "value": rng.randint(91, 99), "unit": "%"},
        {"measure_code": "BP_SYS", "value": rng.randint(100, 140), "unit": "mmHg"},
        {"measure_code": "BP_DIA", "value": rng.randint(60, 90), "unit": "mmHg"},
        {"measure_code": "RR", "value": rng.randint(12, 24), "unit": "x/mnt"},
        {"measure_code": "TEMP", "value": round(rng.uniform(36.2, 38.4), 1), "unit": "C"},
    ]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    ap.add_argument("external_id", help="devices.external_id of a MONITOR placed on a vessel")
    ap.add_argument("--vendor", default="Contec")
    ap.add_argument("--minutes", type=float, default=10)
    ap.add_argument("--every", type=float, default=15, help="seconds between messages")
    ap.add_argument("--offline", help="minutes A-B without data, e.g. 3-5")
    ap.add_argument("--resend", action="store_true")
    ap.add_argument("--late", type=float, default=0, help="deliver each message N s late")
    a = ap.parse_args()

    key = os.environ.get("GATEWAY_API_KEY")
    if not key:
        raise SystemExit("set GATEWAY_API_KEY (the key whose SHA-256 is GATEWAY_API_KEY_SHA256)")
    base = os.environ.get("API_BASE_URL", "http://localhost:8000")
    off = tuple(float(x) for x in a.offline.split("-")) if a.offline else None
    rng = random.Random(7)  # noqa: S311 - synthetic vitals, not security
    start = datetime.now(UTC)
    late: list[tuple[float, dict[str, object]]] = []
    with httpx.Client(base_url=base, headers={"X-Api-Key": key}, timeout=10) as http:

        def post(body: dict[str, object], tag: str) -> None:
            r = http.post("/v1/ingest/monitor-readings", json=body)
            stored = r.json().get("data", {}) if r.is_success else r.text
            print(f"{tag:6} {body['measured_at']} -> {r.status_code} {stored}")

        while (elapsed := (datetime.now(UTC) - start).total_seconds()) < a.minutes * 60:
            minute = elapsed / 60
            if off and off[0] <= minute < off[1]:
                print(f"offline minute {minute:.1f}")
            else:
                body = {
                    "vendor": a.vendor, "external_id": a.external_id,
                    "source_event_id": uuid.uuid4().hex,
                    "measured_at": datetime.now(UTC).isoformat(), "values": values(rng),
                }  # fmt: skip
                if a.late:  # held back: arrives N s after it was measured
                    late.append((time.monotonic() + a.late, body))
                else:
                    post(body, "send")
                if a.resend:
                    post(body, "resend")
            for due, body in [x for x in late if x[0] <= time.monotonic()]:
                late.remove((due, body))
                post(body, "late")
            time.sleep(a.every)
        if late:
            print(f"{len(late)} late messages pending were dropped ({timedelta(seconds=a.late)})")


if __name__ == "__main__":
    main()
