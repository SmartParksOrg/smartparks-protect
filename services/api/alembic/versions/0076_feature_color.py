"""A feature's own colour on the map (decision D487): null keeps the map's usual green.

Revision ID: 0076
Revises: 0075
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision: str = "0076"
down_revision: str | None = "0075"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("features", sa.Column("color", sa.String(7), nullable=True))
    op.create_check_constraint("ck_features_color", "features", "color ~ '^#[0-9a-f]{6}$'")


def downgrade() -> None:
    op.drop_constraint("ck_features_color", "features", type_="check")
    op.drop_column("features", "color")
