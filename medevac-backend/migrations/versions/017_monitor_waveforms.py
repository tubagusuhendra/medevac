"""monitor_waveforms: waveform packets from the Contec gateway (OBX type ST, 8-bit samples).

One row per (message, channel). `data` is the raw bytes; the sampling rate and the amplitude scale are
NOT known yet (vendor), so nothing here is calibrated. Clinical data (rule 3, 5): never logged.
Short retention: the worker deletes rows older than WAVEFORM_RETENTION_HOURS (a screen buffer, not RME).

Revision ID: 017
Revises: 016
"""

from alembic import op

revision = "017"
down_revision = "016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE OR REPLACE FUNCTION notify_vitals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME IN ('monitor_readings', 'monitor_waveforms') THEN
    PERFORM pg_notify('vitals', 'd:' || NEW.device_id);
  ELSE
    PERFORM pg_notify('vitals', 'c:' || (SELECT case_id FROM encounters WHERE id = NEW.encounter_id));
  END IF;
  RETURN NULL;
END $$;
CREATE TABLE monitor_waveforms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id uuid NOT NULL REFERENCES devices(id),
  ingest_event_id uuid REFERENCES ingest_events(id) ON DELETE CASCADE,
  source_event_id text NOT NULL,              -- gateway message id (dedup)
  channel text NOT NULL,                      -- Contec OBX-3.1: 14 RESP, 15 PLETH, 16/17/19/20 ABP
  label text NOT NULL,                        -- OBX-3.2 as the monitor named it
  measured_at timestamptz NOT NULL,           -- start of the packet, device time
  data bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 4096),
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (device_id, source_event_id, channel)
);
CREATE INDEX ix_monitor_waveforms_device_time ON monitor_waveforms (device_id, measured_at);
CREATE TRIGGER trg_monitor_waveforms_notify AFTER INSERT ON monitor_waveforms
  FOR EACH ROW EXECUTE FUNCTION notify_vitals();
""")


def downgrade() -> None:
    op.execute("""
DROP TABLE monitor_waveforms;
CREATE OR REPLACE FUNCTION notify_vitals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'monitor_readings' THEN
    PERFORM pg_notify('vitals', 'd:' || NEW.device_id);
  ELSE
    PERFORM pg_notify('vitals', 'c:' || (SELECT case_id FROM encounters WHERE id = NEW.encounter_id));
  END IF;
  RETURN NULL;
END $$;
""")
