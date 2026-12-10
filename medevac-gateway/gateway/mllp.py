"""MLLP framing, HL7 header fields and ACK (docs/INGEST_GATEWAY.md IG-01, IG-02, IG-07).

Only MSH is read here; the clinical content is parsed by the worker (IG-08).
"""

import asyncio
from dataclasses import dataclass
from datetime import UTC, datetime

START = b"\x0b"
END = b"\x1c\x0d"


class FrameTooLarge(Exception):
    pass


async def read_frame(reader: asyncio.StreamReader) -> bytes | None:
    """Next message between START and END. None = clean EOF (also mid-frame: nothing to ACK).

    The size limit is the reader's `limit` (set by `asyncio.start_server(limit=...)`).
    Bytes before START are noise and dropped (same as the vendor test listener).
    """
    try:
        frame = await reader.readuntil(END)
    except asyncio.IncompleteReadError:
        return None
    except asyncio.LimitOverrunError as e:
        raise FrameTooLarge from e
    start = frame.find(START)
    return frame[start + 1 : -len(END)] if start >= 0 else b""


@dataclass(frozen=True)
class Header:
    sending_app: str  # MSH-3
    sending_facility: str  # MSH-4
    message_type: str  # MSH-9
    control_id: str  # MSH-10
    processing_id: str  # MSH-11
    version: str  # MSH-12

    @property
    def source_ref(self) -> str:
        """Sender id for dedup and device matching. TODO(VENDOR): which field holds the serial."""
        return "^".join(p for p in (self.sending_app, self.sending_facility) if p)


def parse_header(message: str) -> Header | None:
    """MSH fields, or None when the header is unusable (no MSH or no MSH-10)."""
    msh = message.split("\r", 1)[0]
    if not msh.startswith("MSH") or len(msh) < 4:
        return None
    f = msh.split(msh[3])  # MSH-1 is the field separator itself, so f[n-1] = MSH-n
    f += [""] * (12 - len(f))
    if not f[9].strip():
        return None
    return Header(f[2], f[3], f[8], f[9].strip(), f[10], f[11])


def ack(code: str, h: Header | None, ack_id: str) -> bytes:
    """Framed ACK with MSA-2 = the original MSH-10 (AA stored, AE not stored / error)."""
    ts = datetime.now(UTC).strftime("%Y%m%d%H%M%S+0000")
    trigger = h.message_type.split("^")[1] if h and "^" in h.message_type else ""
    msh = "|".join(
        [
            "MSH",
            "^~\\&",
            "MEDSA",
            "",
            h.sending_app if h else "",
            h.sending_facility if h else "",
            ts,
            "",
            f"ACK^{trigger}^ACK",
            ack_id,
            (h.processing_id if h else "") or "P",
            (h.version if h else "") or "2.4",
        ]
    )
    msa = f"MSA|{code}|{h.control_id if h else ''}"
    return START + f"{msh}\r{msa}\r".encode() + END
