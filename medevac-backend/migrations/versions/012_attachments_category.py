"""attachments: category, caption, event_at for case uploads (P1.02, REQUIREMENTS SM-31)

The table exists since 001 (metadata + sha256, file in object storage). Category drives the size
limit and allowed types; event_at = when the photo/event happened, separate from created_at
(CLAUDE.md rule 9).

Revision ID: 012
Revises: 011
"""

from alembic import op

revision = "012"
down_revision = "011"
branch_labels = None
depends_on = None

UPGRADE = r"""
ALTER TABLE attachments
  ADD COLUMN category text NOT NULL CHECK (category IN ('PHOTO', 'VIDEO', 'DOCUMENT')),
  ADD COLUMN caption text CHECK (caption IS NULL OR length(caption) <= 200),
  ADD COLUMN event_at timestamptz;
DROP INDEX ix_attachments_case;
CREATE INDEX ix_attachments_case ON attachments (case_id, created_at DESC) WHERE deleted_at IS NULL;
"""

DOWNGRADE = r"""
DROP INDEX ix_attachments_case;
CREATE INDEX ix_attachments_case ON attachments (case_id);
ALTER TABLE attachments DROP COLUMN event_at, DROP COLUMN caption, DROP COLUMN category;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
