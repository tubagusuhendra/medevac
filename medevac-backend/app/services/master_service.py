"""Master data writes (mockup MasterData.html). One transaction per write with an audit row.
Master rows are deactivated, never deleted: past cases and medevacs reference them.
Audit stores changed field names only, not values."""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth.deps import Principal
from app.core.db import Base
from app.core.errors import AppError
from app.core.response import ErrorDetail
from app.models.access import Vessel
from app.models.cases import VesselContact
from app.models.master import (
    AssetOperator,
    AssetOperatorContact,
    ReferralFacility,
    ReferralFacilityContact,
    TransportAsset,
)
from app.repositories import access as access_repo
from app.repositories import master as repo

Fields = dict[str, Any]
Check = Callable[[Session, Fields], list[ErrorDetail]]


def _invalid(errors: list[ErrorDetail]) -> None:
    if errors:
        raise AppError(422, "VALIDATION_ERROR", "Input tidak valid", errors)


def _audit(
    db: Session, p: Principal, action: str, entity: str, id_: Any, fields: list[str]
) -> None:
    access_repo.add_audit(
        db,
        action,
        actor_id=p.user.id,
        ctx_scope_id=p.scope.id if p.scope else None,
        entity_type=entity,
        entity_id=id_ if isinstance(id_, uuid.UUID) else None,
        details={"key": str(id_), "fields": fields},
    )


def _not_found(label: str) -> AppError:
    return AppError(404, "NOT_FOUND", f"{label} tidak ditemukan")


def create[M: Base](
    db: Session, p: Principal, model: type[M], entity: str, data: Fields, conflict: str
) -> M:
    row = model(**data)
    if hasattr(model, "updated_by"):
        row.updated_by = p.user.id  # type: ignore[attr-defined]
    try:
        with db.begin_nested():
            db.add(row)
    except IntegrityError as e:
        raise AppError(409, "CONFLICT", conflict) from e
    key = getattr(row, "id", None) or "/".join(str(v) for v in data.values())[:80]
    _audit(db, p, f"{entity.upper()}_CREATED", entity, key, sorted(data))
    db.commit()
    db.refresh(row)
    return row


def update[M: Base](
    db: Session, p: Principal, model: type[M], entity: str, id_: Any, data: Fields, label: str
) -> M:
    row = repo.get(db, model, id_, lock=True)
    if row is None:
        raise _not_found(label)
    changed = sorted(k for k, v in data.items() if getattr(row, k) != v)
    for k in changed:
        setattr(row, k, data[k])
    if changed:
        if hasattr(model, "updated_at"):
            row.updated_at = datetime.now(UTC)  # type: ignore[attr-defined]
            row.updated_by = p.user.id  # type: ignore[attr-defined]
        _audit(db, p, f"{entity.upper()}_UPDATED", entity, id_, changed)
    db.commit()
    db.refresh(row)
    return row


def add_child[P: Base](
    db: Session, p: Principal, parent: type[P], entity: str, id_: uuid.UUID, child: Base, label: str
) -> P:
    row = repo.get(db, parent, id_, lock=True)
    if row is None:
        raise _not_found(label)
    db.add(child)
    _audit(db, p, f"{entity.upper()}_CONTACT_ADDED", entity, id_, ["contacts"])
    db.commit()
    db.refresh(row)
    return row


def remove_child[P: Base](
    db: Session,
    p: Principal,
    parent: type[P],
    child: type[Base],
    parent_col: str,
    entity: str,
    id_: uuid.UUID,
    child_id: uuid.UUID,
) -> P:
    """Soft delete: contacts may be referenced by past records."""
    c = repo.child(db, child, parent_col, id_, child_id)
    if c is None or not c.active:  # type: ignore[attr-defined]
        raise _not_found("Kontak")
    c.active = False  # type: ignore[attr-defined]
    _audit(db, p, f"{entity.upper()}_CONTACT_REMOVED", entity, id_, ["contacts"])
    db.commit()
    row = repo.get(db, parent, id_)
    assert row is not None
    db.refresh(row)
    return row


# ---------------------------------------------------------------- per-table rules


def check_facility(db: Session, d: Fields) -> list[ErrorDetail]:
    errors = []
    if d["facility_type"] not in repo.active_ref_codes(db, "FACILITY_TYPE"):
        errors.append(ErrorDetail(field="facility_type", message="Jenis RS tidak dikenal"))
    if set(d["capabilities"]) - repo.active_ref_codes(db, "FACILITY_CAPABILITY"):
        errors.append(ErrorDetail(field="capabilities", message="Kemampuan layanan tidak dikenal"))
    if (d["lat"] is None) != (d["lon"] is None):
        errors.append(ErrorDetail(field="lat", message="Isi latitude dan longitude bersamaan"))
    return errors


def check_asset(db: Session, d: Fields) -> list[ErrorDetail]:
    if repo.get(db, AssetOperator, d["operator_id"]) is None:
        return [ErrorDetail(field="operator_id", message="Operator tidak ditemukan")]
    return []


CHECKS: dict[type[Base], Check] = {ReferralFacility: check_facility, TransportAsset: check_asset}
CONTACTS: dict[type[Base], tuple[type[Base], str]] = {
    ReferralFacility: (ReferralFacilityContact, "facility_id"),
    AssetOperator: (AssetOperatorContact, "operator_id"),
    Vessel: (VesselContact, "vessel_id"),
}


def validate(db: Session, model: type[Base], data: Fields) -> None:
    check = CHECKS.get(model)
    if check:
        _invalid(check(db, data))
