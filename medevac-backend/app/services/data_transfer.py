"""Master-data export/import per admin menu (docs/specs/DATA_EXPORT_IMPORT.md).

One workbook per menu: one sheet per table, natural keys instead of UUIDs, + `_manifest` (+ `_help`
in the template). Import = validate (dry-run) then apply. Both run the same row code: validation
happens inside a savepoint that is rolled back, so the preview sees exactly the rules and DB
constraints the apply will meet. Rows are upserted by natural key and never deleted (IMP-07).
Input rules are the screens' own Pydantic schemas and service checks, not a second rule set.
"""

import hashlib
import io
import json
import uuid
import zipfile
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any
from urllib.parse import urlparse

from openpyxl import Workbook, load_workbook
from pydantic import AwareDatetime, BaseModel, TypeAdapter, ValidationError
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.v1 import admin as admin_api
from app.api.v1 import gateway_admin as gw_api
from app.api.v1 import master as master_api
from app.auth.deps import Principal
from app.core import security
from app.core.config import settings
from app.core.errors import AppError
from app.models.access import (
    SYSTEM_USER_ID,
    AuditEvent,
    Device,
    DeviceAssignment,
    DoctorProfile,
    DutyShift,
    User,
    UserRoleScope,
    Vessel,
)
from app.models.cases import (
    GatewayDevice,
    GatewayVessel,
    MeasureCodeMap,
    RefCode,
    VesselContact,
)
from app.models.master import (
    AssetOperator,
    AssetOperatorContact,
    DataImport,
    ReferralFacility,
    ReferralFacilityContact,
    TransportAsset,
)
from app.repositories import access as access_repo
from app.repositories import master as master_repo
from app.services import admin_service, gateway_admin_service, master_service

SCHEMA_VERSION = 1
PREVIEW_TTL = timedelta(minutes=30)
MAX_UNZIPPED = 50_000_000  # zip bomb guard (IE-11)
LIST_SEP = ";"
Row = dict[str, Any]
Changes = dict[str, tuple[Any, Any]]
# save(): "NEW" | "CHANGED" | "SAME" and the changed fields (old, new)
Result = tuple[str, Changes]


@dataclass(frozen=True)
class Sheet:
    name: str
    cols: tuple[str, ...]
    key: tuple[str, ...]
    rows: Callable[[Session], list[Row]]
    save: Callable[[Session, Principal, Row], Result]
    notes: dict[str, str] = field(default_factory=dict)


class RowError(Exception):
    def __init__(self, column: str | None, message: str) -> None:
        super().__init__(message)
        self.column, self.message = column, message


def _iso(v: datetime | None) -> str | None:
    return v.astimezone(UTC).isoformat() if v else None


def _join(v: list[Any]) -> str:
    return LIST_SEP.join(str(x) for x in v)


def _split(v: Any) -> list[str]:
    return [x.strip() for x in str(v or "").split(LIST_SEP) if x.strip()]


def _valid[M: BaseModel](model: type[M], data: Row) -> M:
    return model.model_validate({k: v for k, v in data.items() if v is not None})


def _apply(
    db: Session, p: Principal, row: Any, entity: str, data: Row, *, audit_key: Any = None
) -> Result:
    """Create (row = model class) or update (row = instance) with an audit of field names."""
    if isinstance(row, type):
        obj = row(**data)
        if hasattr(obj, "updated_by"):
            obj.updated_by = p.user.id
        db.add(obj)
        db.flush()
        key = audit_key or getattr(obj, "id", None)
        master_service._audit(db, p, f"{entity.upper()}_CREATED", entity, key, sorted(data))
        return "NEW", {}
    changes = {k: (getattr(row, k), v) for k, v in data.items() if getattr(row, k) != v}
    for k, (_, v) in changes.items():
        setattr(row, k, v)
    if not changes:
        return "SAME", {}
    if hasattr(row, "updated_at"):
        row.updated_at = datetime.now(UTC)
    if hasattr(row, "updated_by"):
        row.updated_by = p.user.id
    db.flush()
    key = audit_key or getattr(row, "id", None)
    master_service._audit(db, p, f"{entity.upper()}_UPDATED", entity, key, sorted(changes))
    return "CHANGED", changes


def _one[M](db: Session, model: type[M], **by: Any) -> M | None:
    """Natural keys are matched case-insensitively for text (codes are upper-cased by the screen
    schemas, older rows may not be)."""
    where = [
        func.upper(getattr(model, k)) == v.upper() if isinstance(v, str) else getattr(model, k) == v
        for k, v in by.items()
    ]
    return db.scalars(select(model).where(*where)).first()


def _need[M](db: Session, model: type[M], label: str, menu: str, **by: Any) -> M:
    row = _one(db, model, **by)
    if row is None:
        shown = " ".join(str(v) for v in by.values())
        raise RowError(None, f"{label} {shown} belum ada; impor menu {menu} dulu")
    return row


def _vessel_id(db: Session, code: Any) -> uuid.UUID | None:
    return _need(db, Vessel, "Kapal", "Kapal", code=str(code)).id if code else None


def _device(db: Session, d: Row) -> Device:
    return _need(
        db,
        Device,
        "Perangkat",
        "Perangkat",
        vendor=str(d["vendor"]),
        external_id=str(d["external_id"]),
    )


