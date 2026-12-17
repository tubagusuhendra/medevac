"""Retention of raw monitor data (MON-22, docs/GO_LIVE.md B2).

monitor_readings stays append-only: UPDATE is always refused, DELETE only inside a transaction that
ran `SET LOCAL medevac.retention = 'on'` (the worker's retention job). A separate function, so every
other append-only table (audit, events, RME) keeps forbid_mutation() untouched.

Indexes for the job: readings by received_at; observations by monitor_reading_id (keep-check and the
FK check on delete); waveforms by ingest_event_id (NOT EXISTS and the ON DELETE CASCADE check).
shortcut: plain CREATE INDEX locks inserts while it builds (seconds to minutes on a big
monitor_readings); the gateway queue holds messages meanwhile. Use CONCURRENTLY if that is too long.

Revision ID: 023
Revises: 022
"""

from alembic import op

revision = "023"
down_revision = "022"
branch_labels = None
depends_on = None

UPGRADE = r"""
CREATE FUNCTION forbid_mutation_except_retention() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('medevac.retention', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

DROP TRIGGER trg_monitor_readings_append_only ON monitor_readings;
CREATE TRIGGER trg_monitor_readings_append_only BEFORE UPDATE OR DELETE ON monitor_readings
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation_except_retention();

CREATE INDEX ix_monitor_readings_received ON monitor_readings (received_at);
CREATE INDEX ix_observations_monitor_reading ON observations (monitor_reading_id)
  WHERE monitor_reading_id IS NOT NULL;
CREATE INDEX ix_monitor_waveforms_event ON monitor_waveforms (ingest_event_id);
"""

DOWNGRADE = r"""
DROP INDEX ix_monitor_waveforms_event;
DROP INDEX ix_observations_monitor_reading;
DROP INDEX ix_monitor_readings_received;
DROP TRIGGER trg_monitor_readings_append_only ON monitor_readings;
CREATE TRIGGER trg_monitor_readings_append_only BEFORE UPDATE OR DELETE ON monitor_readings
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
DROP FUNCTION forbid_mutation_except_retention();
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
