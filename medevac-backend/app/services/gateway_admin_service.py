"""Admin side of the Contec gateway (docs/specs/GATEWAY_CONTEC.md A3, A4, A6, "Tinjauan data
perangkat"): vessel IPs, monitor status, code map, and a metadata-only review of what came in.
One transaction per write with an audit row (rule 7). Admin never sees vital values (rule 3)."""

import uuid
from dataclasses import dataclass
from datetime import datetime
from ipaddress import IPv4Address, IPv6Address, ip_address

from sqlalchemy import String, cast, delete, func, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth.deps import Principal
from app.core.errors import AppError
from app.core.response import ErrorDetail
from app.models.access import Device, Vessel
from app.models.cases import (
    GatewayDevice,
    GatewayRejection,
    GatewayVessel,
    GatewayVesselIp,
    IngestEvent,
    MeasureCodeMap,
    MonitorReading,
    RefCode,
)
from app.repositories import access as access_repo


def _audit(
    db: Session, p: Principal, action: str, entity: str, id_: object, **details: object
) -> None:
    access_repo.add_audit(
        db, action, actor_id=p.user.id, ctx_scope_id=p.scope.id if p.scope else None,
        entity_type=entity, entity_id=id_ if isinstance(id_, uuid.UUID) else None,
        details={"key": str(id_), **details} if not isinstance(id_, uuid.UUID) else details,
    )  # fmt: skip


def _invalid(field: str, message: str) -> AppError:
    return AppError(
        422, "VALIDATION_ERROR", "Input tidak valid", [ErrorDetail(field=field, message=message)]
    )


# ---------------------------------------------------------------- vessels + IPs


@dataclass(frozen=True)
class VesselRow:
    vessel: Vessel
    status: str | None  # None = not registered at the gateway
    ips: list[str]


def list_vessels(db: Session) -> list[VesselRow]:
    gvs = {g.vessel_id: g for g in db.scalars(select(GatewayVessel))}
    out = []
    for v in db.scalars(select(Vessel).order_by(Vessel.code)):
        g = gvs.get(v.id)
        out.append(
            VesselRow(v, g.status if g else None, sorted(str(i.ip) for i in g.ips) if g else [])
        )
    return out


def parse_ips(ips: list[str], status: str) -> list[IPv4Address | IPv6Address]:
    """Static public IPs of a gateway vessel; raises VALIDATION_ERROR on the first bad one."""
    parsed: list[IPv4Address | IPv6Address] = []
    for i, raw in enumerate(ips):
        try:
            a = ip_address(raw.strip())
        except ValueError as e:
            raise _invalid(f"ips.{i}", f"IP tidak valid: {raw}") from e
        if a.is_private or a.is_loopback or a.is_unspecified or a.is_multicast:
            # shortcut: TEST-NET documentation ranges pass (synthetic staging data uses them).
            raise _invalid(f"ips.{i}", f"Bukan IP publik: {raw}")
        parsed.append(a)
    if len(set(parsed)) != len(parsed):
        raise _invalid("ips", "IP ganda")
    if status == "ACTIVE" and not parsed:
        raise _invalid("ips", "Kapal aktif butuh minimal satu IP publik")
    return parsed


def set_vessel(
    db: Session, p: Principal, vessel_id: uuid.UUID, status: str, ips: list[str]
) -> VesselRow:
    """Register or update a vessel at the gateway; `ips` replaces the list (static public IPs)."""
    save_vessel(db, p, vessel_id, status, ips)
    db.commit()
    db.expire_all()
    return next(r for r in list_vessels(db) if r.vessel.id == vessel_id)


def save_vessel(
    db: Session, p: Principal, vessel_id: uuid.UUID, status: str, ips: list[str]
) -> None:
    """set_vessel without the commit (also used by the master-data import)."""
    vessel = db.get(Vessel, vessel_id)
    if vessel is None:
        raise AppError(404, "NOT_FOUND", "Kapal tidak ditemukan")
    parsed = parse_ips(ips, status)
    db.execute(
        pg_insert(GatewayVessel).values(vessel_id=vessel_id, status=status, updated_by=p.user.id)
        .on_conflict_do_update(index_elements=["vessel_id"], set_={
            "status": status, "updated_by": p.user.id, "updated_at": func.now()})
    )  # fmt: skip
    db.execute(delete(GatewayVesselIp).where(GatewayVesselIp.vessel_id == vessel_id))
    db.add_all(GatewayVesselIp(ip=a, vessel_id=vessel_id) for a in parsed)
    try:
        db.flush()
    except IntegrityError as e:  # PK on ip: the address belongs to another vessel
        raise AppError(409, "CONFLICT", "IP sudah dipakai kapal lain") from e
    _audit(
        db,
        p,
        "GATEWAY_VESSEL_SET",
        "vessel",
        vessel_id,
        status=status,
        ips=[str(a) for a in parsed],
    )


