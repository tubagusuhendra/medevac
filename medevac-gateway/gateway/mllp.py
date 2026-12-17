"""MLLP framing, HL7 v2 parsing and ACK for the Contec gateway (docs/specs/GATEWAY_CONTEC.md B3,
B4, B9, B10, "Contoh data" 1-2). Stdlib only."""

import asyncio
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, timezone, tzinfo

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
class Obx:
    value_type: str  # OBX-2
    code: str  # OBX-3.1
    value: str  # OBX-5
    unit: str  # OBX-6.1
    status: str  # OBX-11
    observed: str  # OBX-14
    name: str = ""  # OBX-3.2, e.g. `HR`; shown to the admin for unmapped codes


@dataclass(frozen=True)
class Message:
    model: str  # MSH-3
    device_id: str  # MSH-4, the monitor's id
    sent: str  # MSH-7, monitor clock
    message_type: str  # MSH-9 as TYPE^TRIGGER
    control_id: str  # MSH-10
    processing_id: str  # MSH-11
    version: str  # MSH-12
    obr_time: str  # OBR-7
    obx: tuple[Obx, ...]
    event_id: str  # source_event_id: MSH-10, plus @MSH-7 when the id came from MSH-10 (Contec)


def parse(raw: str) -> Message | None:
    """All fields the gateway needs; None when there is no MSH segment. Validity is `problem()`."""
    segs = [s for s in re.split(r"\r\n|\r|\n", raw) if s.strip()]
    if not segs or not segs[0].startswith("MSH") or len(segs[0]) < 8:
        return None
    fs, cs = segs[0][3], segs[0][4]  # field and component separators (MSH-1, MSH-2)

    def fields(seg: str, n: int) -> list[str]:
        f = seg.split(fs)
        return f + [""] * (n - len(f))

    def comp(value: str) -> str:
        return value.split(cs, 1)[0].strip()

    def unit(value: str) -> str:  # Contec sends OBX-6 as `16^bpm`: numeric id, then the text
        c = [x.strip() for x in value.split(cs)]
        u = c[1] if len(c) > 1 and c[0].isdigit() else c[0]
        # Contec sends °C as `?` (lost in its encoding): unreadable = no unit, mapping's unit used
        return "" if u.strip("?\ufffd") == "" else u

    msh = fields(segs[0], 12)  # msh[n-1] = MSH-n, because MSH-1 is the separator itself
    obr = next((fields(s, 8) for s in segs if s.startswith("OBR" + fs)), [""] * 8)
    obx = tuple(
        Obx(
            f[2].strip(),
            comp(f[3]),
            f[5].strip(),
            unit(f[6]),
            f[11].strip(),
            comp(f[14]),
            (f[3].split(cs) + [""])[1].strip(),
        )
        for f in (fields(s, 15) for s in segs if s.startswith("OBX" + fs))
    )
    mtype = cs.join(msh[8].split(cs)[:2])
    control, sent, device = msh[9].strip(), comp(msh[6]), msh[3].strip()
    event = control
    if not device and "-" in control:
        # Contec CMS (real capture): MSH-3/4 empty, MSH-10 `CONTEC1-9999` reused per message.
        # Monitor id = prefix of MSH-10; MSH-7 makes the event unique (a resend keeps MSH-7).
        device, event = control.split("-", 1)[0], f"{control}@{sent}"
    return Message(msh[2].strip(), device, sent, mtype, control, comp(msh[10]), comp(msh[11]),
                   comp(obr[7]), obx, event)  # fmt: skip


def problem(m: Message | None) -> str | None:
    """B4: why the message cannot be accepted (ACK AE text), None when it is valid."""
    if m is None:
        return "Pesan tanpa segmen MSH"
    if not m.control_id:
        return "Pesan tidak memiliki MSH-10"
    if m.message_type != "ORU^R01":
        return "Jenis pesan bukan ORU^R01"
    return None


_TS = re.compile(r"^(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?(?:\.\d+)?([+-]\d{4})?$")


def hl7_time(value: str, local: tzinfo, ignore_offset: bool = False) -> datetime | None:
    """HL7 TS to UTC. Without an offset the monitor clock is local time of the vessel (`local`).
    `ignore_offset`: the monitor's own offset is wrong (Contec CMS sends +0800 on a WIB vessel):
    read the wall clock as vessel local time."""
    m = _TS.match(value.strip())
    if not m:
        return None
    y, mo, d, h, mi, s, off = m.groups()
    tz: tzinfo = local
    if off and not ignore_offset:
        sign = -1 if off[0] == "-" else 1
        tz = timezone(sign * timedelta(hours=int(off[1:3]), minutes=int(off[3:5])))
    try:
        at = datetime(int(y), int(mo), int(d), int(h or 0), int(mi or 0), int(s or 0), tzinfo=tz)
    except ValueError:
        return None
    return at.astimezone(UTC)


def ack(code: str, m: Message | None, ack_id: str, text: str = "") -> bytes:
    """Framed ACK as in the spec: MSA-2 = original MSH-10, MSA-3 = reason, ERR on AE."""
    trigger = m.message_type.split("^")[1] if m and "^" in m.message_type else ""
    msh = "|".join([
        "MSH", "^~\\&", "MEDSA_GW", "MEDSA", m.model if m else "", m.device_id if m else "",
        datetime.now(UTC).strftime("%Y%m%d%H%M%S+0000"), "", f"ACK^{trigger}" if trigger else "ACK",
        ack_id, (m.processing_id if m else "") or "P", (m.version if m else "") or "2.3.1",
    ])  # fmt: skip
    msa = ["MSA", code, m.control_id if m else ""] + (
        [re.sub(r"[|\r\n]", " ", text)] if text else []
    )
    segs = [msh, "|".join(msa)]
    if code == "AE":
        segs.append("ERR|^^^207&Application internal error&HL70357")
    return START + ("\r".join(segs) + "\r").encode() + END
