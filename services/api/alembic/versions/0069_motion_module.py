"""The motion analysis module (phase 51, decision D434): the run row's module check admits its
key.

Revision ID: 0069
Revises: 0068
"""

from __future__ import annotations

from alembic import op

revision: str = "0069"
down_revision: str | None = "0068"
branch_labels = None
depends_on = None

BEFORE = (
    "('movement', 'grazing', 'device_performance', 'contact_tracing', 'cardiac', 'vehicle_use', "
    "'habitat_selection')"
)
AFTER = (
    "('movement', 'grazing', 'device_performance', 'contact_tracing', 'cardiac', 'vehicle_use', "
    "'habitat_selection', 'motion')"
)


def upgrade() -> None:
    op.drop_constraint("ck_analysis_runs_module", "analysis_runs", type_="check")
    op.create_check_constraint("ck_analysis_runs_module", "analysis_runs", f"module IN {AFTER}")


def downgrade() -> None:
    op.execute("DELETE FROM analysis_runs WHERE module = 'motion'")
    op.drop_constraint("ck_analysis_runs_module", "analysis_runs", type_="check")
    op.create_check_constraint("ck_analysis_runs_module", "analysis_runs", f"module IN {BEFORE}")
