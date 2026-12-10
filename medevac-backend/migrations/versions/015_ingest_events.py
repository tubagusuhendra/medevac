"""ingest_events: raw device messages (docs/INGEST_GATEWAY.md §5, IG-05, IG-06)

The gateway posts each message to `POST /v1/ingest/raw` before it ACKs (it has no DB access, D-5);
the worker parses and matches it later. Dedup key = (source_ref, source_event_id).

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

"""

DOWNGRADE = r"""
DROP TABLE ingest_events;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
