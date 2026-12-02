"""Queries for vessels, ref codes, intake reports and cases. Every list applies the vessel scope."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import ColumnElement, Select, select, true, tuple_
from sqlalchemy.orm import InstrumentedAttribute, Session

from app.core.request_id import request_id_ctx
from app.models.access import UserRoleScope, Vessel
from app.models.cases import (
    Case,
    CaseEvent,
    DoctorAssignment,
    IntakeReport,
    MedevacRequest,
    OutboxEvent,
    RefCode,
    VesselContact,
)

ACTIVE_ASSIGNMENT = ("ASSIGNED", "ACCEPTED", "IN_CONSULTATION")
ENDED_MEDEVAC = ("REJECTED", "HANDOVER_CONFIRMED")


def in_scope(
    col: InstrumentedAttribute[uuid.UUID | None] | InstrumentedAttribute[uuid.UUID],
    scope: UserRoleScope,
) -> ColumnElement[bool]:
    """Same rule as `Principal.can_see_vessel`: NULL scope vessel = all vessels. Rows with
    an unknown vessel (NULL) are therefore visible only to all-vessel scopes."""
    return true() if scope.vessel_id is None else col == scope.vessel_id


def list_vessels(db: Session, scope: UserRoleScope, phone: str | None) -> list[Vessel]:
    q = select(Vessel).where(in_scope(Vessel.id, scope)).order_by(Vessel.code)
    if phone:
        q = q.where(
            Vessel.id.in_(
                select(VesselContact.vessel_id).where(
                    VesselContact.phone == phone, VesselContact.active
                )
            )
        )
    return list(db.scalars(q))


def list_ref_codes(db: Session, group: str | None) -> list[RefCode]:
    q = select(RefCode).where(RefCode.active).order_by(RefCode.code_group, RefCode.sort_order)
    if group:
        q = q.where(RefCode.code_group == group)
    return list(db.scalars(q))


def is_ref_code(db: Session, group: str, code: str) -> bool:
    ref = db.get(RefCode, (group, code))
    return ref is not None and ref.active


def get_intake_by_key(db: Session, key: str) -> IntakeReport | None:
    return db.scalar(select(IntakeReport).where(IntakeReport.idempotency_key == key))


def get_intake_for_update(db: Session, intake_id: uuid.UUID) -> IntakeReport | None:
    return db.get(IntakeReport, intake_id, with_for_update={"of": IntakeReport})


def _page[T](
    q: Select[T], created: Any, id_: Any, cursor: tuple[datetime, uuid.UUID] | None
) -> Select[T]:
    """Keyset pagination, newest first. Callers fetch `limit + 1` rows: the extra row only proves
    there is a next page (see `page_of` in the API layer)."""
    if cursor is not None:
        q = q.where(tuple_(created, id_) < tuple_(*cursor))
    return q.order_by(created.desc(), id_.desc())


def list_unlinked_intakes(
    db: Session, scope: UserRoleScope, cursor: tuple[datetime, uuid.UUID] | None, limit: int
) -> list[IntakeReport]:
    q = select(IntakeReport).where(
        IntakeReport.case_id.is_(None), in_scope(IntakeReport.vessel_id, scope)
    )
    return list(
        db.scalars(_page(q, IntakeReport.received_at, IntakeReport.id, cursor).limit(limit + 1))
    )


def list_cases(
    db: Session,
    scope: UserRoleScope,
    statuses: list[str] | None,
    q: str | None,
    cursor: tuple[datetime, uuid.UUID] | None,
    limit: int,
) -> list[Case]:
    stmt = select(Case).where(in_scope(Case.vessel_id, scope))
    if statuses:
        stmt = stmt.where(Case.operational_status.in_(statuses))
    if q:
        stmt = stmt.where(Case.case_no.ilike(f"%{q}%"))
    return list(db.scalars(_page(stmt, Case.created_at, Case.id, cursor).limit(limit + 1)))


def get_case(db: Session, case_id: uuid.UUID, *, for_update: bool = False) -> Case | None:
    # `of=Case`: joined vessel/pic rows must not be locked (and outer joins cannot be).
    return db.get(Case, case_id, with_for_update={"of": Case} if for_update else None)


def list_case_events(db: Session, case_id: uuid.UUID) -> list[CaseEvent]:
    return list(
        db.scalars(
            select(CaseEvent)
            .where(CaseEvent.case_id == case_id)
            .order_by(CaseEvent.event_at, CaseEvent.entered_at)
        )
    )


def has_active_assignment(db: Session, case_id: uuid.UUID) -> bool:
    q = select(DoctorAssignment.id).where(
        DoctorAssignment.case_id == case_id, DoctorAssignment.status.in_(ACTIVE_ASSIGNMENT)
    )
    return db.scalar(q.limit(1)) is not None


def has_running_medevac(db: Session, case_id: uuid.UUID) -> bool:
    q = select(MedevacRequest.id).where(
        MedevacRequest.case_id == case_id, MedevacRequest.status.not_in(ENDED_MEDEVAC)
    )
    return db.scalar(q.limit(1)) is not None


def add_outbox(
    db: Session,
    event_type: str,
    aggregate_type: str,
    aggregate_id: uuid.UUID,
    payload: dict[str, Any],
) -> None:
    """No clinical content or patient identity in `payload` (CLAUDE.md rule 5)."""
    db.add(
        OutboxEvent(
            request_id=request_id_ctx.get(),
            event_type=event_type,
            aggregate_type=aggregate_type,
            aggregate_id=aggregate_id,
            payload=payload,
        )
    )
