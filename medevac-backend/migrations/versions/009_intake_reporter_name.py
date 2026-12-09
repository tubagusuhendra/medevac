"""intake_reports: reporter's name (mockup Main.html "Nama pelapor")

When Alarm Center logs a phone/radio call, the person who called is usually not the operator
typing it in (`entered_by`). The mockup asks for their name separately from the callback number.

Revision ID: 009
Revises: 008
"""

from alembic import op

revision = "009"
down_revision = "008"
branch_labels = None
depends_on = None

UPGRADE = r"""
ALTER TABLE intake_reports ADD COLUMN reporter_name text;
"""

DOWNGRADE = r"""
ALTER TABLE intake_reports DROP COLUMN reporter_name;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
