"""Admin "Integrasi perangkat" and "Tinjauan data perangkat" (docs/specs/GATEWAY_CONTEC.md A3, A4,
A6): vessel public IPs, which monitors may send, Contec code map, and what arrived. Admin only;
the review shows counts and codes, never vital values (rule 3)."""

import uuid
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import select

from app.auth.deps import DbDep, Principal, require_role
from app.core.response import ApiResponse, PageMeta, ok
from app.models.access import Device
from app.services import admin_service
from app.services import gateway_admin_service as svc

router = APIRouter(prefix="/v1/gateway", tags=["gateway-admin"])
Admin = Annotated[Principal, Depends(require_role("ADMIN"))]
Status = Literal["ACTIVE", "INACTIVE"]
Code = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]


class GatewayVesselOut(BaseModel):
    vessel_id: uuid.UUID
    code: str
    name: str
    timezone: str
    status: Status | None = Field(description="NULL = belum didaftarkan di gateway")
    ips: list[str]


class GatewayVesselIn(BaseModel):
    status: Status
    ips: list[str] = Field(
        max_length=10,
        examples=[["203.0.113.45", "203.0.113.46"]],
        description="IP publik statis kapal; menggantikan daftar lama",
    )


def _vessel_out(r: svc.VesselRow) -> GatewayVesselOut:
    v = r.vessel
    return GatewayVesselOut(vessel_id=v.id, code=v.code, name=v.name, timezone=v.timezone,
                            status=r.status, ips=r.ips)  # fmt: skip


@router.get("/vessels", summary="Kapal dan IP publik untuk gateway")
def list_vessels(_: Admin, db: DbDep) -> ApiResponse[list[GatewayVesselOut]]:
    return ok([_vessel_out(r) for r in svc.list_vessels(db)])


@router.put(
    "/vessels/{vessel_id}",
    summary="Daftarkan/ubah kapal di gateway",
    responses={409: {"description": "CONFLICT: IP sudah dipakai kapal lain"}},
)
def set_vessel(
    vessel_id: uuid.UUID, body: GatewayVesselIn, p: Admin, db: DbDep
) -> ApiResponse[GatewayVesselOut]:
    return ok(_vessel_out(svc.set_vessel(db, p, vessel_id, body.status, body.ips)))


class GatewayDeviceOut(BaseModel):
    device_id: uuid.UUID
    external_id: str = Field(description="Harus sama dengan MSH-4 yang dikirim monitor")
    model: str
    vessel_id: uuid.UUID | None = Field(description="Kapal tempat monitor terpasang sekarang")
    vessel_name: str | None
    status: Status | None = Field(description="NULL = belum didaftarkan di gateway")
    max_msg_per_min: int | None


class GatewayDeviceIn(BaseModel):
    status: Status
    max_msg_per_min: int = Field(120, ge=1, le=600)


def _devices_out(db: DbDep, devices: list[Device]) -> list[GatewayDeviceOut]:
    g = svc.device_gateway(db, [d.id for d in devices])
    out = []
    for d in devices:
        cur = admin_service.current_placement(db, d.id)
        gd = g.get(d.id)
        out.append(GatewayDeviceOut(
            device_id=d.id, external_id=d.external_id, model=d.model,
            vessel_id=cur.vessel_id if cur else None,
            vessel_name=cur.vessel.name if cur else None,
            status=gd.status if gd else None,
            max_msg_per_min=gd.max_msg_per_min if gd else None,
        ))  # fmt: skip
    return out


@router.get("/devices", summary="Patient monitor dan statusnya di gateway")
def list_devices(_: Admin, db: DbDep) -> ApiResponse[list[GatewayDeviceOut]]:
    devices = list(
        db.scalars(select(Device).where(Device.type == "MONITOR").order_by(Device.external_id))
    )
    return ok(_devices_out(db, devices))


@router.put("/devices/{device_id}", summary="Izinkan/blokir monitor di gateway")
def set_device(
    device_id: uuid.UUID, body: GatewayDeviceIn, p: Admin, db: DbDep
) -> ApiResponse[GatewayDeviceOut]:
    d = svc.set_device(db, p, device_id, body.status, body.max_msg_per_min)
    return ok(_devices_out(db, [d])[0])


class CodeMapOut(BaseModel):
    source_code: str = Field(examples=["8867-4"], description="OBX-3 dari Contec")
    measure_code: str = Field(examples=["HR"])
    unit: str = Field(examples=["/min"])


class CodeMapIn(BaseModel):
    measure_code: Code
    unit: Code


@router.get("/measure-codes", summary="Pemetaan kode parameter Contec")
def list_codes(_: Admin, db: DbDep) -> ApiResponse[list[CodeMapOut]]:
    return ok([CodeMapOut(source_code=c.source_code, measure_code=c.measure_code, unit=c.unit)
               for c in svc.list_codes(db)])  # fmt: skip


@router.put("/measure-codes/{source_code}", summary="Tambah/ubah pemetaan kode")
def set_code(source_code: Code, body: CodeMapIn, p: Admin, db: DbDep) -> ApiResponse[CodeMapOut]:
    c = svc.set_code(db, p, source_code, body.measure_code, body.unit)
    return ok(CodeMapOut(source_code=c.source_code, measure_code=c.measure_code, unit=c.unit))


class Deleted(BaseModel):
    deleted: bool = True


@router.delete("/measure-codes/{source_code}", summary="Hapus pemetaan kode")
def delete_code(source_code: Code, p: Admin, db: DbDep) -> ApiResponse[Deleted]:
    svc.delete_code(db, p, source_code)
    return ok(Deleted())


class UnmappedOut(BaseModel):
    code: str = Field(examples=["10"])
    name: str = Field(examples=["PVCs"])
    unit: str = Field(examples=["bpm"])
    type: str = Field(examples=["NM"])


class ReviewOut(BaseModel):
    kind: Literal["ACCEPTED", "UNKNOWN_DEVICE", "DEVICE_IP_MISMATCH"]
    received_at: datetime
    device_external_id: str
    source_event_id: str
    sender_ip: str
    vessel_code: str | None = Field(description="Kapal milik IP pengirim (pesan ditolak)")
    readings: int | None = Field(
        description="Jumlah nilai tersimpan; nilai vital tidak ditampilkan"
    )
    unmapped_codes: list[str]
    unmapped: list[UnmappedOut] = Field(
        description="Nama (OBX-3.2), satuan (OBX-6), tipe (OBX-2) per kode tak dikenal; tanpa nilai"
    )
    clock_skew_seconds: int | None


ReviewQ = Annotated[
    str | None, Query(max_length=100, description="Monitor, ID pesan, IP, atau kode")
]
ReviewKind = Annotated[Literal["ACCEPTED", "UNMAPPED", "REJECTED"] | None, Query()]


@router.get("/review", summary="Tinjauan data perangkat: kiriman terbaru dan penolakan")
def review(
    _: Admin,
    db: DbDep,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    q: ReviewQ = None,
    kind: ReviewKind = None,
) -> ApiResponse[list[ReviewOut]]:
    """`meta.total` = all rows matching `q`/`kind`; `data` = the newest `limit` of them."""
    items, total = svc.review(db, limit, q, kind)
    return ok([ReviewOut(**i.__dict__) for i in items], PageMeta(limit=limit, total=total))