def _user(db: Session, username: Any) -> User:
    return _need(db, User, "Pengguna", "Pengguna", username=str(username or "").lower())


def _code(db: Session, model: Any, code: Any, label: str, menu: str) -> Any:
    return _need(db, model, label, menu, code=str(code or "")).id


# ---------------------------------------------------------------- ref codes, vessels


def _ref_rows(db: Session) -> list[Row]:
    q = select(RefCode).order_by(RefCode.code_group, RefCode.sort_order, RefCode.code)
    return [
        {
            "code_group": r.code_group,
            "code": r.code,
            "label": r.label,
            "sort_order": r.sort_order,
            "active": r.active,
        }
        for r in db.scalars(q)
    ]


def _ref_save(db: Session, p: Principal, d: Row) -> Result:
    m = _valid(master_api.RefCodeCreateIn, d)
    old = db.get(RefCode, (m.code_group, m.code))
    data = m.model_dump()
    if old is None:
        return _apply(db, p, RefCode, "ref_code", data, audit_key=f"{m.code_group}/{m.code}")
    data = {k: data[k] for k in ("label", "sort_order", "active")}
    return _apply(db, p, old, "ref_code", data, audit_key=f"{m.code_group}/{m.code}")


def _vessel_rows(db: Session) -> list[Row]:
    return [
        {"code": v.code, "name": v.name, "timezone": v.timezone, "active": v.active}
        for v in db.scalars(select(Vessel).order_by(Vessel.code))
    ]


def _vessel_save(db: Session, p: Principal, d: Row) -> Result:
    m = _valid(master_api.VesselCreateIn, d)
    old = _one(db, Vessel, code=m.code)
    data = m.model_dump()
    return _apply(
        db,
        p,
        old or Vessel,
        "vessel",
        data if old is None else {k: data[k] for k in ("name", "timezone", "active")},
    )


def _contacts(
    db: Session, model: Any, parent: Any, fk: str, pcol: str, cols: tuple[str, ...]
) -> list[Row]:
    q = select(model, parent.code).join(parent, getattr(model, fk) == parent.id)
    q = q.order_by(parent.code, model.phone, model.created_at)
    return [{pcol: code, **{c: getattr(r, c) for c in cols}} for r, code in db.execute(q)]


def _contact_save(
    db: Session,
    p: Principal,
    d: Row,
    model: Any,
    parent: Any,
    fk: str,
    pcol: str,
    schema: type[BaseModel],
    entity: str,
    label: str,
    menu: str,
) -> Result:
    pid = _code(db, parent, d.get(pcol), label, menu)
    m = _valid(schema, d)
    data = {**m.model_dump(), "active": bool(d.get("active", True))}
    # DB has no unique (parent, phone): prefer the active row, then the oldest.
    old = db.scalars(
        select(model)
        .where(getattr(model, fk) == pid, model.phone == data["phone"])
        .order_by(model.active.desc(), model.created_at)
    ).first()
    if old is None:
        return _apply(db, p, model, entity, {**data, fk: pid}, audit_key=pid)
    return _apply(db, p, old, entity, data, audit_key=pid)


def _vessel_contact_save(db: Session, p: Principal, d: Row) -> Result:
    return _contact_save(
        db,
        p,
        d,
        VesselContact,
        Vessel,
        "vessel_id",
        "vessel_code",
        master_api.VesselContactIn,
        "vessel_contact",
        "Kapal",
        "Kapal",
    )


# ---------------------------------------------------------------- facilities, operators, assets

FAC_COLS = (
    "code",
    "name",
    "facility_type",
    "city",
    "address",
    "lat",
    "lon",
    "phone",
    "emergency_phone",
    "email",
    "has_emergency",
    "has_helipad",
    "capabilities",
    "active",
)


def _fac_rows(db: Session) -> list[Row]:
    out = []
    for f in db.scalars(select(ReferralFacility).order_by(ReferralFacility.code)):
        r = {c: getattr(f, c) for c in FAC_COLS}
        out.append({**r, "capabilities": _join(f.capabilities)})
    return out


def _fac_save(db: Session, p: Principal, d: Row) -> Result:
    m = _valid(master_api.FacilityCreateIn, {**d, "capabilities": _split(d.get("capabilities"))})
    data = m.fields()
    try:
        master_service.validate(db, ReferralFacility, data)
    except AppError as e:
        raise RowError(
            e.details[0].field if e.details else None,
            e.details[0].message if e.details else e.message,
        ) from e
    old = _one(db, ReferralFacility, code=m.code)
    if old is not None and sorted(old.capabilities) == data["capabilities"]:
        data["capabilities"] = old.capabilities  # same set in another order is not a change
    return _apply(
        db,
        p,
        old or ReferralFacility,
        "referral_facility",
        data if old else {"code": m.code, **data},
    )


def _fac_contact_save(db: Session, p: Principal, d: Row) -> Result:
    return _contact_save(
        db,
        p,
        d,
        ReferralFacilityContact,
        ReferralFacility,
        "facility_id",
        "facility_code",
        master_api.ContactIn,
        "referral_facility",
        "RS",
        "RS rujukan",
    )


def _op_rows(db: Session) -> list[Row]:
    return [
        {"code": o.code, "name": o.name, "active": o.active}
        for o in db.scalars(select(AssetOperator).order_by(AssetOperator.code))
    ]


