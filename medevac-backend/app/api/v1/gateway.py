"""Contec gateway endpoints (docs/specs/GATEWAY_CONTEC.md): registry the gateway caches, and the
ingest of one parsed HL7 message. Machine caller with the gateway token, not a user session."""

import base64
import uuid
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any, Literal

from fastapi import APIRouter, Depends
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, IPvAnyAddress, field_validator

from app.auth.deps import DbDep, gateway_key
from app.core.response import ApiResponse, ok
from app.services import gateway_admin_service as admin_svc
from app.services import gateway_service as svc

router = APIRouter(prefix="/v1/ingest", tags=["gateway"], dependencies=[Depends(gateway_key)])
UNAUTH: dict[int | str, dict[str, Any]] = {
    401: {"description": "Token gateway salah atau tidak ada"}
}


class RegistryVesselOut(BaseModel):
    vessel_code: str = Field(examples=["VSL-003"])
    timezone: str = Field(examples=["Asia/Jakarta"], description="Zona waktu jam monitor")
    allowed_public_ips: list[str] = Field(examples=[["203.0.113.45", "203.0.113.46"]])


class RegistryDeviceOut(BaseModel):
    device_external_id: str = Field(examples=["CMS-7Q2281"], description="HL7 MSH-4")
    model: str = Field(examples=["CMS8000"])
    vessel_code: str = Field(description="Kapal tempat monitor terpasang sekarang")
    max_msg_per_min: int = Field(examples=[120])


class RegistryCodeOut(BaseModel):
    source: str = Field(examples=["CONTEC_HL7"])
    source_code: str = Field(examples=["8867-4"], description="OBX-3")
    measure_code: str = Field(examples=["HR"])
    unit: str = Field(examples=["/min"])


class RegistryOut(BaseModel):
    vessels: list[RegistryVesselOut]
    devices: list[RegistryDeviceOut]
    measure_codes: list[RegistryCodeOut]


@router.get(
    "/registry", summary="Gateway: kapal, monitor, dan pemetaan kode aktif", responses=UNAUTH
)
def get_registry(db: DbDep) -> ApiResponse[RegistryOut]:
    r = svc.registry(db, datetime.now(UTC))
    return ok(
        RegistryOut(
            vessels=[
                RegistryVesselOut(vessel_code=c, timezone=tz, allowed_public_ips=ips)
                for c, tz, ips in r.vessels
            ],
            devices=[
                RegistryDeviceOut(device_external_id=e, model=m, vessel_code=v, max_msg_per_min=n)
                for e, m, v, n in r.devices
            ],
            measure_codes=[
                RegistryCodeOut(
                    source=c.source,
                    source_code=c.source_code,
                    measure_code=c.measure_code,
                    unit=c.unit,
                )
                for c in r.codes
            ],
        )  # fmt: skip
    )


class ReadingIn(BaseModel):
    model_config = ConfigDict(extra="ignore")  # seq, source_code, result_status: gateway context

    measure_code: str = Field(max_length=20, examples=["HR"])
    value: Decimal = Field(examples=["112"])
    unit: str | None = Field(None, max_length=20, examples=["/min"])
    measured_at: AwareDatetime = Field(description="OBX-14, sudah UTC")


class WaveformIn(BaseModel):
    """One waveform packet (OBX type ST): Base64 of unsigned 8-bit samples, uncalibrated."""

    code: str = Field(
        max_length=10, examples=["15"], description="OBX-3.1: 14 RESP, 15 PLETH, 16/17/19/20 ABP"
    )
    name: str = Field("", max_length=40, examples=["Pleth"], description="OBX-3.2")
    measured_at: AwareDatetime = Field(description="OBX-14, sudah UTC")
    data: str = Field(max_length=6000, examples=["VlZWVVRTUlBOTEtJR0VDQT89Ojo5"])

    @field_validator("data")
    @classmethod
    def _base64(cls, v: str) -> str:
        try:
            n = len(base64.b64decode(v, validate=True))
        except ValueError as e:
            raise ValueError("bukan Base64") from e
        if not 0 < n <= 4096:
            raise ValueError("1 sampai 4096 byte")
        return v


class UnmappedIn(BaseModel):
    """What the monitor sent for an unmapped OBX (no value), so the admin can map it."""

    code: str = Field(max_length=100, examples=["10"], description="OBX-3.1")
    name: str = Field("", max_length=100, examples=["PVCs"], description="OBX-3.2")
    unit: str = Field("", max_length=40, examples=["bpm"], description="OBX-6")
    type: str = Field("", max_length=10, examples=["NM"], description="OBX-2")


