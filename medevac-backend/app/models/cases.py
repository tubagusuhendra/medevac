"""ORM for case, intake and cross-cutting tables. Schema source of truth: migrations/versions/."""

import uuid
from datetime import datetime
from decimal import Decimal
from ipaddress import IPv4Address, IPv6Address
from typing import Any

from sqlalchemy import FetchedValue, ForeignKey, func, select, text
from sqlalchemy.dialects.postgresql import ARRAY, INET, JSONB
from sqlalchemy.orm import Mapped, column_property, mapped_column, relationship
from sqlalchemy.types import Text

from app.core.db import Base
from app.models.access import Device, User, Vessel, uuid_pk


class RefCode(Base):
    __tablename__ = "ref_codes"

    code_group: Mapped[str] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(primary_key=True)
    label: Mapped[str]
    sort_order: Mapped[int]
    active: Mapped[bool]


class VesselContact(Base):
    __tablename__ = "vessel_contacts"

    id: Mapped[uuid.UUID] = uuid_pk()
    vessel_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("vessels.id"))
    label: Mapped[str]
    phone: Mapped[str]
    active: Mapped[bool] = mapped_column(server_default=text("true"))
    created_at: Mapped[datetime] = mapped_column(server_default=text("now()"))


class IntakeReport(Base):
    __tablename__ = "intake_reports"

    id: Mapped[uuid.UUID] = uuid_pk()
    report_no: Mapped[str] = mapped_column(server_default=FetchedValue())  # sequence default in DB
    idempotency_key: Mapped[str | None]
    case_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("cases.id"))
    vessel_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("vessels.id"))
    channel: Mapped[str]
    condition: Mapped[str | None]
    incident_types: Mapped[list[str]] = mapped_column(ARRAY(Text), server_default=text("'{}'"))
    complaint: Mapped[str | None]
    patient_hint: Mapped[str | None]
    reporter_name: Mapped[str | None]
    callback_phone: Mapped[str | None]
    incident_at: Mapped[datetime | None]
    reported_at: Mapped[datetime]
    received_at: Mapped[datetime]
    entered_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    time_source: Mapped[str]
    entered_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    edited_at: Mapped[datetime | None]
    cancelled_at: Mapped[datetime | None]
    cancelled_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    cancel_reason: Mapped[str | None]

    vessel: Mapped[Vessel | None] = relationship(lazy="joined")
    reporter: Mapped[User] = relationship(lazy="joined", foreign_keys=[entered_by])
    # Only `case_no`/`operational_status` are read from this (IntakeOut.case); never joined eagerly
    # with the full Case graph, so no clinical content rides along with a report.
    case: Mapped["Case | None"] = relationship(lazy="joined", viewonly=True)


class CaseEvent(Base):
    """Append-only (DB trigger)."""

    __tablename__ = "case_events"

    id: Mapped[uuid.UUID] = uuid_pk()
    case_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("cases.id"))
    event_type: Mapped[str]
    event_at: Mapped[datetime]
    entered_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    time_source: Mapped[str]
    actor_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    reason: Mapped[str | None]
    data: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    request_id: Mapped[str | None]

    actor: Mapped[User] = relationship(lazy="joined")


