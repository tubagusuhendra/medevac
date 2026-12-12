"""Raw TCP capture for Contec waveform research. Stdlib only, run on a test monitor, never on patients.

  python3 scripts/capture_raw.py                 # ports 511 515-520 6060 2575 4256
  python3 scripts/capture_raw.py 511 6060 --out cap

Writes <out>/<port>-<ip>-<time>.bin (every byte received) and prints hex head + size per chunk.
HL7 (MLLP) messages starting with MSH get an ACK so the monitor keeps sending. Send the .bin files
back: they are what decides the waveform parser (channel ids, sample width, rate).
Hypothesis to confirm (3rd-party, unverified): frames `[len u16 LE][00|01|04][46][subtype]`,
ECG = 989 B subtype 20 (896 x u8 @~250 Hz at byte 8), Pleth = 286/288/341 B subtype 21 (256 x u8 at byte 8).
"""
import argparse
import socket
import threading
import time
from pathlib import Path

VT, FS_CR = b"\x0b", b"\x1c\x0d"


def ack(msg: bytes) -> bytes | None:
    seg = msg.split(VT, 1)[-1].split(b"\r")[0].decode("utf-8", "replace").split("|")
    if seg[0] != "MSH" or len(seg) < 10:
        return None
    body = f"MSH|^~\\&|CAPTURE|||{time.strftime('%Y%m%d%H%M%S')}||ACK^R01^ACK|{int(time.time())}|P|2.4\rMSA|AA|{seg[9]}\r"
    return VT + body.encode() + FS_CR


def serve(conn: socket.socket, addr, port: int, out: Path) -> None:
    f = out / f"{port}-{addr[0]}-{time.strftime('%H%M%S')}.bin"
    print(f"[{port}] connect {addr[0]} -> {f}", flush=True)
    with conn, f.open("wb") as fh:
        while data := conn.recv(65536):
            fh.write(data)
            fh.flush()
            print(f"[{port}] {len(data):5d} B  {data[:24].hex(' ')}", flush=True)
            if (a := ack(data)) and FS_CR in data:
                conn.sendall(a)
    print(f"[{port}] closed", flush=True)


def listen(port: int, out: Path) -> None:
    s = socket.socket()
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(("0.0.0.0", port))  # noqa: S104 - lab tool
    s.listen(5)
    while True:
        c, a = s.accept()
        threading.Thread(target=serve, args=(c, a, port, out), daemon=True).start()


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("ports", nargs="*", type=int, default=[511, 515, 516, 517, 518, 519, 520, 6060, 2575, 4256])
    p.add_argument("--out", default="captures")
    a = p.parse_args()
    out = Path(a.out)
    out.mkdir(exist_ok=True)
    for port in a.ports:
        threading.Thread(target=listen, args=(port, out), daemon=True).start()
    print("listening on", a.ports, flush=True)
    while True:
        time.sleep(3600)