# ---------------------------------------------------------------- monitors


def device_gateway(db: Session, device_ids: list[uuid.UUID]) -> dict[uuid.UUID, GatewayDevice]:
    rows = db.scalars(select(GatewayDevice).where(GatewayDevice.device_id.in_(device_ids)))
    return {g.device_id: g for g in rows}


def set_device(
    db: Session, p: Principal, device_id: uuid.UUID, status: str, max_per_min: int
) -> Device:
    device = save_device(db, p, device_id, status, max_per_min)
    db.commit()
    return device


def save_device(
    db: Session, p: Principal, device_id: uuid.UUID, status: str, max_per_min: int
) -> Device:
    """set_device without the commit (also used by the master-data import)."""
    device = db.get(Device, device_id)
    if device is None:
        raise AppError(404, "NOT_FOUND", "Perangkat tidak ditemukan")
    if device.type != "MONITOR":
        raise _invalid("device_id", "Hanya patient monitor yang lewat gateway Contec")
    db.execute(
        pg_insert(GatewayDevice)
        .values(device_id=device_id, status=status, max_msg_per_min=max_per_min,
                updated_by=p.user.id)
        .on_conflict_do_update(index_elements=["device_id"], set_={
            "status": status, "max_msg_per_min": max_per_min, "updated_by": p.user.id,
            "updated_at": func.now()})
    )  # fmt: skip
    _audit(
        db, p, "GATEWAY_DEVICE_SET", "device", device_id, status=status, max_msg_per_min=max_per_min
    )
    return device


# ---------------------------------------------------------------- code map


def list_codes(db: Session) -> list[MeasureCodeMap]:
    return list(
        db.scalars(
            select(MeasureCodeMap).order_by(MeasureCodeMap.source, MeasureCodeMap.source_code)
        )
    )


def set_code(
    db: Session, p: Principal, source_code: str, measure_code: str, unit: str
) -> MeasureCodeMap:
    save_code(db, p, source_code, measure_code, unit)
    db.commit()
    row = db.get(MeasureCodeMap, ("CONTEC_HL7", source_code), populate_existing=True)
    assert row is not None
    return row


def save_code(db: Session, p: Principal, source_code: str, measure_code: str, unit: str) -> None:
    """set_code without the commit (also used by the master-data import)."""
    known = db.scalar(
        select(RefCode.code).where(
            RefCode.code_group == "MEASURE", RefCode.code == measure_code, RefCode.active
        )
    )
    if known is None:
        raise _invalid("measure_code", f"Kode ukur tidak dikenal: {measure_code}")
    # Two Contec codes on one measure would race for the same monitor_readings row (unique per
    # message + measure): the stored value would be whichever came first, e.g. PVC as heart rate.
    taken = db.scalar(
        select(MeasureCodeMap.source_code).where(
            MeasureCodeMap.source == "CONTEC_HL7",
            MeasureCodeMap.measure_code == measure_code,
            MeasureCodeMap.source_code != source_code,
        )
    )
    if taken is not None:
        msg = f"{measure_code} sudah dipetakan dari kode {taken}; hapus pemetaan itu dulu"
        raise AppError(409, "CONFLICT", msg)
    db.execute(
        pg_insert(MeasureCodeMap)
        .values(source="CONTEC_HL7", source_code=source_code, measure_code=measure_code, unit=unit)
        .on_conflict_do_update(index_elements=["source", "source_code"],
                               set_={"measure_code": measure_code, "unit": unit})
    )  # fmt: skip
    _audit(
        db,
        p,
        "MEASURE_CODE_SET",
        "measure_code_map",
        source_code,
        measure_code=measure_code,
        unit=unit,
    )


def delete_code(db: Session, p: Principal, source_code: str) -> None:
    n = db.execute(
        delete(MeasureCodeMap).where(
            MeasureCodeMap.source == "CONTEC_HL7", MeasureCodeMap.source_code == source_code
        )
    ).rowcount  # type: ignore[attr-defined]
    if not n:
        raise AppError(404, "NOT_FOUND", "Pemetaan kode tidak ditemukan")
    _audit(db, p, "MEASURE_CODE_DELETED", "measure_code_map", source_code)
    db.commit()


