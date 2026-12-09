"""Read-only aggregates for the Reports screen (HANDOFF_FRONTEND §6.6, REQUIREMENTS §11).

Every query applies the caller's vessel scope (`in_scope`, same rule as the case queue). Viewer
never reads `patient`/`clinical` here either (CLAUDE.md rule 3); the service strips those fields.
"""

import uuid
from datetime import datetime
from typing import Any, Literal

from sqlalchemy import ColumnElement, func, select
from sqlalchemy.orm import Session

from app.models.access import UserRoleScope
from app.models.cases import Case
from app.repositories.cases import in_scope, keyset_page, search_filter

OPEN_STATUSES = ("NEW", "ASSIGNED", "PENDING_INFORMATION", "ESCALATED", "IN_PROGRESS")


def _scoped(
    scope: UserRoleScope, vessel_id: Any, since: datetime | None, until: datetime | None
) -> list[ColumnElement[bool]]:
    # Reports cover real cases only: submitted and not deleted (drafts are private to their author).
    conds = [
        in_scope(Case.vessel_id, scope),
        Case.submitted_at.is_not(None),
        Case.deleted_at.is_(None),
    ]
    if vessel_id is not None:
        conds.append(Case.vessel_id == vessel_id)
    if since is not None:
        conds.append(Case.created_at >= since)
    if until is not None:
        conds.append(Case.created_at < until)
    return conds


def summary(
    db: Session,
    scope: UserRoleScope,
    vessel_id: Any,
    since: datetime | None,
    until: datetime | None,
) -> dict[str, int]:
    conds = _scoped(scope, vessel_id, since, until)
    rows = db.execute(
        select(Case.operational_status, Case.priority_code, Case.evacuation_status, func.count())
        .where(*conds)
        .group_by(Case.operational_status, Case.priority_code, Case.evacuation_status)
    ).all()
    out = {
        "total": 0, "new": 0, "pending_information": 0, "escalated": 0, "resolved": 0, "closed": 0,
        "critical_p1": 0, "evacuations_running": 0,
    }  # fmt: skip
    for status, priority, evac, n in rows:
        out["total"] += n
        if status == "NEW":
            out["new"] += n
        elif status == "PENDING_INFORMATION":
            out["pending_information"] += n
        elif status == "ESCALATED":
            out["escalated"] += n
        elif status == "RESOLVED":
            out["resolved"] += n
        elif status == "CLOSED":
            out["closed"] += n
        if priority == "P1":
            out["critical_p1"] += n
        if evac not in ("NOT_STARTED", "HANDOVER_COMPLETED"):
            out["evacuations_running"] += n
    return out


Table = Literal["cases", "evacuations", "referrals"]


def _table_conds(
    scope: UserRoleScope,
    table: Table,
    vessel_id: Any,
    since: datetime | None,
    until: datetime | None,
    priority: str | None,
    q: str | None,
) -> list[ColumnElement[bool]]:
    """One filter for a report table, its count and (later) its export, so all three agree."""
    conds = _scoped(scope, vessel_id, since, until)
    if priority:
        conds.append(Case.priority_code == priority)
    if table == "evacuations":
        conds.append(Case.evacuation_status != "NOT_STARTED")
    elif table == "referrals":
        conds.append(func.coalesce(Case.evacuation["hospital"].astext, "") != "")
    if q:
        conds.append(search_filter(scope, q))
    return conds


def cases(
    db: Session,
    scope: UserRoleScope,
    table: Table,
    vessel_id: Any,
    since: datetime | None,
    until: datetime | None,
    priority: str | None,
    q: str | None,
    cursor: tuple[datetime, uuid.UUID] | None,
    limit: int,
) -> tuple[list[Case], int | None]:
    """One page (`limit + 1` rows, see `page_of`); total for the same filter on the first page."""
    conds = _table_conds(scope, table, vessel_id, since, until, priority, q)
    total = None
    if cursor is None:
        total = db.scalar(select(func.count()).select_from(Case).where(*conds)) or 0
    rows = list(
        db.scalars(
            keyset_page(select(Case).where(*conds), Case.created_at, Case.id, cursor).limit(
                limit + 1
            )
        )
    )
    if scope.role_code == "VIEWER":
        for c in rows:  # never carry patient identity or clinical content to the Viewer role
            db.expunge(c)
            c.patient, c.clinical, c.geo, c.review = {}, {}, {}, {}
    return rows, total
