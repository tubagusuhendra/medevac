"""users.must_change_password (DATA_EXPORT_IMPORT IMP-12, 12a)

Users created by a master-data import get a default password and must replace it at first login.

Revision ID: 021
Revises: 020
"""

from alembic import op

revision = "021"
down_revision = "020"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE users ADD COLUMN must_change_password boolean NOT NULL DEFAULT false")


def downgrade() -> None:
    op.execute("ALTER TABLE users DROP COLUMN must_change_password")
