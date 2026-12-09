"""Queries for vessels, ref codes, intake reports and cases. Every list applies the vessel scope."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import ColumnElement, Select, and_, func, not_, or_, select, true, tuple_
from sqlalchemy.orm import InstrumentedAttribute, Session

from app.core.request_id import request_id_ctx
from app.models.access import AuditEvent, User, UserRoleScope
from app.models.cases import (
    Case,
    CaseEvent,
    CaseWorkLog,
    IntakeReport,
    OutboxEvent,
    RefCode,
)


def in_scope(
    col: InstrumentedAttribute[uuid.UUID | None] | InstrumentedAttribute[uuid.UUID],
    scope: UserRoleScope,
) -> ColumnElement[bool]:
    """Same rule as `Principal.can_see_vessel`: NULL scope vessel = all vessels. Rows with
    an unknown vessel (NULL) are therefore visible only to all-vessel scopes."""
    return true() if scope.vessel_id is None else col == scope.vessel_id


def is_ref_code(db: Session, group: str, code: str) -> bool:
    ref = db.get(RefCode, (group, code))
    return ref is not None and ref.active


def get_intake_by_key(db: Session, key: str) -> IntakeReport | None:
    return db.scalar(select(IntakeReport).where(IntakeReport.idempotency_key == key))


def get_intake_for_update(db: Session, intake_id: uuid.UUID) -> IntakeReport | None:
    return db.get(IntakeReport, intake_id, with_for_update={"of": IntakeReport})


def keyset_page[T](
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
        IntakeReport.case_id.is_(None),
        IntakeReport.cancelled_at.is_(None),
        in_scope(IntakeReport.vessel_id, scope),
    )
    return list(
        db.scalars(
            keyset_page(q, IntakeReport.received_at, IntakeReport.id, cursor).limit(limit + 1)
        )
    )


def list_my_intakes(
    db: Session, user_id: uuid.UUID, cursor: tuple[datetime, uuid.UUID] | None, limit: int
) -> list[IntakeReport]:
    """ "Laporan saya": everything the user reported (linked and cancelled too). Uses
    ix_intake_reports_author."""
    q = select(IntakeReport).where(IntakeReport.entered_by == user_id)
    return list(
        db.scalars(
            keyset_page(q, IntakeReport.received_at, IntakeReport.id, cursor).limit(limit + 1)
        )
    )


def _visible(scope: UserRoleScope) -> ColumnElement[bool]:
    """Submitted cases in scope, plus the caller's own drafts. Deleted drafts never show."""
    return and_(
        in_scope(Case.vessel_id, scope),
        Case.deleted_at.is_(None),
        or_(Case.submitted_at.is_not(None), Case.created_by == scope.user_id),
    )


# Site Medic "My cases" chips (HANDOFF §6.2). Same rule as `editable_by_site_medic`; the list filter
# and the counts both use these, so a chip's number always matches what the chip lists.
_EDITABLE = or_(
    Case.operational_status == "PENDING_INFORMATION",
    and_(Case.operational_status == "NEW", Case.workflow == "ASSESSMENT"),
)
_LOCKED = Case.operational_status.in_(("RESOLVED", "CLOSED"))
CASE_GROUPS: dict[str, ColumnElement[bool]] = {
    "EDITABLE": _EDITABLE,
    "PENDING": and_(not_(_EDITABLE), not_(_LOCKED)),
    "LOCKED": _LOCKED,
}


def search_filter(scope: UserRoleScope, q: str) -> ColumnElement[bool]:
    """Case number, patient name or site. Viewer: case number only (CLAUDE.md rule 3)."""
    like = f"%{q}%"
    hits = [Case.case_no.ilike(like)]
    if scope.role_code != "VIEWER":
        hits += [Case.patient["name"].astext.ilike(like), Case.geo["site_name"].astext.ilike(like)]
    return or_(*hits)


def _filters(
    scope: UserRoleScope, statuses: list[str] | None, q: str | None
) -> list[ColumnElement[bool]]:
    conds = [_visible(scope)]
    if statuses:
        conds.append(Case.operational_status.in_(statuses))
    if q:
        conds.append(search_filter(scope, q))
    return conds


def count_cases(
    db: Session, scope: UserRoleScope, statuses: list[str] | None, q: str | None
) -> dict[str, int]:
    """`all` + one count per chip group for the list filter (without `group`), in one query:
    one snapshot, so the parts always add up and match what each chip lists."""
    cols = [func.count().label("all")]
    cols += [func.count().filter(cond).label(name.lower()) for name, cond in CASE_GROUPS.items()]
    stmt = select(*cols).select_from(Case).where(*_filters(scope, statuses, q))
    return dict(db.execute(stmt).one()._mapping)


def list_cases(
    db: Session,
    scope: UserRoleScope,
    statuses: list[str] | None,
    q: str | None,
    cursor: tuple[datetime, uuid.UUID] | None,
    limit: int,
    group: str | None = None,
) -> list[Case]:
    """Visible cases (`_visible`), optionally one chip group.
    Viewer searches by case number only (no patient identity, CLAUDE.md rule 3)."""
    stmt = select(Case).where(*_filters(scope, statuses, q))
    if group:
        stmt = stmt.where(CASE_GROUPS[group])
    return list(db.scalars(keyset_page(stmt, Case.created_at, Case.id, cursor).limit(limit + 1)))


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


def list_work_logs(db: Session, case_id: uuid.UUID) -> list[CaseWorkLog]:
    return list(
        db.scalars(
            select(CaseWorkLog)
            .where(CaseWorkLog.case_id == case_id)
            .order_by(CaseWorkLog.event_at, CaseWorkLog.entered_at)
        )
    )


def list_audit(db: Session, case_id: uuid.UUID) -> list[tuple[AuditEvent, str | None, str | None]]:
    """Audit rows of one case with actor name and the role they acted in."""
    q = (
        select(AuditEvent, User.full_name, UserRoleScope.role_code)
        .outerjoin(User, User.id == AuditEvent.actor_id)
        .outerjoin(UserRoleScope, UserRoleScope.id == AuditEvent.ctx_scope_id)
        .where(AuditEvent.entity_type == "case", AuditEvent.entity_id == case_id)
        .order_by(AuditEvent.occurred_at)
    )
    return [(a, n, r) for a, n, r in db.execute(q).all()]


def get_cases(db: Session, ids: list[uuid.UUID]) -> list[Case]:
    return list(db.scalars(select(Case).where(Case.id.in_(ids)))) if ids else []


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
