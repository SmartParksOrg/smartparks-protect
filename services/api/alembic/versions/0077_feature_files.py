"""The file features were imported from, kept for download and restore (decision D488).

Revision ID: 0077
Revises: 0076
"""

from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0077"
down_revision: str | None = "0076"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "feature_files",
        sa.Column("id", sa.Uuid(), primary_key=True, server_default=sa.text("gen_random_uuid()")),
        sa.Column(
            "project_id",
            sa.Uuid(),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("filename", sa.String(255), nullable=False),
        sa.Column("content_type", sa.String(255), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("object_key", sa.String(512), nullable=False),
        sa.Column("crs", sa.String(255)),
        sa.Column("created_by_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
    )
    op.create_index("ix_feature_files_project_id", "feature_files", ["project_id"])
    op.add_column(
        "features",
        sa.Column(
            "import_file_id",
            sa.Uuid(),
            sa.ForeignKey("feature_files.id", ondelete="SET NULL"),
        ),
    )
    op.add_column("features", sa.Column("imported", postgresql.JSONB()))
    op.create_index("ix_features_import_file_id", "features", ["import_file_id"])


def downgrade() -> None:
    op.drop_index("ix_features_import_file_id", "features")
    op.drop_column("features", "imported")
    op.drop_column("features", "import_file_id")
    op.drop_index("ix_feature_files_project_id", "feature_files")
    op.drop_table("feature_files")