class Case(Base):
    __tablename__ = "cases"

    id: Mapped[uuid.UUID] = uuid_pk()
    case_no: Mapped[str] = mapped_column(server_default=FetchedValue())  # sequence default in DB
    vessel_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("vessels.id"))
    priority_code: Mapped[str] = mapped_column(server_default=text("'P3'"))
    operational_status: Mapped[str] = mapped_column(server_default=text("'NEW'"))
    source: Mapped[str] = mapped_column(server_default=text("'ALARM_CENTER'"))
    workflow: Mapped[str] = mapped_column(server_default=text("'ASSESSMENT'"))
    severity_code: Mapped[str] = mapped_column(server_default=text("'OBSERVATION'"))
    classification_code: Mapped[str] = mapped_column(server_default=text("'TRAUMA'"))
    submitted_at: Mapped[datetime | None]  # NULL = Site Medic draft
    info_returned_at: Mapped[datetime | None]
    deleted_at: Mapped[datetime | None]
    # Form sections (REQUIREMENTS §0.1 "Data kasus"); shape validated by the API schema.
    patient: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    vital: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    geo: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    field_situation: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    review: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    clinical: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    clinical_submitted_at: Mapped[datetime | None]
    evacuation: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    evacuation_status: Mapped[str] = mapped_column(server_default=text("'NOT_STARTED'"))
    pic_user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    related_case_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("cases.id"))
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    updated_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    # Queue durations count from the first report, not from case creation or PIC change.
    reported_at: Mapped[datetime | None] = column_property(
        select(func.min(IntakeReport.reported_at))
        .where(IntakeReport.case_id == id)
        .correlate_except(IntakeReport)
        .scalar_subquery()
    )
    # When the operator closed it (event time, not entry time); NULL while open, so the queue
    # duration stops at CLOSE and runs again after REOPEN. Uses ix_case_events_case.
    closed_at: Mapped[datetime | None] = column_property(
        select(func.max(CaseEvent.event_at))
        .where(
            CaseEvent.case_id == id,
            CaseEvent.event_type == "CLOSE",
            operational_status == "CLOSED",
        )
        .correlate_except(CaseEvent)
        .scalar_subquery()
    )

    vessel: Mapped[Vessel | None] = relationship(lazy="joined")
    pic: Mapped[User | None] = relationship(lazy="joined", foreign_keys=[pic_user_id])
    creator: Mapped[User] = relationship(lazy="joined", foreign_keys=[created_by])


class CasePositionSnapshot(Base):
    """Where the vessel was when the case opened. Append-only (DB trigger); `lat`/`lon` are vessel
    coordinates, not patient data."""

    __tablename__ = "case_position_snapshots"

    id: Mapped[uuid.UUID] = uuid_pk()
    case_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("cases.id"))
    vessel_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("vessels.id"))
    lat: Mapped[Decimal]
    lon: Mapped[Decimal]
    source_type: Mapped[str]  # DEVICE | MANUAL
    measured_at: Mapped[datetime]  # event time of the fix
    entered_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    time_source: Mapped[str]
    actor_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))


class DoctorAssignment(Base):
    """One row per assignment; a REASSIGN keeps the old row (REASSIGNED) and adds a new one."""

    __tablename__ = "doctor_assignments"

    id: Mapped[uuid.UUID] = uuid_pk()
    case_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("cases.id"))
    doctor_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("doctor_profiles.user_id"))
    status: Mapped[str] = mapped_column(server_default=text("'ASSIGNED'"))
    previous_assignment_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("doctor_assignments.id")
    )
    assigned_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    assigned_at: Mapped[datetime]  # event time of the assignment
    responded_at: Mapped[datetime | None]
    ended_at: Mapped[datetime | None]
    reason: Mapped[str | None]
    created_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    updated_at: Mapped[datetime] = mapped_column(server_default=text("now()"))

    doctor: Mapped[User] = relationship(
        lazy="joined",
        primaryjoin="DoctorAssignment.doctor_id == User.id",
        foreign_keys="DoctorAssignment.doctor_id",
        viewonly=True,
    )


class CaseWorkLog(Base):
    """Medical Work Log entry. Append-only (DB trigger)."""

    __tablename__ = "case_work_logs"

    id: Mapped[uuid.UUID] = uuid_pk()
    case_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("cases.id"))
    entry_type: Mapped[str]
    notes: Mapped[str]
    actor_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    role_code: Mapped[str]
    event_at: Mapped[datetime]
    entered_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    time_source: Mapped[str]

    actor: Mapped[User] = relationship(lazy="joined")


class OutboxEvent(Base):
    """Never put clinical content in `payload`; the worker forwards it to notifications."""

    __tablename__ = "outbox_events"

    id: Mapped[uuid.UUID] = uuid_pk()
    request_id: Mapped[str | None]
    event_type: Mapped[str]
    aggregate_type: Mapped[str]
    aggregate_id: Mapped[uuid.UUID]
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)


