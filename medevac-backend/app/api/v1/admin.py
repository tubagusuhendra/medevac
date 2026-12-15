"""Admin: users + role scopes per vessel (ADM-05), doctor duty shifts (ADM-06), devices and their
vessel placement (ADM-04). Admin only; Admin never sees RME content here (rule 3).
Lists are small and returned whole (capped), searched in the browser like the other masters."""

import uuid
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import AwareDatetime, BaseModel, Field, SecretStr, StringConstraints
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.deps import DbDep, Principal, require_role
from app.core.response import ApiResponse, ok
from app.models.access import (
    SYSTEM_USER_ID,
    Device,
    DeviceAssignment,
    DoctorProfile,
    DutyShift,
    User,
    UserRoleScope,
)
from app.services import admin_service as svc

router = APIRouter(prefix="/v1", tags=["admin"])
Admin = Annotated[Principal, Depends(require_role("ADMIN"))]
Id = uuid.UUID
CAP = 500  # same cap as master lists

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
OptText = Annotated[str | None, StringConstraints(strip_whitespace=True, max_length=200)]
Username = Annotated[
    str, StringConstraints(strip_whitespace=True, to_lower=True, pattern=r"^[A-Za-z0-9._-]{3,40}$")
]
# Never logged or echoed: SecretStr hides it in reprs and validation errors.
Password = Annotated[SecretStr, Field(min_length=10, max_length=128)]
Role = Literal["SITE_MEDIC", "ALARM_CENTER", "DOCTOR", "PJ_KLINIK", "ADMIN", "VIEWER"]

# ---------------------------------------------------------------- users


class ScopeOut(BaseModel):
    id: Id
    role_code: str
    vessel_id: Id | None
    vessel_name: str | None
    starts_at: datetime
    ends_at: datetime | None


class AdminUserOut(BaseModel):
    id: Id
    username: str
    full_name: str
    phone: str | None
    is_active: bool
    specialty: str | None = Field(description="Hanya dokter")
    updated_at: datetime
    scopes: list[ScopeOut] = Field(description="Cakupan aktif dan yang akan datang")


class UserIn(BaseModel):
    full_name: Text = Field(examples=["[Petugas Baru]"])
    phone: OptText = Field(default=None, examples=["+62-000-111"])
    is_active: bool = True
    specialty: OptText = Field(default=None, examples=["Sp.EM"], description="Dokter saja")

    def data(self) -> svc.UserData:
        return svc.UserData(
            self.full_name, self.phone or None, self.is_active, self.specialty or None
        )


class UserCreateIn(UserIn):
    username: Username = Field(examples=["medic6"])
    password: Password = Field(examples=["ganti-sandi-awal"])


class PasswordIn(BaseModel):
    password: Password


class ScopeIn(BaseModel):
    role_code: Role
    vessel_id: Id | None = Field(default=None, description="NULL = semua kapal")
    starts_at: AwareDatetime | None = Field(default=None, description="Kosong = sekarang")
    ends_at: AwareDatetime | None = None


def _users_out(db: Session, users: list[User]) -> list[AdminUserOut]:
    ids = [u.id for u in users]
    now = datetime.now().astimezone()
    scopes = db.scalars(
        select(UserRoleScope)
        .where(
            UserRoleScope.user_id.in_(ids),
            (UserRoleScope.ends_at.is_(None)) | (UserRoleScope.ends_at > now),
        )
        .order_by(UserRoleScope.role_code, UserRoleScope.starts_at)
    ).all()
    specs = dict(
        db.execute(
            select(DoctorProfile.user_id, DoctorProfile.specialty).where(
                DoctorProfile.user_id.in_(ids)
            )
        ).all()
    )
    by_user: dict[uuid.UUID, list[ScopeOut]] = {}
    for s in scopes:
        by_user.setdefault(s.user_id, []).append(
            ScopeOut(
                id=s.id,
                role_code=s.role_code,
                vessel_id=s.vessel_id,
                vessel_name=s.vessel.name if s.vessel else None,
                starts_at=s.starts_at,
                ends_at=s.ends_at,
            )
        )
    return [
        AdminUserOut(
            id=u.id,
            username=u.username,
            full_name=u.full_name,
            phone=u.phone,
            is_active=u.is_active,
            specialty=specs.get(u.id),
            updated_at=u.updated_at,
            scopes=by_user.get(u.id, []),
        )
        for u in users
    ]


