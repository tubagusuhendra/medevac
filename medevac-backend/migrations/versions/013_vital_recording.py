"""monitor_sessions, vital_recordings, observations.recording_id/bucket_start (VR-01,
docs/specs/VITAL_RECORDING.md)

A monitor session = Site Medic confirmed "monitor X is on patient A" (MON-04, SM-28). A vital
recording copies that monitor's readings into observations for a duration chosen by Alarm Center or
the doctor. Duration bounds live in config (.env), so the DB only checks the value is positive.

Also adds the inactive `system` user: actor of events the system does by itself (a recording that
ends when its duration is over), so case_events.actor_id stays NOT NULL and the timeline reads
"Sistem". It cannot log in (is_active false, unknown password, no role scope).

Revision ID: 013
Revises: 012
"""

from alembic import op

revision = "013"
down_revision = "012"
branch_labels = None
depends_on = None

UPGRADE = r"""
-- Hash of a random password that was thrown away: valid format, nobody knows it.
INSERT INTO users (id, username, full_name, password_hash, is_active)
VALUES ('00000000-0000-0000-0000-000000000001', 'system', 'Sistem',
        '$argon2id$v=19$m=65536,t=3,p=4$OlA0DHjjyG3BPDYRH'
        'W9Rfg$ZMSBmXB2h5TdOonvTC4o+bhw75/mBszP9MirQuQBBKg', false)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE monitor_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  encounter_id uuid NOT NULL REFERENCES encounters(id),
  device_id uuid NOT NULL REFERENCES devices(id),
  started_at timestamptz NOT NULL,            -- event time: monitor attached
  time_source time_source NOT NULL,
  confirmed_by uuid NOT NULL REFERENCES users(id),
  ended_at timestamptz,
  ended_by uuid REFERENCES users(id),
  end_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((ended_at IS NULL) = (ended_by IS NULL)),
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
-- One active session per monitor and per patient (VR-05).
CREATE UNIQUE INDEX uq_monitor_sessions_active_device ON monitor_sessions (device_id)
  WHERE ended_at IS NULL;
CREATE UNIQUE INDEX uq_monitor_sessions_active_encounter ON monitor_sessions (encounter_id)
  WHERE ended_at IS NULL;

CREATE TABLE vital_recordings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  encounter_id uuid NOT NULL REFERENCES encounters(id),
  monitor_session_id uuid NOT NULL REFERENCES monitor_sessions(id),
  status text NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'COMPLETED', 'STOPPED')),
  duration_minutes integer NOT NULL CHECK (duration_minutes > 0),
  interval_seconds integer NOT NULL CHECK (interval_seconds > 0),  -- copied from config at start
  started_at timestamptz NOT NULL,            -- server time when Start was pressed (VR-03)
  planned_end_at timestamptz NOT NULL,
  ended_at timestamptz,
  started_by uuid NOT NULL REFERENCES users(id),
  started_role text NOT NULL CHECK (started_role IN ('DOCTOR', 'ALARM_CENTER')),
  stopped_by uuid REFERENCES users(id),
  stop_reason text,
  note text,
  points_recorded integer NOT NULL DEFAULT 0,
  gap_intervals integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (planned_end_at = started_at + make_interval(mins => duration_minutes)),
  CHECK ((status = 'RUNNING') = (ended_at IS NULL)),
  CHECK ((status = 'STOPPED') = (stopped_by IS NOT NULL)),
  CHECK (status <> 'STOPPED' OR btrim(coalesce(stop_reason, '')) <> '')
);
-- One RUNNING recording per patient and per monitor session (= per monitor) (VR-05).
CREATE UNIQUE INDEX uq_vital_recordings_running ON vital_recordings (encounter_id)
  WHERE status = 'RUNNING';
CREATE UNIQUE INDEX uq_vital_recordings_running_session ON vital_recordings (monitor_session_id)
  WHERE status = 'RUNNING';
CREATE INDEX ix_vital_recordings_encounter ON vital_recordings (encounter_id, started_at DESC);

ALTER TABLE observations
  ADD COLUMN recording_id uuid REFERENCES vital_recordings(id),
  ADD COLUMN bucket_start timestamptz,
  ADD CONSTRAINT ck_observations_recording_bucket
    CHECK ((recording_id IS NULL) = (bucket_start IS NULL));
-- A resent monitor message cannot produce a second point (VR-11).
CREATE UNIQUE INDEX uq_observations_recording_bucket
  ON observations (recording_id, measure_code, bucket_start) WHERE recording_id IS NOT NULL;
"""

DOWNGRADE = r"""
DROP INDEX uq_observations_recording_bucket;
ALTER TABLE observations DROP CONSTRAINT ck_observations_recording_bucket,
  DROP COLUMN bucket_start, DROP COLUMN recording_id;
DROP TABLE vital_recordings, monitor_sessions;
-- The system user stays: append-only case_events/audit rows may reference it.
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
