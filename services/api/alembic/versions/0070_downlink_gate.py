"""Settings and commands as downlinks (phase 52): a device can be marked as a downlink test
device (decision D447), and a command Protect sends by itself names the command it follows
(decision D445).

Revision ID: 0070
Revises: 0069
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision: str = "0070"
down_revision: str | None = "0069"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "devices",
        sa.Column(
            "downlink_test",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
            comment="A server admin marked the device for testing setting and command downlinks",
        ),
    )
    op.add_column(
        "commands",
        sa.Column(
            "follows_command_id",
            sa.Uuid(),
            sa.ForeignKey("commands.id", ondelete="SET NULL"),
            comment="The command this one was sent after by Protect itself (a read-back)",
        ),
    )
    op.create_index("ix_commands_follows", "commands", ["follows_command_id"])


def downgrade() -> None:
    op.drop_index("ix_commands_follows", table_name="commands")
    op.drop_column("commands", "follows_command_id")
    op.drop_column("devices", "downlink_test")
