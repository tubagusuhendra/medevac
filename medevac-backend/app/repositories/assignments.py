"""Doctor on-duty lookup and doctor assignments. Vessel scope is applied by callers (cases repo)."""

import uuid
from datetime import datetime

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.domain.state_machines import ACTIVE_ASSIGNMENT
from app.models.access import DutyShift, User
from app.models.cases import DoctorAssignment


def on_duty(db: Session, vessel_id: uuid.UUID | None, now: datetime) -> list[tuple[User, str]]:
    """Doctors whose duty shift covers `now` for this vessel (a shift with vessel NULL = all
    vessels). MAIN first, then BACKUP; the system only suggests, Alarm Center chooses."""
    q = (
        select(User, DutyShift.duty_type)
        .join(DutyShift, DutyShift.doctor_id == User.id)
        .where(
            User.is_active,
            DutyShift.starts_at <= now,
            DutyShift.ends_at > now,
            or_(DutyShift.vessel_id.is_(None), DutyShift.vessel_id == vessel_id),
        )
    )
    rows = [(u, t) for u, t in db.execute(q).all()]
    rows.sort(key=lambda r: (r[1] != "MAIN", r[0].full_name))
    out: list[tuple[User, str]] = []
    for u, t in rows:  # a doctor on both MAIN and BACKUP shifts appears once, as MAIN
        if all(u.id != o.id for o, _ in out):
            out.append((u, t))
    return out


def active_for_case(
    db: Session, case_id: uuid.UUID, *, lock: bool = False
) -> DoctorAssignment | None:
    q = select(DoctorAssignment).where(
        DoctorAssignment.case_id == case_id, DoctorAssignment.status.in_(ACTIVE_ASSIGNMENT)
    )
    if lock:
        q = q.with_for_update(of=DoctorAssignment)
    return db.scalar(q)


def get_for_update(db: Session, assignment_id: uuid.UUID) -> DoctorAssignment | None:
    return db.scalar(
        select(DoctorAssignment)
        .where(DoctorAssignment.id == assignment_id)
        .with_for_update(of=DoctorAssignment)
    )


def history(db: Session, case_id: uuid.UUID) -> list[DoctorAssignment]:
    return list(
        db.scalars(
            select(DoctorAssignment)
            .where(DoctorAssignment.case_id == case_id)
            .order_by(DoctorAssignment.assigned_at, DoctorAssignment.created_at)
        )
    )


def active_for_cases(db: Session, case_ids: list[uuid.UUID]) -> dict[uuid.UUID, DoctorAssignment]:
    """One query for a whole queue page, not one per row."""
    if not case_ids:
        return {}
    rows = db.scalars(
        select(DoctorAssignment).where(
            DoctorAssignment.case_id.in_(case_ids),
            DoctorAssignment.status.in_(ACTIVE_ASSIGNMENT),
        )
    )
    return {a.case_id: a for a in rows}


def busy_doctor_ids(db: Session, doctor_ids: list[uuid.UUID]) -> set[uuid.UUID]:
    if not doctor_ids:
        return set()
    return set(
        db.scalars(
            select(DoctorAssignment.doctor_id).where(
                DoctorAssignment.doctor_id.in_(doctor_ids),
                DoctorAssignment.status.in_(ACTIVE_ASSIGNMENT),
            )
        )
    )


def for_doctor(db: Session, doctor_id: uuid.UUID) -> list[DoctorAssignment]:
    """Cases this doctor is or was assigned to, newest first. The doctor never sees other cases."""
    return list(
        db.scalars(
            select(DoctorAssignment)
            .where(DoctorAssignment.doctor_id == doctor_id)
            .order_by(DoctorAssignment.assigned_at.desc())
            .limit(100)
        )
    )


def doctor_has_case(db: Session, doctor_id: uuid.UUID, case_id: uuid.UUID) -> bool:
    """True if this doctor is or ever was assigned to the case (read access, not write)."""
    return (
        db.scalar(
            select(DoctorAssignment.id)
            .where(DoctorAssignment.doctor_id == doctor_id, DoctorAssignment.case_id == case_id)
            .limit(1)
        )
        is not None
    )
