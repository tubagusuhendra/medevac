"""create_admin.py (GO_LIVE.md B4): first Admin, forced password change, refuses a second one."""

import pytest
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.core import security
from app.models.access import AuditEvent, UserRoleScope
from create_admin import create_admin


def test_first_admin_then_refused(db: Session) -> None:
    db.execute(delete(UserRoleScope).where(UserRoleScope.role_code == "ADMIN"))  # start empty
    with pytest.raises(ValueError, match="minimal"):
        create_admin(db, "admin.prod", "Admin Produksi", "pendek")
    u = create_admin(db, "admin.prod", "Admin Produksi", "sandi-awal-panjang")
    assert u.must_change_password and security.verify_password(
        "sandi-awal-panjang", u.password_hash
    )
    scope = db.scalars(select(UserRoleScope).where(UserRoleScope.user_id == u.id)).one()
    assert scope.role_code == "ADMIN" and scope.vessel_id is None
    audit = db.scalars(select(AuditEvent).where(AuditEvent.entity_id == u.id)).one()
    assert audit.action == "USER_CREATED" and "sandi" not in str(audit.details)
    with pytest.raises(ValueError, match="sudah ada Admin"):
        create_admin(db, "admin.dua", "Admin Dua", "sandi-awal-panjang")
