"""The caracal as an entity type, with the bobcat's icon until it has its own (decision D468).

Revision ID: 0074
Revises: 0073
"""

from __future__ import annotations

from alembic import op
from shared.catalog.entity_types import seed_sql

revision: str = "0074"
down_revision: str | None = "0073"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # the seed leaves every existing row alone and adds what is missing
    for statement in seed_sql():
        op.execute(statement)


def downgrade() -> None:
    op.execute(
        "DELETE FROM entity_types WHERE key = 'caracal' "
        "AND NOT EXISTS (SELECT 1 FROM entities WHERE entity_type_id = entity_types.id)"
    )
