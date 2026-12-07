"""core: access, vessel/device master, cases, clinical, audit, outbox

Sources: docs/schema/erd1-2.png, docs/Rancangan_Teknis_MEDSA_Kapal_Pertamina.md, docs/TECHNICAL.md.
Columns not drawn in the ERD are marked `-- inferred`.
Status/enum values are English codes; Indonesian labels live in the UI (TECHNICAL.md §5).

Revision ID: 001
Revises:
"""

from alembic import op

revision = "001"
down_revision = None
branch_labels = None
depends_on = None

UPGRADE = r"""
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE DOMAIN time_source AS text CHECK (VALUE IN ('SYSTEM', 'REPORTED', 'ESTIMATED'));

CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

-- ---------------------------------------------------------------- access
CREATE TABLE roles (
  code text PRIMARY KEY,
  name text NOT NULL
);
INSERT INTO roles (code, name) VALUES
  ('SITE_MEDIC', 'Site Medic'),
  ('ALARM_CENTER', 'Alarm Center'),
  ('DOCTOR', 'Dokter'),
  ('PJ_KLINIK', 'PJ Klinik'),
  ('ADMIN', 'Admin Sistem'),
  ('VIEWER', 'Viewer Pertamina');

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL UNIQUE,              -- inferred
  full_name text NOT NULL,                    -- inferred
  phone text,
  password_hash text NOT NULL,                -- inferred (argon2)
  is_active boolean NOT NULL DEFAULT true,    -- inferred
  token_version integer NOT NULL DEFAULT 0,   -- TECHNICAL.md §3
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE vessels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  timezone text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id)
);

CREATE TABLE vessel_contacts (               -- columns inferred (used for vessel suggestion by phone)
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vessel_id uuid NOT NULL REFERENCES vessels(id),
  label text NOT NULL,
  phone text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_vessel_contacts_phone ON vessel_contacts (phone);
CREATE INDEX ix_vessel_contacts_vessel ON vessel_contacts (vessel_id);

CREATE TABLE user_role_scopes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  role_code text NOT NULL REFERENCES roles(code),
  vessel_id uuid REFERENCES vessels(id),      -- NULL = all vessels
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at IS NULL OR ends_at > starts_at)
);
CREATE INDEX ix_user_role_scopes_user ON user_role_scopes (user_id);

CREATE TABLE doctor_profiles (               -- columns inferred
  user_id uuid PRIMARY KEY REFERENCES users(id),
  str_no text,                                -- STR: one per doctor
  str_valid_until date,
  specialty text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE doctor_sips (                   -- SIP: one per practice place
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doctor_id uuid NOT NULL REFERENCES doctor_profiles(user_id),
  sip_no text NOT NULL UNIQUE,
  practice_place text NOT NULL,
  valid_from date,
  valid_until date,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_until IS NULL OR valid_from IS NULL OR valid_until > valid_from)
);
CREATE INDEX ix_doctor_sips_doctor ON doctor_sips (doctor_id);

CREATE TABLE duty_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doctor_id uuid NOT NULL REFERENCES doctor_profiles(user_id),
  vessel_id uuid REFERENCES vessels(id),      -- ERD "cakupan"; NULL = all vessels
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  duty_type text NOT NULL CHECK (duty_type IN ('MAIN', 'BACKUP')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);

CREATE TABLE refresh_tokens (                -- TECHNICAL.md §3
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  family_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE,            -- SHA-256 hex, never the raw token
  ctx_scope_id uuid REFERENCES user_role_scopes(id),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  created_ip inet,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_refresh_tokens_family ON refresh_tokens (family_id);

-- ---------------------------------------------------------------- devices
CREATE TABLE devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor text NOT NULL,
  model text NOT NULL,
  type text NOT NULL CHECK (type IN ('GPS', 'MONITOR')),
  external_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (vendor, external_id)                -- inferred
);

CREATE TABLE device_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id uuid NOT NULL REFERENCES devices(id),
  vessel_id uuid NOT NULL REFERENCES vessels(id),
  installed_at timestamptz NOT NULL,
  removed_at timestamptz,
  verified_at timestamptz,
  verified_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (removed_at IS NULL OR removed_at > installed_at),
  CONSTRAINT ex_device_assignments_no_overlap
    EXCLUDE USING gist (device_id WITH =, tstzrange(installed_at, removed_at) WITH &&)
);

-- ---------------------------------------------------------------- reference codes
CREATE TABLE ref_codes (                     -- columns inferred; values seeded (TODO(SOP): priority codes)
  code_group text NOT NULL,
  code text NOT NULL,
  label text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (code_group, code)
);

-- ---------------------------------------------------------------- cases
-- shortcut: one global sequence, number does not reset per year; add per-year counter if ops asks.
CREATE SEQUENCE case_no_seq;

CREATE TABLE cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_no text NOT NULL UNIQUE DEFAULT (
    'MDS-' || to_char(now() AT TIME ZONE 'UTC', 'YYYY') || '-' || lpad(nextval('case_no_seq')::text, 6, '0')
  ) CHECK (case_no ~ '^MDS-[0-9]{4}-[0-9]{6,}$'),
  vessel_id uuid REFERENCES vessels(id),      -- NULL until VERIFY_VESSEL
  priority_code text,                         -- ref_codes group PRIORITY, validated in service
  operational_status text NOT NULL DEFAULT 'NEW_REPORT' CHECK (operational_status IN
    ('NEW_REPORT', 'AWAITING_PIC', 'IN_PROGRESS', 'READY_TO_CLOSE', 'CLOSED')),
  pic_user_id uuid REFERENCES users(id),
  related_case_id uuid REFERENCES cases(id),
  created_by uuid NOT NULL REFERENCES users(id),  -- inferred
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (related_case_id IS NULL OR related_case_id <> id)
);
CREATE INDEX ix_cases_vessel_status ON cases (vessel_id, operational_status);

CREATE TABLE intake_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text UNIQUE,                -- NULL for radio/phone entries without a client key
  case_id uuid REFERENCES cases(id),
  vessel_id uuid REFERENCES vessels(id),
  channel text NOT NULL CHECK (channel IN ('QUICK_REPORT', 'PHONE', 'RADIO')),  -- inferred from doc
  condition text CHECK (condition IN ('CRITICAL', 'NEEDS_DOCTOR', 'STABLE')),    -- mockup LaporCepat
  incident_type text CHECK (incident_type IN ('INJURY', 'ILLNESS', 'POISONING', 'OTHER')),
  complaint text,
  patient_hint text,
  callback_phone text,
  incident_at timestamptz,                    -- waktu kejadian
  reported_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  entered_at timestamptz NOT NULL DEFAULT now(),
  time_source time_source NOT NULL,
  entered_by uuid NOT NULL REFERENCES users(id)
);
CREATE INDEX ix_intake_reports_unlinked ON intake_reports (received_at) WHERE case_id IS NULL;

CREATE TABLE case_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id uuid NOT NULL REFERENCES cases(id),
  event_type text NOT NULL,
  event_at timestamptz NOT NULL,
  entered_at timestamptz NOT NULL DEFAULT now(),
  time_source time_source NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id),
  reason text,                                -- inferred
  data jsonb NOT NULL DEFAULT '{}',           -- inferred
  request_id text                             -- inferred
);
CREATE INDEX ix_case_events_case ON case_events (case_id, event_at);
CREATE TRIGGER trg_case_events_append_only BEFORE UPDATE OR DELETE ON case_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- shortcut: vessel_position_id FK added with the GPS ticket (P0.06), when vessel_positions exists.
CREATE TABLE case_position_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id uuid NOT NULL REFERENCES cases(id),
  vessel_id uuid NOT NULL REFERENCES vessels(id),
  lat numeric(9, 6) NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lon numeric(9, 6) NOT NULL CHECK (lon BETWEEN -180 AND 180),
  source_type text NOT NULL CHECK (source_type IN ('DEVICE', 'MANUAL')),
  measured_at timestamptz NOT NULL,           -- event time of the fix
  entered_at timestamptz NOT NULL DEFAULT now(),
  time_source time_source NOT NULL,
  actor_id uuid REFERENCES users(id)          -- NULL when captured by system from GPS
);
CREATE INDEX ix_case_position_snapshots_case ON case_position_snapshots (case_id, measured_at);
CREATE TRIGGER trg_case_position_snapshots_append_only BEFORE UPDATE OR DELETE
  ON case_position_snapshots FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- shortcut: file bytes live in object storage (TECHNICAL.md §10); soft delete only, no purge yet.
CREATE TABLE attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id uuid NOT NULL REFERENCES cases(id),
  file_name text NOT NULL,
  content_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text NOT NULL UNIQUE,
  uploaded_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  deleted_by uuid REFERENCES users(id),
  CHECK ((deleted_at IS NULL) = (deleted_by IS NULL))
);
CREATE INDEX ix_attachments_case ON attachments (case_id);

-- ---------------------------------------------------------------- patients
CREATE TABLE patients (                      -- columns inferred
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name text NOT NULL,
  is_temporary boolean NOT NULL DEFAULT false,
  birth_date date,
  sex text CHECK (sex IN ('M', 'F')),
  job_title text,                             -- jabatan kru
  employer text,                              -- perusahaan
  nationality text,
  phone text,
  address text,
  emergency_contact_name text,
  emergency_contact_phone text,
  merged_into_id uuid REFERENCES patients(id),
  merged_at timestamptz,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((merged_into_id IS NULL) = (merged_at IS NULL))
);

CREATE TABLE patient_identifiers (           -- columns inferred
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid NOT NULL REFERENCES patients(id),
  id_type text NOT NULL CHECK (id_type IN ('NIK', 'CREW_NO', 'PASSPORT', 'SEAMAN_BOOK')),
  value text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id_type, value)
);

CREATE TABLE encounters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id uuid NOT NULL REFERENCES cases(id),
  patient_id uuid NOT NULL REFERENCES patients(id),
  status text NOT NULL DEFAULT 'OPEN',        -- values not defined in doc yet
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- doctor assignment
CREATE TABLE doctor_assignments (            -- columns inferred from state machine
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id uuid NOT NULL REFERENCES cases(id),
  doctor_id uuid NOT NULL REFERENCES doctor_profiles(user_id),
  status text NOT NULL DEFAULT 'ASSIGNED' CHECK (status IN
    ('ASSIGNED', 'ACCEPTED', 'IN_CONSULTATION', 'COMPLETED', 'REASSIGNED', 'REJECTED')),
  previous_assignment_id uuid REFERENCES doctor_assignments(id),
  assigned_by uuid NOT NULL REFERENCES users(id),
  assigned_at timestamptz NOT NULL,
  responded_at timestamptz,
  ended_at timestamptz,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_doctor_assignments_active ON doctor_assignments (case_id)
  WHERE status IN ('ASSIGNED', 'ACCEPTED', 'IN_CONSULTATION');

-- ---------------------------------------------------------------- clinical
CREATE TABLE clinical_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  encounter_id uuid NOT NULL REFERENCES encounters(id),
  note_type text NOT NULL,                    -- inferred, e.g. DOCTOR_DECISION, REFERRAL_SUMMARY
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SIGNED')),
  payload jsonb NOT NULL DEFAULT '{}',
  author_id uuid NOT NULL REFERENCES users(id),
  signed_at timestamptz,
  addendum_to_id uuid REFERENCES clinical_notes(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'SIGNED') = (signed_at IS NOT NULL))
);

CREATE FUNCTION lock_signed_note() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'SIGNED' THEN
    RAISE EXCEPTION 'clinical note % is SIGNED; use an addendum', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_clinical_notes_lock_signed BEFORE UPDATE OR DELETE ON clinical_notes
  FOR EACH ROW EXECUTE FUNCTION lock_signed_note();

CREATE TABLE clinical_instructions (         -- columns inferred
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  note_id uuid NOT NULL REFERENCES clinical_notes(id),
  supersedes_id uuid UNIQUE REFERENCES clinical_instructions(id),  -- linear version chain
  content text NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION require_signed_note() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM clinical_notes WHERE id = NEW.note_id AND status = 'SIGNED') THEN
    RAISE EXCEPTION 'instruction requires a SIGNED note' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_clinical_instructions_signed_note BEFORE INSERT ON clinical_instructions
  FOR EACH ROW EXECUTE FUNCTION require_signed_note();
CREATE TRIGGER trg_clinical_instructions_append_only BEFORE UPDATE OR DELETE ON clinical_instructions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE instruction_acks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instruction_id uuid NOT NULL REFERENCES clinical_instructions(id),
  ack_type text NOT NULL CHECK (ack_type IN ('RECEIVED', 'EXECUTED')),
  event_at timestamptz NOT NULL,
  entered_at timestamptz NOT NULL DEFAULT now(),
  time_source time_source NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id),
  UNIQUE (instruction_id, ack_type)
);
CREATE TRIGGER trg_instruction_acks_append_only BEFORE UPDATE OR DELETE ON instruction_acks
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- shortcut: monitor_reading_id (ERD) added with the Contec ticket, when monitor_readings exists.
CREATE TABLE observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  encounter_id uuid NOT NULL REFERENCES encounters(id),
  measure_code text NOT NULL,
  value numeric NOT NULL,
  unit text,                                  -- inferred
  source_type text NOT NULL CHECK (source_type IN ('MANUAL', 'DEVICE')),
  measured_at timestamptz NOT NULL,           -- event time
  entered_at timestamptz NOT NULL DEFAULT now(),
  time_source time_source NOT NULL,
  entered_by uuid NOT NULL REFERENCES users(id)
);
CREATE INDEX ix_observations_encounter ON observations (encounter_id, measured_at);

-- ---------------------------------------------------------------- audit & outbox
CREATE TABLE audit_events (                  -- columns inferred; never store clinical content here
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  request_id text,
  actor_id uuid REFERENCES users(id),
  ctx_scope_id uuid REFERENCES user_role_scopes(id),
  action text NOT NULL,
  entity_type text,
  entity_id uuid,
  ip inet,
  details jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX ix_audit_events_entity ON audit_events (entity_type, entity_id);
CREATE INDEX ix_audit_events_occurred ON audit_events (occurred_at);
CREATE TRIGGER trg_audit_events_append_only BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE outbox_events (                 -- columns inferred; worker updates processed_at
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id text,
  event_type text NOT NULL,
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  available_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  processed_at timestamptz,
  last_error text
);
CREATE INDEX ix_outbox_events_pending ON outbox_events (available_at) WHERE processed_at IS NULL;
"""

DOWNGRADE = r"""
DROP TABLE outbox_events, audit_events, observations, instruction_acks, clinical_instructions,
  clinical_notes, doctor_assignments, encounters, patient_identifiers, patients, attachments,
  case_position_snapshots, case_events, intake_reports, cases, ref_codes, device_assignments,
  devices, refresh_tokens, duty_shifts, doctor_sips, doctor_profiles, user_role_scopes, vessel_contacts, vessels, users, roles;
DROP SEQUENCE case_no_seq;
DROP FUNCTION require_signed_note(), lock_signed_note(), forbid_mutation();
DROP DOMAIN time_source;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
