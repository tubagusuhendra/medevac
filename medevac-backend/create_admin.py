"""First production Admin (GO_LIVE.md B4). Seed is forbidden in production: this is the way in.

    docker compose run --rm -it api python create_admin.py <username> "<Nama Lengkap>"

The password is typed twice (never an argument, never logged); the account must change it at first
login. Refuses when an active ADMIN already exists: further admins are made from the Users screen.
"""

import sys
from datetime import UTC, datetime
from getpass import getpass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import security
from app.core.db import SessionLocal
from app.models import cases, master  # noqa: F401  # register every mapper (Vessel -> VesselContact)
from app.models.access import User, UserRoleScope
from app.repositories import access as access_repo

MIN_PASSWORD = 12


def create_admin(db: Session, username: str, full_name: str, password: str) -> User:
    if len(password) < MIN_PASSWORD:
        raise ValueError(f"password minimal {MIN_PASSWORD} karakter")
    now = datetime.now(UTC)
    exists = db.scalar(
        select(UserRoleScope.id)
        .join(User, User.id == UserRoleScope.user_id)
        .where(
            UserRoleScope.role_code == "ADMIN",
            User.is_active,
            (UserRoleScope.ends_at.is_(None)) | (UserRoleScope.ends_at > now),
        )
        .limit(1)
    )
    if exists:
        raise ValueError("sudah ada Admin aktif; buat admin lain dari layar Pengguna")
    if db.scalar(select(User.id).where(User.username == username)):
        raise ValueError(f"username {username} sudah dipakai")
    user = User(
        username=username,
        full_name=full_name,
        password_hash=security.hash_password(password),
        must_change_password=True,
    )
    db.add(user)
    db.flush()
    db.add(UserRoleScope(user_id=user.id, role_code="ADMIN", vessel_id=None, starts_at=now))
    access_repo.add_audit(
        db, "USER_CREATED", entity_type="user", entity_id=user.id,
        details={"via": "create_admin.py", "role": "ADMIN"},
    )  # fmt: skip
    db.commit()
    return user


def main() -> None:
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    username, full_name = sys.argv[1].strip(), sys.argv[2].strip()
    password = getpass("Password: ")
    if password != getpass("Ulangi password: "):
        sys.exit("password tidak sama")
    with SessionLocal() as db:
        try:
            create_admin(db, username, full_name, password)
        except ValueError as e:
            sys.exit(str(e))
    print(f"Admin {username} dibuat; wajib ganti password saat login pertama.")


if __name__ == "__main__":
    main()
