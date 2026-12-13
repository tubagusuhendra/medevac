"""Indexes for the two slow reads measured on a day of one monitor (86.400 messages):

- Live Monitor "latest value per measure" (DISTINCT ON measure_code ... measured_at DESC) did a
  sequential scan of every reading of the device: 268 ms, called every few seconds per open screen.
- Tinjauan "values per message" counted monitor_readings by ingest_event_id with no index: 2.8 s for
  200 rows, refreshed every 15 s.

Indexes only: no row is read, changed or moved, so charts and the medical record are untouched.

Revision ID: 020
Revises: 019
"""

from alembic import op

revision = "020"
down_revision = "019"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE INDEX ix_monitor_readings_latest
  ON monitor_readings (device_id, measure_code, measured_at DESC, received_at DESC);
CREATE INDEX ix_monitor_readings_event ON monitor_readings (ingest_event_id);
""")


def downgrade() -> None:
    op.execute("DROP INDEX ix_monitor_readings_event; DROP INDEX ix_monitor_readings_latest;")
