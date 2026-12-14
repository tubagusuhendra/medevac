"""Contec gateway side of the API (docs/specs/GATEWAY_CONTEC.md): the registry the gateway caches
(B2, B5-B7, B10) and the ingest of one parsed message (C1-C8). Values are never logged (rule 5)."""

import uuid
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from ipaddress import IPv4Address, IPv6Address

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.models.access import Device, DeviceAssignment, Vessel
from app.models.cases import (
    GatewayDevice,
    GatewayVessel,
    IngestEvent,
    MeasureCodeMap,
    MonitorReading,
    MonitorSession,
    MonitorWaveform,
    RefCode,
)


@dataclass(frozen=True)
class Registry:
    vessels: list[tuple[str, str, list[str]]]  # code, timezone, public IPs
    devices: list[tuple[str, str, str, int]]  # MSH-4, model, current vessel code, max msg/min
    codes: list[MeasureCodeMap]


def registry(db: Session, now: datetime) -> Registry:
    """Active gateway vessels and monitors; a monitor counts only while placed on an active one."""
    gvs = db.scalars(select(GatewayVessel).where(GatewayVessel.status == "ACTIVE")).all()
    vessels = [
        (g.vessel.code, g.vessel.timezone, sorted(str(i.ip) for i in g.ips))
        for g in gvs
        if g.vessel.active
    ]
    rows = db.execute(
        select(Device.external_id, Device.model, Vessel.code, GatewayDevice.max_msg_per_min)
        .join(GatewayDevice, GatewayDevice.device_id == Device.id)
        .join(DeviceAssignment, DeviceAssignment.device_id == Device.id)
        .join(Vessel, Vessel.id == DeviceAssignment.vessel_id)
        .join(GatewayVessel, GatewayVessel.vessel_id == Vessel.id)
        .where(
            GatewayDevice.status == "ACTIVE",
            GatewayVessel.status == "ACTIVE",  # MON-24: nothing from an inactive vessel, any mode
            Vessel.active.is_(True),
            DeviceAssignment.installed_at <= now,
            DeviceAssignment.removed_at.is_(None) | (DeviceAssignment.removed_at > now),
        )
        .order_by(Device.external_id)
    ).all()
    codes = list(db.scalars(select(MeasureCodeMap).order_by(MeasureCodeMap.source_code)))
    return Registry(sorted(vessels), [(r[0], r[1], r[2], r[3]) for r in rows], codes)


@dataclass(frozen=True)
class Reading:
    measure_code: str
    value: Decimal
    unit: str | None
    measured_at: datetime


@dataclass(frozen=True)
class Waveform:
    channel: str
    label: str
    measured_at: datetime
    data: bytes  # raw 8-bit samples; clinical data, never logged


@dataclass(frozen=True)
class Message:
    source: str
    gateway_id: str
    sender_ip: IPv4Address | IPv6Address
    vessel_code: str
    device_external_id: str
    source_event_id: str
    hl7_version: str | None
    sent_at: datetime | None
    received_at: datetime
    readings: list[Reading]
    unmapped_codes: list[str]
    unmapped: list[dict[str, str]]
    waveforms: list[Waveform]
    raw_ref: str | None
    raw_sha256: str | None


@dataclass(frozen=True)
class Stored:
    ingest_event_id: uuid.UUID
    duplicate: bool
    readings_stored: int
    device_assignment_id: uuid.UUID | None
    active_monitor_session_id: uuid.UUID | None


