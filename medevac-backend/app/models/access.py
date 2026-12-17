"""ORM for access tables. Schema source of truth: migrations/versions/001_core.py."""

import uuid
from datetime import datetime
from ipaddress import IPv4Address, IPv6Address
from typing import TYPE_CHECKING, Any

from sqlalchemy import ForeignKey, text
from sqlalchemy.dialects.postgresql import INET, JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.db import Base

if TYPE_CHECKING:
    from app.models.cases import VesselContact


def uuid_pk() -> Mapped[uuid.UUID]:
    return mapped_column(primary_key=True, server_default=text("gen_random_uuid()"))


# Inactive actor of events the system does by itself (migration 013); never logs in.
SYSTEM_USER_ID = uuid.UUID("00000000-0000-0000-0000-000000000001")


class User(Base):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = uuid_pk()
    username: Mapped[str]
    full_name: Mapped[str]
    phone: Mapped[str | None]
    password_hash: Mapped[str]
    is_active: Mapped[bool] = mapped_column(server_default=text("true"))
    token_version: Mapped[int] = mapped_column(server_default=text("0"))
    must_change_password: Mapped[bool] = mapped_column(server_default=text("false"))
    updated_at: Mapped[datetime] = mapped_column(server_default=text("now()"))


class Vessel(Base):
    __tablename__ = "vessels"

    id: Mapped[uuid.UUID] = uuid_pk()
    code: Mapped[str]
    name: Mapped[str]
    timezone: Mapped[str]
    active: Mapped[bool] = mapped_column(server_default=text("true"))
    updated_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    updated_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))

    # Active vessel contacts; loaded in one extra query per list (no N+1).
    contacts: Mapped[list["VesselContact"]] = relationship(
        lazy="selectin",
        order_by="VesselContact.created_at",
        primaryjoin="and_(Vessel.id == VesselContact.vessel_id, VesselContact.active)",
        viewonly=True,
    )


class UserRoleScope(Base):
    __tablename__ = "user_role_scopes"

    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    role_code: Mapped[str]
    vessel_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("vessels.id"))  # NULL = all
    starts_at: Mapped[datetime]
    ends_at: Mapped[datetime | None]

    vessel: Mapped[Vessel | None] = relationship(lazy="joined")


class DoctorProfile(Base):
    __tablename__ = "doctor_profiles"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    specialty: Mapped[str | None]


class DutyShift(Base):
    """Doctor on-duty window; `vessel_id` NULL = all vessels. MAIN or BACKUP."""

    __tablename__ = "duty_shifts"

    id: Mapped[uuid.UUID] = uuid_pk()
    doctor_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("doctor_profiles.user_id"))
    vessel_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("vessels.id"))
    starts_at: Mapped[datetime]
    ends_at: Mapped[datetime]
    duty_type: Mapped[str]

    doctor: Mapped[User] = relationship(
        lazy="joined",
        primaryjoin="DutyShift.doctor_id == User.id",
        foreign_keys=[doctor_id],
        viewonly=True,
    )
    vessel: Mapped[Vessel | None] = relationship(lazy="joined")


class Device(Base):
    """GPS or patient monitor; identity = vendor + external_id. Placements: DeviceAssignment."""

    __tablename__ = "devices"

    id: Mapped[uuid.UUID] = uuid_pk()
    vendor: Mapped[str]
    model: Mapped[str]
    type: Mapped[str]
    external_id: Mapped[str]


class DeviceAssignment(Base):
    """Device on a vessel from installed_at to removed_at (NULL = still there); no overlap (DB)."""

    __tablename__ = "device_assignments"

    id: Mapped[uuid.UUID] = uuid_pk()
    device_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("devices.id"))
    vessel_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("vessels.id"))
    installed_at: Mapped[datetime]
    removed_at: Mapped[datetime | None]
    verified_at: Mapped[datetime | None]

    vessel: Mapped[Vessel] = relationship(lazy="joined")


class RefreshToken(Base):
    __tablename__ = "refresh_tokens"

    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    family_id: Mapped[uuid.UUID]
    token_hash: Mapped[str]
    ctx_scope_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("user_role_scopes.id"))
    expires_at: Mapped[datetime]
    used_at: Mapped[datetime | None]
    revoked_at: Mapped[datetime | None]
    created_ip: Mapped[IPv4Address | IPv6Address | None] = mapped_column(INET)
    user_agent: Mapped[str | None]
    created_at: Mapped[datetime] = mapped_column(server_default=text("now()"))


class AuditEvent(Base):
    """Append-only (DB trigger). Never put clinical content, passwords or tokens in `details`."""

    __tablename__ = "audit_events"

    id: Mapped[uuid.UUID] = uuid_pk()
    occurred_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    request_id: Mapped[str | None]
    actor_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    ctx_scope_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("user_role_scopes.id"))
    action: Mapped[str]
    entity_type: Mapped[str | None]
    entity_id: Mapped[uuid.UUID | None]
    ip: Mapped[IPv4Address | IPv6Address | None] = mapped_column(INET)
    details: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