# ---------------------------------------------------------------- review (metadata only)


@dataclass(frozen=True)
class ReviewItem:
    kind: str  # ACCEPTED, UNKNOWN_DEVICE, DEVICE_IP_MISMATCH
    received_at: datetime
    device_external_id: str
    source_event_id: str
    sender_ip: str
    vessel_code: str | None
    readings: int | None
    unmapped_codes: list[str]
    unmapped: list[dict[str, str]]
    clock_skew_seconds: int | None


def review(
    db: Session, limit: int, q: str | None = None, kind: str | None = None
) -> tuple[list[ReviewItem], int]:
    """Newest first: accepted messages (count of values, never the values) and gateway refusals.
    `q` matches monitor, message id, sender IP or unmapped code; `kind` = ACCEPTED, UNMAPPED
    (accepted with unknown codes) or REJECTED. Returns (newest `limit` rows, total matching)."""
    like = q.strip() if q and q.strip() else None  # MON-31: icontains escapes % and _
    n = (
        select(func.count())
        .where(MonitorReading.ingest_event_id == IngestEvent.id)
        .scalar_subquery()
    )
    acc_where = []
    if like:
        acc_where.append(or_(
            Device.external_id.icontains(like, autoescape=True),
            IngestEvent.source_event_id.icontains(like, autoescape=True),
            cast(IngestEvent.sender_ip, String).icontains(like, autoescape=True),
            func.array_to_string(IngestEvent.unmapped_codes, " ").icontains(like, autoescape=True),
        ))  # fmt: skip
    if kind == "UNMAPPED":
        acc_where.append(func.cardinality(IngestEvent.unmapped_codes) > 0)
    rej_where = []
    if like:
        rej_where.append(or_(
            GatewayRejection.device_external_id.icontains(like, autoescape=True),
            GatewayRejection.source_event_id.icontains(like, autoescape=True),
            cast(GatewayRejection.sender_ip, String).icontains(like, autoescape=True),
            GatewayRejection.vessel_code.icontains(like, autoescape=True),
        ))  # fmt: skip
    want_acc, want_rej = kind != "REJECTED", kind in (None, "REJECTED")
    items: list[ReviewItem] = []
    total = 0
    if want_acc:
        base = (
            select(IngestEvent).join(Device, Device.id == IngestEvent.device_id).where(*acc_where)
        )
        total += db.scalar(select(func.count()).select_from(base.subquery())) or 0
        acc = db.execute(
            base.add_columns(Device.external_id, n)
            .order_by(IngestEvent.received_at.desc()).limit(limit)
        ).all()  # fmt: skip
        items += [
            ReviewItem("ACCEPTED", e.received_at, ext, e.source_event_id, str(e.sender_ip), None,
                       cnt, list(e.unmapped_codes), list(e.unmapped), e.clock_skew_seconds)
            for e, ext, cnt in acc
        ]  # fmt: skip
    if want_rej:
        total += (
            db.scalar(select(func.count()).select_from(GatewayRejection).where(*rej_where)) or 0
        )
        rej = db.scalars(
            select(GatewayRejection).where(*rej_where)
            .order_by(GatewayRejection.received_at.desc()).limit(limit)
        )  # fmt: skip
        items += [
            ReviewItem(r.reason, r.received_at, r.device_external_id, r.source_event_id,
                       str(r.sender_ip), r.vessel_code, None, [], [], None)
            for r in rej
        ]  # fmt: skip
    items.sort(key=lambda i: i.received_at, reverse=True)
    return items[:limit], total


def add_rejection(
    db: Session, gateway_id: str, reason: str, device_external_id: str, source_event_id: str,
    sender_ip: IPv4Address | IPv6Address, vessel_code: str | None, received_at: datetime,
) -> None:  # fmt: skip
    """Gateway report (B5, B6); a resent refusal stays one row."""
    db.execute(
        pg_insert(GatewayRejection).values(
            gateway_id=gateway_id, reason=reason, device_external_id=device_external_id,
            source_event_id=source_event_id, sender_ip=sender_ip, vessel_code=vessel_code,
            received_at=received_at,
        ).on_conflict_do_nothing()
    )  # fmt: skip
    db.commit()
