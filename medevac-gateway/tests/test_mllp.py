"""MLLP framing, HL7 parsing, time conversion and ACK (GATEWAY_CONTEC.md B3, B4, B10, contoh 1-2).
Synthetic messages only."""

import asyncio
from datetime import UTC, datetime
from typing import Any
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


# Shape of a real Contec CMS capture (values synthetic, waveform shortened): MSH-3/4 empty,
# MSH-10 reused, OBX-3 Contec codes, OBX-6 `id^text`.
CONTEC = (
    "MSH|^~\\&|||||20261212173137.89+0800||ORU^R01^ORU_R01|CONTEC1-9999|P|2.4||||||UNICODE UTF-8\r"
    "PID||||||||M\rPV1||I|^^100\rOBR|||||||20261212173137\r"
    "OBX||NM|1^HR|2|80|16^bpm|120\\S\\50||||F\r"
    "OBX||NM|4^ST-1|2|327.67|9^mV|0.2\\S\\-0.2||||F\r"
    "OBX||ST|1^?||fX19fX19gA==||51\\S\\4||||F\r"
)


def test_unreadable_unit_is_empty() -> None:  # MON-27: Contec sends °C as `?`
    raw = CONTEC.replace("OBX||NM|1^HR|2|80|16^bpm|", "OBX||NM|21^T1|2|36.5|13^?|")
    m = parse(raw.replace("9^mV", "\ufffd"))
    assert m is not None
    assert [o.unit for o in m.obx][:2] == ["", ""]

def test_parse_contec_capture() -> None:
    m = parse(CONTEC)
    assert m is not None and problem(m) is None
    assert (m.device_id, m.control_id, m.event_id, m.message_type, m.version) == (
        "CONTEC1", "CONTEC1-9999", "CONTEC1-9999@20261212173137.89+0800", "ORU^R01", "2.4",
    )  # fmt: skip
    assert [(o.code, o.value, o.unit) for o in m.obx][:2] == [
        ("1", "80", "bpm"),
        ("4", "327.67", "mV"),
    ]
    assert [o.name for o in m.obx] == ["HR", "ST-1", "?"]
    other = parse(CONTEC.replace("173137.89", "173138.90"))
    assert other is not None and other.event_id != m.event_id  # next message is not a duplicate
    assert hl7_time(m.sent, WIB) == datetime(2026, 12, 12, 9, 31, 37, tzinfo=UTC)
    s = parse(SPEC)
    assert s is not None and s.event_id == s.control_id  # spec monitors unchanged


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


def test_api_error_keeps_code_and_fields_not_messages() -> None:
    import io
    import json
    import urllib.error

    from gateway.listener import _api_error

    detail = {"field": "body.readings.0.value", "message": "echo 112"}
    body = {"error": {"code": "DEVICE_VESSEL_MISMATCH", "message": "echo 112", "details": [detail]}}

    def http(raw: bytes) -> urllib.error.HTTPError:
        return urllib.error.HTTPError("u", 422, "x", {}, io.BytesIO(raw))  # type: ignore[arg-type]

    assert _api_error(http(json.dumps(body).encode())) == {
        "api_code": "DEVICE_VESSEL_MISMATCH", "fields": ["body.readings.0.value"]}  # fmt: skip
    assert _api_error(http(b"<html>")) == {}


def test_ignore_device_offset_reads_wall_clock_as_vessel_time() -> None:
    wib = ZoneInfo("Asia/Jakarta")
    ts = "20261213141922.637+0800"  # real Contec stamp: 14.19 on a WIB vessel
    assert hl7_time(ts, wib) == datetime(
        2026, 12, 13, 6, 19, 22, tzinfo=UTC
    )  # trusts +0800: 1 h early
    assert hl7_time(ts, wib, ignore_offset=True) == datetime(2026, 12, 13, 7, 19, 22, tzinfo=UTC)


