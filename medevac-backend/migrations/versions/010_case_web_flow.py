"""cases: web flow (REQUIREMENTS §0.1, HANDOFF_FRONTEND §4-§5) replaces the RT status model

Status, workflow, priority P1-P4, severity, evacuation status are English codes with CHECKs; labels
live in the UI (CLAUDE.md rule 14). Form sections (patient, vital, geo, field situation, review,
clinical, evacuation details) are JSONB validated by the API schema.
shortcut: clinical decision lives on `cases.clinical`, not in `clinical_notes`; move it there when
RME signing (SIGNED/addendum) is built. The lock trigger below keeps it immutable after submit.

Revision ID: 010
Revises: 009
"""

from alembic import op

revision = "010"
down_revision = "009"
branch_labels = None
depends_on = None

UPGRADE = r"""
-- ---------------------------------------------------------------- status
ALTER TABLE cases DROP CONSTRAINT cases_operational_status_check;
UPDATE cases SET operational_status = CASE operational_status
  WHEN 'NEW_REPORT' THEN 'NEW' WHEN 'AWAITING_PIC' THEN 'NEW' WHEN 'IN_PROGRESS' THEN 'ASSIGNED'
  WHEN 'READY_TO_CLOSE' THEN 'RESOLVED' ELSE operational_status END;
ALTER TABLE cases ALTER COLUMN operational_status SET DEFAULT 'NEW';
ALTER TABLE cases ADD CONSTRAINT ck_cases_status CHECK (operational_status IN
  ('NEW', 'ASSIGNED', 'PENDING_INFORMATION', 'ESCALATED', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'));

-- ---------------------------------------------------------------- priority P1-P4 (was RED/YELLOW/GREEN placeholders)
UPDATE cases SET priority_code = CASE priority_code
  WHEN 'RED' THEN 'P1' WHEN 'YELLOW' THEN 'P2' ELSE 'P3' END;
ALTER TABLE cases ALTER COLUMN priority_code SET DEFAULT 'P3',
  ALTER COLUMN priority_code SET NOT NULL;
ALTER TABLE cases ADD CONSTRAINT ck_cases_priority CHECK (priority_code IN ('P1', 'P2', 'P3', 'P4'));

-- ---------------------------------------------------------------- case number MED-YYYY-NNNNNN (web); old MDS- rows stay valid
ALTER TABLE cases DROP CONSTRAINT cases_case_no_check;
ALTER TABLE cases ALTER COLUMN case_no SET DEFAULT (
  'MED-' || to_char(now() AT TIME ZONE 'UTC', 'YYYY') || '-' || lpad(nextval('case_no_seq')::text, 6, '0'));
ALTER TABLE cases ADD CONSTRAINT ck_cases_case_no CHECK (case_no ~ '^(MDS|MED)-[0-9]{4}-[0-9]{6,}$');

-- ---------------------------------------------------------------- new columns
ALTER TABLE cases
  ADD COLUMN source text NOT NULL DEFAULT 'ALARM_CENTER' CHECK (source IN ('SITE_MEDIC', 'ALARM_CENTER')),
  ADD COLUMN workflow text NOT NULL DEFAULT 'ASSESSMENT' CHECK (workflow IN
    ('ASSESSMENT', 'ALARM_REVIEW', 'CLINICAL_DECISION', 'EVACUATION', 'HOSPITAL_HANDOVER', 'CLOSED')),
  ADD COLUMN severity_code text NOT NULL DEFAULT 'OBSERVATION'
    CHECK (severity_code IN ('CRITICAL', 'OBSERVATION', 'STABLE')),
  ADD COLUMN classification_code text NOT NULL DEFAULT 'TRAUMA',  -- ref_codes CASE_CLASSIFICATION
  ADD COLUMN submitted_at timestamptz,          -- NULL = Site Medic draft, not in the Alarm Center queue
  ADD COLUMN info_returned_at timestamptz,      -- "Info Returned" = NEW + this set
  ADD COLUMN deleted_at timestamptz,            -- soft delete, drafts only
  ADD COLUMN patient jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN vital jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN geo jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN field_situation jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN review jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN clinical jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN clinical_submitted_at timestamptz,
  ADD COLUMN evacuation jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN evacuation_status text NOT NULL DEFAULT 'NOT_STARTED' CHECK (evacuation_status IN
    ('NOT_STARTED', 'AWAITING_CLINICAL_DECISION', 'REQUESTED', 'ASSET_ASSIGNED', 'EN_ROUTE',
     'PATIENT_PICKED_UP', 'ARRIVED_AT_HOSPITAL', 'HANDOVER_COMPLETED'));

-- Cases opened before this migration came from intake reports: already in the queue.
UPDATE cases SET submitted_at = created_at,
  workflow = CASE operational_status WHEN 'CLOSED' THEN 'CLOSED' ELSE 'ALARM_REVIEW' END;

ALTER TABLE cases
  ADD CONSTRAINT ck_cases_draft CHECK (
    submitted_at IS NOT NULL OR (operational_status = 'NEW' AND workflow = 'ASSESSMENT')),
  ADD CONSTRAINT ck_cases_deleted CHECK (deleted_at IS NULL OR submitted_at IS NULL),
  ADD CONSTRAINT ck_cases_closed CHECK ((operational_status = 'CLOSED') = (workflow = 'CLOSED'));

-- A submitted clinical decision is final (CLAUDE.md rule 10).
CREATE FUNCTION forbid_clinical_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.clinical_submitted_at IS NOT NULL AND (NEW.clinical IS DISTINCT FROM OLD.clinical
      OR NEW.clinical_submitted_at IS DISTINCT FROM OLD.clinical_submitted_at) THEN
    RAISE EXCEPTION 'clinical decision is submitted and locked' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_cases_clinical_locked BEFORE UPDATE OF clinical, clinical_submitted_at ON cases
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();

-- ---------------------------------------------------------------- medical work log (append-only)
CREATE TABLE case_work_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id uuid NOT NULL REFERENCES cases(id),
  entry_type text NOT NULL CHECK (entry_type IN ('ASSESSMENT_UPDATE', 'ALARM_CENTER_REVIEW',
    'ESCALATION', 'CLINICAL_DECISION', 'EVACUATION_COORDINATION', 'HOSPITAL_HANDOVER', 'CLOSURE')),
  notes text NOT NULL CHECK (btrim(notes) <> ''),
  actor_id uuid NOT NULL REFERENCES users(id),
  role_code text NOT NULL REFERENCES roles(code),
  event_at timestamptz NOT NULL,
  entered_at timestamptz NOT NULL DEFAULT now(),
  time_source time_source NOT NULL
);
CREATE INDEX ix_case_work_logs_case ON case_work_logs (case_id, event_at);
CREATE TRIGGER trg_case_work_logs_append_only BEFORE UPDATE OR DELETE ON case_work_logs
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------- reference codes (web option lists)
DELETE FROM ref_codes WHERE code_group = 'PRIORITY';
INSERT INTO ref_codes (code_group, code, label, sort_order) VALUES
  ('PRIORITY', 'P1', 'P1 Critical', 1), ('PRIORITY', 'P2', 'P2 High', 2),
  ('PRIORITY', 'P3', 'P3 Medium', 3), ('PRIORITY', 'P4', 'P4 Low', 4),
  ('CASE_CLASSIFICATION', 'TRAUMA', 'Trauma', 1), ('CASE_CLASSIFICATION', 'CARDIAC', 'Cardiac', 2),
  ('CASE_CLASSIFICATION', 'RESPIRATORY', 'Respiratory', 3),
  ('CASE_CLASSIFICATION', 'HEAT_STROKE', 'Heat Stroke', 4),
  ('CASE_CLASSIFICATION', 'CHEMICAL_EXPOSURE', 'Chemical Exposure', 5),
  ('CASE_CLASSIFICATION', 'BURN_INJURY', 'Burn Injury', 6),
  ('CASE_CLASSIFICATION', 'OCCUPATIONAL_INJURY', 'Occupational Injury', 7),
  ('CASE_CLASSIFICATION', 'OTHER', 'Other', 8),
  ('COMPANY', 'PHE', 'PT Pertamina Hulu Energi', 1),
  ('COMPANY', 'PDSI', 'PT Pertamina Drilling Services', 2),
  ('COMPANY', 'MEDCO', 'PT Medco Energi', 3),
  ('COMPANY', 'CPI', 'PT Chevron Pacific Indonesia', 4),
  ('COMPANY', 'EMCL', 'PT ExxonMobil Cepu Limited', 5),
  ('COMPANY', 'CONTRACTOR', 'Contractor / Subcontractor', 6), ('COMPANY', 'OTHER', 'Other', 7),
  ('SITE_FACILITY_TYPE', 'OFFSHORE', 'Offshore', 1), ('SITE_FACILITY_TYPE', 'ONSHORE', 'Onshore', 2),
  ('SITE_FACILITY_TYPE', 'DRILLING_RIG', 'Drilling Rig', 3),
  ('SITE_FACILITY_TYPE', 'PRODUCTION_FACILITY', 'Production Facility', 4),
  ('SITE_FACILITY_TYPE', 'SUPPORT_VESSEL', 'Support Vessel', 5),
  ('SITE_FACILITY_TYPE', 'REMOTE_CAMP', 'Remote Camp', 6),
  ('LOCATION_SOURCE', 'BROWSER_GPS', 'Browser GPS', 1),
  ('LOCATION_SOURCE', 'MOBILE_GPS', 'Mobile Phone GPS', 2),
  ('LOCATION_SOURCE', 'IP_LOCATION', 'IP Location', 3),
  ('LOCATION_SOURCE', 'MANUAL', 'Manual Input', 4)
ON CONFLICT DO NOTHING;
"""

