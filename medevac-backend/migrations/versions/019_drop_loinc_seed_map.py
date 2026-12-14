"""Drop the six LOINC example rows that 015 put in measure_code_map.

They were the spec's illustration (GATEWAY_CONTEC.md "TODO(VENDOR)"); a Contec monitor sends its own
numeric OBX-3 codes (1^HR, 4^ST-1, ...), never LOINC. Since "one Contec code per MEDSA measure"
(409), these rows block mapping the real codes: HR was taken by 8867-4.
Only rows still exactly as seeded are removed, so an admin's own mapping is never touched.

Revision ID: 019
Revises: 018
"""

from alembic import op

revision = "019"
down_revision = "018"
branch_labels = None
depends_on = None

UPGRADE = """
DELETE FROM measure_code_map m
USING (VALUES
  ('CONTEC_HL7', '8867-4', 'HR', '/min'),
  ('CONTEC_HL7', '59408-5', 'SPO2', '%'),
  ('CONTEC_HL7', '8480-6', 'BP_SYS', 'mmHg'),
  ('CONTEC_HL7', '8462-4', 'BP_DIA', 'mmHg'),
  ('CONTEC_HL7', '9279-1', 'RR', '/min'),
  ('CONTEC_HL7', '8310-5', 'TEMP', 'Cel')
) AS s(source, source_code, measure_code, unit)
WHERE (m.source, m.source_code, m.measure_code, m.unit)
    = (s.source, s.source_code, s.measure_code, s.unit)
"""

# Back to the 015 seed; skipped where the admin has since mapped the code or the measure.
DOWNGRADE = """
INSERT INTO measure_code_map (source, source_code, measure_code, unit)
SELECT s.source, s.source_code, s.measure_code, s.unit
FROM (VALUES
  ('CONTEC_HL7', '8867-4', 'HR', '/min'),
  ('CONTEC_HL7', '59408-5', 'SPO2', '%'),
  ('CONTEC_HL7', '8480-6', 'BP_SYS', 'mmHg'),
  ('CONTEC_HL7', '8462-4', 'BP_DIA', 'mmHg'),
  ('CONTEC_HL7', '9279-1', 'RR', '/min'),
  ('CONTEC_HL7', '8310-5', 'TEMP', 'Cel')
) AS s(source, source_code, measure_code, unit)
WHERE NOT EXISTS (
  SELECT 1 FROM measure_code_map m
  WHERE m.source = s.source AND (m.source_code = s.source_code OR m.measure_code = s.measure_code)
)
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
