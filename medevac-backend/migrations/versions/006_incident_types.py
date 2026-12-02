"""intake_reports: several incident types per report (LaporCepat.html uses check boxes)

`incident_type` held one value; the Lapor Cepat mockup lets Site Medic tick several (Cedera and
Keracunan together is normal). The column becomes `incident_types text[]`. Existing rows keep
their single value as a one-item array, then the old column is dropped.

Revision ID: 006
Revises: 005
"""

from alembic import op

revision = "006"
down_revision = "005"
branch_labels = None
depends_on = None

UPGRADE = r"""
ALTER TABLE intake_reports ADD COLUMN incident_types text[] NOT NULL DEFAULT '{}';
UPDATE intake_reports SET incident_types = ARRAY[incident_type] WHERE incident_type IS NOT NULL;
ALTER TABLE intake_reports DROP COLUMN incident_type;
-- Only known codes (`<@` = every element is allowed). Duplicates are rejected in the API: a
-- CHECK cannot contain a subquery, and a repeated code is harmless to the data.
ALTER TABLE intake_reports ADD CONSTRAINT ck_intake_reports_incident_types
  CHECK (incident_types <@ ARRAY['INJURY', 'ILLNESS', 'POISONING', 'OTHER']::text[]);
"""

DOWNGRADE = r"""
ALTER TABLE intake_reports DROP CONSTRAINT ck_intake_reports_incident_types;
ALTER TABLE intake_reports ADD COLUMN incident_type text
  CHECK (incident_type IN ('INJURY', 'ILLNESS', 'POISONING', 'OTHER'));
-- shortcut: the old column holds one value, so a report with several keeps only the first.
UPDATE intake_reports SET incident_type = incident_types[1] WHERE cardinality(incident_types) > 0;
ALTER TABLE intake_reports DROP COLUMN incident_types;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
