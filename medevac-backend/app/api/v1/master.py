"""Master data (mockup MasterData.html): referral facilities, vessels, asset operators,
transport assets, reference codes.

REST conventions: plural kebab-case resources; GET list/detail, POST create (201), PUT full
replace of editable fields; contacts are a sub-resource. No DELETE on masters: set
`active=false` (past cases reference them). Lists are small, returned whole (capped at 500)
and searched in the browser, so no cursor paging.
Read: Admin + Alarm Center (operational lookups). Write: Admin only.
"""

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.auth.deps import DbDep, Principal, PrincipalDep, require_role
from app.core.errors import AppError
from app.core.response import ApiResponse, ok
from app.models.access import Vessel
from app.models.cases import RefCode, VesselContact
from app.models.master import (
    AssetOperator,
    AssetOperatorContact,
    ReferralFacility,
    ReferralFacilityContact,
    TransportAsset,
)
from app.repositories import master as repo
from app.services import master_service as svc

router = APIRouter(prefix="/v1", tags=["master"])

Admin = Annotated[Principal, Depends(require_role("ADMIN"))]
Reader = Annotated[Principal, Depends(require_role("ADMIN", "ALARM_CENTER"))]

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
OptText = Annotated[str | None, StringConstraints(strip_whitespace=True, max_length=200)]
Phone = Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=40)]
OptPhone = Annotated[str | None, StringConstraints(strip_whitespace=True, max_length=40)]
# shortcut: shape check only (no email-validator dep); add EmailStr if mail is ever sent to it.
Email = Annotated[
    str | None,
    StringConstraints(strip_whitespace=True, max_length=200, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$"),
]
Code = Annotated[
    str, StringConstraints(strip_whitespace=True, to_upper=True, pattern=r"^[A-Za-z0-9_-]{2,40}$")
]
Search = Annotated[str | None, Query(max_length=100, description="Cari kode/nama")]
Status = Literal["active", "inactive", "all"]
StatusQ = Annotated[Status, Query(description="Filter status; selain `active` hanya Admin")]
_STATUS: dict[str, bool | None] = {"active": True, "inactive": False, "all": None}
Id = uuid.UUID


def _out[T: BaseModel](model: type[T], rows: list[Any]) -> list[T]:
    return [model.model_validate(r) for r in rows]


def _found[M](row: M | None, label: str) -> M:
    if row is None:
        raise AppError(404, "NOT_FOUND", f"{label} tidak ditemukan")
    return row


# ---------------------------------------------------------------- contacts (shared shape)


class ContactIn(BaseModel):
    name: Text = Field(examples=["[Petugas IGD]"])
    role: OptText = Field(default=None, examples=["IGD"])
    phone: Phone = Field(examples=["+62-000-901"])


class ContactOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: Id
    name: str
    role: str | None
    phone: str


# ---------------------------------------------------------------- referral facilities


class FacilityIn(BaseModel):
    name: Text = Field(examples=["[RS Rujukan B]"])
    facility_type: str = Field(examples=["GENERAL_B"], description="ref_codes FACILITY_TYPE")
    city: Text = Field(examples=["Balikpapan"])
    address: OptText = None
    lat: Decimal | None = Field(default=None, ge=-90, le=90, max_digits=9, decimal_places=6)
    lon: Decimal | None = Field(default=None, ge=-180, le=180, max_digits=9, decimal_places=6)
    phone: OptPhone = None
    emergency_phone: OptPhone = None
    email: Email = None
    has_emergency: bool = False
    has_helipad: bool = False
    capabilities: list[str] = Field(
        default_factory=list, max_length=20, examples=[["ICU", "TRAUMA"]],
        description="ref_codes FACILITY_CAPABILITY",
    )  # fmt: skip
    active: bool = True

    def fields(self) -> dict[str, Any]:
        d = self.model_dump(exclude={"code"})
        return {**d, "capabilities": sorted(set(self.capabilities))}


class FacilityCreateIn(FacilityIn):
    code: Code = Field(examples=["RS-BPN-002"])


class FacilityOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: Id
    code: str
    name: str
    facility_type: str
    city: str
    address: str | None
    lat: Decimal | None
    lon: Decimal | None
    phone: str | None
    emergency_phone: str | None
    email: str | None
    has_emergency: bool
    has_helipad: bool
    capabilities: list[str]
    active: bool
    updated_at: datetime
    contacts: list[ContactOut]


RS = "RS"
FAC = "referral_facility"


@router.get("/referral-facilities", summary="Daftar RS rujukan")
def list_facilities(
    _: Reader, db: DbDep, q: Search = None, status: StatusQ = "all"
) -> ApiResponse[list[FacilityOut]]:
    return ok(_out(FacilityOut, repo.list_facilities(db, q, _STATUS[status])))


@router.get("/referral-facilities/{id}", summary="Detail RS rujukan")
def get_facility(id: Id, _: Reader, db: DbDep) -> ApiResponse[FacilityOut]:
    return ok(FacilityOut.model_validate(_found(repo.get(db, ReferralFacility, id), RS)))


@router.post("/referral-facilities", status_code=201, summary="Tambah RS rujukan")
def create_facility(body: FacilityCreateIn, p: Admin, db: DbDep) -> ApiResponse[FacilityOut]:
    data = body.fields()
    svc.validate(db, ReferralFacility, data)
    row = svc.create(db, p, ReferralFacility, FAC, {"code": body.code, **data},
                     f"Kode {body.code} sudah dipakai")  # fmt: skip
    return ok(FacilityOut.model_validate(row))


@router.put("/referral-facilities/{id}", summary="Ubah RS rujukan (kode tetap)")
def update_facility(id: Id, body: FacilityIn, p: Admin, db: DbDep) -> ApiResponse[FacilityOut]:
    data = body.fields()
    svc.validate(db, ReferralFacility, data)
    return ok(FacilityOut.model_validate(svc.update(db, p, ReferralFacility, FAC, id, data, RS)))


@router.post("/referral-facilities/{id}/contacts", status_code=201, summary="Tambah kontak RS")
def add_facility_contact(id: Id, body: ContactIn, p: Admin, db: DbDep) -> ApiResponse[FacilityOut]:
    c = ReferralFacilityContact(facility_id=id, **body.model_dump())
    return ok(FacilityOut.model_validate(svc.add_child(db, p, ReferralFacility, FAC, id, c, RS)))


@router.delete("/referral-facilities/{id}/contacts/{contact_id}", summary="Hapus kontak RS")
def remove_facility_contact(
    id: Id, contact_id: Id, p: Admin, db: DbDep
) -> ApiResponse[FacilityOut]:
    row = svc.remove_child(db, p, ReferralFacility, ReferralFacilityContact, "facility_id", FAC,
                           id, contact_id)  # fmt: skip
    return ok(FacilityOut.model_validate(row))


# ---------------------------------------------------------------- vessels


class VesselIn(BaseModel):
    name: Text = Field(examples=["[Kapal 3]"])
    timezone: Literal["Asia/Jakarta", "Asia/Makassar", "Asia/Jayapura"] = Field(
        examples=["Asia/Jakarta"], description="Zona waktu lokal kapal (WIB/WITA/WIT)"
    )
    active: bool = True


class VesselCreateIn(VesselIn):
    code: Code = Field(examples=["VSL-006"])


class VesselDetailOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: Id
    code: str
    name: str
    timezone: str
    active: bool
    updated_at: datetime
    contacts: list[ContactOut]


class VesselContactIn(BaseModel):
    label: Text = Field(examples=["Anjungan"])
    phone: Phone = Field(examples=["+62-000-003"])


VSL = "Kapal"


def _vessel_out(v: Vessel) -> VesselDetailOut:
    contacts = [ContactOut(id=c.id, name=c.label, role=None, phone=c.phone) for c in v.contacts]
    return VesselDetailOut(
        id=v.id, code=v.code, name=v.name, timezone=v.timezone, active=v.active,
        updated_at=v.updated_at, contacts=contacts,
    )  # fmt: skip


@router.get(
    "/vessels",
    summary="Daftar kapal dalam cakupan; `phone` = saran kapal dari nomor penelepon",
    description="Semua role. Default kapal aktif; `status=inactive|all` hanya Admin.",
)
def list_vessels(
    p: PrincipalDep,
    db: DbDep,
    q: Search = None,
    status: StatusQ = "active",
    phone: Annotated[str | None, Query(max_length=40, examples=["+62-000-003"])] = None,
) -> ApiResponse[list[VesselDetailOut]]:
    assert p.scope is not None
    if status != "active" and p.scope.role_code != "ADMIN":
        raise AppError(403, "FORBIDDEN_ROLE", "Hanya Admin yang dapat melihat kapal nonaktif")
    rows = repo.list_vessels(db, p.scope, q, _STATUS[status], phone)
    return ok([_vessel_out(v) for v in rows])


@router.get("/vessels/{id}", summary="Detail kapal dalam cakupan")
def get_vessel(id: Id, p: PrincipalDep, db: DbDep) -> ApiResponse[VesselDetailOut]:
    row = repo.get(db, Vessel, id)
    if row is None or not p.can_see_vessel(row.id):
        raise AppError(404, "NOT_FOUND", "Kapal tidak ditemukan")
    return ok(_vessel_out(row))


@router.post("/vessels", status_code=201, summary="Tambah kapal")
def create_vessel(body: VesselCreateIn, p: Admin, db: DbDep) -> ApiResponse[VesselDetailOut]:
    row = svc.create(db, p, Vessel, "vessel", body.model_dump(), f"Kode {body.code} sudah dipakai")
    return ok(_vessel_out(row))


@router.put("/vessels/{id}", summary="Ubah kapal (kode tetap)")
def update_vessel(id: Id, body: VesselIn, p: Admin, db: DbDep) -> ApiResponse[VesselDetailOut]:
    return ok(_vessel_out(svc.update(db, p, Vessel, "vessel", id, body.model_dump(), VSL)))


@router.post("/vessels/{id}/contacts", status_code=201, summary="Tambah nomor kontak kapal")
def add_vessel_contact(
    id: Id, body: VesselContactIn, p: Admin, db: DbDep
) -> ApiResponse[VesselDetailOut]:
    c = VesselContact(vessel_id=id, **body.model_dump())
    return ok(_vessel_out(svc.add_child(db, p, Vessel, "vessel", id, c, VSL)))


@router.delete("/vessels/{id}/contacts/{contact_id}", summary="Hapus nomor kontak kapal")
def remove_vessel_contact(
    id: Id, contact_id: Id, p: Admin, db: DbDep
) -> ApiResponse[VesselDetailOut]:
    row = svc.remove_child(db, p, Vessel, VesselContact, "vessel_id", "vessel", id, contact_id)
    return ok(_vessel_out(row))


# ---------------------------------------------------------------- asset operators


class OperatorIn(BaseModel):
    name: Text = Field(examples=["[Operator Aset 1]"])
    active: bool = True


class OperatorCreateIn(OperatorIn):
    code: Code = Field(examples=["OPR-002"])


class OperatorOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: Id
    code: str
    name: str
    active: bool
    updated_at: datetime
    contacts: list[ContactOut]


OPR, OPR_E = "Operator", "asset_operator"


@router.get("/asset-operators", summary="Daftar operator aset evakuasi")
def list_operators(
    _: Reader, db: DbDep, q: Search = None, status: StatusQ = "all"
) -> ApiResponse[list[OperatorOut]]:
    return ok(_out(OperatorOut, repo.list_operators(db, q, _STATUS[status])))


@router.get("/asset-operators/{id}", summary="Detail operator aset")
def get_operator(id: Id, _: Reader, db: DbDep) -> ApiResponse[OperatorOut]:
    return ok(OperatorOut.model_validate(_found(repo.get(db, AssetOperator, id), OPR)))


@router.post("/asset-operators", status_code=201, summary="Tambah operator aset")
def create_operator(body: OperatorCreateIn, p: Admin, db: DbDep) -> ApiResponse[OperatorOut]:
    row = svc.create(db, p, AssetOperator, OPR_E, body.model_dump(),
                     f"Kode {body.code} sudah dipakai")  # fmt: skip
    return ok(OperatorOut.model_validate(row))


@router.put("/asset-operators/{id}", summary="Ubah operator aset (kode tetap)")
def update_operator(id: Id, body: OperatorIn, p: Admin, db: DbDep) -> ApiResponse[OperatorOut]:
    row = svc.update(db, p, AssetOperator, OPR_E, id, body.model_dump(), OPR)
    return ok(OperatorOut.model_validate(row))


@router.post("/asset-operators/{id}/contacts", status_code=201, summary="Tambah kontak operator")
def add_operator_contact(id: Id, body: ContactIn, p: Admin, db: DbDep) -> ApiResponse[OperatorOut]:
    c = AssetOperatorContact(operator_id=id, **body.model_dump())
    return ok(OperatorOut.model_validate(svc.add_child(db, p, AssetOperator, OPR_E, id, c, OPR)))


@router.delete("/asset-operators/{id}/contacts/{contact_id}", summary="Hapus kontak operator")
def remove_operator_contact(
    id: Id, contact_id: Id, p: Admin, db: DbDep
) -> ApiResponse[OperatorOut]:
    row = svc.remove_child(db, p, AssetOperator, AssetOperatorContact, "operator_id", OPR_E,
                           id, contact_id)  # fmt: skip
    return ok(OperatorOut.model_validate(row))


# ---------------------------------------------------------------- transport assets


class AssetIn(BaseModel):
    operator_id: Id
    mode: Literal["HELICOPTER", "BOAT", "AMBULANCE"]
    home_base: OptText = Field(default=None, examples=["Balikpapan"])
    medical_level: Literal["BLS", "ALS"] | None = None
    capacity: int | None = Field(default=None, gt=0, le=100)
    range_nm: Decimal | None = Field(default=None, gt=0, max_digits=8, decimal_places=1)
    night_capable: bool = False
    active: bool = True


class AssetCreateIn(AssetIn):
    registration: Code = Field(examples=["PK-XXX1"])


class AssetOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: Id
    registration: str
    operator_id: Id
    operator_name: str
    mode: str
    home_base: str | None
    medical_level: str | None
    capacity: int | None
    range_nm: Decimal | None
    night_capable: bool
    active: bool
    updated_at: datetime


ASSET, ASSET_E = "Aset", "transport_asset"


def _asset_out(a: TransportAsset) -> AssetOut:
    return AssetOut.model_validate({**a.__dict__, "operator_name": a.operator.name})


@router.get("/transport-assets", summary="Daftar aset evakuasi")
def list_assets(
    _: Reader, db: DbDep, q: Search = None, status: StatusQ = "all"
) -> ApiResponse[list[AssetOut]]:
    return ok([_asset_out(a) for a in repo.list_assets(db, q, _STATUS[status])])


@router.get("/transport-assets/{id}", summary="Detail aset evakuasi")
def get_asset(id: Id, _: Reader, db: DbDep) -> ApiResponse[AssetOut]:
    return ok(_asset_out(_found(repo.get(db, TransportAsset, id), ASSET)))


@router.post("/transport-assets", status_code=201, summary="Tambah aset evakuasi")
def create_asset(body: AssetCreateIn, p: Admin, db: DbDep) -> ApiResponse[AssetOut]:
    data = body.model_dump()
    svc.validate(db, TransportAsset, data)
    row = svc.create(db, p, TransportAsset, ASSET_E, data,
                     f"Registrasi {body.registration} sudah dipakai")  # fmt: skip
    return ok(_asset_out(row))


@router.put("/transport-assets/{id}", summary="Ubah aset evakuasi (registrasi tetap)")
def update_asset(id: Id, body: AssetIn, p: Admin, db: DbDep) -> ApiResponse[AssetOut]:
    data = body.model_dump()
    svc.validate(db, TransportAsset, data)
    return ok(_asset_out(svc.update(db, p, TransportAsset, ASSET_E, id, data, ASSET)))


# ---------------------------------------------------------------- reference codes


class RefCodeIn(BaseModel):
    label: Text = Field(examples=["Merah"])
    sort_order: int = Field(default=0, ge=0, le=9999)
    active: bool = True


class RefCodeCreateIn(RefCodeIn):
    code_group: Code = Field(examples=["PRIORITY"])
    code: Code = Field(examples=["RED"])


class RefCodeMasterOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    code_group: str
    code: str
    label: str
    sort_order: int
    active: bool


@router.get(
    "/ref-codes",
    summary="Kode operasional (mis. PRIORITY)",
    description="Semua role. Default kode aktif; `status=inactive|all` hanya Admin.",
)
def list_ref_codes(
    p: PrincipalDep,
    db: DbDep,
    group: Annotated[str | None, Query(examples=["PRIORITY"])] = None,
    status: StatusQ = "active",
) -> ApiResponse[list[RefCodeMasterOut]]:
    assert p.scope is not None
    if status != "active" and p.scope.role_code != "ADMIN":
        raise AppError(403, "FORBIDDEN_ROLE", "Hanya Admin yang dapat melihat kode nonaktif")
    return ok(_out(RefCodeMasterOut, repo.list_ref_codes(db, group, _STATUS[status])))


@router.post("/ref-codes", status_code=201, summary="Tambah kode operasional")
def create_ref_code(body: RefCodeCreateIn, p: Admin, db: DbDep) -> ApiResponse[RefCodeMasterOut]:
    row = svc.create(db, p, RefCode, "ref_code", body.model_dump(),
                     f"Kode {body.code_group}/{body.code} sudah ada")  # fmt: skip
    return ok(RefCodeMasterOut.model_validate(row))


@router.put("/ref-codes/{code_group}/{code}", summary="Ubah label, urutan, status kode")
def update_ref_code(
    code_group: str, code: str, body: RefCodeIn, p: Admin, db: DbDep
) -> ApiResponse[RefCodeMasterOut]:
    row = svc.update(db, p, RefCode, "ref_code", (code_group, code), body.model_dump(), "Kode")
    return ok(RefCodeMasterOut.model_validate(row))