def _op_save(db: Session, p: Principal, d: Row) -> Result:
    m = _valid(master_api.OperatorCreateIn, d)
    old = _one(db, AssetOperator, code=m.code)
    data = m.model_dump()
    return _apply(
        db,
        p,
        old or AssetOperator,
        "asset_operator",
        data if old is None else {"name": m.name, "active": m.active},
    )


def _op_contact_save(db: Session, p: Principal, d: Row) -> Result:
    return _contact_save(
        db,
        p,
        d,
        AssetOperatorContact,
        AssetOperator,
        "operator_id",
        "operator_code",
        master_api.ContactIn,
        "asset_operator",
        "Operator",
        "Operator aset",
    )


ASSET_COLS = (
    "registration",
    "operator_code",
    "mode",
    "home_base",
    "medical_level",
    "capacity",
    "range_nm",
    "night_capable",
    "active",
)


def _asset_rows(db: Session) -> list[Row]:
    return [
        {
            **{c: getattr(a, c) for c in ASSET_COLS if c != "operator_code"},
            "operator_code": a.operator.code,
        }
        for a in db.scalars(select(TransportAsset).order_by(TransportAsset.registration))
    ]


def _asset_save(db: Session, p: Principal, d: Row) -> Result:
    op = _code(db, AssetOperator, d.get("operator_code"), "Operator", "Operator aset")
    m = _valid(master_api.AssetCreateIn, {**d, "operator_id": op})
    old = _one(db, TransportAsset, registration=m.registration)
    data = m.model_dump()
    if old is not None:
        data.pop("registration")
    return _apply(db, p, old or TransportAsset, "transport_asset", data)


# ---------------------------------------------------------------- devices


def _device_rows(db: Session) -> list[Row]:
    q = select(Device).order_by(Device.vendor, Device.external_id)
    return [
        {"vendor": d.vendor, "external_id": d.external_id, "model": d.model, "type": d.type}
        for d in db.scalars(q)
    ]


def _device_save(db: Session, p: Principal, d: Row) -> Result:
    m = _valid(admin_api.DeviceCreateIn, d)
    old = _one(db, Device, vendor=m.vendor, external_id=m.external_id)
    if old is None:
        return _apply(db, p, Device, "device", m.model_dump())
    if old.type != m.type:
        raise RowError("type", "Jenis perangkat tidak bisa diubah")
    return _apply(db, p, old, "device", {"model": m.model})


def _placement_rows(db: Session) -> list[Row]:
    q = (
        select(DeviceAssignment, Device)
        .join(Device, Device.id == DeviceAssignment.device_id)
        .order_by(Device.vendor, Device.external_id, DeviceAssignment.installed_at)
    )
    return [
        {
            "vendor": dv.vendor,
            "external_id": dv.external_id,
            "installed_at": _iso(a.installed_at),
            "vessel_code": a.vessel.code,
            "removed_at": _iso(a.removed_at),
        }
        for a, dv in db.execute(q)
    ]


class _PlacementIn(BaseModel):
    installed_at: AwareDatetime
    removed_at: AwareDatetime | None = None


def _placement_save(db: Session, p: Principal, d: Row) -> Result:
    dev = _device(db, d)
    m = _valid(_PlacementIn, d)
    if m.removed_at is not None and m.removed_at <= m.installed_at:
        raise RowError("removed_at", "Waktu lepas harus setelah waktu pasang")
    vid = _vessel_id(db, d.get("vessel_code"))
    if vid is None:
        raise RowError("vessel_code", "Wajib diisi")
    old = _one(db, DeviceAssignment, device_id=dev.id, installed_at=m.installed_at)
    data = {"vessel_id": vid, "removed_at": m.removed_at}
    if old is None:
        admin_service._active_vessel(db, vid, "vessel_code")
        data |= {"device_id": dev.id, "installed_at": m.installed_at}
    return _apply(db, p, old or DeviceAssignment, "device_assignment", data, audit_key=dev.id)


# ---------------------------------------------------------------- users


def _user_rows(db: Session) -> list[Row]:
    q = select(User).where(User.id != SYSTEM_USER_ID).order_by(User.username)
    return [
        {
            "username": u.username,
            "full_name": u.full_name,
            "phone": u.phone,
            "is_active": u.is_active,
        }
        for u in db.scalars(q)
    ]


_username = TypeAdapter(admin_api.Username)


def _user_save(db: Session, p: Principal, d: Row) -> Result:
    username = _username.validate_python(d.get("username"))
    m = _valid(admin_api.UserIn, {k: d.get(k) for k in ("full_name", "phone", "is_active")})
    data = {"full_name": m.full_name, "phone": m.phone or None, "is_active": m.is_active}
    old = _one(db, User, username=username)
    if old is None:
        new = {
            **data,
            "username": username,
            "must_change_password": True,
            "password_hash": security.hash_password(settings.import_default_password),
        }
        db.add(user := User(**new))
        db.flush()
        master_service._audit(db, p, "USER_CREATED", "user", user.id, sorted(data) + ["username"])
        return "NEW", {}
    if old.id == p.user.id and not m.is_active:
        raise RowError("is_active", "Tidak bisa menonaktifkan akun sendiri")
    result = _apply(db, p, old, "user", data)
    if "is_active" in result[1] and not m.is_active:
        admin_service._end_sessions(db, old, datetime.now(UTC))  # IMP-13
    return result


