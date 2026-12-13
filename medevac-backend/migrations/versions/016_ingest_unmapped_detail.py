"""ingest_events.unmapped: name/unit/type per unmapped code, so the admin can map it from the review
(OBX-3.2, OBX-6, OBX-2 as sent by the monitor; never values, rule 3).

Revision ID: 016
Revises: 015
"""

from alembic import op

revision = "016"
down_revision = "015"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE ingest_events ADD COLUMN unmapped jsonb NOT NULL DEFAULT '[]'")


def downgrade() -> None:
    op.execute("ALTER TABLE ingest_events DROP COLUMN unmapped")