def _user_out(db: Session, u: User) -> AdminUserOut:
    return _users_out(db, [u])[0]


@router.get("/users", summary="Daftar pengguna + cakupan role/kapal aktif")
def list_users(_: Admin, db: DbDep) -> ApiResponse[list[AdminUserOut]]:
    q = select(User).where(User.id != SYSTEM_USER_ID).order_by(User.username).limit(CAP)
    users = list(db.scalars(q))
    return ok(_users_out(db, users))


@router.post(
    "/users",
    status_code=201,
    summary="Buat akun",
    responses={409: {"description": "CONFLICT username"}},
)
def create_user(body: UserCreateIn, p: Admin, db: DbDep) -> ApiResponse[AdminUserOut]:
    u = svc.create_user(db, p, body.username, body.password.get_secret_value(), body.data())
    return ok(_user_out(db, u))


@router.put(
    "/users/{id}",
    summary="Ubah nama, telepon, status, spesialisasi (username tetap)",
    description="Menonaktifkan akun mengakhiri semua sesinya.",
)
def update_user(id: Id, body: UserIn, p: Admin, db: DbDep) -> ApiResponse[AdminUserOut]:
    return ok(_user_out(db, svc.update_user(db, p, id, body.data())))


@router.post("/users/{id}/password", summary="Reset password (semua sesi berakhir)")
def reset_password(id: Id, body: PasswordIn, p: Admin, db: DbDep) -> ApiResponse[AdminUserOut]:
    return ok(_user_out(db, svc.reset_password(db, p, id, body.password.get_secret_value())))


@router.post(
    "/users/{id}/scopes",
    status_code=201,
    summary="Tambah role + kapal",
    responses={409: {"description": "SCOPE_OVERLAP"}},
)
def add_scope(id: Id, body: ScopeIn, p: Admin, db: DbDep) -> ApiResponse[AdminUserOut]:
    u = svc.add_scope(db, p, id, body.role_code, body.vessel_id, body.starts_at, body.ends_at)
    return ok(_user_out(db, u))


@router.put(
    "/users/{id}/scopes/{scope_id}",
    summary="Ubah role/kapal/masa berlaku (akses lama berhenti, yang baru mulai, satu transaksi)",
    responses={409: {"description": "SCOPE_OVERLAP"}},
)
def change_scope(
    id: Id, scope_id: Id, body: ScopeIn, p: Admin, db: DbDep
) -> ApiResponse[AdminUserOut]:
    u = svc.change_scope(
        db, p, id, scope_id, body.role_code, body.vessel_id, body.starts_at, body.ends_at
    )
    return ok(_user_out(db, u))


@router.delete(
    "/users/{id}/scopes/{scope_id}",
    summary="Hapus akses (yang berjalan berhenti sekarang, riwayat tetap)",
)
def end_scope(id: Id, scope_id: Id, p: Admin, db: DbDep) -> ApiResponse[AdminUserOut]:
    return ok(_user_out(db, svc.end_scope(db, p, id, scope_id)))


# ---------------------------------------------------------------- duty shifts


class ShiftIn(BaseModel):
    doctor_id: Id
    vessel_id: Id | None = Field(default=None, description="NULL = semua kapal")
    starts_at: AwareDatetime
    ends_at: AwareDatetime
    duty_type: Literal["MAIN", "BACKUP"]

    def data(self) -> svc.ShiftData:
        return svc.ShiftData(
            self.doctor_id, self.vessel_id, self.starts_at, self.ends_at, self.duty_type
        )


class ShiftOut(BaseModel):
    id: Id
    doctor_id: Id
    doctor_name: str
    vessel_id: Id | None
    vessel_name: str | None
    starts_at: datetime
    ends_at: datetime
    duty_type: str


def _shift_out(s: DutyShift) -> ShiftOut:
    return ShiftOut(
        id=s.id,
        doctor_id=s.doctor_id,
        doctor_name=s.doctor.full_name,
        vessel_id=s.vessel_id,
        vessel_name=s.vessel.name if s.vessel else None,
        starts_at=s.starts_at,
        ends_at=s.ends_at,
        duty_type=s.duty_type,
    )