class MonitorMessageIn(BaseModel):
    """One ORU^R01 the gateway accepted (spec "JSON dari gateway ke MEDSA")."""

    model_config = ConfigDict(extra="ignore")  # sent_at_device_local, message_type, ... : info only

    schema_version: Literal["1.0"]
    source: Literal["CONTEC_HL7"]
    gateway_id: str = Field(max_length=40, examples=["GW-01"])
    received_at: AwareDatetime
    sender_ip: IPvAnyAddress = Field(examples=["203.0.113.45"])
    vessel_code: str = Field(max_length=40, examples=["VSL-003"])
    device_external_id: str = Field(max_length=100, examples=["CMS-7Q2281"])
    source_event_id: str = Field(min_length=1, max_length=200, examples=["MSG-7Q2281-000184"])
    hl7_version: str | None = Field(None, max_length=20, examples=["2.3.1"])
    sent_at: AwareDatetime | None = None
    readings: list[ReadingIn] = Field(max_length=100)
    unmapped_codes: list[str] = Field(default_factory=list, max_length=100)
    unmapped: list[UnmappedIn] = Field(default_factory=list, max_length=100)
    waveforms: list[WaveformIn] = Field(default_factory=list, max_length=20)
    raw_ref: str | None = Field(None, max_length=300)
    raw_sha256: str | None = Field(None, pattern=r"^[0-9a-f]{64}$")


class MonitorStoredOut(BaseModel):
    status: Literal["accepted"] = "accepted"
    ingest_event_id: uuid.UUID
    duplicate: bool = Field(description="true = pesan kiriman ulang, tidak disimpan lagi")
    readings_stored: int
    device_assignment_id: uuid.UUID | None
    active_monitor_session_id: uuid.UUID | None


@router.post(
    "/monitor",
    summary="Gateway: satu pesan monitor Contec (staging, belum RME)",
    responses={**UNAUTH, 422: {"description": "DEVICE_UNKNOWN / DEVICE_VESSEL_MISMATCH / "
                                              "VALIDATION_ERROR (kode ukur tidak dikenal)"}},
)  # fmt: skip
def ingest_monitor(body: MonitorMessageIn, db: DbDep) -> ApiResponse[MonitorStoredOut]:
    s = svc.ingest(
        db,
        svc.Message(
            source=body.source,
            gateway_id=body.gateway_id,
            sender_ip=body.sender_ip,
            vessel_code=body.vessel_code,
            device_external_id=body.device_external_id,
            source_event_id=body.source_event_id,
            hl7_version=body.hl7_version,
            sent_at=body.sent_at,
            received_at=body.received_at,
            readings=[
                svc.Reading(r.measure_code, r.value, r.unit, r.measured_at) for r in body.readings
            ],
            unmapped_codes=body.unmapped_codes,
            unmapped=[u.model_dump() for u in body.unmapped],
            waveforms=[
                svc.Waveform(w.code, w.name, w.measured_at, base64.b64decode(w.data))
                for w in body.waveforms
            ],
            raw_ref=body.raw_ref,
            raw_sha256=body.raw_sha256,
        ),  # fmt: skip
    )
    return ok(
        MonitorStoredOut(
            ingest_event_id=s.ingest_event_id,
            duplicate=s.duplicate,
            readings_stored=s.readings_stored,
            device_assignment_id=s.device_assignment_id,
            active_monitor_session_id=s.active_monitor_session_id,
        )  # fmt: skip
    )


class RejectionIn(BaseModel):
    """A message the gateway refused with ACK AR (B5, B6); metadata only, no HL7 content."""

    gateway_id: str = Field(max_length=40)
    reason: Literal["UNKNOWN_DEVICE", "DEVICE_IP_MISMATCH"]
    device_external_id: str = Field(max_length=100, examples=["CMS-7Q2290"])
    source_event_id: str = Field(min_length=1, max_length=200)
    sender_ip: IPvAnyAddress
    vessel_code: str | None = Field(None, max_length=40)
    received_at: AwareDatetime


class Accepted(BaseModel):
    status: Literal["accepted"] = "accepted"


@router.post("/rejections", summary="Gateway: laporan pesan yang ditolak (Tinjauan data perangkat)",
             responses=UNAUTH)  # fmt: skip
def report_rejection(body: RejectionIn, db: DbDep) -> ApiResponse[Accepted]:
    admin_svc.add_rejection(db, body.gateway_id, body.reason, body.device_external_id,
                            body.source_event_id, body.sender_ip, body.vessel_code,
                            body.received_at)  # fmt: skip
    return ok(Accepted())
