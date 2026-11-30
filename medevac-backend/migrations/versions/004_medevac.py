"""medevac requests and their append-only event log

Sources: docs/schema/erd3.png (medevac_requests), docs/schema/sm-medevac.png (statuses).
medevac_events columns are inferred, mirroring case_events.
Status CANCELLED is an open decision (Rancangan Teknis "Keputusan terbuka"); not included.

Revision ID: 004
Revises: 003
"""

from alembic import op

revision = "004"
down_revision = "003"
branch_labels = None
depends_on = None

UPGRADE = r"""
CREATE TABLE medevac_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id uuid NOT NULL REFERENCES cases(id),
  status text NOT NULL DEFAULT 'RECOMMENDED' CHECK (status IN (
    'RECOMMENDED', 'AWAITING_APPROVAL', 'DEFERRED', 'APPROVED', 'REJECTED',
    'ASSET_CONFIRMED', 'PICKED_UP', 'ARRIVED_AT_HOSPITAL', 'HANDOVER_CONFIRMED')),
  recommended_by uuid NOT NULL REFERENCES users(id),
  pickup_lat numeric(9, 6) CHECK (pickup_lat BETWEEN -90 AND 90),
  pickup_lon numeric(9, 6) CHECK (pickup_lon BETWEEN -180 AND 180),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_medevac_requests_case ON medevac_requests (case_id);

CREATE TABLE medevac_events (                -- columns inferred
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  medevac_id uuid NOT NULL REFERENCES medevac_requests(id),
  event_type text NOT NULL,                   -- action, e.g. RECORD_APPROVAL
  event_at timestamptz NOT NULL,
  entered_at timestamptz NOT NULL DEFAULT now(),
  time_source time_source NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id),
  reason text,
  data jsonb NOT NULL DEFAULT '{}',           -- e.g. approver name + channel, deferral PIC + deadline
  request_id text
);
CREATE INDEX ix_medevac_events_medevac ON medevac_events (medevac_id, event_at);
CREATE TRIGGER trg_medevac_events_append_only BEFORE UPDATE OR DELETE ON medevac_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
"""

DOWNGRADE = r"""
DROP TABLE medevac_events, medevac_requests;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
