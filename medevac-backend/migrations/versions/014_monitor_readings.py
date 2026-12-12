"""monitor_readings (staging for Contec values) + observations.monitor_reading_id (VR-00, MON-02,
docs/specs/VITAL_RECORDING.md G-1)

Readings come from the gateway (HL7 converted to JSON there; the HL7 format is still a vendor
decision). They stay outside the RME until a vital recording copies them into observations.
A resent message cannot add a second row: unique (device, source_event_id, measure_code).

Revision ID: 014
Revises: 013
"""

from alembic import op

revision = "014"
down_revision = "013"
branch_labels = None
depends_on = None

UPGRADE = r"""
CREATE TABLE monitor_readings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id uuid NOT NULL REFERENCES devices(id),
  device_assignment_id uuid NOT NULL REFERENCES device_assignments(id),  -- placement at measured_at
  source_event_id text NOT NULL,              -- gateway message id (dedup, VR-11)
  measure_code text NOT NULL,
  value numeric NOT NULL,
  unit text,
  measured_at timestamptz NOT NULL,           -- device time; decides the recording bucket (VR-10)
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (device_id, source_event_id, measure_code)
);
CREATE INDEX ix_monitor_readings_device_time ON monitor_readings (device_id, measured_at);
CREATE TRIGGER trg_monitor_readings_append_only BEFORE UPDATE OR DELETE ON monitor_readings
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

ALTER TABLE observations ADD COLUMN monitor_reading_id uuid REFERENCES monitor_readings(id);
-- VR-13: recorded vitals are never edited or deleted; corrections follow the clinic addendum.
CREATE TRIGGER trg_observations_append_only BEFORE UPDATE OR DELETE ON observations
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
"""

DOWNGRADE = r"""
DROP TRIGGER trg_observations_append_only ON observations;
ALTER TABLE observations DROP COLUMN monitor_reading_id;
DROP TABLE monitor_readings;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
