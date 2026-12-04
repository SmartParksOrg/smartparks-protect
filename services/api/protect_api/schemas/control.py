"""Request and response models for device control (phase 6)."""

import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field

from protect_api.schemas.common import ORMModel


class ActionAvailability(BaseModel):
    key: str
    label: str
    description: str
    parameters_schema: dict[str, Any]
    permission: str
    confirmation: str
    required_capability: str
    confirms: bool
    schema_version: int
    available: bool
    reason: str | None = None
    permitted: bool = True
    gated: bool = False
    curated: bool = False
    expert: bool = False
    risk: str | None = None
    risk_why: str | None = None
    quick: dict[str, Any] | None = Field(
        default=None,
        description="Set for an action the live map's panels offer: order, icon, label, tone",
    )


class CommandCreate(BaseModel):
    action_key: str = Field(min_length=1, max_length=64)
    parameters: dict[str, Any] = Field(default_factory=dict)
    confirmed: bool = Field(
        default=False, description="The user confirmed an action whose policy asks for it"
    )
    route_data_source_id: uuid.UUID | None = Field(
        default=None,
        description="Deliver through this data source (decision D79); default the most "
        "recently seen route that needs no connected client",
    )
    typed_name: str | None = Field(
        default=None,
        max_length=200,
        description="The device's name, typed by the person, for a command that can cut the "
        "device off or erase it (decision D448)",
    )


class CommandPreview(BaseModel):
    """What a command would be, without sending it (decisions D443 to D449): the bytes, so a
    person can hold them against the settings app's composer, the risk, and whether the gate
    lets it through."""

    action_key: str
    f_port: int | None = None
    payload_hex: str | None = None
    frame_hex: str | None = Field(
        default=None, description="As Iridium and Bluetooth carry it: the port byte in front"
    )
    firmware_version: str | None = None
    table_release: str | None = Field(
        default=None, description="The firmware release whose table gave the bytes"
    )
    risk: str | None = None
    risk_why: str | None = None
    allowed: bool
    reason: str | None = None
    typed_name: bool = Field(
        default=False, description="The device's name has to be typed to send this"
    )
    route: str | None = None
    route_name: str | None = None
    waiting: int = Field(default=0, description="Downlinks the network holds for the device")


class DownlinkGateRead(BaseModel):
    mode: str
    test_devices: int


class DownlinkGateUpdate(BaseModel):
    mode: str = Field(pattern="^(off|test|everyone)$")


class RouteOptionRead(BaseModel):
    data_source_id: uuid.UUID
    name: str
    adapter_key: str
    channel: str
    external_id: str
    identity_type: str
    last_seen_at: datetime | None
    available: bool
    reason: str | None
    requires_client: bool
    default: bool
    profile: dict[str, Any] = Field(
        default_factory=dict,
        description="What the network reports about a downlink and can do with a waiting one",
    )


class BrowserResult(BaseModel):
    """What the browser reports after executing a WebBLE command."""

    status: str = Field(pattern="^(transmitted|failed)$")
    detail: dict[str, Any] = Field(default_factory=dict)
    error_message: str | None = Field(default=None, max_length=500)


class CommandRead(ORMModel):
    id: uuid.UUID
    device_id: uuid.UUID
    project_id: uuid.UUID | None
    entity_id: uuid.UUID | None
    action_key: str
    driver_key: str
    schema_version: int
    parameters: dict[str, Any]
    payload_hex: str | None
    f_port: int | None
    confirmed_downlink: bool
    data_source_id: uuid.UUID | None
    external_id: str | None
    route: str | None
    status: str
    provider_ref: str | None
    provider_response: dict[str, Any]
    result: dict[str, Any]
    follows_command_id: uuid.UUID | None = None
    error_code: str | None
    error_message: str | None
    actor: dict[str, Any]
    requested_by_user_id: uuid.UUID | None
    automation_id: uuid.UUID | None
    event_id: uuid.UUID | None
    trace_id: uuid.UUID | None
    submitted_at: datetime | None
    transmitted_at: datetime | None
    acknowledged_at: datetime | None
    confirmed_at: datetime | None
    expires_at: datetime | None
    created_at: datetime
    updated_at: datetime


class CommandExecutionRead(ORMModel):
    id: int
    command_id: uuid.UUID
    time: datetime
    status: str
    source: str
    detail: dict[str, Any]


class CommandDetail(BaseModel):
    command: CommandRead
    executions: list[CommandExecutionRead]


class QueueItem(BaseModel):
    id: str | None = None
    f_port: int | None = None
    confirmed: bool | None = None
    is_pending: bool | None = None
    f_cnt_down: int | None = None
    data_hex: str | None = None


class QueueState(BaseModel):
    data_source_id: uuid.UUID | None
    external_id: str | None
    supported: bool
    items: list[QueueItem]
    #: Why the platform's queue could not be read, when it could not.
    error: str | None = None


class SettingBatchItemCreate(BaseModel):
    kind: str = Field(pattern="^(write|read)$")
    setting: str = Field(min_length=1, max_length=64)
    value: Any = Field(default=None, description="The new value of a write")


class SettingBatchCreate(BaseModel):
    """Several setting changes and questions for one device in one send (phase 53)."""

    items: list[SettingBatchItemCreate] = Field(min_length=1, max_length=60)
    route_data_source_id: uuid.UUID | None = None
    read_back: bool | None = Field(
        default=None,
        description="Ask the device for each changed setting afterwards; default yes, no "
        "over a satellite, where the answer costs a second message",
    )
    typed_name: str | None = Field(default=None, max_length=200)


class SettingBatchItemPreview(BaseModel):
    kind: str
    setting: str
    value: Any = None
    allowed: bool
    reason: str | None = None
    risk: str | None = None
    risk_why: str | None = None
    typed_name: bool = False
    f_port: int | None = None
    payload_hex: str | None = None


class SettingBatchPreview(BaseModel):
    """What a send would be, without sending it: each item with the gate's answer and its
    bytes, the route, and what it costs the device in downlinks and receive windows."""

    allowed: bool
    reason: str | None = None
    items: list[SettingBatchItemPreview]
    route: str | None = None
    route_name: str | None = None
    route_data_source_id: uuid.UUID | None = None
    read_back: bool
    downlinks: int
    windows: int
    interval_seconds: float | None = Field(
        default=None, description="How often the device sends a message, as far as is known"
    )
    table_release: str | None = None


class SettingBatchItemRead(BaseModel):
    id: int
    position: int
    kind: str
    setting: str
    value: Any = None
    state: str = Field(description="waiting, queued, sent, confirmed, differs, failed or withdrawn")
    command_id: uuid.UUID | None = None
    detail: str | None = Field(default=None, description="Why it failed, or what the device has")
    updated_at: datetime | None = None


class SettingBatchRead(BaseModel):
    id: uuid.UUID
    device_id: uuid.UUID
    status: str
    created_at: datetime
    read_back: bool
    route_data_source_id: uuid.UUID | None
    route_name: str | None = None
    items: list[SettingBatchItemRead]