DOWNGRADE = r"""
DELETE FROM ref_codes WHERE code_group IN
  ('PRIORITY', 'CASE_CLASSIFICATION', 'COMPANY', 'SITE_FACILITY_TYPE', 'LOCATION_SOURCE');
DROP TABLE case_work_logs;
DROP TRIGGER trg_cases_clinical_locked ON cases;
DROP FUNCTION forbid_clinical_change();
ALTER TABLE cases DROP CONSTRAINT ck_cases_draft, DROP CONSTRAINT ck_cases_deleted,
  DROP CONSTRAINT ck_cases_closed;
ALTER TABLE cases DROP COLUMN source, DROP COLUMN workflow, DROP COLUMN severity_code,
  DROP COLUMN classification_code, DROP COLUMN submitted_at, DROP COLUMN info_returned_at,
  DROP COLUMN deleted_at, DROP COLUMN patient, DROP COLUMN vital, DROP COLUMN geo,
  DROP COLUMN field_situation, DROP COLUMN review, DROP COLUMN clinical,
  DROP COLUMN clinical_submitted_at, DROP COLUMN evacuation, DROP COLUMN evacuation_status;

ALTER TABLE cases DROP CONSTRAINT ck_cases_case_no;
UPDATE cases SET case_no = 'MDS' || substr(case_no, 4) WHERE case_no LIKE 'MED-%';
ALTER TABLE cases ALTER COLUMN case_no SET DEFAULT (
  'MDS-' || to_char(now() AT TIME ZONE 'UTC', 'YYYY') || '-' || lpad(nextval('case_no_seq')::text, 6, '0'));
ALTER TABLE cases ADD CONSTRAINT cases_case_no_check CHECK (case_no ~ '^MDS-[0-9]{4}-[0-9]{6,}$');

ALTER TABLE cases DROP CONSTRAINT ck_cases_priority;
ALTER TABLE cases ALTER COLUMN priority_code DROP NOT NULL, ALTER COLUMN priority_code DROP DEFAULT;
UPDATE cases SET priority_code = CASE priority_code WHEN 'P1' THEN 'RED' WHEN 'P2' THEN 'YELLOW'
  ELSE 'GREEN' END;

ALTER TABLE cases DROP CONSTRAINT ck_cases_status;
UPDATE cases SET operational_status = CASE
  WHEN operational_status = 'NEW' AND vessel_id IS NULL THEN 'NEW_REPORT'
  WHEN operational_status = 'NEW' THEN 'AWAITING_PIC'
  WHEN operational_status = 'RESOLVED' THEN 'READY_TO_CLOSE'
  WHEN operational_status = 'CLOSED' THEN 'CLOSED'
  ELSE 'IN_PROGRESS' END;
ALTER TABLE cases ALTER COLUMN operational_status SET DEFAULT 'NEW_REPORT';
ALTER TABLE cases ADD CONSTRAINT cases_operational_status_check CHECK (operational_status IN
  ('NEW_REPORT', 'AWAITING_PIC', 'IN_PROGRESS', 'READY_TO_CLOSE', 'CLOSED'));
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
