"""intake_reports: human-readable report number (LPR-YYYY-NNNNNN)

Alarm Center and the reporter refer to a report before it has a case number (a Lapor Cepat waits
in the queue unlinked). Same pattern as `cases.case_no`: one global sequence, year from the DB
clock. Existing rows are numbered in arrival order, then the sequence continues after them.

Revision ID: 008
Revises: 007
"""

from alembic import op

revision = "008"
down_revision = "007"
branch_labels = None
depends_on = None

UPGRADE = r"""
-- shortcut: one global sequence, number does not reset per year; add per-year counter if ops asks.
CREATE SEQUENCE intake_report_no_seq;
ALTER TABLE intake_reports ADD COLUMN report_no text;

UPDATE intake_reports r
SET report_no = 'LPR-' || to_char(r.received_at AT TIME ZONE 'UTC', 'YYYY') || '-' || lpad(o.n::text, 6, '0')
FROM (SELECT id, row_number() OVER (ORDER BY received_at, id) AS n FROM intake_reports) o
WHERE r.id = o.id;
SELECT setval('intake_report_no_seq', GREATEST((SELECT count(*) FROM intake_reports), 1),
              (SELECT count(*) > 0 FROM intake_reports));

ALTER TABLE intake_reports
  ALTER COLUMN report_no SET DEFAULT (
    'LPR-' || to_char(now() AT TIME ZONE 'UTC', 'YYYY') || '-' || lpad(nextval('intake_report_no_seq')::text, 6, '0')
  ),
  ALTER COLUMN report_no SET NOT NULL,
  ADD CONSTRAINT uq_intake_reports_report_no UNIQUE (report_no),
  ADD CONSTRAINT ck_intake_reports_report_no CHECK (report_no ~ '^LPR-[0-9]{4}-[0-9]{6,}$');
"""

DOWNGRADE = r"""
ALTER TABLE intake_reports DROP COLUMN report_no;
DROP SEQUENCE intake_report_no_seq;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
