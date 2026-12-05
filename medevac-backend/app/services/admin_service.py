"""Admin writes for people and devices (ADM-04, ADM-05, ADM-06): users + role scopes, doctor
duty shifts, devices + vessel placement. One transaction per write with an audit row that holds
field names only (never passwords or tokens, CLAUDE.md rule 5)."""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth.deps import Principal
from app.core import security
from app.core.errors import AppError
from app.core.response import ErrorDetail
from app.models.access import (
    Device,
    DeviceAssignment,
    DoctorProfile,
    DutyShift,
    RefreshToken,
    User,
    UserRoleScope,
    Vessel,
)
from app.repositories import access as access_repo

ROLES = ("SITE_MEDIC", "ALARM_CENTER", "DOCTOR", "PJ_KLINIK", "ADMIN", "VIEWER")


def _audit(
    db: Session, p: Principal, action: str, entity: str, id_: uuid.UUID, **details: Any
) -> None:
    access_repo.add_audit(
        db,
        action,
        actor_id=p.user.id,
        ctx_scope_id=p.scope.id if p.scope else None,
        entity_type=entity,
        entity_id=id_,
        details=details,
    )


def _invalid(field: str, message: str) -> AppError:
    return AppError(
        422, "VALIDATION_ERROR", "Input tidak valid", [ErrorDetail(field=field, message=message)]
    )


def _get[M](db: Session, model: type[M], id_: uuid.UUID, label: str, *, lock: bool = False) -> M:
    # `of=model`: lock this row only; joined relationships may be outer joins (FOR UPDATE fails).
    row = db.get(model, id_, with_for_update={"of": model} if lock else None)
    if row is None:
        raise AppError(404, "NOT_FOUND", f"{label} tidak ditemukan")
    return row


def _active_vessel(db: Session, vessel_id: uuid.UUID | None, field: str = "vessel_id") -> None:
    if vessel_id is not None:
        v = db.get(Vessel, vessel_id)
        if v is None or not v.active:
            raise _invalid(field, "Kapal tidak ditemukan atau nonaktif")


def _end_sessions(db: Session, user: User, now: datetime) -> None:
    """Old access tokens fail on token_version; refresh tokens are revoked."""
    user.token_version += 1
    db.execute(
        update(RefreshToken)
        .where(RefreshToken.user_id == user.id, RefreshToken.revoked_at.is_(None))
        .values(revoked_at=now)
    )


def _is_live(s: UserRoleScope, now: datetime) -> bool:
    return s.starts_at <= now and (s.ends_at is None or s.ends_at > now)


def _keeps_admin(db: Session, p: Principal, user_id: uuid.UUID, ending: uuid.UUID | None) -> None:
    """An admin cannot lock themselves out: their own last live ADMIN scope stays."""
    if user_id != p.user.id:
        return
    now = datetime.now(UTC)
    left = [
        s
        for s in access_repo.active_scopes(db, user_id, now)
        if s.role_code == "ADMIN" and s.id != ending
    ]
    if not left:
        raise AppError(422, "SELF_LOCKOUT", "Tidak bisa mencabut akses Admin akun sendiri")


# ---------------------------------------------------------------- users


@dataclass(frozen=True)
class UserData:
    full_name: str
    phone: str | None
    is_active: bool
    specialty: str | None


def create_user(db: Session, p: Principal, username: str, password: str, d: UserData) -> User:
    user = User(
        username=username,
        full_name=d.full_name,
        phone=d.phone,
        is_active=d.is_active,
        password_hash=security.hash_password(password),
    )
    try:
        with db.begin_nested():
            db.add(user)
    except IntegrityError as e:
        raise AppError(409, "CONFLICT", f"Username {username} sudah dipakai") from e
    if d.specialty:
        db.add(DoctorProfile(user_id=user.id, specialty=d.specialty))
    _audit(db, p, "USER_CREATED", "user", user.id, fields=["full_name", "phone", "username"])
    db.commit()
    return user


def update_user(db: Session, p: Principal, user_id: uuid.UUID, d: UserData) -> User:
    user = _get(db, User, user_id, "Pengguna", lock=True)
    now = datetime.now(UTC)
    if not d.is_active and user_id == p.user.id:
        raise AppError(422, "SELF_LOCKOUT", "Tidak bisa menonaktifkan akun sendiri")
    changed = [k for k in ("full_name", "phone", "is_active") if getattr(user, k) != getattr(d, k)]
    for k in changed:
        setattr(user, k, getattr(d, k))
    if "is_active" in changed and not d.is_active:
        _end_sessions(db, user, now)
    profile = db.get(DoctorProfile, user_id)
    if profile is not None and profile.specialty != d.specialty:
        profile.specialty = d.specialty
        changed.append("specialty")
    if changed:
        user.updated_at = now
        _audit(db, p, "USER_UPDATED", "user", user.id, fields=sorted(changed))
    db.commit()
    return user


