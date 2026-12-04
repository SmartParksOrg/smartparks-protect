"""Commands and their lifecycle (architecture 17). A command is one semantic action for one
device, encoded by its driver and delivered by the connectivity adapter of the chosen route;
executions are the timeline of its status changes."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    Integer,
    String,
    Text,
    Uuid,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from shared.enums import CommandStatus
from shared.models.base import Base, TimestampMixin, UuidPrimaryKeyMixin, enum_check


class Command(UuidPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "commands"
    __table_args__ = (
        Index("ix_commands_device_created", "device_id", "created_at"),
        Index("ix_commands_project_created", "project_id", "created_at"),
        Index("ix_commands_status", "status"),
        Index("ix_commands_provider_ref", "provider_ref"),
        Index("ix_commands_follows", "follows_command_id"),
        enum_check("status", CommandStatus, "ck_commands_status"),
    )

    device_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("devices.id", ondelete="CASCADE"), nullable=False
    )
    project_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("projects.id", ondelete="SET NULL")
    )
    entity_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("entities.id", ondelete="SET NULL")
    )
    action_key: Mapped[str] = mapped_column(String(64), nullable=False)
    driver_key: Mapped[str] = mapped_column(String(64), nullable=False)
    schema_version: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("1"))
    parameters: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    payload_hex: Mapped[str | None] = mapped_column(String(1024))
    f_port: Mapped[int | None] = mapped_column(Integer)
    confirmed_downlink: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false")
    )
    data_source_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("data_sources.id", ondelete="SET NULL")
    )
    external_id: Mapped[str | None] = mapped_column(String(128))
    route: Mapped[str | None] = mapped_column(
        String(32), comment="Acquisition channel used: lorawan, webble, iridium"
    )
    status: Mapped[str] = mapped_column(String(32), nullable=False, server_default="created")
    provider_ref: Mapped[str | None] = mapped_column(
        String(128), comment="The platform's id for the queued item"
    )
    provider_response: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    result: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb"), comment="Device confirmation"
    )
    error_code: Mapped[str | None] = mapped_column(String(64))
    error_message: Mapped[str | None] = mapped_column(Text)
    actor: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    requested_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="SET NULL")
    )
    automation_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("automations.id", ondelete="SET NULL")
    )
    event_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("events.id", ondelete="SET NULL")
    )
    trace_id: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    follows_command_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid,
        ForeignKey("commands.id", ondelete="SET NULL"),
        comment="The command this one was sent after by Protect itself (a read-back)",
    )
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    transmitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class CommandExecution(Base):
    """One status change of a command: when, to what, reported by whom."""

    __tablename__ = "command_executions"
    __table_args__ = (
        Index("ix_command_executions_command", "command_id", "time"),
        enum_check("status", CommandStatus, "ck_command_executions_status"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    command_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("commands.id", ondelete="CASCADE"), nullable=False
    )
    time: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    source: Mapped[str] = mapped_column(
        String(64), nullable=False, comment="api, automation, adapter:<key>, device, expiry"
    )
    detail: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )


class SettingBatch(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """Several setting changes and questions for one device, sent by a person in one go
    (decision D457). Protect releases the items as commands, a few per receive window of the
    device, and the batch follows them to the end."""

    __tablename__ = "setting_batches"
    __table_args__ = (
        Index("ix_setting_batches_device_created", "device_id", "created_at"),
        # one batch per device is fed at a time; a new send joins it
        Index(
            "uq_setting_batches_active",
            "device_id",
            unique=True,
            postgresql_where=text("status = 'active'"),
        ),
        CheckConstraint(
            "status IN ('active', 'done', 'stopped', 'withdrawn')",
            name="ck_setting_batches_status",
        ),
    )

    device_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("devices.id", ondelete="CASCADE"), nullable=False
    )
    project_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("projects.id", ondelete="SET NULL")
    )
    created_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="SET NULL")
    )
    created_by_admin: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        server_default=text("false"),
        comment="The sender was a server admin, which the downlink gate asks at each release",
    )
    route_data_source_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("data_sources.id", ondelete="SET NULL")
    )
    read_back: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("true"))
    typed_name: Mapped[str | None] = mapped_column(
        String(200), comment="The device's name the sender typed for a high-risk change"
    )
    status: Mapped[str] = mapped_column(String(16), nullable=False, server_default="active")
    cleared_position: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        server_default=text("-1"),
        comment="A failed change up to this position no longer stops the batch (sent on)",
    )


class SettingBatchItem(Base):
    """One change (`write`) or question (`read`) of a batch. `waiting` until Protect releases
    it as a command; from then on the command says how it went."""

    __tablename__ = "setting_batch_items"
    __table_args__ = (
        Index("ix_setting_batch_items_batch", "batch_id", "position"),
        Index("ix_setting_batch_items_command", "command_id"),
        CheckConstraint("kind IN ('write', 'read')", name="ck_setting_batch_items_kind"),
        CheckConstraint(
            "status IN ('waiting', 'released', 'withdrawn')",
            name="ck_setting_batch_items_status",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    batch_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("setting_batches.id", ondelete="CASCADE"), nullable=False
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    kind: Mapped[str] = mapped_column(String(8), nullable=False)
    setting: Mapped[str] = mapped_column(String(64), nullable=False)
    value: Mapped[Any | None] = mapped_column(JSONB, comment="The new value of a write")
    status: Mapped[str] = mapped_column(String(16), nullable=False, server_default="waiting")
    command_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("commands.id", ondelete="SET NULL")
    )
