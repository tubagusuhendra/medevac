"""Synthetic Contec HL7 sender for the gateway (docs/INGEST_GATEWAY.md IM-01, IM-02).

    python -m gateway.simulator --device CONTEC-SIM-1 --count 5 --every 2
    python -m gateway.simulator --tls --cafile deploy/ingest/certs/fullchain.pem --port 6661
    python -m gateway.simulator --proxy-ip 203.0.113.10        # straight to ingest, no Nginx

Scenarios: --resend (each message twice, one row expected), --late N (measured N s ago),
--cut (half a frame then disconnect: no row, no ACK), --oversize BYTES (frame rejected).
Unknown or wrong-vessel device = any --device not placed on that vessel. Synthetic values only
(CLAUDE.md rule 13). TODO(VENDOR): use a real Contec sample layout (OBX codes, MSH-3/4).
"""

import argparse
import random
import socket
import ssl
import sys
import time
import uuid
from datetime import UTC, datetime, timedelta

from gateway.mllp import END, START


def message(device: str, control_id: str, measured: datetime) -> str:
    ts = measured.strftime("%Y%m%d%H%M%S+0000")
    now = datetime.now(UTC).strftime("%Y%m%d%H%M%S+0000")
    obx = [
        ("HR", "/min", random.randint(60, 100)),  # noqa: S311
        ("SPO2", "%", random.randint(94, 99)),  # noqa: S311
        ("NIBP_SYS", "mmHg", random.randint(105, 135)),  # noqa: S311
        ("NIBP_DIA", "mmHg", random.randint(65, 85)),  # noqa: S311
        ("RR", "/min", random.randint(12, 20)),  # noqa: S311
        ("TEMP", "Cel", round(random.uniform(36.2, 37.4), 1)),  # noqa: S311
    ]
    segs = [
        f"MSH|^~\\&|{device}|SIM|||{now}||ORU^R01|{control_id}|P|2.4",
        "PID|||SIM-PATIENT",
        "PV1||I|^^100",
        f"OBR|1|||MONITOR|||{ts}",
        *(f"OBX|{i}|NM|{c}||{v}|{u}|||||F|||{ts}" for i, (c, u, v) in enumerate(obx, 1)),
    ]
    return "\r".join(segs) + "\r"


def connect(a: argparse.Namespace) -> socket.socket:
    s = socket.create_connection((a.host, a.port), timeout=10)
    if a.tls:
        ctx = ssl.create_default_context(cafile=a.cafile)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        s = ctx.wrap_socket(s, server_hostname=a.servername or a.host)
    if a.proxy_ip:
        s.sendall(f"PROXY TCP4 {a.proxy_ip} 10.0.0.1 40000 {a.port}\r\n".encode())
    return s


def read_ack(s: socket.socket) -> str:
    buf = b""
    while END not in buf:
        chunk = s.recv(4096)
        if not chunk:
            return "closed"
        buf += chunk
    msa = next((x for x in buf.decode().split("\r") if x.startswith("MSA")), "MSA|?")
    return msa.split("|")[1]


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=2575)
    p.add_argument("--device", default="CONTEC-SIM-1", help="MSH-3 (source_ref)")
    p.add_argument("--count", type=int, default=1)
    p.add_argument("--every", type=float, default=1.0, help="seconds between messages")
    p.add_argument("--resend", action="store_true")
    p.add_argument("--late", type=int, default=0, help="measured this many seconds ago")
    p.add_argument("--cut", action="store_true")
    p.add_argument("--oversize", type=int, default=0)
    p.add_argument("--tls", action="store_true")
    p.add_argument("--cafile", help="CA/cert to trust (self-signed dev cert)")
    p.add_argument("--servername", help="TLS SNI/hostname check, default --host")
    p.add_argument("--proxy-ip", help="send a PROXY v1 header (direct to ingest without Nginx)")
    a = p.parse_args(argv)

    with connect(a) as s:
        if a.cut:
            s.sendall(START + message(a.device, "CUT-1", datetime.now(UTC)).encode()[:40])
            print("cut: half frame sent, closing")
            return 0
        if a.oversize:
            s.sendall(START + b"MSH|" + b"x" * a.oversize + END)
            print(f"oversize: {read_ack(s)}")
            return 0
        failed = 0
        for i in range(a.count):
            cid = f"SIM-{uuid.uuid4().hex[:12]}"
            frame = (
                START
                + message(a.device, cid, datetime.now(UTC) - timedelta(seconds=a.late)).encode()
                + END
            )
            for _ in range(2 if a.resend else 1):
                s.sendall(frame)
                code = read_ack(s)
                failed += code != "AA"
                print(f"{cid} {code}")
            if i + 1 < a.count:
                time.sleep(a.every)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