def _scope_rows(db: Session) -> list[Row]:
    q = (
        select(UserRoleScope, User.username)
        .join(User, User.id == UserRoleScope.user_id)
        .where(User.id != SYSTEM_USER_ID)
        .order_by(User.username, UserRoleScope.role_code, UserRoleScope.starts_at)
    )
    return [
        {
            "username": u,
            "role_code": s.role_code,
            "vessel_code": s.vessel.code if s.vessel else None,
            "starts_at": _iso(s.starts_at),
            "ends_at": _iso(s.ends_at),
        }
        for s, u in db.execute(q)
    ]


def _scope_save(db: Session, p: Principal, d: Row) -> Result:
    user = _user(db, d.get("username"))
    vid = _vessel_id(db, d.get("vessel_code"))
    m = _valid(admin_api.ScopeIn, {**d, "vessel_id": vid})
    if m.starts_at is None:
        raise RowError("starts_at", "Wajib diisi (kunci baris)")
    old = _one(
        db,
        UserRoleScope,
        user_id=user.id,
        role_code=m.role_code,
        vessel_id=vid,
        starts_at=m.starts_at,
    )
    if old is None:
        admin_service._new_scope(db, user.id, m.role_code, vid, m.starts_at, m.ends_at)
        master_service._audit(db, p, "USER_SCOPE_ADDED", "user", user.id, ["scopes"])
        return "NEW", {}
    if old.ends_at == m.ends_at:
        return "SAME", {}
    if m.ends_at is not None and m.ends_at <= old.starts_at:
        raise RowError("ends_at", "Sampai harus setelah mulai")
    if m.role_code == "ADMIN":
        admin_service._keeps_admin(db, p, user.id, ending=old.id)
    changes: Changes = {"ends_at": (old.ends_at, m.ends_at)}
    old.ends_at = m.ends_at
    db.flush()
    admin_service._end_sessions(db, user, datetime.now(UTC))  # IMP-13
    master_service._audit(db, p, "USER_SCOPE_CHANGED", "user", user.id, ["scopes"])
    return "CHANGED", changes


def _doctor_rows(db: Session) -> list[Row]:
    q = (
        select(DoctorProfile, User.username)
        .join(User, User.id == DoctorProfile.user_id)
        .order_by(User.username)
    )
    return [{"username": u, "specialty": dp.specialty} for dp, u in db.execute(q)]


def _doctor_save(db: Session, p: Principal, d: Row) -> Result:
    user = _user(db, d.get("username"))
    specialty = (str(d["specialty"]).strip() or None) if d.get("specialty") is not None else None
    old = db.get(DoctorProfile, user.id)
    if old is None:
        has_role = _one(db, UserRoleScope, user_id=user.id, role_code="DOCTOR")
        if has_role is None:
            raise RowError("username", "Pengguna belum punya role DOCTOR (sheet user_scopes)")
        return _apply(
            db,
            p,
            DoctorProfile,
            "doctor_profile",
            {"user_id": user.id, "specialty": specialty},
            audit_key=user.id,
        )
    return _apply(db, p, old, "doctor_profile", {"specialty": specialty}, audit_key=user.id)


def _shift_rows(db: Session) -> list[Row]:
    q = select(DutyShift).order_by(DutyShift.starts_at, DutyShift.duty_type)
    return [
        {
            "username": s.doctor.username,
            "starts_at": _iso(s.starts_at),
            "duty_type": s.duty_type,
            "ends_at": _iso(s.ends_at),
            "vessel_code": s.vessel.code if s.vessel else None,
        }
        for s in db.scalars(q)
    ]


def _shift_save(db: Session, p: Principal, d: Row) -> Result:
    user = _user(db, d.get("username"))
    vid = _vessel_id(db, d.get("vessel_code"))
    m = _valid(admin_api.ShiftIn, {**d, "doctor_id": user.id, "vessel_id": vid})
    data = m.data()
    old = _one(db, DutyShift, doctor_id=user.id, starts_at=m.starts_at, duty_type=m.duty_type)
    if old is not None and old.ends_at == m.ends_at and old.vessel_id == vid:
        return "SAME", {}
    try:
        admin_service._check_shift(db, data)
    except AppError as e:
        raise RowError(None, e.details[0].message if e.details else e.message) from e
    if old is None:
        return _apply(db, p, DutyShift, "duty_shift", dict(data.__dict__))
    if old.ends_at <= datetime.now(UTC):
        raise RowError("ends_at", "Jadwal yang sudah lewat tidak bisa diubah")
    return _apply(db, p, old, "duty_shift", {"ends_at": m.ends_at, "vessel_id": vid})


# ---------------------------------------------------------------- Integrasi perangkat


def _gw_vessel_rows(db: Session) -> list[Row]:
    return [
        {"vessel_code": r.vessel.code, "status": r.status, "public_ips": _join(r.ips)}
        for r in gateway_admin_service.list_vessels(db)
        if r.status
    ]