def ingest(db: Session, m: Message) -> Stored:
    """C2-C8: dedup on (device, MSH-10), placement at measured time, staging rows. One commit."""
    device = db.scalar(
        select(Device)
        .join(GatewayDevice, GatewayDevice.device_id == Device.id)
        .where(Device.external_id == m.device_external_id, GatewayDevice.status == "ACTIVE")
    )
    if device is None:
        raise AppError(422, "DEVICE_UNKNOWN", "Monitor tidak terdaftar di gateway")
    old = db.scalar(
        select(IngestEvent.id).where(
            IngestEvent.device_id == device.id, IngestEvent.source_event_id == m.source_event_id
        )
    )
    if old is not None:
        return Stored(old, True, 0, None, None)
    unknown = sorted({r.measure_code for r in m.readings} - _measure_codes(db))
    if unknown:
        raise AppError(422, "VALIDATION_ERROR", f"Kode ukur tidak dikenal: {', '.join(unknown)}")
    # C4: the placement valid at each measured time, not at receipt (late messages, moved monitors).
    # A reading measured outside the placement (e.g. an old NIBP time in OBX-14) is skipped and
    # noted for the review; the message is refused only when none of its readings fits.
    placements: dict[datetime, uuid.UUID] = {}
    for at in {r.measured_at for r in m.readings}:
        p = _placement(db, device.id, at)
        if p is not None and p[1] == m.vessel_code:
            placements[at] = p[0]
    if m.readings and not placements:
        raise AppError(422, "DEVICE_VESSEL_MISMATCH",
                       "Monitor tidak terpasang di kapal pengirim pada waktu ukur")  # fmt: skip
    skipped = [r for r in m.readings if r.measured_at not in placements]
    readings = [r for r in m.readings if r.measured_at in placements]
    notes = [
        {"code": r.measure_code, "name": f"waktu ukur {r.measured_at:%Y-%m-%d %H:%M} UTC",
         "unit": r.unit or "", "type": "SKIPPED"}
        for r in skipped
    ]  # fmt: skip
    if notes:
        # MON-25: the monitor repeats its last NIBP in every message; note it once, not per message.
        # shortcut: compares with the device's previous event only, enough for a steady repeat.
        last = db.scalar(
            select(IngestEvent.unmapped)
            .where(IngestEvent.device_id == device.id)
            .order_by(IngestEvent.received_at.desc())
            .limit(1)
        )
        notes = [n for n in notes if n not in (last or [])]
    unmapped = m.unmapped + notes
    skew = int((m.sent_at - m.received_at).total_seconds()) if m.sent_at else None
    event_id = db.scalar(
        pg_insert(IngestEvent)
        .values(
            source=m.source, device_id=device.id, source_event_id=m.source_event_id,
            gateway_id=m.gateway_id, sender_ip=m.sender_ip, hl7_version=m.hl7_version,
            sent_at=m.sent_at, received_at=m.received_at, clock_skew_seconds=skew,
            unmapped_codes=m.unmapped_codes, unmapped=unmapped, raw_ref=m.raw_ref,
            raw_sha256=m.raw_sha256,
        )
        .on_conflict_do_nothing(index_elements=["device_id", "source_event_id"])
        .returning(IngestEvent.id)
    )  # fmt: skip
    if event_id is None:  # the same message raced in from a parallel request
        db.rollback()
        return ingest(db, m)
    stored = 0
    if readings:
        rows = [
            {
                "device_id": device.id,
                "device_assignment_id": placements[r.measured_at],
                "source_event_id": m.source_event_id,
                "measure_code": r.measure_code,
                "value": r.value,
                "unit": r.unit,
                "measured_at": r.measured_at,
                "ingest_event_id": event_id,
            }  # fmt: skip
            for r in readings
        ]
        stmt = pg_insert(MonitorReading).values(rows).on_conflict_do_nothing()
        stored = len(db.execute(stmt.returning(MonitorReading.id)).all())
    if m.waveforms:
        # Packets outside the monitor's placement are dropped like readings (no note: bulk data).
        # One lookup per distinct measured_at: all 14 channels of a message share the same second.
        on_vessel: dict[datetime, bool] = {}
        for at in {w.measured_at for w in m.waveforms}:
            pl = _placement(db, device.id, at)
            on_vessel[at] = pl is not None and pl[1] == m.vessel_code
        fits = [w for w in m.waveforms if on_vessel[w.measured_at]]
        if fits:
            db.execute(
                pg_insert(MonitorWaveform)
                .values(
                    [
                        {
                            "device_id": device.id,
                            "ingest_event_id": event_id,
                            "source_event_id": m.source_event_id,
                            "channel": w.channel,
                            "label": w.label,
                            "measured_at": w.measured_at,
                            "received_at": m.received_at,  # gateway receive time: live window
                            "data": w.data,
                        }
                        for w in fits
                    ]
                )
                .on_conflict_do_nothing()
            )
    session_id = db.scalar(
        select(MonitorSession.id).where(
            MonitorSession.device_id == device.id, MonitorSession.ended_at.is_(None)
        )
    )
    db.commit()
    # shortcut: C6 notification to Assessment / Detail Kasus is the screens' polling (5-10 s,
    # spec "Pembaruan layar"); push via SSE when the outbox delivery exists.
    latest = max(placements, default=None)
    return Stored(event_id, False, stored, placements[latest] if latest else None, session_id)


def _placement(db: Session, device_id: uuid.UUID, at: datetime) -> tuple[uuid.UUID, str] | None:
    row = db.execute(
        select(DeviceAssignment.id, Vessel.code)
        .join(Vessel, Vessel.id == DeviceAssignment.vessel_id)
        .where(
            DeviceAssignment.device_id == device_id,
            DeviceAssignment.installed_at <= at,
            DeviceAssignment.removed_at.is_(None) | (DeviceAssignment.removed_at > at),
        )
    ).first()
    return (row[0], row[1]) if row else None


def _measure_codes(db: Session) -> set[str]:
    return set(
        db.scalars(select(RefCode.code).where(RefCode.code_group == "MEASURE", RefCode.active))
    )
