"""intake_reports: edit marker, soft cancel, author index

Lapor Cepat can be corrected or cancelled by the reporter until Alarm Center opens a case from it.
A cancel keeps the row (it starts SLA stage S1 and is part of the audit trail): who, when and why.
The DB refuses a cancelled report that is linked to a case, so the two cannot race into an invalid state.

Revision ID: 007
Revises: 006
"""

from alembic import op

revision = "007"
down_revision = "006"
branch_labels = None
depends_on = None

UPGRADE = r"""
ALTER TABLE intake_reports
  ADD COLUMN edited_at timestamptz,                   -- NULL = never edited
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancelled_by uuid REFERENCES users(id),
  ADD COLUMN cancel_reason text;

ALTER TABLE intake_reports ADD CONSTRAINT ck_intake_reports_cancel CHECK (
  (cancelled_at IS NULL) = (cancelled_by IS NULL)
  AND (cancelled_at IS NULL) = (cancel_reason IS NULL)
  AND (cancelled_at IS NULL OR case_id IS NULL)
);

-- "Laporan saya": the reporter's own reports, newest first (keyset on received_at, id).
CREATE INDEX ix_intake_reports_author ON intake_reports (entered_by, received_at DESC, id DESC);
"""

DOWNGRADE = r"""
DROP INDEX ix_intake_reports_author;
ALTER TABLE intake_reports DROP CONSTRAINT ck_intake_reports_cancel;
ALTER TABLE intake_reports
  DROP COLUMN cancel_reason, DROP COLUMN cancelled_by, DROP COLUMN cancelled_at, DROP COLUMN edited_at;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
