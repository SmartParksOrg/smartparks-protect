"""The hardware a device reports itself to be, kept on the device as the firmware version is
(decision D464), filled for the devices that reported it already.

Revision ID: 0073
Revises: 0072
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision: str = "0073"
down_revision: str | None = "0072"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "devices",
        sa.Column(
            "hardware_type",
            sa.String(64),
            comment="The hardware the device reports itself to be, as its driver names it",
        ),
    )
    op.add_column(
        "devices",
        sa.Column(
            "hardware_version", sa.String(32), comment="The hardware revision the device reports"
        ),
    )
    op.execute(
        """
        UPDATE devices d
        SET hardware_type = left(s.latest_state->>'hardware_type', 64),
            hardware_version = left(s.latest_state->>'hardware_version', 32)
        FROM device_current_state s
        WHERE s.device_id = d.id
          AND (s.latest_state ? 'hardware_type' OR s.latest_state ? 'hardware_version')
        """
    )


def downgrade() -> None:
    op.drop_column("devices", "hardware_version")
    op.drop_column("devices", "hardware_type")
