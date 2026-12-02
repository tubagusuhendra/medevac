"""Master data queries. Master tables are small (tens of rows): lists are capped, not paged."""

import uuid
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.orm import InstrumentedAttribute, Session

from app.core.db import Base
from app.models.access import UserRoleScope, Vessel
from app.models.cases import RefCode, VesselContact
from app.models.master import AssetOperator, ReferralFacility, TransportAsset
from app.repositories.cases import in_scope

# shortcut: one capped list, searched in the browser. Add cursor paging if a master grows past it.
MASTER_LIST_CAP = 500


def _list[M: Base](
    db: Session,
    model: type[M],
    order: InstrumentedAttribute[Any],
    search: list[InstrumentedAttribute[Any]],
    q: str | None,
    active: bool | None,
    *where: Any,
) -> list[M]:
    stmt = select(model).where(*where)
    if q:
        like = f"%{q.lower()}%"
        stmt = stmt.where(or_(*(func.lower(c).like(like) for c in search)))
    if active is not None:
        stmt = stmt.where(model.active.is_(active))  # type: ignore[attr-defined]
    return list(db.scalars(stmt.order_by(order).limit(MASTER_LIST_CAP)))


def list_facilities(db: Session, q: str | None, active: bool | None) -> list[ReferralFacility]:
    F = ReferralFacility
    return _list(db, F, F.code, [F.code, F.name, F.city], q, active)


def list_vessels(
    db: Session, scope: UserRoleScope, q: str | None, active: bool | None, phone: str | None
) -> list[Vessel]:
    where = [in_scope(Vessel.id, scope)]
    if phone:  # suggest the vessel from the caller's number
        where.append(Vessel.id.in_(select(VesselContact.vessel_id).where(
            VesselContact.phone == phone, VesselContact.active)))  # fmt: skip
    return _list(db, Vessel, Vessel.code, [Vessel.code, Vessel.name], q, active, *where)


def list_operators(db: Session, q: str | None, active: bool | None) -> list[AssetOperator]:
    O = AssetOperator  # noqa: E741
    return _list(db, O, O.code, [O.code, O.name], q, active)


def list_assets(db: Session, q: str | None, active: bool | None) -> list[TransportAsset]:
    A = TransportAsset
    return _list(db, A, A.registration, [A.registration, A.home_base], q, active)


def list_ref_codes(db: Session, group: str | None, active: bool | None) -> list[RefCode]:
    stmt = select(RefCode).order_by(RefCode.code_group, RefCode.sort_order, RefCode.code)
    if group:
        stmt = stmt.where(RefCode.code_group == group)
    if active is not None:
        stmt = stmt.where(RefCode.active.is_(active))
    return list(db.scalars(stmt.limit(MASTER_LIST_CAP)))


def get[M: Base](db: Session, model: type[M], id_: Any, *, lock: bool = False) -> M | None:
    return db.get(model, id_, with_for_update=lock or None)


def active_ref_codes(db: Session, group: str) -> set[str]:
    return set(db.scalars(select(RefCode.code).where(RefCode.code_group == group, RefCode.active)))


def child[M: Base](
    db: Session, model: type[M], parent_col: str, parent_id: uuid.UUID, child_id: uuid.UUID
) -> M | None:
    c = db.get(model, child_id)
    return c if c is not None and getattr(c, parent_col) == parent_id else None
