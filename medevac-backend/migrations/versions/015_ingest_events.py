"""ingest_events (raw device messages) + insert-only role ingest_writer (docs/INGEST_GATEWAY.md §5,
IG-05, IG-06, IS-01)

The gateway stores each message here before it ACKs; the worker parses and matches it later.
Dedup key = (source_ref, source_event_id). The gateway inserts with `ON CONFLICT DO NOTHING`
without a conflict target: with a target PostgreSQL needs SELECT, which ingest_writer must not have.

ingest_writer is created NOLOGIN here (roles are cluster-wide, so it is never dropped on
downgrade); deploy enables login with a password from a secret:
`ALTER ROLE ingest_writer LOGIN PASSWORD '...'`.

Revision ID: 015
Revises: 014
"""

from alembic import op

revision = "015"
down_revision = "014"
branch_labels = None
depends_on = None

UPGRADE = r"""
CREATE TABLE ingest_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id uuid REFERENCES devices(id),      -- set by the worker when matched
  protocol text NOT NULL,                     -- HL7_MLLP, GPS_<TBD>
  source_ref text NOT NULL,                   -- sender id from the message header, or ip:<addr>
  source_event_id text NOT NULL,              -- HL7 MSH-10
  schema_version text,                        -- HL7 MSH-12
  source_ip inet NOT NULL,
  payload_raw text NOT NULL,                  -- clinical data: never logged, never shown to Admin
  received_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'RECEIVED'
    CHECK (status IN ('RECEIVED', 'PROCESSED', 'HELD_UNKNOWN_DEVICE', 'FAILED')),
  attempts integer NOT NULL DEFAULT 0,
  error_code text,
  processed_at timestamptz,
  UNIQUE (source_ref, source_event_id)
);
CREATE INDEX ix_ingest_events_received ON ingest_events (received_at) WHERE status = 'RECEIVED';

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'ingest_writer') THEN
    CREATE ROLE ingest_writer NOLOGIN;
  END IF;
END $$;
DO $$ BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO ingest_writer', current_database());
END $$;
GRANT USAGE ON SCHEMA public TO ingest_writer;
GRANT INSERT ON ingest_events TO ingest_writer;
"""

DOWNGRADE = r"""
DROP TABLE ingest_events;
DO $$ BEGIN
  EXECUTE format('REVOKE CONNECT ON DATABASE %I FROM ingest_writer', current_database());
END $$;
REVOKE USAGE ON SCHEMA public FROM ingest_writer;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