class Attachment(Base):
    """File on a case (P1.02). Metadata here, bytes in object storage under `storage_key`.
    Soft delete only (`deleted_at/by`); the object stays until retention removes it."""

    __tablename__ = "attachments"

    id: Mapped[uuid.UUID] = uuid_pk()
    case_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("cases.id"))
    category: Mapped[str]
    file_name: Mapped[str]
    content_type: Mapped[str]
    size_bytes: Mapped[int]
    sha256: Mapped[str]
    storage_key: Mapped[str]
    caption: Mapped[str | None]
    event_at: Mapped[datetime | None]
    uploaded_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    deleted_at: Mapped[datetime | None]
    deleted_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))

    uploader: Mapped[User] = relationship(lazy="joined", foreign_keys=[uploaded_by])


class Patient(Base):
    """Minimal mapping: the encounter needs a patient row (001). Identity stays in `cases.patient`
    until the structured RME (P0.03) is built; this row only carries the display name."""

    __tablename__ = "patients"

    id: Mapped[uuid.UUID] = uuid_pk()
    full_name: Mapped[str]
    is_temporary: Mapped[bool] = mapped_column(server_default=text("false"))
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))


class Encounter(Base):
    """One per case (`uq_encounters_case_id`): the patient episode vitals and recordings hang on."""

    __tablename__ = "encounters"

    id: Mapped[uuid.UUID] = uuid_pk()
    case_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("cases.id"))
    patient_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("patients.id"))
    status: Mapped[str] = mapped_column(server_default=text("'OPEN'"))
    created_at: Mapped[datetime] = mapped_column(server_default=text("now()"))


class MonitorSession(Base):
    """Site Medic confirmed a monitor is on the patient (VR-01); ended_at NULL = active."""

    __tablename__ = "monitor_sessions"

    id: Mapped[uuid.UUID] = uuid_pk()
    encounter_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("encounters.id"))
    device_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("devices.id"))
    started_at: Mapped[datetime]
    time_source: Mapped[str]
    confirmed_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    ended_at: Mapped[datetime | None]
    ended_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    end_reason: Mapped[str | None]
    created_at: Mapped[datetime] = mapped_column(server_default=text("now()"))

    device: Mapped[Device] = relationship(lazy="joined")
    confirmer: Mapped[User] = relationship(lazy="joined", foreign_keys=[confirmed_by])


class VitalRecording(Base):
    """Timed copy of monitor readings into observations (VR-02..13). Status RUNNING / COMPLETED /
    STOPPED; the last two are final."""

    __tablename__ = "vital_recordings"

    id: Mapped[uuid.UUID] = uuid_pk()
    encounter_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("encounters.id"))
    monitor_session_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("monitor_sessions.id"))
    status: Mapped[str] = mapped_column(server_default=text("'RUNNING'"))
    duration_minutes: Mapped[int]
    interval_seconds: Mapped[int]
    started_at: Mapped[datetime]
    planned_end_at: Mapped[datetime]
    ended_at: Mapped[datetime | None]
    started_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    started_role: Mapped[str]
    stopped_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    stop_reason: Mapped[str | None]
    note: Mapped[str | None]
    points_recorded: Mapped[int] = mapped_column(server_default=text("0"))
    gap_intervals: Mapped[int] = mapped_column(server_default=text("0"))
    created_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    updated_at: Mapped[datetime] = mapped_column(server_default=text("now()"))

    starter: Mapped[User] = relationship(lazy="joined", foreign_keys=[started_by])
    stopper: Mapped[User | None] = relationship(lazy="joined", foreign_keys=[stopped_by])
    session: Mapped[MonitorSession] = relationship(lazy="joined")


class MonitorReading(Base):
    """Staging value from a patient monitor (not RME). Append-only (DB trigger)."""

    __tablename__ = "monitor_readings"

    id: Mapped[uuid.UUID] = uuid_pk()
    device_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("devices.id"))
    device_assignment_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("device_assignments.id"))
    source_event_id: Mapped[str]
    measure_code: Mapped[str]
    value: Mapped[Decimal]
    unit: Mapped[str | None]
    measured_at: Mapped[datetime]
    received_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    ingest_event_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("ingest_events.id"))


