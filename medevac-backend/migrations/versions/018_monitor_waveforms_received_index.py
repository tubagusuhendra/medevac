"""Index for the waveform retention purge (worker deletes by received_at every tick).

017 is already applied on staging, so the index is a new revision instead of an edit to 017.

Revision ID: 018
Revises: 017
"""

from alembic import op

revision = "018"
down_revision = "017"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE INDEX ix_monitor_waveforms_received ON monitor_waveforms (received_at)")


def downgrade() -> None:
    op.execute("DROP INDEX ix_monitor_waveforms_received")