def reset_password(db: Session, p: Principal, user_id: uuid.UUID, password: str) -> User:
    user = _get(db, User, user_id, "Pengguna", lock=True)
    user.password_hash = security.hash_password(password)
    _end_sessions(db, user, datetime.now(UTC))
    _audit(db, p, "USER_PASSWORD_RESET", "user", user.id)
    db.commit()
    return user


def _check_scope(
    db: Session,
    role_code: str,
    vessel_id: uuid.UUID | None,
    starts_at: datetime | None,
    ends_at: datetime | None,
) -> datetime:
    if role_code == "SITE_MEDIC" and vessel_id is None:
        # Site Medic reports create cases on their own vessel (case_service.create_draft).
        raise _invalid("vessel_id", "Site Medic wajib punya kapal")
    _active_vessel(db, vessel_id)
    start = starts_at or datetime.now(UTC)
    if ends_at is not None and ends_at <= start:
        raise _invalid("ends_at", "Sampai harus setelah mulai")
    return start


def _new_scope(
    db: Session,
    user_id: uuid.UUID,
    role_code: str,
    vessel_id: uuid.UUID | None,
    starts_at: datetime | None,
    ends_at: datetime | None,
) -> UserRoleScope:
    """Validate and insert one scope (no commit). Overlap with the same role + vessel: 409."""
    start = _check_scope(db, role_code, vessel_id, starts_at, ends_at)
    if role_code == "DOCTOR" and db.get(DoctorProfile, user_id) is None:
        db.add(DoctorProfile(user_id=user_id))  # duty shifts and assignments need the profile
    scope = UserRoleScope(
        user_id=user_id, role_code=role_code, vessel_id=vessel_id, starts_at=start, ends_at=ends_at
    )
    try:
        with db.begin_nested():
            db.add(scope)
    except IntegrityError as e:
        raise AppError(
            409, "SCOPE_OVERLAP", "User sudah punya role ini di kapal yang sama pada periode itu"
        ) from e
    return scope


def _drop_scope(
    db: Session, p: Principal, user_id: uuid.UUID, scope_id: uuid.UUID, next_role: str | None
) -> None:
    """Live scope: ends now (row kept: sessions and audit point to it). Future scope: never used,
    so it is deleted. `next_role`: the role that replaces it (change), None when removed."""
    scope = _get(db, UserRoleScope, scope_id, "Akses", lock=True)
    if scope.user_id != user_id:
        raise AppError(404, "NOT_FOUND", "Akses tidak ditemukan")
    now = datetime.now(UTC)
    if scope.ends_at is not None and scope.ends_at <= now:
        raise AppError(422, "INVALID_TRANSITION", "Akses ini sudah tidak berlaku")
    if scope.role_code == "ADMIN" and next_role != "ADMIN" and _is_live(scope, now):
        _keeps_admin(db, p, user_id, ending=scope.id)
    if scope.starts_at > now:
        db.delete(scope)
    else:
        scope.ends_at = now
    db.flush()  # the replacement may start now: the old range must be closed first


def add_scope(
    db: Session,
    p: Principal,
    user_id: uuid.UUID,
    role_code: str,
    vessel_id: uuid.UUID | None,
    starts_at: datetime | None,
    ends_at: datetime | None,
) -> User:
    user = _get(db, User, user_id, "Pengguna", lock=True)
    scope = _new_scope(db, user_id, role_code, vessel_id, starts_at, ends_at)
    _audit(
        db,
        p,
        "USER_SCOPE_ADDED",
        "user",
        user.id,
        scope_id=str(scope.id),
        role=role_code,
        vessel_id=str(vessel_id) if vessel_id else None,
    )
    db.commit()
    db.refresh(user)
    return user


def change_scope(
    db: Session,
    p: Principal,
    user_id: uuid.UUID,
    scope_id: uuid.UUID,
    role_code: str,
    vessel_id: uuid.UUID | None,
    starts_at: datetime | None,
    ends_at: datetime | None,
) -> User:
    """Change role/vessel/period in one transaction: the old access stops, the new one starts
    (history kept). Either both happen or neither."""
    user = _get(db, User, user_id, "Pengguna", lock=True)
    _check_scope(db, role_code, vessel_id, starts_at, ends_at)  # reject bad input before any change
    _drop_scope(db, p, user_id, scope_id, role_code)
    scope = _new_scope(db, user_id, role_code, vessel_id, starts_at, ends_at)
    _audit(
        db,
        p,
        "USER_SCOPE_CHANGED",
        "user",
        user.id,
        scope_id=str(scope.id),
        previous_scope_id=str(scope_id),
        role=role_code,
        vessel_id=str(vessel_id) if vessel_id else None,
    )
    db.commit()
    db.refresh(user)
    return user