class MonitorWaveform(Base):
    """Waveform packet from a patient monitor: raw 8-bit samples, uncalibrated, short retention."""

    __tablename__ = "monitor_waveforms"

    id: Mapped[uuid.UUID] = uuid_pk()
    device_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("devices.id"))
    ingest_event_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("ingest_events.id", ondelete="CASCADE")
    )
    source_event_id: Mapped[str]
    channel: Mapped[str]
    label: Mapped[str]
    measured_at: Mapped[datetime]
    data: Mapped[bytes]
    received_at: Mapped[datetime] = mapped_column(server_default=text("now()"))


class Observation(Base):
    """Vital in the RME. Append-only (DB trigger, VR-13). recording_id = copied by a recording."""

    __tablename__ = "observations"

    id: Mapped[uuid.UUID] = uuid_pk()
    encounter_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("encounters.id"))
    measure_code: Mapped[str]
    value: Mapped[Decimal]
    unit: Mapped[str | None]
    source_type: Mapped[str]
    measured_at: Mapped[datetime]
    entered_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    time_source: Mapped[str]
    entered_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    recording_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("vital_recordings.id"))
    bucket_start: Mapped[datetime | None]
    monitor_reading_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("monitor_readings.id"))


class GatewayVessel(Base):
    """Vessel known to the Contec gateway (GATEWAY_CONTEC.md B2); IPs in GatewayVesselIp."""

    __tablename__ = "gateway_vessels"

    vessel_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("vessels.id"), primary_key=True)
    status: Mapped[str] = mapped_column(server_default=text("'ACTIVE'"))
    updated_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    updated_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))

    vessel: Mapped[Vessel] = relationship(lazy="joined")
    ips: Mapped[list["GatewayVesselIp"]] = relationship(lazy="selectin")


class GatewayVesselIp(Base):
    __tablename__ = "gateway_vessel_ips"

    ip: Mapped[IPv4Address | IPv6Address] = mapped_column(INET, primary_key=True)
    vessel_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("gateway_vessels.vessel_id"))


class GatewayDevice(Base):
    """Monitor allowed through the gateway (B5, B7); MSH-4 = devices.external_id."""

    __tablename__ = "gateway_devices"

    device_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("devices.id"), primary_key=True)
    max_msg_per_min: Mapped[int] = mapped_column(server_default=text("120"))
    status: Mapped[str] = mapped_column(server_default=text("'ACTIVE'"))
    updated_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    updated_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))

    device: Mapped[Device] = relationship(lazy="joined")


class MeasureCodeMap(Base):
    __tablename__ = "measure_code_map"

    source: Mapped[str] = mapped_column(primary_key=True)
    source_code: Mapped[str] = mapped_column(primary_key=True)
    measure_code: Mapped[str]
    unit: Mapped[str]


class IngestEvent(Base):
    """One accepted gateway message (C3). The raw HL7 stays in the gateway archive (raw_ref)."""

    __tablename__ = "ingest_events"

    id: Mapped[uuid.UUID] = uuid_pk()
    source: Mapped[str]
    device_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("devices.id"))
    source_event_id: Mapped[str]
    gateway_id: Mapped[str]
    sender_ip: Mapped[IPv4Address | IPv6Address] = mapped_column(INET)
    hl7_version: Mapped[str | None]
    sent_at: Mapped[datetime | None]
    received_at: Mapped[datetime]
    clock_skew_seconds: Mapped[int | None]
    unmapped_codes: Mapped[list[str]] = mapped_column(ARRAY(Text), server_default=text("'{}'"))
    # [{code, name, unit, type}] from OBX-3/6/2; never values (rule 3)
    unmapped: Mapped[list[dict[str, str]]] = mapped_column(JSONB, server_default=text("'[]'"))
    raw_ref: Mapped[str | None]
    raw_sha256: Mapped[str | None]


class GatewayRejection(Base):
    """Message refused at the gateway (UNKNOWN_DEVICE, DEVICE_IP_MISMATCH); metadata only."""

    __tablename__ = "gateway_rejections"

    id: Mapped[uuid.UUID] = uuid_pk()
    gateway_id: Mapped[str]
    reason: Mapped[str]
    device_external_id: Mapped[str]
    source_event_id: Mapped[str]
    sender_ip: Mapped[IPv4Address | IPv6Address] = mapped_column(INET)
    vessel_code: Mapped[str | None]
    received_at: Mapped[datetime]