def test_contec_no_value_sentinel_is_dropped() -> None:
    from types import SimpleNamespace as N

    from gateway.listener import Registry, to_json
    from gateway.store import Row

    raw = (
        "MSH|^~\\&|||||20261213141922+0800||ORU^R01^ORU_R01|CONTEC1-9999|P|2.4\r"
        "OBR|||||||20261213141922\r"
        "OBX||NM|24^NIBP_S|2|32767|3^mmHg|160\\S\\90||||F\r"  # after power-on: no NIBP yet
        "OBX||NM|4^ST-1|2|327.67|9^mV|0.2\\S\\-0.2||||F\r"
        "OBX||NM|26^NIBP_D|2|80|3^mmHg|90\\S\\50||||F\r"
    )
    row = Row(1, "2026-12-13T07:19:24+00:00", "1.2.3.4", "VSL-1", "CONTEC1", "x", raw, "0" * 64, 0)
    cfg: Any = N(gateway_id="GW", ignore_device_offset=True)
    codes = {"24": ("BP_SYS", "mmHg"), "26": ("BP_DIA", "mmHg")}
    j = to_json(cfg, Registry({}, {"VSL-1": "Asia/Jakarta"}, {}, codes), row)
    assert [(r["measure_code"], r["value"]) for r in j["readings"]] == [("BP_DIA", "80")]
    assert j["unmapped_codes"] == []

def test_waveform_obx_goes_to_waveforms_not_unmapped() -> None:
    from types import SimpleNamespace as N

    from gateway.listener import Registry, to_json
    from gateway.store import Row

    raw = (
        "MSH|^~\\&|||||20261213141922+0800||ORU^R01^ORU_R01|CONTEC1-9999|P|2.4\r"
        "OBR|||||||20261213141922\r"
        "OBX||ST|15^Pleth||VlZWVVRTUlBOTEtJR0VDQT89Ojo5||||||F\r"  # real shape: 8-bit samples
        "OBX||ST|1^?||fX19fX19gA==||||||F\r"  # ECG candidate: same Base64 format, now a waveform
        "OBX||ST|16^ABP||not base64!||||||F\r"  # not Base64: never drawn, stays unmapped
        "OBX||NM|2^PVC||3|/min||||||F\r"  # code 2 as a number (PVC): not a waveform
        "OBX||ST|2^?||fX19fX19gA==||||||F\r"  # code 2 as ST: a waveform
    )
    row = Row(1, "2026-12-13T07:19:24+00:00", "1.2.3.4", "VSL-1", "CONTEC1", "x", raw, "0" * 64, 0)
    cfg: Any = N(gateway_id="GW", ignore_device_offset=True)
    j = to_json(cfg, Registry({}, {"VSL-1": "Asia/Jakarta"}, {}, {}), row)
    assert [(w["code"], w["name"]) for w in j["waveforms"]] == [
        ("15", "Pleth"),
        ("1", "?"),
        ("2", "?"),
    ]
    assert j["waveforms"][0]["measured_at"] == "2026-12-13T07:19:22+00:00"
    assert j["unmapped_codes"] == ["16", "2"]  # no waveform bytes in the unmapped detail
    assert "VlZW" not in str(j["unmapped"])

    # The API refuses a message with more than 20 waveforms, which would also lose its readings.
    many = raw.split("OBX")[0] + "".join(
        f"OBX||ST|{c}^?||fX19fX19gA==||||||F\r"
        for c in ("1", "2", "7", "9", "10", "11", "12", "13") * 4
    )
    row2 = Row(
        2, row.received_at, row.sender_ip, row.vessel_code, "CONTEC1", "y", many, "0" * 64, 0
    )
    j2 = to_json(cfg, Registry({}, {"VSL-1": "Asia/Jakarta"}, {}, {}), row2)
    assert len(j2["waveforms"]) == 20 and len(j2["unmapped_codes"]) > 0
