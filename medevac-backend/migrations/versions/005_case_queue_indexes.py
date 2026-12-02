"""indexes for the case queue and its first-report time

Measured on 50k cases / 55k intake reports (synthetic, PG16, median of 7 EXPLAIN ANALYZE runs):
  GET /v1/cases page 1   138 ms -> 0.45 ms     deep page 118 ms -> 0.44 ms
  one vessel             117 ms -> 0.36 ms     status filter 116 ms -> 0.30 ms
Cost: inserting a case + its intake rose from 12 to 18 us/row (two extra indexes, ~2 MB each).

Revision ID: 005
Revises: 004
"""

from alembic import op

revision = "005"
down_revision = "004"
branch_labels = None
depends_on = None

UPGRADE = r"""
-- Cases.reported_at is min(intake_reports.reported_at) per case; without this index every
-- listed row scanned all of intake_reports (one sequential scan per row).
CREATE INDEX ix_intake_reports_case_reported ON intake_reports (case_id, reported_at)
  WHERE case_id IS NOT NULL;

-- Queue order and keyset cursor (created_at, id), newest first.
CREATE INDEX ix_cases_created ON cases (created_at DESC, id DESC);
"""

DOWNGRADE = r"""
DROP INDEX ix_cases_created;
DROP INDEX ix_intake_reports_case_reported;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
