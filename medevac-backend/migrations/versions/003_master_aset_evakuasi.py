"""evacuation asset master: operators, contacts, transport assets

Availability is recorded per case (medevac_assets, next sprint), not here.

Revision ID: 003
Revises: 002
"""

from alembic import op

revision = "003"
down_revision = "002"
branch_labels = None
depends_on = None

UPGRADE = r"""
CREATE TABLE asset_operators (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE asset_operator_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operator_id uuid NOT NULL REFERENCES asset_operators(id),
  name text NOT NULL,
  role text,
  phone text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE transport_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operator_id uuid NOT NULL REFERENCES asset_operators(id),
  mode text NOT NULL,                             -- values not defined in doc yet
  registration text NOT NULL UNIQUE,
  home_base text,
  medical_level text CHECK (medical_level IN ('BLS', 'ALS')),
  capacity integer CHECK (capacity > 0),
  range_nm numeric(8, 1) CHECK (range_nm > 0),
  night_capable boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
"""

DOWNGRADE = r"""
DROP TABLE transport_assets, asset_operator_contacts, asset_operators;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
