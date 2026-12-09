"""Read-only aggregates for the Reports screen (HANDOFF_FRONTEND §6.6, REQUIREMENTS §11).

Every query applies the caller's vessel scope (`in_scope`, same rule as the case queue). Viewer
never reads `patient`/`clinical` here either (CLAUDE.md rule 3); the service strips those fields.
"""

from datetime import datetime
from typing import Any

from sqlalchemy import ColumnElement, func, select
from sqlalchemy.orm import Session

from app.models.access import UserRoleScope
from app.models.cases import Case
from app.repositories.cases import in_scope

OPEN_STATUSES = ("NEW", "ASSIGNED", "PENDING_INFORMATION", "ESCALATED", "IN_PROGRESS")


def _scoped(
    scope: UserRoleScope, vessel_id: Any, since: datetime | None, until: datetime | None
) -> list[ColumnElement[bool]]:
    conds = [in_scope(Case.vessel_id, scope)]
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


def cases(
    db: Session,
    scope: UserRoleScope,
    vessel_id: Any,
    since: datetime | None,
    until: datetime | None,
    priority: str | None,
    viewer: bool,
) -> list[Case]:
    conds = _scoped(scope, vessel_id, since, until)
    if priority:
        conds.append(Case.priority_code == priority)
    q = select(Case).where(*conds).order_by(Case.created_at.desc()).limit(1000)
    rows = list(db.scalars(q))
    if viewer:
        for c in rows:  # never carry patient identity or clinical content to the Viewer role
            c.patient, c.clinical, c.geo, c.review = {}, {}, {}, {}
    return rows
