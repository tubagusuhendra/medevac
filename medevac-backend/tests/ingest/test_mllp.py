"""MLLP framing, MSH header and ACK (docs/INGEST_GATEWAY.md §9 Unit). Synthetic messages only."""

import asyncio

import pytest

from app.ingest.mllp import END, START, FrameTooLarge, ack, parse_header, read_frame

MSG = "MSH|^~\\&|CONTEC|BED1|||20261210100000||ORU^R01|CONTEC1-9999|P|2.4\rPV1||I|^^100\r"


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
    m = MSG.encode()
    assert frames(START + m + END + b"\n" + START + m + END) == [m, m]


def test_partial_frame_at_eof_is_dropped() -> None:
    assert frames(START + MSG.encode()) == []


def test_frame_over_limit() -> None:
    with pytest.raises(FrameTooLarge):
        frames(START + b"x" * 2000 + END, limit=1024)


def test_header_fields() -> None:
    h = parse_header(MSG)
    assert h is not None
    assert (h.source_ref, h.control_id, h.version) == ("CONTEC^BED1", "CONTEC1-9999", "2.4")


@pytest.mark.parametrize("bad", ["", "PID|1", "MSH|^~\\&|A|B|||t||ORU^R01||P|2.4", "MSH"])
def test_header_unusable(bad: str) -> None:
    assert parse_header(bad) is None


def test_ack_echoes_control_id() -> None:
    raw = ack("AA", parse_header(MSG), "ACK1")
    assert raw.startswith(START) and raw.endswith(END)
    msh, msa = raw[1:-2].decode().strip("\r").split("\r")
    assert msa == "MSA|AA|CONTEC1-9999"
    f = msh.split("|")
    assert (f[4], f[5], f[8], f[9], f[11]) == ("CONTEC", "BED1", "ACK^R01^ACK", "ACK1", "2.4")


def test_ack_without_header() -> None:
    assert ack("AE", None, "ACK2").endswith(b"MSA|AE|\r" + END)