def end_scope(db: Session, p: Principal, user_id: uuid.UUID, scope_id: uuid.UUID) -> User:
    user = _get(db, User, user_id, "Pengguna", lock=True)
    _drop_scope(db, p, user_id, scope_id, None)
    _audit(db, p, "USER_SCOPE_ENDED", "user", user.id, scope_id=str(scope_id))
    db.commit()
    db.refresh(user)
    return user


# ---------------------------------------------------------------- duty shifts


@dataclass(frozen=True)
class ShiftData:
    doctor_id: uuid.UUID
    vessel_id: uuid.UUID | None
    starts_at: datetime
    ends_at: datetime
    duty_type: str


def _check_shift(db: Session, d: ShiftData) -> None:
    if d.ends_at <= d.starts_at:
        raise _invalid("ends_at", "Selesai harus setelah mulai")
    doc = db.get(User, d.doctor_id)
    if doc is None or not doc.is_active or db.get(DoctorProfile, d.doctor_id) is None:
        raise _invalid("doctor_id", "Dokter tidak ditemukan atau nonaktif")
    _active_vessel(db, d.vessel_id)


def save_shift(db: Session, p: Principal, shift_id: uuid.UUID | None, d: ShiftData) -> DutyShift:
    _check_shift(db, d)
    if shift_id is None:
        shift = DutyShift(**d.__dict__)
        db.add(shift)
        db.flush()
        action = "DUTY_SHIFT_CREATED"
    else:
        shift = _get(db, DutyShift, shift_id, "Jadwal", lock=True)
        if shift.ends_at <= datetime.now(UTC):
            raise AppError(422, "INVALID_TRANSITION", "Jadwal yang sudah lewat tidak bisa diubah")
        for k, v in d.__dict__.items():
            setattr(shift, k, v)
        action = "DUTY_SHIFT_UPDATED"
    _audit(db, p, action, "duty_shift", shift.id, fields=sorted(d.__dict__))
    db.commit()
    db.refresh(shift)
    return shift


def delete_shift(db: Session, p: Principal, shift_id: uuid.UUID) -> None:
    """Only a shift that has not started: past ones are the record of who was on duty."""
    shift = _get(db, DutyShift, shift_id, "Jadwal", lock=True)
    if shift.starts_at <= datetime.now(UTC):
        raise AppError(422, "INVALID_TRANSITION", "Jadwal yang sudah mulai tidak bisa dihapus")
    db.delete(shift)
    _audit(db, p, "DUTY_SHIFT_DELETED", "duty_shift", shift_id)
    db.commit()


# ---------------------------------------------------------------- devices


def current_placement(db: Session, device_id: uuid.UUID) -> DeviceAssignment | None:
    return db.scalar(
        select(DeviceAssignment).where(
            DeviceAssignment.device_id == device_id, DeviceAssignment.removed_at.is_(None)
        )
    )


def create_device(db: Session, p: Principal, data: dict[str, str]) -> Device:
    device = Device(**data)
    try:
        with db.begin_nested():
            db.add(device)
    except IntegrityError as e:
        raise AppError(
            409, "CONFLICT", f"Perangkat {data['vendor']} {data['external_id']} sudah terdaftar"
        ) from e
    _audit(db, p, "DEVICE_CREATED", "device", device.id, fields=sorted(data))
    db.commit()
    return device


def update_device(db: Session, p: Principal, device_id: uuid.UUID, model: str) -> Device:
    device = _get(db, Device, device_id, "Perangkat", lock=True)
    if device.model != model:
        device.model = model
        _audit(db, p, "DEVICE_UPDATED", "device", device.id, fields=["model"])
    db.commit()
    return device


def place_device(
    db: Session, p: Principal, device_id: uuid.UUID, vessel_id: uuid.UUID | None, at: datetime
) -> Device:
    """Move a device: the open placement ends at `at`, a new one starts there (vessel_id None =
    removed). Readings are matched to vessels by measurement time, so `at` is the real moment."""
    device = _get(db, Device, device_id, "Perangkat", lock=True)
    _active_vessel(db, vessel_id)
    cur = current_placement(db, device_id)
    if cur is None and vessel_id is None:
        raise AppError(422, "INVALID_TRANSITION", "Perangkat belum terpasang di kapal mana pun")
    if cur is not None:
        if cur.vessel_id == vessel_id:
            raise _invalid("vessel_id", "Perangkat sudah terpasang di kapal ini")
        if at <= cur.installed_at:
            raise _invalid("at", "Waktu harus setelah pemasangan terakhir")
        cur.removed_at = at
    if vessel_id is not None:
        db.add(DeviceAssignment(device_id=device_id, vessel_id=vessel_id, installed_at=at))
    try:
        db.flush()
    except IntegrityError as e:  # exclusion constraint: overlaps a later placement
        raise AppError(409, "PLACEMENT_OVERLAP", "Periode penempatan bertabrakan") from e
    _audit(
        db, p, "DEVICE_PLACED", "device", device.id, vessel_id=str(vessel_id) if vessel_id else None
    )
    db.commit()
    return device