def _gw_vessel_save(db: Session, p: Principal, d: Row) -> Result:
    vid = _vessel_id(db, d.get("vessel_code"))
    if vid is None:
        raise RowError("vessel_code", "Wajib diisi")
    m = _valid(
        gw_api.GatewayVesselIn, {"status": d.get("status"), "ips": _split(d.get("public_ips"))}
    )
    old = db.get(GatewayVessel, vid)
    before = (old.status, _join(sorted(str(i.ip) for i in old.ips))) if old else None
    if before == (m.status, _join(sorted(m.ips))):
        return "SAME", {}  # unchanged is not a write (IMP-16): the IP rules apply to changes only
    ips = sorted(str(a) for a in gateway_admin_service.parse_ips(m.ips, m.status))
    gateway_admin_service.save_vessel(db, p, vid, m.status, m.ips)
    db.flush()
    db.expire_all()
    if before is None:
        return "NEW", {}
    return "CHANGED", {
        k: (o, n)
        for k, o, n in zip(("status", "public_ips"), before, (m.status, _join(ips)), strict=True)
        if o != n
    }


def _gw_device_rows(db: Session) -> list[Row]:
    q = (
        select(GatewayDevice, Device)
        .join(Device, Device.id == GatewayDevice.device_id)
        .order_by(Device.vendor, Device.external_id)
    )
    return [
        {
            "vendor": dv.vendor,
            "external_id": dv.external_id,
            "status": g.status,
            "max_msg_per_min": g.max_msg_per_min,
        }
        for g, dv in db.execute(q)
    ]


def _gw_device_save(db: Session, p: Principal, d: Row) -> Result:
    dev = _device(db, d)
    m = _valid(gw_api.GatewayDeviceIn, d)
    old = db.get(GatewayDevice, dev.id)
    before = (old.status, old.max_msg_per_min) if old else None
    if before == (m.status, m.max_msg_per_min):
        return "SAME", {}
    gateway_admin_service.save_device(db, p, dev.id, m.status, m.max_msg_per_min)
    db.flush()
    if before is None:
        return "NEW", {}
    return "CHANGED", {
        k: (o, n)
        for k, o, n in zip(
            ("status", "max_msg_per_min"), before, (m.status, m.max_msg_per_min), strict=True
        )
        if o != n
    }


def _code_rows(db: Session) -> list[Row]:
    return [
        {"source_code": c.source_code, "measure_code": c.measure_code, "unit": c.unit}
        for c in gateway_admin_service.list_codes(db)
    ]


def _code_save(db: Session, p: Principal, d: Row) -> Result:
    source = str(d.get("source_code") or "").strip()
    if not source:
        raise RowError("source_code", "Wajib diisi")
    m = _valid(gw_api.CodeMapIn, d)
    old = db.get(MeasureCodeMap, ("CONTEC_HL7", source))
    before = (old.measure_code, old.unit) if old else None
    if before == (m.measure_code, m.unit):
        return "SAME", {}
    gateway_admin_service.save_code(db, p, source, m.measure_code, m.unit)
    db.flush()
    if before is None:
        return "NEW", {}
    return "CHANGED", {
        k: (o, n)
        for k, o, n in zip(("measure_code", "unit"), before, (m.measure_code, m.unit), strict=True)
        if o != n
    }


# ---------------------------------------------------------------- menus (§2.1)

