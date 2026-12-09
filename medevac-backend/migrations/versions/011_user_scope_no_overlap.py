"""user_role_scopes: one live scope per user + role + vessel (ADM-05, CLAUDE.md rule 11)

Admin now adds and ends scopes from the UI; the same role on the same vessel twice in one
period would show the user two identical contexts. NULL vessel (= all vessels) compares as a
fixed uuid so two "all vessels" scopes also conflict.

Revision ID: 011
Revises: 010
"""

from alembic import op

revision = "011"
down_revision = "010"
branch_labels = None
depends_on = None

UPGRADE = r"""
ALTER TABLE user_role_scopes ADD CONSTRAINT ex_user_role_scopes_no_overlap
  EXCLUDE USING gist (
    user_id WITH =,
    role_code WITH =,
    (COALESCE(vessel_id, '00000000-0000-0000-0000-000000000000'::uuid)) WITH =,
    tstzrange(starts_at, ends_at) WITH &&
  );
"""

DOWNGRADE = r"""
ALTER TABLE user_role_scopes DROP CONSTRAINT ex_user_role_scopes_no_overlap;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
