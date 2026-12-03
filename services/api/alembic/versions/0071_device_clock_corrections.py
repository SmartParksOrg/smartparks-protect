"""A device's known clock error (decision D451): what a clock repair measured, kept so the
decoder corrects a record that arrives live with the same error.

Revision ID: 0071
Revises: 0070
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision: str = "0071"
down_revision: str | None = "0070"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "device_clock_corrections",
        sa.Column("id", sa.Uuid(), primary_key=True, server_default=sa.text("gen_random_uuid()")),
        sa.Column(
            "device_id",
            sa.Uuid(),
            sa.ForeignKey("devices.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "project_id",
            sa.Uuid(),
            sa.ForeignKey("projects.id", ondelete="SET NULL"),
            comment="The project the repair was decided in",
        ),
        sa.Column(
            "offset_seconds",
            sa.BigInteger(),
            nullable=False,
            comment="How far the device's clock runs ahead",
        ),
        sa.Column("status", sa.String(16), nullable=False, server_default="active"),
        sa.Column(
            "curation_job_id",
            sa.Uuid(),
            sa.ForeignKey("curation_jobs.id", ondelete="SET NULL"),
            comment="The repair job that measured the error; its approval starts the correction",
        ),
        sa.Column(
            "corrected_count",
            sa.Integer(),
            nullable=False,
            server_default=sa.text("0"),
            comment="Records corrected on arrival",
        ),
        sa.Column("last_corrected_at", sa.DateTime(timezone=True)),
        sa.Column("created_by_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("ended_at", sa.DateTime(timezone=True)),
        sa.Column("ended_by_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("end_reason", sa.String(64)),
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
        sa.CheckConstraint(
            "status IN ('pending', 'active', 'ended')", name="ck_device_clock_corrections_status"
        ),
    )
    op.create_index(
        "uq_device_clock_corrections_open",
        "device_clock_corrections",
        ["device_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('pending', 'active')"),
    )
    op.create_index(
        "ix_device_clock_corrections_job", "device_clock_corrections", ["curation_job_id"]
    )


def downgrade() -> None:
    op.drop_index("ix_device_clock_corrections_job", table_name="device_clock_corrections")
    op.drop_index("uq_device_clock_corrections_open", table_name="device_clock_corrections")
    op.drop_table("device_clock_corrections")