ISO = "Waktu ISO 8601 dengan zona, mis. 2027-01-05T08:00+07:00"
BOOL = "TRUE / FALSE"
CONTACT = ("name", "role", "phone", "active")
MENUS: dict[str, list[Sheet]] = {
    "ref-codes": [
        Sheet(
            "ref_codes",
            ("code_group", "code", "label", "sort_order", "active"),
            ("code_group", "code"),
            _ref_rows,
            _ref_save,
            {"active": BOOL},
        )
    ],
    "vessels": [
        Sheet(
            "vessels",
            ("code", "name", "timezone", "active"),
            ("code",),
            _vessel_rows,
            _vessel_save,
            {"timezone": "Asia/Jakarta, Asia/Makassar, Asia/Jayapura"},
        ),
        Sheet(
            "vessel_contacts",
            ("vessel_code", "label", "phone", "active"),
            ("vessel_code", "phone"),
            lambda db: _contacts(
                db, VesselContact, Vessel, "vessel_id", "vessel_code", ("label", "phone", "active")
            ),
            _vessel_contact_save,
        ),
    ],
    "referral-facilities": [
        Sheet(
            "referral_facilities",
            FAC_COLS,
            ("code",),
            _fac_rows,
            _fac_save,
            {
                "capabilities": f"Kode FACILITY_CAPABILITY dipisah '{LIST_SEP}'",
                "facility_type": "Kode FACILITY_TYPE",
            },
        ),
        Sheet(
            "referral_contacts",
            ("facility_code", *CONTACT),
            ("facility_code", "phone"),
            lambda db: _contacts(
                db,
                ReferralFacilityContact,
                ReferralFacility,
                "facility_id",
                "facility_code",
                CONTACT,
            ),
            _fac_contact_save,
        ),
    ],
    "asset-operators": [
        Sheet("asset_operators", ("code", "name", "active"), ("code",), _op_rows, _op_save),
        Sheet(
            "operator_contacts",
            ("operator_code", *CONTACT),
            ("operator_code", "phone"),
            lambda db: _contacts(
                db, AssetOperatorContact, AssetOperator, "operator_id", "operator_code", CONTACT
            ),
            _op_contact_save,
        ),
    ],
    "transport-assets": [
        Sheet(
            "transport_assets",
            ASSET_COLS,
            ("registration",),
            _asset_rows,
            _asset_save,
            {"mode": "HELICOPTER, BOAT, AMBULANCE", "medical_level": "BLS, ALS"},
        ),
    ],
    "devices": [
        Sheet(
            "devices",
            ("vendor", "external_id", "model", "type"),
            ("vendor", "external_id"),
            _device_rows,
            _device_save,
            {"type": "GPS, MONITOR"},
        ),
        Sheet(
            "device_assignments",
            ("vendor", "external_id", "installed_at", "vessel_code", "removed_at"),
            ("vendor", "external_id", "installed_at"),
            _placement_rows,
            _placement_save,
            {"installed_at": ISO, "removed_at": ISO},
        ),
    ],
    "users": [
        Sheet(
            "users",
            ("username", "full_name", "phone", "is_active"),
            ("username",),
            _user_rows,
            _user_save,
            {"username": "Huruf kecil; user baru memakai password awal dan wajib menggantinya"},
        ),
        Sheet(
            "user_scopes",
            ("username", "role_code", "vessel_code", "starts_at", "ends_at"),
            ("username", "role_code", "vessel_code", "starts_at"),
            _scope_rows,
            _scope_save,
            {
                "vessel_code": "Kosong = semua kapal",
                "starts_at": ISO,
                "ends_at": ISO,
                "role_code": "SITE_MEDIC, ALARM_CENTER, DOCTOR, PJ_KLINIK, ADMIN, VIEWER",
            },
        ),
        Sheet(
            "doctor_profiles", ("username", "specialty"), ("username",), _doctor_rows, _doctor_save
        ),
    ],
    "duty-shifts": [
        Sheet(
            "duty_shifts",
            ("username", "starts_at", "duty_type", "ends_at", "vessel_code"),
            ("username", "starts_at", "duty_type"),
            _shift_rows,
            _shift_save,
            {
                "starts_at": ISO,
                "ends_at": ISO,
                "duty_type": "MAIN, BACKUP",
                "vessel_code": "Kosong = semua kapal",
            },
        ),
    ],
    "gateway-vessels": [
        Sheet(
            "gateway_vessels",
            ("vessel_code", "status", "public_ips"),
            ("vessel_code",),
            _gw_vessel_rows,
            _gw_vessel_save,
            {
                "public_ips": f"IP publik statis dipisah '{LIST_SEP}'; menggantikan daftar lama",
                "status": "ACTIVE, INACTIVE",
            },
        ),
    ],
    "gateway-devices": [
        Sheet(
            "gateway_devices",
            ("vendor", "external_id", "status", "max_msg_per_min"),
            ("vendor", "external_id"),
            _gw_device_rows,
            _gw_device_save,
            {"status": "ACTIVE, INACTIVE"},
        ),
    ],
    "measure-codes": [
        Sheet(
            "measure_codes",
            ("source_code", "measure_code", "unit"),
            ("source_code",),
            _code_rows,
            _code_save,
            {"measure_code": "Kode MEASURE"},
        ),
    ],
}
REF_HINTS = {
    "facility_type": "FACILITY_TYPE",
    "capabilities": "FACILITY_CAPABILITY",
    "measure_code": "MEASURE",
}


def sheets(menu: str) -> list[Sheet]:
    if menu not in MENUS:
        raise AppError(404, "NOT_FOUND", "Menu tidak dikenal")
    return MENUS[menu]


# ---------------------------------------------------------------- export (EXP-01..07)


def _cell(v: Any) -> Any:
    if isinstance(v, Decimal):
        return float(v)
    return v


def _write(ws: Any, values: list[Any]) -> None:
    ws.append([_cell(v) for v in values])
    for c in ws[ws.max_row]:
        if isinstance(c.value, str):
            c.number_format = "@"  # phones and codes stay text in Excel
            if c.value[:1] in ("=", "+", "-", "@", "\t", "\r"):  # EXP-05 formula injection
                c.data_type, c.quotePrefix = "s", True


def _env() -> str:
    host = urlparse(settings.cors_origins[0]).hostname if settings.cors_origins else None
    return host or "local"


def _audit_file(db: Session, p: Principal, action: str, **details: Any) -> None:
    access_repo.add_audit(
        db,
        action,
        actor_id=p.user.id,
        ctx_scope_id=p.scope.id if p.scope else None,
        details=details,
    )


def export(db: Session, p: Principal, menu: str, template: bool = False) -> tuple[str, bytes]:
    """Workbook of every row of the menu (inactive too), or the empty template + `_help`."""
    now = datetime.now(UTC)
    wb = Workbook()
    wb.remove(wb.active)  # type: ignore[arg-type]
    counts = {}
    for s in sheets(menu):
        ws = wb.create_sheet(s.name)
        _write(ws, list(s.cols))
        rows = [] if template else s.rows(db)
        for r in rows:
            _write(ws, [r.get(c) for c in s.cols])
        counts[s.name] = len(rows)
    if template:
        ws = wb.create_sheet("_help")
        _write(ws, ["sheet", "column", "key", "note"])
        for s in sheets(menu):
            for c in s.cols:
                note = s.notes.get(c, "")
                if c in REF_HINTS:
                    codes = sorted(master_repo.active_ref_codes(db, REF_HINTS[c]))
                    note = f"{note}: {', '.join(codes)}" if note else ", ".join(codes)
                _write(ws, [s.name, c, "ya" if c in s.key else "", note])
    m = wb.create_sheet("_manifest")
    for k, v in (
        ("menu", menu),
        ("schema_version", SCHEMA_VERSION),
        ("exported_at", now.isoformat()),
        ("exported_by", p.user.username),
        ("environment", _env()),
        *((f"rows.{k}", n) for k, n in counts.items()),
    ):
        _write(m, [k, v])
    buf = io.BytesIO()
    wb.save(buf)
    data = buf.getvalue()
    kind = "template" if template else _env()
    name = f"medevac-{menu}-{kind}-{now:%Y%m%d-%H%M}.xlsx"
    if not template:
        _audit_file(
            db, p, "EXPORT_MASTER", menu=menu, rows=counts, sha256=hashlib.sha256(data).hexdigest()
        )
        db.commit()
    return name, data


