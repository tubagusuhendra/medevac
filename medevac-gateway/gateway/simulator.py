"""Synthetic Contec monitor for the gateway (docs/specs/GATEWAY_CONTEC.md "Skenario uji").

    python -m gateway.simulator --device VSL-003-MONITOR --count 5 --every 2
    python -m gateway.simulator --host <server> --port 2575 --device VSL-001-MONITOR --resend

Message layout = the spec example: MSH-3 model, MSH-4 monitor id, monitor clock in vessel local
time without offset (--tz), LOINC codes in OBX-3. Scenarios: --resend (each message twice: one
set of data, GW-05), --late N (measured N s ago), --skew N (monitor clock off by N s, GW-10),
--unmapped (extra unknown OBX code, GW-09), --no-msh10 (AE, GW-06), --cut (half a frame, no ACK),
--oversize BYTES (connection closed, GW-07). Unknown or wrong-vessel monitor: pick another --device.
Synthetic values only (CLAUDE.md rule 13). TODO(VENDOR): real Contec layout and codes.
"""

import argparse
import random
import socket
import sys
import time
import uuid
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from gateway.mllp import END, START

OBX = [  # code, name, unit, low, high
    ("8867-4", "Heart rate", "/min", 60, 110),
    ("59408-5", "SpO2", "%", 94, 99),
    ("8480-6", "NIBP systolic", "mmHg", 105, 135),
    ("8462-4", "NIBP diastolic", "mmHg", 65, 85),
    ("9279-1", "Resp rate", "/min", 12, 22),
]


def message(a: argparse.Namespace, control_id: str, measured: datetime) -> str:
    tz = ZoneInfo(a.tz)
    ts = measured.astimezone(tz).strftime("%Y%m%d%H%M%S")
    sent = (datetime.now(UTC) + timedelta(seconds=a.skew)).astimezone(tz).strftime("%Y%m%d%H%M%S")
    rows = [(c, n, u, str(random.randint(lo, hi))) for c, n, u, lo, hi in OBX]  # noqa: S311
    rows.append(("8310-5", "Temperature", "Cel", f"{random.uniform(36.2, 37.4):.1f}"))  # noqa: S311
    if a.unmapped:
        rows.append(("99999-9", "Unknown", "x", "1"))
    segs = [
        f"MSH|^~\\&|{a.model}|{a.device}|MEDSA_GW|MEDSA|{sent}||ORU^R01|"
        f"{'' if a.no_msh10 else control_id}|P|2.3.1",
        "PID|||||^^||||||||||",
        "PV1||I|BED1",
        f"OBR|1||||||{ts}",
        *(f"OBX|{i}|NM|{c}^{n}^LN||{v}|{u}|||||F|||{ts}" for i, (c, n, u, v) in enumerate(rows, 1)),
    ]
    return "\r".join(segs) + "\r"


def read_ack(s: socket.socket) -> str:
    buf = b""
    while END not in buf:
        try:
            chunk = s.recv(4096)
        except ConnectionResetError:
            chunk = b""
        if not chunk:
            return "closed"
        buf += chunk
    msa = next((x for x in buf.decode().split("\r") if x.startswith("MSA")), "MSA|?")
    return " ".join(msa.split("|")[1:2] + msa.split("|")[3:4])  # code [+ reason]


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=2575)
    p.add_argument("--source-ip", help="local address to send from (tests: 127.0.0.x)")
    p.add_argument("--device", default="VSL-001-MONITOR", help="MSH-4")
    p.add_argument("--model", default="CMS8000", help="MSH-3")
    p.add_argument("--tz", default="Asia/Jakarta", help="monitor clock zone (vessel timezone)")
    p.add_argument("--count", type=int, default=1)
    p.add_argument("--every", type=float, default=1.0, help="seconds between messages")
    p.add_argument("--resend", action="store_true")
    p.add_argument("--late", type=int, default=0, help="measured this many seconds ago")
    p.add_argument("--skew", type=int, default=0, help="monitor clock offset in seconds")
    p.add_argument("--unmapped", action="store_true")
    p.add_argument("--no-msh10", action="store_true")
    p.add_argument("--cut", action="store_true")
    p.add_argument("--oversize", type=int, default=0)
    a = p.parse_args(argv)

    src = (a.source_ip, 0) if a.source_ip else None
    with socket.create_connection((a.host, a.port), timeout=10, source_address=src) as s:
        if a.cut:
            s.sendall(START + message(a, "CUT-1", datetime.now(UTC)).encode()[:40])
            print("cut: half frame sent, closing")
            return 0
        if a.oversize:
            s.sendall(START + b"MSH|" + b"x" * a.oversize + END)
            print(f"oversize: {read_ack(s)}")
            return 0
        failed = 0
        for i in range(a.count):
            cid = f"MSG-{a.device}-{uuid.uuid4().hex[:8]}"
            measured = datetime.now(UTC) - timedelta(seconds=a.late)
            frame = START + message(a, cid, measured).encode() + END
            for _ in range(2 if a.resend else 1):
                s.sendall(frame)
                code = read_ack(s)
                failed += not code.startswith("AA")
                print(f"{cid} {code}")
            if i + 1 < a.count:
                time.sleep(a.every)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