@router.get("/duty-shifts", summary="Jadwal dokter (default: belum berakhir)")
def list_shifts(
    _: Admin,
    db: DbDep,
    include_past: Annotated[bool, Query(description="Termasuk yang sudah berakhir")] = False,
) -> ApiResponse[list[ShiftOut]]:
    q = select(DutyShift).order_by(DutyShift.starts_at.desc()).limit(CAP)
    if not include_past:
        q = q.where(DutyShift.ends_at > datetime.now().astimezone())
    return ok([_shift_out(s) for s in db.scalars(q)])


@router.post("/duty-shifts", status_code=201, summary="Tambah jadwal dokter")
def create_shift(body: ShiftIn, p: Admin, db: DbDep) -> ApiResponse[ShiftOut]:
    return ok(_shift_out(svc.save_shift(db, p, None, body.data())))


@router.put("/duty-shifts/{id}", summary="Ubah jadwal yang belum berakhir")
def update_shift(id: Id, body: ShiftIn, p: Admin, db: DbDep) -> ApiResponse[ShiftOut]:
    return ok(_shift_out(svc.save_shift(db, p, id, body.data())))


@router.delete("/duty-shifts/{id}", summary="Hapus jadwal yang belum mulai")
def delete_shift(id: Id, p: Admin, db: DbDep) -> ApiResponse[None]:
    svc.delete_shift(db, p, id)
    return ok(None)


# ---------------------------------------------------------------- devices


class DeviceIn(BaseModel):
    model: Text = Field(examples=["CMS8000"])


class DeviceCreateIn(DeviceIn):
    vendor: Text = Field(examples=["Contec"])
    type: Literal["GPS", "MONITOR"]
    external_id: Text = Field(examples=["SN-0001"], description="ID dari vendor; tidak bisa diubah")


class PlaceIn(BaseModel):
    vessel_id: Id | None = Field(description="NULL = dilepas dari kapal")
    at: AwareDatetime = Field(description="Waktu nyata pemasangan/pelepasan")


class DeviceOut(BaseModel):
    id: Id
    vendor: str
    model: str
    type: str
    external_id: str
    vessel_id: Id | None = Field(description="Kapal sekarang; NULL = tidak terpasang")
    vessel_name: str | None
    installed_at: datetime | None
    verified_at: datetime | None


def _device_out(d: Device, cur: DeviceAssignment | None) -> DeviceOut:
    return DeviceOut(
        id=d.id,
        vendor=d.vendor,
        model=d.model,
        type=d.type,
        external_id=d.external_id,
        vessel_id=cur.vessel_id if cur else None,
        vessel_name=cur.vessel.name if cur else None,
        installed_at=cur.installed_at if cur else None,
        verified_at=cur.verified_at if cur else None,
    )


def _one(db: Session, d: Device) -> DeviceOut:
    return _device_out(d, svc.current_placement(db, d.id))


@router.get("/devices", summary="Perangkat + kapal tempat terpasang sekarang")
def list_devices(_: Admin, db: DbDep) -> ApiResponse[list[DeviceOut]]:
    devices = list(db.scalars(select(Device).order_by(Device.type, Device.external_id).limit(CAP)))
    placed = {
        a.device_id: a
        for a in db.scalars(select(DeviceAssignment).where(DeviceAssignment.removed_at.is_(None)))
    }
    return ok([_device_out(d, placed.get(d.id)) for d in devices])


@router.post(
    "/devices",
    status_code=201,
    summary="Daftarkan perangkat",
    responses={409: {"description": "CONFLICT vendor + external_id"}},
)
def create_device(body: DeviceCreateIn, p: Admin, db: DbDep) -> ApiResponse[DeviceOut]:
    return ok(_one(db, svc.create_device(db, p, body.model_dump())))


@router.put("/devices/{id}", summary="Ubah model perangkat (vendor, tipe, ID tetap)")
def update_device(id: Id, body: DeviceIn, p: Admin, db: DbDep) -> ApiResponse[DeviceOut]:
    return ok(_one(db, svc.update_device(db, p, id, body.model)))


@router.post(
    "/devices/{id}/placement",
    summary="Pasang/pindah/lepas perangkat dari kapal",
    responses={409: {"description": "PLACEMENT_OVERLAP"}},
)
def place_device(id: Id, body: PlaceIn, p: Admin, db: DbDep) -> ApiResponse[DeviceOut]:
    return ok(_one(db, svc.place_device(db, p, id, body.vessel_id, body.at)))
