"""Vessel position snapshots taken when a case is opened (append-only table)."""

import uuid
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.cases import CasePositionSnapshot


@dataclass(frozen=True)
class Fix:
    lat: Decimal
    lon: Decimal
    measured_at: datetime


def latest_position(db: Session, vessel_id: uuid.UUID) -> Fix | None:
    """Newest known position of a vessel, or None.

    shortcut: there is no GPS source yet (vessel_positions arrives with P0.06), so this is always
    None and cases open with "position not available". Query vessel_positions here then; callers
    and tests already handle both outcomes.
    """
    return None


def add_snapshot(
    db: Session,
    case_id: uuid.UUID,
    vessel_id: uuid.UUID,
    fix: Fix,
    source_type: str,
    time_source: str,
    actor_id: uuid.UUID | None,
) -> CasePositionSnapshot:
    snap = CasePositionSnapshot(
        case_id=case_id,
        vessel_id=vessel_id,
        lat=fix.lat,
        lon=fix.lon,
        source_type=source_type,
        measured_at=fix.measured_at,
        time_source=time_source,
        actor_id=actor_id,
    )
    db.add(snap)
    return snap


def latest_snapshot(db: Session, case_id: uuid.UUID) -> CasePositionSnapshot | None:
    """Newest by measured_at (event time): a late-arriving older fix fills the trail without
    replacing the latest position (Rancangan Teknis, "Perangkat dan medevac")."""
    return db.scalar(
        select(CasePositionSnapshot)
        .where(CasePositionSnapshot.case_id == case_id)
        .order_by(CasePositionSnapshot.measured_at.desc(), CasePositionSnapshot.entered_at.desc())
        .limit(1)
    )