def _fingerprint(db: Session, menu: str) -> str:
    rows = {s.name: s.rows(db) for s in sheets(menu)}
    return hashlib.sha256(json.dumps(rows, default=str, sort_keys=True).encode()).hexdigest()


# ---------------------------------------------------------------- import (IMP-01..16, IE-10..13)


def _invalid_file(msg: str) -> AppError:
    return AppError(422, "IMPORT_INVALID_FILE", msg)


def _jsonable(v: Any) -> Any:
    if isinstance(v, datetime):
        return v.isoformat()  # naive = no zone: AwareDatetime rejects it with a clear message
    if isinstance(v, str):
        return v.strip() or None
    return v


def _show(v: Any) -> Any:
    """Preview value: JSON scalars as is, anything else (UUID, Decimal, datetime) as text."""
    if v is None or isinstance(v, (str, int, float, bool)):
        return v
    return v.isoformat() if isinstance(v, datetime) else str(v)


def parse(menu: str, data: bytes) -> dict[str, list[tuple[int, Row]]]:
    """Cells per sheet, keyed by header; file checks before openpyxl touches it (IE-11)."""
    if len(data) > settings.import_max_bytes:
        raise AppError(422, "IMPORT_INVALID_FILE", "File lebih dari batas ukuran")
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
        names = z.namelist()
        unzipped = sum(i.file_size for i in z.infolist())
    except zipfile.BadZipFile as e:
        raise _invalid_file("Bukan file .xlsx") from e
    if "[Content_Types].xml" not in names or not any(n.startswith("xl/") for n in names):
        raise _invalid_file("Bukan file .xlsx")
    if any("vbaProject" in n for n in names):
        raise _invalid_file("File dengan makro tidak diterima")
    if unzipped > MAX_UNZIPPED:
        raise _invalid_file("Isi file terlalu besar")
    try:
        wb = load_workbook(io.BytesIO(data), read_only=True, data_only=False)
    except Exception as e:  # noqa: BLE001 - any parser failure is a bad file for the user
        raise _invalid_file("File .xlsx rusak atau tidak bisa dibaca") from e
    try:
        manifest = {str(r[0]): r[1] for r in wb["_manifest"].iter_rows(values_only=True) if r[0]}
    except KeyError as e:
        raise _invalid_file("Sheet _manifest tidak ada; pakai template dari aplikasi") from e
    if manifest.get("menu") != menu:
        raise AppError(
            422, "IMPORT_WRONG_MENU", f"File ini untuk menu {manifest.get('menu')}, bukan {menu}"
        )
    if str(manifest.get("schema_version")) != str(SCHEMA_VERSION):
        raise AppError(422, "IMPORT_SCHEMA_VERSION", "Versi template tidak didukung; unduh ulang")
    known = {s.name: s for s in sheets(menu)}
    extra = set(wb.sheetnames) - set(known) - {"_manifest", "_help"}
    if extra:
        raise _invalid_file(f"Sheet tidak dikenal: {', '.join(sorted(extra))}")
    out: dict[str, list[tuple[int, Row]]] = {}
    total = 0
    for name in wb.sheetnames:
        if name not in known:
            continue
        rows = wb[name].iter_rows()
        header = [str(c.value).strip() if c.value is not None else "" for c in next(rows, ())]
        cols = known[name].cols
        unknown = [h for h in header if h and h not in cols]
        missing = [k for k in known[name].key if k not in header]
        if unknown or missing:
            raise _invalid_file(
                f"Sheet {name}: kolom tidak dikenal {unknown or ''} "
                f"kolom kunci hilang {missing or ''}".strip()
            )
        out[name] = []
        for i, cells in enumerate(rows, start=2):
            if any(c.data_type == "f" for c in cells if c.value is not None):
                raise _invalid_file(f"Sheet {name} baris {i}: rumus tidak diterima, isi nilai")
            row = {h: _jsonable(c.value) for h, c in zip(header, cells, strict=False) if h}
            if any(v is not None for v in row.values()):
                out[name].append((i, row))
        total += len(out[name])
    if total > settings.import_max_rows:
        raise _invalid_file(f"Lebih dari {settings.import_max_rows} baris")
    return out


def _messages(e: Exception) -> list[tuple[str | None, str]]:
    if isinstance(e, RowError):
        return [(e.column, e.message)]
    if isinstance(e, ValidationError):
        return [(".".join(str(x) for x in err["loc"]) or None, err["msg"]) for err in e.errors()]
    if isinstance(e, AppError):
        return [(d.field, d.message) for d in e.details] or [(None, e.message)]
    if isinstance(e, IntegrityError):
        return [(None, "Bentrok dengan data lain (duplikat atau periode tumpang tindih)")]
    raise e


