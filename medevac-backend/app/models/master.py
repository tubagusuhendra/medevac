"""ORM for master data. Schema source of truth: migrations/versions/002_*.py."""

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import ForeignKey, text
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.types import Text

from app.core.db import Base
from app.models.access import uuid_pk


class ReferralFacilityContact(Base):
    __tablename__ = "referral_facility_contacts"

    id: Mapped[uuid.UUID] = uuid_pk()
    facility_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("referral_facilities.id"))
    name: Mapped[str]
    role: Mapped[str | None]
    phone: Mapped[str]
    active: Mapped[bool] = mapped_column(server_default=text("true"))
    created_at: Mapped[datetime] = mapped_column(server_default=text("now()"))


class ReferralFacility(Base):
    __tablename__ = "referral_facilities"

    id: Mapped[uuid.UUID] = uuid_pk()
    code: Mapped[str]
    name: Mapped[str]
    facility_type: Mapped[str]
    address: Mapped[str | None]
    city: Mapped[str]
    lat: Mapped[Decimal | None]
    lon: Mapped[Decimal | None]
    phone: Mapped[str | None]
    emergency_phone: Mapped[str | None]
    email: Mapped[str | None]
    has_emergency: Mapped[bool]
    has_helipad: Mapped[bool]
    capabilities: Mapped[list[str]] = mapped_column(ARRAY(Text))
    active: Mapped[bool]
    created_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    updated_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    updated_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))

    contacts: Mapped[list[ReferralFacilityContact]] = relationship(
        lazy="selectin",
        order_by=ReferralFacilityContact.created_at,
        primaryjoin="and_(ReferralFacility.id == ReferralFacilityContact.facility_id, "
        "ReferralFacilityContact.active)",
        viewonly=True,
    )


class AssetOperatorContact(Base):
    __tablename__ = "asset_operator_contacts"

    id: Mapped[uuid.UUID] = uuid_pk()
    operator_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("asset_operators.id"))
    name: Mapped[str]
    role: Mapped[str | None]
    phone: Mapped[str]
    active: Mapped[bool] = mapped_column(server_default=text("true"))
    created_at: Mapped[datetime] = mapped_column(server_default=text("now()"))


class AssetOperator(Base):
    __tablename__ = "asset_operators"

    id: Mapped[uuid.UUID] = uuid_pk()
    code: Mapped[str]
    name: Mapped[str]
    active: Mapped[bool]
    updated_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    updated_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))

    contacts: Mapped[list[AssetOperatorContact]] = relationship(
        lazy="selectin",
        order_by=AssetOperatorContact.created_at,
        primaryjoin="and_(AssetOperator.id == AssetOperatorContact.operator_id, "
        "AssetOperatorContact.active)",
        viewonly=True,
    )


class TransportAsset(Base):
    __tablename__ = "transport_assets"

    id: Mapped[uuid.UUID] = uuid_pk()
    operator_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("asset_operators.id"))
    mode: Mapped[str]
    registration: Mapped[str]
    home_base: Mapped[str | None]
    medical_level: Mapped[str | None]
    capacity: Mapped[int | None]
    range_nm: Mapped[Decimal | None]
    night_capable: Mapped[bool]
    active: Mapped[bool]
    updated_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    updated_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))

    operator: Mapped[AssetOperator] = relationship(lazy="joined")


class DataImport(Base):
    """Validated import waiting for "Terapkan" (DATA_EXPORT_IMPORT IE-12); deleted after use."""

    __tablename__ = "data_imports"

    id: Mapped[uuid.UUID] = uuid_pk()
    menu: Mapped[str]
    file_sha256: Mapped[str]
    fingerprint: Mapped[str]
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB)
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    expires_at: Mapped[datetime]
