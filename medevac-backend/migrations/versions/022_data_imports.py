"""data_imports: validated master-data import waiting to be applied (DATA_EXPORT_IMPORT IE-12)

Holds the parsed rows of one uploaded workbook between "Validasi" and "Terapkan"; the file itself
is never stored. Rows are deleted when applied or expired (30 min).

Revision ID: 022
Revises: 021
"""

from alembic import op

revision = "022"
down_revision = "021"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE TABLE data_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  menu text NOT NULL,
  file_sha256 text NOT NULL,
  fingerprint text NOT NULL,        -- SHA-256 of the menu's master rows at validation (IMP-15)
  payload jsonb NOT NULL,           -- parsed cells per sheet; personal data, deleted after use
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX ix_data_imports_expires ON data_imports (expires_at);
""")


def downgrade() -> None:
    op.execute("DROP TABLE data_imports")
