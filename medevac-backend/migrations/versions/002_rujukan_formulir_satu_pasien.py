"""referral facilities, versioned form templates, one patient per case

Sources: Rancangan Teknis "Tabel tambahan dari diskusi", TECHNICAL.md §5.

Revision ID: 002
Revises: 001
"""

from alembic import op

revision = "002"
down_revision = "001"
branch_labels = None
depends_on = None

UPGRADE = r"""
CREATE TABLE referral_facilities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  facility_type text NOT NULL,                    -- ref_codes FACILITY_TYPE, validated in service
  address text,
  city text NOT NULL,
  lat numeric(9, 6) CHECK (lat BETWEEN -90 AND 90),
  lon numeric(9, 6) CHECK (lon BETWEEN -180 AND 180),
  phone text,                                     -- telepon utama
  emergency_phone text,                           -- telepon IGD
  email text,
  has_emergency boolean NOT NULL DEFAULT false,   -- IGD
  has_helipad boolean NOT NULL DEFAULT false,
  capabilities text[] NOT NULL DEFAULT '{}',      -- ref_codes FACILITY_CAPABILITY codes
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id),
  CHECK ((lat IS NULL) = (lon IS NULL))
);
CREATE INDEX ix_referral_facilities_city ON referral_facilities (lower(city));

CREATE TABLE referral_facility_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id uuid NOT NULL REFERENCES referral_facilities(id),
  name text NOT NULL,
  role text,
  phone text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_referral_facility_contacts_facility ON referral_facility_contacts (facility_id);

CREATE TABLE form_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  title text NOT NULL,
  json_schema jsonb NOT NULL,                     -- JSON Schema Draft 2020-12
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'ACTIVE', 'RETIRED')),
  approved_by uuid REFERENCES users(id),          -- PJ Klinik
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code, version),
  CHECK (status = 'DRAFT' OR approved_at IS NOT NULL)
);
CREATE UNIQUE INDEX uq_form_templates_active ON form_templates (code) WHERE status = 'ACTIVE';

-- one case = one patient episode; two victims = two linked cases (related_case_id)
ALTER TABLE encounters ADD CONSTRAINT uq_encounters_case_id UNIQUE (case_id);

ALTER TABLE clinical_notes
  ADD COLUMN form_template_id uuid REFERENCES form_templates(id),
  ADD COLUMN completeness text NOT NULL DEFAULT 'INCOMPLETE'
    CHECK (completeness IN ('COMPLETE', 'INCOMPLETE')),
  ADD COLUMN validation_errors jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN addendum_reason text,
  ADD CONSTRAINT ck_clinical_notes_sign_complete CHECK (status = 'DRAFT' OR completeness = 'COMPLETE'),
  ADD CONSTRAINT ck_clinical_notes_addendum_reason
    CHECK (addendum_to_id IS NULL OR coalesce(length(trim(addendum_reason)), 0) > 0);  -- NULL must fail
"""

DOWNGRADE = r"""
ALTER TABLE clinical_notes
  DROP CONSTRAINT ck_clinical_notes_addendum_reason,
  DROP CONSTRAINT ck_clinical_notes_sign_complete,
  DROP COLUMN addendum_reason,
  DROP COLUMN validation_errors,
  DROP COLUMN completeness,
  DROP COLUMN form_template_id;
ALTER TABLE encounters DROP CONSTRAINT uq_encounters_case_id;
DROP TABLE form_templates, referral_facility_contacts, referral_facilities;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
