"""Settings read and changed in the topics (phase 53): a batch of setting changes and
questions for one device, which Protect releases as commands a few at a time (decision D457).

Revision ID: 0072
Revises: 0071
"""

from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0072"
down_revision: str | None = "0071"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "setting_batches",
        sa.Column("id", sa.Uuid(), primary_key=True, server_default=sa.text("gen_random_uuid()")),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "device_id",
            sa.Uuid(),
            sa.ForeignKey("devices.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("project_id", sa.Uuid(), sa.ForeignKey("projects.id", ondelete="SET NULL")),
        sa.Column("created_by_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column(
            "created_by_admin",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
            comment="The sender was a server admin, which the downlink gate asks at each release",
        ),
        sa.Column(
            "route_data_source_id", sa.Uuid(), sa.ForeignKey("data_sources.id", ondelete="SET NULL")
        ),
        sa.Column("read_back", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column(
            "typed_name",
            sa.String(200),
            comment="The device's name the sender typed for a high-risk change",
        ),
        sa.Column("status", sa.String(16), nullable=False, server_default="active"),
        sa.Column(
            "cleared_position",
            sa.Integer(),
            nullable=False,
            server_default=sa.text("-1"),
            comment="A failed change up to this position no longer stops the batch (sent on)",
        ),
        sa.CheckConstraint(
            "status IN ('active', 'done', 'stopped', 'withdrawn')",
            name="ck_setting_batches_status",
        ),
    )
    op.create_index(
        "ix_setting_batches_device_created", "setting_batches", ["device_id", "created_at"]
    )
    op.create_index(
        "uq_setting_batches_active",
        "setting_batches",
        ["device_id"],
        unique=True,
        postgresql_where=sa.text("status = 'active'"),
    )
    op.create_table(
        "setting_batch_items",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        sa.Column(
            "batch_id",
            sa.Uuid(),
            sa.ForeignKey("setting_batches.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("kind", sa.String(8), nullable=False),
        sa.Column("setting", sa.String(64), nullable=False),
        sa.Column("value", postgresql.JSONB(), comment="The new value of a write"),
        sa.Column("status", sa.String(16), nullable=False, server_default="waiting"),
        sa.Column("command_id", sa.Uuid(), sa.ForeignKey("commands.id", ondelete="SET NULL")),
        sa.CheckConstraint("kind IN ('write', 'read')", name="ck_setting_batch_items_kind"),
        sa.CheckConstraint(
            "status IN ('waiting', 'released', 'withdrawn')",
            name="ck_setting_batch_items_status",
        ),
    )
    op.create_index("ix_setting_batch_items_batch", "setting_batch_items", ["batch_id", "position"])
    op.create_index("ix_setting_batch_items_command", "setting_batch_items", ["command_id"])


def downgrade() -> None:
    op.drop_table("setting_batch_items")
    op.drop_table("setting_batches")
