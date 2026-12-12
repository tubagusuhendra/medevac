"""Contec gateway: registry (vessel IPs, monitors, code map) + ingest_events
(docs/specs/GATEWAY_CONTEC.md "Data registrasi gateway", C1-C8)

The gateway (no DB) reads the registry through `GET /v1/ingest/registry` and posts parsed
messages to `POST /v1/ingest/monitor`; raw HL7 stays in the gateway archive.
Deviations from the spec, decided 11 Dec: English status codes (rule 14); the vessel timezone and
the monitor's current vessel come from `vessels` / `device_assignments` instead of copies;
dedup per (device, MSH-10) because MSH-10 is only unique per monitor.

Staging ran an earlier 015 (raw ingest_events): `alembic downgrade 014 && alembic upgrade head`
(the downgrade below tolerates both versions; synthetic data only).

Revision ID: 015
Revises: 014
"""

from alembic import op

revision = "015"
down_revision = "014"
branch_labels = None
depends_on = None

UPGRADE = r"""
CREATE TABLE gateway_vessels (                -- vessel known to the gateway (B2)
  vessel_id uuid PRIMARY KEY REFERENCES vessels(id),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id)
);
CREATE TABLE gateway_vessel_ips (             -- static public IPs; one IP belongs to one vessel
  ip inet PRIMARY KEY,
  vessel_id uuid NOT NULL REFERENCES gateway_vessels(vessel_id) ON DELETE CASCADE
);
CREATE TABLE gateway_devices (                -- monitor allowed through the gateway (B5, B7)
  device_id uuid PRIMARY KEY REFERENCES devices(id),   -- devices.external_id = HL7 MSH-4
  max_msg_per_min integer NOT NULL DEFAULT 120 CHECK (max_msg_per_min > 0),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id)
);
CREATE TABLE measure_code_map (               -- vendor parameter code -> ref_codes MEASURE (B10)
  source text NOT NULL,                       -- CONTEC_HL7
  source_code text NOT NULL,                  -- OBX-3 identifier
  measure_code text NOT NULL,
  unit text NOT NULL,
  PRIMARY KEY (source, source_code)
);
-- TODO(VENDOR): LOINC codes are the spec's illustration; replace with Contec's codes.
INSERT INTO measure_code_map (source, source_code, measure_code, unit) VALUES
  ('CONTEC_HL7', '8867-4', 'HR', '/min'),
  ('CONTEC_HL7', '59408-5', 'SPO2', '%'),
  ('CONTEC_HL7', '8480-6', 'BP_SYS', 'mmHg'),
  ('CONTEC_HL7', '8462-4', 'BP_DIA', 'mmHg'),
  ('CONTEC_HL7', '9279-1', 'RR', '/min'),
  ('CONTEC_HL7', '8310-5', 'TEMP', 'Cel');

CREATE TABLE ingest_events (                  -- one accepted gateway message (C3)
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL,                       -- CONTEC_HL7
  device_id uuid NOT NULL REFERENCES devices(id),
  source_event_id text NOT NULL,              -- HL7 MSH-10
  gateway_id text NOT NULL,
  sender_ip inet NOT NULL,
  hl7_version text,
  sent_at timestamptz,                        -- MSH-7 converted with the vessel timezone
  received_at timestamptz NOT NULL,           -- at the gateway
  clock_skew_seconds integer,                 -- MSH-7 minus received_at; flagged when > 300 (GW-10)
  unmapped_codes text[] NOT NULL DEFAULT '{}',
  raw_ref text,                               -- gateway archive key; payload is never in the DB
  raw_sha256 text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (device_id, source_event_id)
);
ALTER TABLE monitor_readings ADD COLUMN ingest_event_id uuid REFERENCES ingest_events(id);

CREATE TABLE gateway_rejections (             -- refused at the gateway, for "Tinjauan data perangkat"
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gateway_id text NOT NULL,
  reason text NOT NULL CHECK (reason IN ('UNKNOWN_DEVICE', 'DEVICE_IP_MISMATCH')),
  device_external_id text NOT NULL,           -- MSH-4 as sent
  source_event_id text NOT NULL,              -- MSH-10
  sender_ip inet NOT NULL,
  vessel_code text,                           -- vessel of the sender IP
  received_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (device_external_id, source_event_id, reason)   -- resent message = one row
);
CREATE INDEX ix_gateway_rejections_received ON gateway_rejections (received_at DESC);
CREATE INDEX ix_ingest_events_received ON ingest_events (received_at DESC);

-- "Simpan vital ke assessment" (spec E1, AS-03): one monitor reading is saved at most once per
-- encounter outside a recording (recordings have their own unique bucket index).
CREATE UNIQUE INDEX uq_observations_imported_reading ON observations (encounter_id, monitor_reading_id)
  WHERE recording_id IS NULL AND monitor_reading_id IS NOT NULL;

-- Live screens (SSE, GET /v1/cases/{id}/vitals/stream): one NOTIFY on channel "vitals" per changed
-- device ('d:<device_id>') or case ('c:<case_id>'). Delivered on commit; PostgreSQL folds identical
-- payloads of one transaction into one. Ids only, never values (rule 5).
CREATE FUNCTION notify_vitals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'monitor_readings' THEN
    PERFORM pg_notify('vitals', 'd:' || NEW.device_id);
  ELSE
    PERFORM pg_notify('vitals', 'c:' || (SELECT case_id FROM encounters WHERE id = NEW.encounter_id));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER trg_monitor_readings_notify AFTER INSERT ON monitor_readings
  FOR EACH ROW EXECUTE FUNCTION notify_vitals();
CREATE TRIGGER trg_observations_notify AFTER INSERT ON observations
  FOR EACH ROW EXECUTE FUNCTION notify_vitals();
CREATE TRIGGER trg_monitor_sessions_notify AFTER INSERT OR UPDATE ON monitor_sessions
  FOR EACH ROW EXECUTE FUNCTION notify_vitals();
CREATE TRIGGER trg_vital_recordings_notify AFTER INSERT OR UPDATE ON vital_recordings
  FOR EACH ROW EXECUTE FUNCTION notify_vitals();
"""

DOWNGRADE = r"""
DROP TRIGGER IF EXISTS trg_vital_recordings_notify ON vital_recordings;
DROP TRIGGER IF EXISTS trg_monitor_sessions_notify ON monitor_sessions;
DROP TRIGGER IF EXISTS trg_observations_notify ON observations;
DROP TRIGGER IF EXISTS trg_monitor_readings_notify ON monitor_readings;
DROP FUNCTION IF EXISTS notify_vitals();
DROP INDEX IF EXISTS uq_observations_imported_reading;
DROP TABLE IF EXISTS gateway_rejections;
ALTER TABLE monitor_readings DROP COLUMN IF EXISTS ingest_event_id;
DROP TABLE IF EXISTS ingest_events;
DROP TABLE IF EXISTS measure_code_map;
DROP TABLE IF EXISTS gateway_devices;
DROP TABLE IF EXISTS gateway_vessel_ips;
DROP TABLE IF EXISTS gateway_vessels;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
