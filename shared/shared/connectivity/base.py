"""Adapter contract (architecture 7 and 8.2).

An adapter knows one external platform: how to receive its events (event connector), how to
send commands to it (command connector, phase 6) and how to list its devices (management
connector). It produces `InboundMessage` objects and never looks inside a device payload.
Provider-specific code lives only under `shared/connectivity/adapters/<provider>/`.
"""

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass, field
from datetime import datetime
from typing import Any, ClassVar, Protocol, runtime_checkable

from pydantic import BaseModel

from shared.connectivity.network_location import NetworkLocation
from shared.connectivity.satellite import SatelliteSession
from shared.enums import AcquisitionChannel, IngestionMethod


class AdapterCapabilities(BaseModel):
    """What a data source can do. Stored per data source, defaults per adapter."""

    uplink: bool = False
    downlink: bool = False
    join_events: bool = False
    downlink_status: bool = False
    mac_events: bool = False
    device_management: bool = False
    gateway_metadata: bool = False
    gateway_management: bool = False
    gateway_status: bool = False
    statistics: bool = False


@dataclass(frozen=True, slots=True)
class DeliveryProfile:
    """What a network tells about a downlink and can do with one that waits (decision D444).
    The networks differ, and a person who sends a setting should know before sending. An
    adapter states what its own code does, not what the platform could do."""

    #: When the device hears it: after its `next_uplink` (LoRaWAN class A), at its
    #: `next_session` (Iridium), or `now` (Bluetooth).
    delivered: str
    #: The waiting downlinks can be listed.
    queue_visible: bool
    #: Waiting downlinks can be removed: `yes`, `with_next` (only together with a new
    #: downlink), or `no`.
    flush: str
    #: The stages the network reports by itself, beyond having accepted the downlink.
    reports: tuple[str, ...]
    #: Every message costs money.
    paid: bool = False

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


#: An adapter that says nothing: delivered after the next uplink, nothing seen, nothing reported.
UNKNOWN_DELIVERY = DeliveryProfile("next_uplink", False, "no", ())


@dataclass(slots=True)
class GatewayReceptionData:
    """One gateway that received an uplink (architecture 20)."""

    gateway_id: str
    rssi: float | None = None
    snr: float | None = None
    frequency_hz: int | None = None
    channel: int | None = None
    attributes: dict[str, Any] = field(default_factory=dict)


@dataclass(slots=True)
class GatewayUpdate:
    """What a platform says about one gateway (architecture 20): status, statistics, location.
    Carried by a message with `external_id` None; the ingest layer updates the registry and
    keeps the raw message as a source event without a device."""

    gateway_id: str
    status: str | None = None
    name: str | None = None
    latitude: float | None = None
    longitude: float | None = None
    altitude_m: float | None = None
    stats: dict[str, Any] = field(default_factory=dict)
    attributes: dict[str, Any] = field(default_factory=dict)
    seen_at: datetime | None = None


@runtime_checkable
class CursorStore(Protocol):
    """Where a polling connector keeps its position between polls and restarts."""

    async def load(self) -> dict[str, Any]: ...

    async def save(self, state: dict[str, Any]) -> None: ...


class MemoryCursorStore:
    def __init__(self, state: dict[str, Any] | None = None) -> None:
        self.state: dict[str, Any] = dict(state or {})

    async def load(self) -> dict[str, Any]:
        return dict(self.state)

    async def save(self, state: dict[str, Any]) -> None:
        self.state = dict(state)


@dataclass(slots=True)
class InboundMessage:
    """One delivery from an external platform, before any device decoding."""

    external_id: str | None
    event_type: str
    payload: dict[str, Any]
    acquisition_channel: AcquisitionChannel
    ingestion_method: IngestionMethod
    provider_metadata: dict[str, Any] = field(default_factory=dict)
    network_received_at: datetime | None = None
    satellite_delivered_at: datetime | None = None
    ble_synced_at: datetime | None = None
    file_uploaded_at: datetime | None = None
    identity_type: str = "dev_eui"
    identity_attributes: dict[str, Any] = field(
        default_factory=dict,
        metadata={"doc": "Merged into the external identity: tenant, application, names for links"},
    )
    gateway_receptions: list[GatewayReceptionData] = field(default_factory=list)
    gateway: GatewayUpdate | None = None
    network_location: NetworkLocation | None = field(
        default=None,
        metadata={
            "doc": "A location the network provides about the device (decision D162): a "
            "LoRaWAN network's geolocation; satellite estimates come from the session"
        },
    )
    satellite_session: SatelliteSession | None = field(
        default=None,
        metadata={
            "doc": "The Iridium session behind a satellite delivery (decision D158): status, "
            "sequence numbers and the network's location estimate, one shape for every platform"
        },
    )
    device_id: uuid.UUID | None = field(
        default=None,
        metadata={
            "doc": "The device the caller already knows, for browser syncs and file uploads "
            "(architecture 25.4 and 25.6); identities still record the delivery"
        },
    )


@dataclass(frozen=True, slots=True)
class DataSourceContext:
    """What an adapter needs from a data source row, without the ORM object."""

    id: uuid.UUID
    name: str
    adapter_key: str
    config: dict[str, Any]
    credentials: dict[str, Any]
    capabilities: AdapterCapabilities
    cursors: CursorStore | None = None


@dataclass(frozen=True, slots=True)
class StoredSample:
    """One uplink as a platform kept it in its own history, decoded (decision D484): the time
    the platform gives it, the decoded fields, and the platform's record as it came. Whether
    the fields can become a frame again is the device driver's to say."""

    time: datetime
    fields: dict[str, Any]
    raw: dict[str, Any]


Emit = Callable[[InboundMessage], Awaitable[None]]


@runtime_checkable
class EventConnector(Protocol):
    """External platform to Smart Parks Protect. `run` blocks until cancelled and calls `emit`
    for every message."""

    async def run(self, emit: Emit) -> None: ...


@runtime_checkable
class CommandConnector(Protocol):
    """Smart Parks Protect to external platform (phase 6)."""

    async def submit(
        self, external_id: str, payload: bytes, options: dict[str, Any]
    ) -> dict[str, Any]: ...


@runtime_checkable
class ManagementConnector(Protocol):
    async def list_devices(self) -> list[dict[str, Any]]: ...

    # Optional: `list_history(external_id, attributes) -> list[StoredSample]`, the uplinks the
    # platform kept of one device, oldest first (decision D484). `shared.connectivity.history`
    # brings them in for devices whose driver can write the frame again.


class Adapter(Protocol):
    """One per external platform. Registered in `shared.connectivity.registry`."""

    key: ClassVar[str]
    label: ClassVar[str]
    default_capabilities: ClassVar[AdapterCapabilities]
    default_link_templates: ClassVar[dict[str, str]]
    config_schema: ClassVar[dict[str, Any]]

    def event_connector(self, source: DataSourceContext) -> EventConnector | None:
        """A long-running connector (MQTT, polling, websocket), or None for push sources."""
        ...

    def parse_webhook(
        self, source: DataSourceContext, body: Any, headers: dict[str, str]
    ) -> list[InboundMessage]:
        """Turn one HTTP push into messages. Raises `ApplicationError` on a malformed body."""
        ...

    # Optional: `verify_webhook(source, body, headers, query) -> bool` for platforms that sign
    # their pushes themselves (ThingPark's Token, decision D95). The webhook endpoint calls it
    # when the request carries no valid bearer token; `query` is the raw, `+`-preserving query.