def _run(db: Session, p: Principal, menu: str, payload: dict[str, Any]) -> list[dict[str, Any]]:
    """Every row in its own savepoint so one bad row does not hide the others."""
    report = []
    for s in sheets(menu):
        if s.name not in payload:
            continue  # IMP-06: a sheet left out is not touched
        sheet: dict[str, Any] = {
            "sheet": s.name,
            "new": 0,
            "changed": 0,
            "same": 0,
            "errors": [],
            "changes": [],
        }
        seen: set[tuple[Any, ...]] = set()
        for line, row in payload[s.name]:
            key = tuple(str(row.get(k) or "").lower() for k in s.key)
            if key in seen:
                sheet["errors"].append(
                    {"row": line, "column": None, "message": "Kunci ganda di file ini"}
                )
                continue
            seen.add(key)
            try:
                with db.begin_nested():
                    action, changes = s.save(db, p, row)
            except (RowError, ValidationError, AppError, IntegrityError) as e:
                for col, msg in _messages(e):
                    sheet["errors"].append({"row": line, "column": col, "message": msg})
                continue
            sheet[action.lower()] += 1
            if action != "SAME":
                sheet["changes"].append(
                    {
                        "row": line,
                        "key": " / ".join(str(row.get(k) or "") for k in s.key),
                        "action": action,
                        "fields": {k: [_show(o), _show(n)] for k, (o, n) in changes.items()},
                    }
                )
        report.append(sheet)
    return report


def _new_users(report: list[dict[str, Any]], payload: dict[str, Any]) -> list[str]:
    rows = dict((line, r) for line, r in payload.get("users", []))
    sheet = next((s for s in report if s["sheet"] == "users"), None)
    if not sheet:
        return []
    return [
        str(rows[c["row"]].get("username")).lower()
        for c in sheet["changes"]
        if c["action"] == "NEW"
    ]


def validate(db: Session, p: Principal, menu: str, data: bytes) -> dict[str, Any]:
    """Dry-run: everything is applied in a savepoint, reported, then rolled back."""
    payload = parse(menu, data)
    sp = db.begin_nested()
    try:
        report = _run(db, p, menu, payload)
    finally:
        sp.rollback()
    db.expire_all()
    db.execute(delete(DataImport).where(DataImport.expires_at < datetime.now(UTC)))
    has_errors = any(s["errors"] for s in report)
    row = DataImport(
        menu=menu,
        file_sha256=hashlib.sha256(data).hexdigest(),
        fingerprint=_fingerprint(db, menu),
        payload=payload,
        created_by=p.user.id,
        expires_at=datetime.now(UTC) + PREVIEW_TTL,
    )
    db.add(row)
    db.commit()
    return {
        "import_id": row.id,
        "menu": menu,
        "expires_at": row.expires_at,
        "has_errors": has_errors,
        "sheets": report,
        "new_users": _new_users(report, payload),
    }


def apply(db: Session, p: Principal, menu: str, import_id: uuid.UUID) -> dict[str, Any]:
    """IMP-05: one transaction; refused when the preview had errors, expired, or master changed."""
    imp = db.get(DataImport, import_id, with_for_update=True)
    if imp is None or imp.menu != menu:
        raise AppError(404, "NOT_FOUND", "Pratinjau impor tidak ditemukan; validasi ulang")
    if imp.expires_at <= datetime.now(UTC):
        raise AppError(422, "IMPORT_EXPIRED", "Pratinjau kedaluwarsa; validasi ulang")
    if imp.fingerprint != _fingerprint(db, menu):
        raise AppError(409, "IMPORT_CONFLICT", "Data berubah sejak validasi; validasi ulang")
    payload = {k: [(line, r) for line, r in v] for k, v in imp.payload.items()}
    report = _run(db, p, menu, payload)
    if any(s["errors"] for s in report):
        db.rollback()
        raise AppError(422, "IMPORT_HAS_ERRORS", "Masih ada baris error; perbaiki lalu validasi")
    summary = {s["sheet"]: {k: s[k] for k in ("new", "changed", "same")} for s in report}
    _audit_file(
        db,
        p,
        "IMPORT_MASTER",
        menu=menu,
        import_id=str(imp.id),
        sha256=imp.file_sha256,
        rows=summary,
    )
    new_users = _new_users(report, payload)
    db.delete(imp)
    db.commit()
    return {"menu": menu, "sheets": report, "new_users": new_users}


def history(db: Session, menu: str, limit: int = 50) -> list[dict[str, Any]]:
    """IE-03: export/import runs of one menu, from the audit trail."""
    q = (
        select(AuditEvent, User.username)
        .join(User, User.id == AuditEvent.actor_id)
        .where(
            AuditEvent.action.in_(("EXPORT_MASTER", "IMPORT_MASTER")),
            AuditEvent.details["menu"].astext == menu,
        )
        .order_by(AuditEvent.occurred_at.desc())
        .limit(limit)
    )
    return [
        {
            "action": e.action,
            "at": e.occurred_at,
            "by": u,
            "sha256": e.details.get("sha256"),
            "rows": e.details.get("rows"),
        }
        for e, u in db.execute(q)
    ]
