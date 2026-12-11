"""MLLP framing, HL7 parsing, time conversion and ACK (GATEWAY_CONTEC.md B3, B4, B10, contoh 1-2).
Synthetic messages only."""

import asyncio
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

import pytest

from gateway.mllp import END, START, FrameTooLarge, ack, hl7_time, parse, problem, read_frame

# The spec's example message (contoh 1).
SPEC = (
    "MSH|^~\\&|CMS8000|CMS-7Q2281|MEDSA_GW|MEDSA|20261211131402||ORU^R01|MSG-7Q2281-000184|P|2.3.1\r"
    "PID|||||^^||||||||||\rPV1||I|BED1\rOBR|1||||||20261211131400\r"
    "OBX|1|NM|8867-4^Heart rate^LN||112|/min|||||F|||20261211131400\r"
    "OBX|3|NM|8480-6^NIBP systolic^LN||108|mmHg|||||F|||20261211131200\r"
)
WIB = ZoneInfo("Asia/Jakarta")


def frames(data: bytes, limit: int = 1024) -> list[bytes | None]:
    async def run() -> list[bytes | None]:
        r = asyncio.StreamReader(limit=limit)
        r.feed_data(data)
        r.feed_eof()
        out: list[bytes | None] = []
        while (f := await read_frame(r)) is not None:
            out.append(f)
        return out

    return asyncio.run(run())


def test_frames_split_and_noise_dropped() -> None:
    m = SPEC.encode()
    assert frames(START + m + END + b"\n" + START + m + END) == [m, m]


def test_partial_frame_at_eof_is_dropped() -> None:
    assert frames(START + SPEC.encode()) == []


def test_frame_over_limit() -> None:
    with pytest.raises(FrameTooLarge):
        frames(START + b"x" * 2000 + END, limit=1024)


def test_parse_spec_example() -> None:
    m = parse(SPEC)
    assert m is not None and problem(m) is None
    assert (m.model, m.device_id, m.sent, m.message_type, m.control_id, m.version) == (
        "CMS8000",
        "CMS-7Q2281",
        "20261211131402",
        "ORU^R01",
        "MSG-7Q2281-000184",
        "2.3.1",
    )
    assert [(o.code, o.value, o.unit, o.status, o.observed) for o in m.obx] == [
        ("8867-4", "112", "/min", "F", "20261211131400"),
        ("8480-6", "108", "mmHg", "F", "20261211131200"),
    ]


@pytest.mark.parametrize(
    ("raw", "why"),
    [
        ("PID|1", "Pesan tanpa segmen MSH"),
        (SPEC.replace("MSG-7Q2281-000184", ""), "Pesan tidak memiliki MSH-10"),
        (SPEC.replace("ORU^R01", "ADT^A01"), "Jenis pesan bukan ORU^R01"),
    ],
)
def test_problem(raw: str, why: str) -> None:
    assert problem(parse(raw)) == why


def test_hl7_time_local_and_offset() -> None:
    assert hl7_time("20261211131400", WIB) == datetime(2026, 12, 11, 6, 14, tzinfo=UTC)
    assert hl7_time("20261211131400+0800", WIB) == datetime(2026, 12, 11, 5, 14, tzinfo=UTC)
    assert hl7_time("202612111314", WIB) == datetime(2026, 12, 11, 6, 14, tzinfo=UTC)
    assert hl7_time("", WIB) is None and hl7_time("20261341", WIB) is None


def test_ack_aa_like_spec() -> None:
    raw = ack("AA", parse(SPEC), "ACK-1")
    msh, msa = raw[1:-2].decode().strip("\r").split("\r")
    f = msh.split("|")
    assert (f[2], f[3], f[4], f[5], f[8], f[9], f[11]) == (
        "MEDSA_GW", "MEDSA", "CMS8000", "CMS-7Q2281", "ACK^R01", "ACK-1", "2.3.1")  # fmt: skip
    assert msa == "MSA|AA|MSG-7Q2281-000184"


def test_ack_ae_has_reason_and_err() -> None:
    m = parse(SPEC.replace("MSG-7Q2281-000184", ""))
    segs = ack("AE", m, "ACK-2", problem(m) or "")[1:-2].decode().strip("\r").split("\r")
    assert segs[1] == "MSA|AE||Pesan tidak memiliki MSH-10"
    assert segs[2] == "ERR|^^^207&Application internal error&HL70357"


def test_ack_ar_reason_without_err() -> None:
    segs = ack("AR", parse(SPEC), "ACK-3", "Perangkat tidak terdaftar untuk IP pengirim")
    lines = segs[1:-2].decode().strip("\r").split("\r")
    assert lines[1:] == ["MSA|AR|MSG-7Q2281-000184|Perangkat tidak terdaftar untuk IP pengirim"]
