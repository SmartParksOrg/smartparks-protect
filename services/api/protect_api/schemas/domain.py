import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from protect_api.schemas.common import GeoJSONGeometry, ORMModel
from protect_api.schemas.curation import ClockRepairProgress, KnownClockErrorRead
from shared.catalog.entity_fields import EffectiveField
from shared.domain.health import DeviceHealth
from shared.enums import (
    DeviceStatus,
    EntityGroup,
    EntityStatus,
    FeatureType,
    LocationSource,
    ValueType,
)
from shared.timeutil import require_aware

KEY_PATTERN = "^[a-z][a-z0-9_]{1,62}$"
ICON_PATTERN = "^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+$"


class EntityTypeCreate(BaseModel):
    key: str = Field(pattern=KEY_PATTERN)
    label: str = Field(min_length=1, max_length=200)
    group_key: EntityGroup
    icon_key: str = Field(pattern=ICON_PATTERN)
    parent_id: uuid.UUID | None = Field(
        default=None, description="The type this row is a sub-type of (D166); one level deep"
    )
    attribute_schema: dict[str, Any] = Field(default_factory=dict)
    description: str | None = None


class EntityTypeUpdate(BaseModel):
    label: str | None = Field(default=None, min_length=1, max_length=200)
    group_key: EntityGroup | None = None
    icon_key: str | None = Field(default=None, pattern=ICON_PATTERN)
    parent_id: uuid.UUID | None = None
    attribute_schema: dict[str, Any] | None = None
    description: str | None = None


class EntityTypeRead(ORMModel):
    id: uuid.UUID
    key: str
    label: str
    group_key: str
    icon_key: str
    parent_id: uuid.UUID | None = None
    attribute_schema: dict[str, Any] = Field(
        description='The fields an admin added to the type, as `{"fields": [...]}` (D399)'
    )
    fields: list[EffectiveField] = Field(
        default_factory=list,
        description="The fields an entity of this type has, in the order of the form: the "
        "standard ones, the type's own and those of the type it sits under (D399)",
    )
    description: str | None
    created_at: datetime


COLOR_PATTERN = "^#[0-9a-fA-F]{6}$"


class EntityGroupCreate(BaseModel):
    """A folder of entities (decision D98). `parent_id` names another group of the same
    project; groups nest as deep as needed."""

    name: str = Field(min_length=1, max_length=200)
    parent_id: uuid.UUID | None = None
    sort_order: int = 0
    color: str | None = Field(default=None, pattern=COLOR_PATTERN)
    icon_key: str | None = Field(default=None, pattern=ICON_PATTERN)
    description: str | None = None


class EntityGroupUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    parent_id: uuid.UUID | None = None
    sort_order: int | None = None
    color: str | None = Field(default=None, pattern=COLOR_PATTERN)
    icon_key: str | None = Field(default=None, pattern=ICON_PATTERN)
    description: str | None = None


class EntityGroupRead(ORMModel):
    id: uuid.UUID
    project_id: uuid.UUID
    parent_id: uuid.UUID | None
    name: str
    sort_order: int
    color: str | None
    icon_key: str | None
    description: str | None
    created_at: datetime
    updated_at: datetime
    entity_count: int = Field(default=0, description="Entities directly in this group")


class EntityBulkMove(BaseModel):
    """Move many entities of the project into one group, or out of every group (decision
    D98): the organizing page's "Move to"."""

    entity_ids: list[uuid.UUID] = Field(min_length=1, max_length=500)
    group_id: uuid.UUID | None = None


class EntityBulkMoveResult(BaseModel):
    moved: int
    group_id: uuid.UUID | None


class EntityCreate(BaseModel):
    entity_type_id: uuid.UUID
    name: str = Field(min_length=1, max_length=200)
    status: EntityStatus = EntityStatus.ACTIVE
    icon_key: str | None = Field(default=None, pattern=ICON_PATTERN)
    group_id: uuid.UUID | None = None
    geometry: GeoJSONGeometry | None = None
    attributes: dict[str, Any] = Field(default_factory=dict)
    notes: str | None = None
    location_source: LocationSource = LocationSource.DEVICE
    location_fallback_hours: int = Field(
        default=24,
        ge=1,
        le=24 * 30,
        description="Hours without a device fix before a network location stands in (D164)",
    )


class EntityUpdate(BaseModel):
    entity_type_id: uuid.UUID | None = None
    name: str | None = Field(default=None, min_length=1, max_length=200)
    status: EntityStatus | None = None
    icon_key: str | None = Field(default=None, pattern=ICON_PATTERN)
    group_id: uuid.UUID | None = None
    geometry: GeoJSONGeometry | None = None
    attributes: dict[str, Any] | None = None
    notes: str | None = None
    location_source: LocationSource | None = None
    location_fallback_hours: int | None = Field(
        default=None,
        ge=1,
        le=24 * 30,
        description="Hours without a device fix before a network location stands in (D164)",
    )


class TrackingDevice(BaseModel):
    id: uuid.UUID
    name: str
    last_seen_at: datetime | None = None
    data_received_at: datetime | None = Field(
        default=None,
        description="When the decoder last wrote for the device: the arrival of its newest "
        "data, which for readings read out of a flash log lies days after their time",
    )
    health: DeviceHealth | None = None


class AttentionFlag(BaseModel):
    """One thing about a device or an entity that wants a person's action (decision D464)."""

    code: str = Field(
        description="clock_ahead, data_before_project, data_before_entity, no_entity, no_device"
    )
    text: str


class EntityTracking(BaseModel):
    """An entity as its devices report it: the devices tracking it today with their health, the
    worst of those levels, and what the entity's current state holds (decision D286). Read from
    the assignments and the current states, so an entity whose devices send no position still
    has its devices and its last seen."""

    devices: list[TrackingDevice] = []
    level: str | None = Field(
        default=None, description="The worst health level of the devices: ok, warn or critical"
    )
    last_seen_at: datetime | None = Field(
        default=None, description="The newest record of any kind from its devices"
    )
    data_received_at: datetime | None = Field(
        default=None,
        description="When the decoder last wrote for the entity or its devices (Tim, "
        "2026-09-24): an animal without a position whose readings come out of a flash log "
        "shows here that data arrived, where last seen holds the readings' own time",
    )
    position_time: datetime | None = None
    position_kind: str | None = Field(
        default=None, description="device, network, proximity or static (decisions D164, D258)"
    )
    active_alert_count: int = 0


class EntityRead(ORMModel):
    location_source: str = "device"
    location_fallback_hours: int = 24
    id: uuid.UUID
    project_id: uuid.UUID
    entity_type_id: uuid.UUID
    group_id: uuid.UUID | None = None
    name: str
    status: str
    icon_key: str | None
    geometry: dict[str, Any] | None = None
    attributes: dict[str, Any]
    notes: str | None
    picture_updated_at: datetime | None = Field(
        default=None, description="Set when the entity has a profile picture (decision D110)"
    )
    created_at: datetime
    updated_at: datetime
    attention: list[AttentionFlag] = Field(
        default_factory=list,
        description="What wants a person's action: its device's flags, or an active entity "
        "that lost its device",
    )
    tracking: EntityTracking | None = Field(
        default=None,
        description="What its devices say about it today; filled by the entities list (D286)",
    )


class FeatureCreate(BaseModel):
    feature_type: FeatureType
    name: str = Field(min_length=1, max_length=200)
    geometry: GeoJSONGeometry
    icon_key: str | None = Field(default=None, pattern=ICON_PATTERN)
    color: str | None = Field(default=None, pattern=COLOR_PATTERN)
    attributes: dict[str, Any] = Field(default_factory=dict)

    @field_validator("color")
    @classmethod
    def _lower(cls, value: str | None) -> str | None:
        return value.lower() if value else value


class FeatureUpdate(BaseModel):
    feature_type: FeatureType | None = None
    name: str | None = Field(default=None, min_length=1, max_length=200)
    geometry: GeoJSONGeometry | None = None
    icon_key: str | None = Field(default=None, pattern=ICON_PATTERN)
    #: An explicit null brings the map's usual colour back.
    color: str | None = Field(default=None, pattern=COLOR_PATTERN)
    attributes: dict[str, Any] | None = None

    @field_validator("color")
    @classmethod
    def _lower(cls, value: str | None) -> str | None:
        return value.lower() if value else value


class ImportedRead(BaseModel):
    """What the import file gave a feature (decision D488), without the shape: the name, the
    file's attributes, its place in the file, and whether the feature differs from it now."""

    name: str
    properties: dict[str, Any]
    index: int | None = None
    part: int | None = None
    differs: bool


class FeatureFileRead(ORMModel):
    """A file features were imported from, kept as it was uploaded (decision D488)."""

    id: uuid.UUID
    filename: str
    content_type: str
    size_bytes: int
    crs: str | None
    created_at: datetime


class FeatureFileListed(FeatureFileRead):
    """A stored import file in the project's list, with how many features still come from it."""

    features: int


class ImportedSource(BaseModel):
    """Where a feature sits in its file: the feature's place and, for one of several parts,
    which part, with the file's attributes of it."""

    index: int | None = Field(default=None, ge=0)
    part: int | None = Field(default=None, ge=0)
    properties: dict[str, Any] = Field(default_factory=dict)


class ImportedFeatureCreate(FeatureCreate):
    """A feature saved from an import (decision D488): the shape and the name as the file gave
    them, so they can be restored later."""

    source: ImportedSource = Field(default_factory=ImportedSource)


class FeatureRead(ORMModel):
    id: uuid.UUID
    project_id: uuid.UUID
    feature_type: str
    name: str
    geometry: dict[str, Any] | None = None
    icon_key: str | None
    color: str | None = None
    attributes: dict[str, Any]
    import_file_id: uuid.UUID | None = None
    import_source: ImportedRead | None = None
    created_at: datetime
    updated_at: datetime
    fence_level: str | None = Field(
        default=None,
        description="A fence line's current level (ok, low, down, unknown; phase 32), read "
        "with the staleness rule applied; null for every other feature type",
    )
    fence_sections: list[dict[str, Any]] | None = Field(
        default=None,
        description="A fence line's sections along the line with their level, for the map",
    )


class FenceMonitorUpdate(BaseModel):
    """Which fence line a Fence monitor entity stands on (decision D263); null takes it off."""

    feature_id: uuid.UUID | None = None


class ProposeAreaRequest(BaseModel):
    """What ground to read (phase 33, decisions D270 and D277): a click with a reach around it,
    or the box a person dragged. A box larger than the reader takes is refused rather than
    asked for, since a public Overpass answers 14 megabytes with a refusal."""

    lon: float | None = Field(default=None, ge=-180, le=180)
    lat: float | None = Field(default=None, ge=-90, le=90)
    radius_m: int = Field(default=1500, ge=200, le=2500)
    west: float | None = Field(default=None, ge=-180, le=180)
    south: float | None = Field(default=None, ge=-90, le=90)
    east: float | None = Field(default=None, ge=-180, le=180)
    north: float | None = Field(default=None, ge=-90, le=90)

    @model_validator(mode="after")
    def _a_point_or_a_box(self) -> "ProposeAreaRequest":
        corners = (self.west, self.south, self.east, self.north)
        if all(c is not None for c in corners):
            return self
        if self.lon is not None and self.lat is not None:
            return self
        raise ValueError("Give a point to read around, or the four corners of a box")


class SearchAreasRequest(BaseModel):
    """A name and the part of the map to look in (phase 33, decision D273): the view's corners,
    narrowed by the domain when they span more than the widest search."""

    name: str = Field(min_length=2, max_length=100)
    west: float = Field(ge=-180, le=180)
    south: float = Field(ge=-90, le=90)
    east: float = Field(ge=-180, le=180)
    north: float = Field(ge=-90, le=90)


class UnionAreasRequest(BaseModel):
    """The areas to join into one (phase 33, decision D274): features of the project, shapes
    that are not saved yet (a proposal's candidates), or both. At least two in all."""

    feature_ids: list[uuid.UUID] = Field(default_factory=list, max_length=50)
    geometries: list[GeoJSONGeometry] = Field(default_factory=list, max_length=50)


class CombineFeaturesRequest(BaseModel):
    """Several of the project's features as one new feature (decision D274). The parts are
    kept unless `remove_parts` says otherwise, since combining is not a way to lose work."""

    name: str = Field(min_length=1, max_length=200)
    feature_type: FeatureType
    feature_ids: list[uuid.UUID] = Field(min_length=2, max_length=50)
    remove_parts: bool = False


class ShapesFromFile(BaseModel):
    """The shapes of an uploaded file in WGS 84 (decision D486), for the import's preview;
    nothing is stored. `crs` names the projection the file was in, null when it named none."""

    crs: str | None
    features: list[dict[str, Any]]


class CombinedArea(BaseModel):
    """One shape out of several: what it looks like, how large it is, and in how many pieces
    it lies. More than one piece cannot be corrected vertex by vertex in the editor."""

    geometry: dict[str, Any]
    area_m2: int
    parts: int


class ProposedArea(BaseModel):
    """One candidate: the face enclosed by roads and water (`enclosed`), or an OpenStreetMap
    area containing the click (`osm`), with its size and whether the read box cut it."""

    kind: str
    name: str
    geometry: dict[str, Any]
    area_m2: int
    clipped: bool
    osm_id: int | None = None
    tags: dict[str, str] = Field(default_factory=dict)
    named: bool = False


class ProposedAreas(BaseModel):
    candidates: list[ProposedArea]
    attribution: str
    #: A search whose view was wider than the widest search read only its middle, and says so.
    narrowed: bool = False


class FenceStatusRead(BaseModel):
    """A fence line's reading (decisions D264 and D265): its level with the staleness rule
    applied at the time of reading, its sections, and what each monitor last said."""

    feature_id: uuid.UUID
    project_id: uuid.UUID
    name: str
    level: str
    length_m: float
    thresholds: dict[str, float]
    sections: list[dict[str, Any]]
    monitors: list[dict[str, Any]]
    changed_at: datetime | None
    updated_at: datetime | None


class FenceMonitorRead(BaseModel):
    """A Fence monitor entity of the project as the fence line's map lists it: its device, the
    line it is on and where it stands, or what it lacks."""

    entity_id: uuid.UUID
    name: str
    device_id: uuid.UUID | None
    device_name: str | None
    feature_id: uuid.UUID | None
    feature_name: str | None
    longitude: float | None
    latitude: float | None


class FenceMonitorPlace(BaseModel):
    """Where a monitor was dropped; the server moves it onto the line."""

    longitude: float = Field(ge=-180, le=180)
    latitude: float = Field(ge=-90, le=90)


class EntityFenceRead(BaseModel):
    """The fence line a monitor entity stands on, or nothing."""

    feature_id: uuid.UUID | None
    feature_name: str | None
    level: str | None
    monitor: dict[str, Any] | None


class DeviceTrapUpdate(BaseModel):
    """How the switch of a TrapEdge is wired (decision D266): whether an active switch means
    the trap is closed; null gives the default (yes) back."""

    closed_when_active: bool | None = None


class DeviceTrap(BaseModel):
    closed_when_active: bool
    set_by_hand: bool


class DeviceTypeCreate(BaseModel):
    key: str = Field(pattern=KEY_PATTERN)
    label: str = Field(min_length=1, max_length=200)
    driver_key: str = Field(pattern=KEY_PATTERN)
    manufacturer: str | None = None
    icon_key: str = Field(default="device.sensor", pattern=ICON_PATTERN)
    capabilities: dict[str, Any] = Field(default_factory=dict)
    default_settings: dict[str, Any] = Field(default_factory=dict)


class DeviceTypeUpdate(BaseModel):
    label: str | None = Field(default=None, min_length=1, max_length=200)
    driver_key: str | None = Field(default=None, pattern=KEY_PATTERN)
    manufacturer: str | None = None
    icon_key: str | None = Field(default=None, pattern=ICON_PATTERN)
    capabilities: dict[str, Any] | None = None
    default_settings: dict[str, Any] | None = None


class DeviceTypeRead(ORMModel):
    id: uuid.UUID
    key: str
    label: str
    driver_key: str
    manufacturer: str | None
    icon_key: str
    capabilities: dict[str, Any]
    default_settings: dict[str, Any]
    created_at: datetime
    driver_capabilities: list[str] = Field(
        default_factory=list,
        description="What the type's driver can do (`flash_logging`, `remote_settings`, "
        "`ble_scanner`...), so a page offers a feature only to the devices whose driver "
        "has it (decision D377)",
    )


class DeviceCreate(BaseModel):
    device_type_id: uuid.UUID
    name: str = Field(min_length=1, max_length=200)
    serial_number: str | None = Field(default=None, max_length=128)
    status: DeviceStatus = DeviceStatus.INVENTORY
    firmware_version: str | None = None
    attributes: dict[str, Any] = Field(default_factory=dict)
    notes: str | None = None
    location_source: LocationSource = LocationSource.DEVICE
    location_fallback_hours: int = Field(
        default=24,
        ge=1,
        le=24 * 30,
        description="Hours without a device fix before a network location stands in (D164)",
    )


class Lp0Provisioned(BaseModel):
    """A device's LP0 address and session keys as provisioned on it, read over Bluetooth in the
    browser (`source` device) or typed (`source` person), saved on creation (phase 42)."""

    dev_addr: str = Field(max_length=16, description="Eight hex digits")
    app_s_key: str | None = Field(default=None, max_length=48, description="32 hex digits")
    nwk_s_key: str | None = Field(default=None, max_length=48, description="32 hex digits")
    source: Literal["person", "device"] = "device"

    @model_validator(mode="after")
    def _both_keys_or_neither(self) -> "Lp0Provisioned":
        # the address alone claims the frames a card holds for it (decision D338); the keys
        # follow on the device page and the frames are decoded then
        if (self.app_s_key is None) != (self.nwk_s_key is None):
            raise ValueError("give both session keys, or neither")
        return self


class ProjectDeviceCreate(DeviceCreate):
    """A device created inside a project by a project admin (decision D326): made at server
    level as every device is, assigned to the project from now, and, when the hardware was read
    over Bluetooth, with its LP0 credentials set at once."""

    status: DeviceStatus = DeviceStatus.ACTIVE
    lp0: Lp0Provisioned | None = None


class DeviceUpdate(BaseModel):
    device_type_id: uuid.UUID | None = None
    name: str | None = Field(default=None, min_length=1, max_length=200)
    serial_number: str | None = Field(default=None, max_length=128)
    status: DeviceStatus | None = None
    firmware_version: str | None = None
    attributes: dict[str, Any] | None = None
    notes: str | None = None
    downlink_test: bool | None = Field(
        default=None,
        description="Mark the device for testing setting and command downlinks; a server "
        "admin's switch (decision D447)",
    )
    location_source: LocationSource | None = None
    location_fallback_hours: int | None = Field(
        default=None,
        ge=1,
        le=24 * 30,
        description="Hours without a device fix before a network location stands in (D164)",
    )


class DeviceRead(ORMModel):
    location_source: str = "device"
    location_fallback_hours: int = 24
    id: uuid.UUID
    device_type_id: uuid.UUID
    name: str
    serial_number: str | None
    status: str
    firmware_version: str | None
    hardware_type: str | None = Field(
        default=None, description="The hardware the device reports itself to be"
    )
    hardware_version: str | None = Field(
        default=None, description="The hardware revision the device reports"
    )
    downlink_test: bool = False
    ble_mac: str | None = Field(
        default=None,
        description="The device's Bluetooth address (decision D252); a neighbour's scan reports "
        "its last three octets",
    )
    static_position: dict[str, Any] | None = Field(
        default=None,
        description="Where the device is, set by a person (decision D261), as GeoJSON; null "
        "when it has none",
    )
    static_position_at: datetime | None = None
    attributes: dict[str, Any]
    notes: str | None
    picture_updated_at: datetime | None = Field(
        default=None, description="Set when the device has a profile picture (decision D110)"
    )
    created_at: datetime
    updated_at: datetime
    last_seen_at: datetime | None = Field(
        default=None, description="Newest record of any kind (decision D104)"
    )
    data_received_at: datetime | None = Field(
        default=None,
        description="When the decoder last wrote for the device: the arrival of its newest data",
    )
    health: DeviceHealth | None = Field(
        default=None, description="What the driver declares as health, from the current state"
    )
    entity_id: uuid.UUID | None = Field(default=None, description="The entity it tracks today")
    entity_name: str | None = None
    project_id: uuid.UUID | None = Field(
        default=None, description="The project the device is assigned to today, if any"
    )
    group_id: uuid.UUID | None = Field(
        default=None, description="The group of that entity (decision D98)"
    )
    data_source_names: list[str] = Field(
        default_factory=list,
        description="The data sources holding an identity of the device, by name",
    )
    attention: list[AttentionFlag] = Field(
        default_factory=list,
        description="What wants a person's action: a clock ahead, data from before an "
        "assignment, an active device on no entity",
    )


class AttributionJobRead(ORMModel):
    """The rewrite of a device's records after an assignment change (decision D206): queued by
    the change, run by the export service in windows, the records done so far on the row."""

    id: uuid.UUID
    device_id: uuid.UUID
    project_id: uuid.UUID | None
    reason: str = Field(description="The audit action that queued it")
    status: str = Field(description="queued, running, complete or failed")
    time_from: datetime
    time_to: datetime
    records_total: int = Field(description="Positions and measurements in the window")
    records_done: int = Field(description="Records rewritten so far")
    counts: dict[str, int] = Field(description="Rows rewritten per table")
    error_code: str | None
    error_message: str | None
    trace_id: uuid.UUID | None
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None


class AssignmentRead(ORMModel):
    id: uuid.UUID
    device_id: uuid.UUID
    valid_from: datetime
    valid_to: datetime | None
    reason: str | None
    created_at: datetime
    attribution_job: AttributionJobRead | None = Field(
        default=None,
        description="Set by the endpoints that change an assignment: the job giving the records "
        "already inside the range their project and entity (decision D206); null when there "
        "were none",
    )


class ProjectAssignmentRead(AssignmentRead):
    project_id: uuid.UUID
    project_name: str | None = Field(
        default=None, description="Filled by the device read, so the page names the project"
    )


class EntityAssignmentRead(AssignmentRead):
    entity_id: uuid.UUID
    device_name: str | None = Field(
        default=None, description="Filled by the project's assignment list (decision D106)"
    )
    entity_name: str | None = Field(
        default=None, description="Filled by the device read (decision D106)"
    )


class _Validity(BaseModel):
    valid_from: datetime
    valid_to: datetime | None = None
    reason: str | None = None

    @field_validator("valid_from", "valid_to")
    @classmethod
    def _aware(cls, value: datetime | None) -> datetime | None:
        return require_aware(value) if value is not None else None


class ProjectAssignmentCreate(_Validity):
    project_id: uuid.UUID


class EntityAssignmentCreate(_Validity):
    """A device starts tracking an entity of the project: an existing one by id, or a new one
    made in the same transaction (decision D170, the device page's "Assign to entity")."""

    device_id: uuid.UUID
    entity_id: uuid.UUID | None = None
    new_entity: EntityCreate | None = Field(
        default=None, description="Create this entity and assign the device to it"
    )

    @model_validator(mode="after")
    def _one_entity(self) -> "EntityAssignmentCreate":
        if (self.entity_id is None) == (self.new_entity is None):
            raise ValueError("give entity_id or new_entity, not both and not neither")
        return self


class EntityAssignmentsBulkItem(BaseModel):
    device_id: uuid.UUID
    name: str = Field(min_length=1, max_length=200)


class EntityAssignmentsBulk(BaseModel):
    """One new entity per device, named per row, of one type and group, each tracked by its
    device from a start of choice (decision D294)."""

    items: list[EntityAssignmentsBulkItem] = Field(min_length=1, max_length=500)
    entity_type_id: uuid.UUID
    group_id: uuid.UUID | None = None
    start: datetime | Literal["first_data", "joined", "now"] = "first_data"

    @field_validator("start")
    @classmethod
    def _aware(cls, value: datetime | str) -> datetime | str:
        return require_aware(value) if isinstance(value, datetime) else value


class EntityAssignmentsBulkSkipped(BaseModel):
    device_id: uuid.UUID
    name: str
    reason: str


class EntityAssignmentsBulkResult(BaseModel):
    created: int
    attribution_jobs: int
    skipped: list[EntityAssignmentsBulkSkipped]


class AssignmentEnd(BaseModel):
    valid_to: datetime

    @field_validator("valid_to")
    @classmethod
    def _aware(cls, value: datetime) -> datetime:
        return require_aware(value)


class AssignmentChange(BaseModel):
    """Move the start or the end of an assignment (or both). Records between the old and the
    new bounds are attributed again; `valid_to` null reopens an ended assignment."""

    valid_from: datetime | None = None
    valid_to: datetime | None = None
    reason: str | None = None

    @field_validator("valid_from", "valid_to")
    @classmethod
    def _aware_change(cls, value: datetime | None) -> datetime | None:
        return require_aware(value) if value is not None else None


class AssignmentStart(BaseModel):
    """Move the start of an assignment back (decision D103): records between the new and the
    old start are attributed again."""

    valid_from: datetime

    @field_validator("valid_from")
    @classmethod
    def _aware_start(cls, value: datetime) -> datetime:
        return require_aware(value)


class ProjectAssignmentExtended(ProjectAssignmentRead):
    """The assignment with the job attributing the records in between (decision D206)."""


class ReattributeRequest(BaseModel):
    """Recompute the project and entity of a device's records over a window from its
    assignments as they stand (decision D103): the repair for records decoded before an
    assignment existed. The window defaults to the device's first data until now."""

    valid_from: datetime | None = None
    valid_to: datetime | None = None

    @field_validator("valid_from", "valid_to")
    @classmethod
    def _aware(cls, value: datetime | None) -> datetime | None:
        return require_aware(value) if value is not None else None


class ReattributeResult(BaseModel):
    valid_from: datetime
    valid_to: datetime
    attribution_job: AttributionJobRead | None = Field(
        description="The job rewriting the window (decision D206); null when it holds no record"
    )


class EntityAssignmentExtended(EntityAssignmentRead):
    """The assignment with the job attributing the records in between (decision D206)."""


class RecordCounts(BaseModel):
    positions: int = 0
    measurements: int = 0

    @property
    def total(self) -> int:
        return self.positions + self.measurements


class DeviceDataSpan(BaseModel):
    """What the system knows about when a device produced data, for assignment dialogs and
    the warning about records before an assignment (decision D103)."""

    first_record_at: datetime | None
    last_record_at: datetime | None
    first_seen_at: datetime | None = Field(
        default=None, description="Earliest sighting of any of its identities"
    )
    first_log_at: datetime | None = Field(
        default=None, description="Start of the earliest raw log file or browser sync"
    )
    first_data_at: datetime | None = Field(
        default=None, description="The earliest of the three, the suggested assignment start"
    )
    earliest_project_from: datetime | None
    earliest_project_assignment_id: uuid.UUID | None
    earliest_entity_from: datetime | None
    earliest_entity_assignment_id: uuid.UUID | None
    before_project: RecordCounts
    before_entity: RecordCounts
    clock_ahead: RecordCounts = Field(
        default_factory=RecordCounts,
        description="Records whose device time runs ahead of the clock (decision D119)",
    )
    clock_ahead_until: datetime | None = None
    known_clock_error: KnownClockErrorRead | None = Field(
        default=None,
        description="The device's known clock error, waiting or applied to records as they "
        "arrive (decision D451)",
    )
    clock_repair: ClockRepairProgress | None = Field(
        default=None,
        description="A clock repair of the device that has not finished, with its progress",
    )
    outliers_waiting: int = Field(
        default=0,
        description="GNSS fixes flagged as outliers and not yet approved (decision D221)",
    )


class DeviceSettingRead(BaseModel):
    """One setting of the device type's catalogue with the value Protect knows for the device
    (decisions D228 to D231): the catalogue's facts and, when known, the value, its source
    (frame, ble, command, manual), its status (observed or sent) and when."""

    key: str
    setting_id: int | None
    type: str
    length: int | None
    default: Any = None
    min: Any = None
    max: Any = None
    unit: str | None = None
    group: str | None = None
    description: str | None = None
    since_firmware: str | None = None
    value: Any = None
    raw_hex: str | None = None
    source: str | None = None
    status: str | None = None
    observed_at: datetime | None = None
    set_by_user_id: uuid.UUID | None = None
    command_id: uuid.UUID | None = None


class DeviceSettingsRead(BaseModel):
    driver_key: str
    firmware: str | None = Field(default=None, description="The catalogue's firmware version")
    device_firmware: str | None = Field(
        default=None, description="The firmware the device reported"
    )
    known: int
    families: bool = Field(
        default=False,
        description="The catalogue addresses settings by family and id (firmware 7.4 and later)",
    )
    ports: dict[str, int] = Field(
        default_factory=dict,
        description="The message ports by name, for the settings that hold a bit per port",
    )
    items: list[DeviceSettingRead]


class DeviceSettingWrite(BaseModel):
    """A person's word on a setting Protect cannot observe (decision D229): recorded as known,
    not sent to the device."""

    value: Any = Field(description="The value as the catalogue's type takes it")


class LearnedInterval(BaseModel):
    seconds: float
    regular_share: float
    intervals: int
    confident: bool


class DeviceReporting(BaseModel):
    """What the device is expected to report and how often (decisions D225 to D227): the
    declared interval with its source, the interval learned from the last 30 days of fixes,
    the expectation the analyses use, and a person's override when one is set."""

    expected_fix_s: float | None
    expected_source: str
    declared_fix_s: float | None
    declared_source: str | None
    learned: LearnedInterval | None
    learned_from_fixes: int
    learned_days: int
    disagrees: bool
    override: dict[str, Any] | None
    expected_status_s: float | None
    status_source: str | None


class BatteryType(BaseModel):
    """One battery chemistry to choose from (decision D248)."""

    key: str
    label: str
    full_v: float
    empty_v: float
    warn_v: float
    critical_v: float
    reliable: bool
    note: str
    curve: list[tuple[float, float]] = Field(
        default_factory=list,
        description="From empty to full as (volts, share of charge left), for the picture "
        "of how this chemistry's voltage falls",
    )


class DeviceBattery(BaseModel):
    """The battery type this device is judged by (decision D248): the type in force and where
    it came from, the last voltage read with that chemistry, and the types to choose from."""

    battery_type: str | None
    source: str
    default_battery_type: str | None
    default_source: str
    voltage: float | None
    percent: int | None
    level: str | None
    types: list[BatteryType]


class DeviceBatteryUpdate(BaseModel):
    battery_type: str | None = Field(
        default=None,
        max_length=32,
        description="The battery chemistry of this device; null gives the device type's "
        "default back",
    )


class ContactCounterpart(BaseModel):
    """One neighbour a device saw over the period, with what is known of it (D253, D254)."""

    address: str
    resolution: str
    device_id: uuid.UUID | None = None
    device_name: str | None = None
    entity_name: str | None = None
    candidate_names: list[str] = Field(default_factory=list)
    contacts: int
    sightings: int
    best_rssi_dbm: int | None = None
    first_at: datetime
    last_at: datetime


class DeviceScanning(BaseModel):
    """Whether the device was looking at all, and for what: no contacts means "they never met"
    only when it was (decisions D228 to D231 already know the settings)."""

    enabled: bool
    known: bool
    interval_s: float | None = None
    aggregated_interval_s: float | None = None
    filter_key: int | None = None
    filter_label: str | None = None
    watches_for_people: bool = Field(
        default=False,
        description="The filter is the phone one, so these sightings are human presence and "
        "never an identity (decision D260); none of them resolves to a device",
    )


class DeviceContacts(BaseModel):
    """What a device saw over a period, grouped by neighbour."""

    hours: int
    scanning: DeviceScanning
    last_scan_at: datetime | None = None
    counterparts: list[ContactCounterpart]
    heard_by: list[ContactCounterpart] = Field(
        default_factory=list,
        description="The devices that heard this one. For a tag, which reports nothing of "
        "itself, this is everything there is to know about it",
    )
    ambiguous: int = Field(default=0, description="Sightings that could be more than one device")
    unknown: int = Field(default=0, description="Neighbours no device of the project matches")
    scans: int = Field(default=0, description="Scan windows the device reported over the period")
    detected: int = Field(
        default=0,
        description="Devices the scans say they detected, the device's own count. A scan detects "
        "more than fits in one payload, so this is the honest answer to how much it heard, "
        "while the sightings below are the honest answer to who, by name",
    )
    reported: int = Field(
        default=0, description="How many of those detections reached Protect over the air"
    )


class DeviceStaticPositionUpdate(BaseModel):
    """Where a device is, for hardware that does not move and does not report its place
    (decision D261). Both coordinates together set it; both empty clear it."""

    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)


class DeviceBleAddressUpdate(BaseModel):
    """The device's own Bluetooth address (decision D252), six octets high first; null clears."""

    ble_mac: str | None = Field(
        default=None,
        pattern=r"^(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$",
        description="aa:bb:cc:dd:ee:ff, as the address is printed; a scan of this device "
        "reports its last three octets",
    )


class DeviceReportingUpdate(BaseModel):
    expected_fix_interval_s: int | None = Field(
        default=None,
        ge=10,
        le=30 * 86400,
        description="Seconds between fixes the device is expected to keep; null clears the "
        "override so the settings and the data decide again",
    )


class DevicesMove(BaseModel):
    """Move devices to another project from a moment each (decision D292): the device's
    first data, since it joined its current project, now, or a given moment. `preview`
    answers what the move would do without doing it."""

    device_ids: list[uuid.UUID] = Field(min_length=1, max_length=500)
    project_id: uuid.UUID
    start: datetime | Literal["first_data", "joined", "now"] = "first_data"
    group_id: uuid.UUID | None = Field(
        default=None, description="The target project's group the entities that come along join"
    )
    reason: str | None = None
    preview: bool = False

    @field_validator("start")
    @classmethod
    def _aware(cls, value: datetime | str) -> datetime | str:
        return require_aware(value) if isinstance(value, datetime) else value


class EntitiesMove(BaseModel):
    """Move entities of this project to another one, whole, with their devices over the spans
    they tracked them (decision D293)."""

    entity_ids: list[uuid.UUID] = Field(min_length=1, max_length=500)
    project_id: uuid.UUID
    group_id: uuid.UUID | None = None
    reason: str | None = None
    preview: bool = False


class MoveSpanRead(BaseModel):
    start: datetime
    end: datetime | None


class MoveEntityRead(BaseModel):
    entity_id: uuid.UUID
    name: str
    project_id: uuid.UUID
    project_name: str | None = None
    moves: bool
    reason: str | None = Field(default=None, description="Why it stays, or why it is skipped")


class MoveDeviceRead(BaseModel):
    device_id: uuid.UUID
    name: str
    project_id: uuid.UUID | None = Field(description="The project it leaves")
    project_name: str | None = None
    spans: list[MoveSpanRead]
    entities_along: list[MoveEntityRead]
    entities_staying: list[MoveEntityRead]
    skipped: str | None = None
    attribution_job_id: uuid.UUID | None = None


class MoveResult(BaseModel):
    """What a move does, or would do with `preview`: per device and per entity."""

    project_id: uuid.UUID
    project_name: str
    preview: bool
    devices: list[MoveDeviceRead]
    entities: list[MoveEntityRead]
    moved_devices: int
    moved_entities: int
    attribution_jobs: int


class ExternalLink(BaseModel):
    key: str
    label: str
    url: str
    data_source_id: uuid.UUID
    data_source_name: str


class DeviceWithAssignments(DeviceRead):
    project_assignments: list[ProjectAssignmentRead]
    entity_assignments: list[EntityAssignmentRead]
    external_identities: list["ExternalIdentityRead"]
    links: list[ExternalLink] = Field(default_factory=list)


class DataSourceCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    adapter_key: str = Field(pattern=KEY_PATTERN)
    enabled: bool = True
    config: dict[str, Any] = Field(default_factory=dict)
    credentials: dict[str, Any] | None = Field(default=None, description="Write only")
    capabilities: dict[str, Any] = Field(default_factory=dict)
    link_templates: dict[str, Any] = Field(default_factory=dict)
    retention_days: int | None = Field(default=None, ge=1)
    project_ids: list[uuid.UUID] = Field(default_factory=list)
    channels: dict[str, bool] = Field(
        default_factory=dict, description="Channel key to on/off; a missing key means on"
    )


class DataSourceUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    enabled: bool | None = None
    config: dict[str, Any] | None = None
    credentials: dict[str, Any] | None = Field(default=None, description="Write only")
    capabilities: dict[str, Any] | None = None
    link_templates: dict[str, Any] | None = None
    retention_days: int | None = Field(default=None, ge=1)
    project_ids: list[uuid.UUID] | None = None
    channels: dict[str, bool] | None = None


class DataSourceBrief(BaseModel):
    """A data source by name, for a project's members (decision D337): enough to link a
    device's identity to the network it reports on; the settings stay with the server admin."""

    id: uuid.UUID
    name: str
    adapter_key: str
    enabled: bool


class DataSourceRead(ORMModel):
    id: uuid.UUID
    name: str
    adapter_key: str
    enabled: bool
    config: dict[str, Any]
    has_credentials: bool = False
    has_webhook_token: bool = False
    webhook_token: str | None = Field(
        default=None, description="Only in the response that created it"
    )
    webhook_url: str | None = None
    webhook_token_in_query: bool = Field(
        default=False, description="The platform posts with the token in the URL (D78)"
    )
    builtin: bool = Field(default=False, description="A channel source that cannot be deleted")
    capabilities: dict[str, Any]
    channels: dict[str, bool] = Field(default_factory=dict)
    link_templates: dict[str, Any]
    retention_days: int | None
    project_ids: list[uuid.UUID] = Field(default_factory=list)
    applications_updated: int | None = Field(
        default=None,
        description="Only in the answer to a new webhook token: the platform's applications "
        "that posted with the old token and got the new one written",
    )
    applications_error: str | None = Field(
        default=None,
        description="Only in the answer to a new webhook token: why the new token could not "
        "be written to the platform, which then still posts with the old one",
    )
    created_at: datetime
    updated_at: datetime


class ExternalIdentityCreate(BaseModel):
    data_source_id: uuid.UUID
    external_id: str = Field(min_length=1, max_length=256)
    identity_type: str = Field(default="dev_eui", pattern=KEY_PATTERN)
    attributes: dict[str, Any] = Field(default_factory=dict)


class ExternalIdentityUpdate(BaseModel):
    device_id: uuid.UUID | None = None
    identity_type: str | None = Field(default=None, pattern=KEY_PATTERN)
    attributes: dict[str, Any] | None = None
    ignored: bool | None = None


class ExternalIdentityRead(ORMModel):
    id: uuid.UUID
    data_source_id: uuid.UUID
    device_id: uuid.UUID | None
    external_id: str
    identity_type: str
    attributes: dict[str, Any]
    ignored: bool
    first_seen_at: datetime | None
    last_seen_at: datetime | None
    event_count: int
    created_at: datetime


class MetricCreate(BaseModel):
    key: str = Field(pattern=KEY_PATTERN)
    label: str = Field(min_length=1, max_length=200)
    unit: str | None = Field(default=None, max_length=32)
    value_type: ValueType
    category: str = Field(pattern=KEY_PATTERN)
    description: str | None = None


class MetricUpdate(BaseModel):
    label: str | None = Field(default=None, min_length=1, max_length=200)
    unit: str | None = Field(default=None, max_length=32)
    category: str | None = Field(default=None, pattern=KEY_PATTERN)
    description: str | None = None


class MetricRead(ORMModel):
    key: str
    label: str
    unit: str | None
    value_type: str
    category: str
    description: str | None
    created_at: datetime


class ImportRowResult(BaseModel):
    row: int
    device_name: str
    status: str
    message: str | None = None
    device_id: uuid.UUID | None = None


class ImportResult(BaseModel):
    created: int
    rows: list[ImportRowResult]


# Assignment boundaries moved after the fact (decisions D355 to D358)


class AssignmentChangeRead(BaseModel):
    """The last change recorded on an assignment row: the audit row in short."""

    time: datetime
    action: str
    user_name: str | None = Field(default=None, description="Who made it; null for the system")
    reason: str | None = Field(default=None, description="The reason the person gave")
    details: dict[str, Any] = Field(default_factory=dict)


class ProjectTimelineRow(ProjectAssignmentRead):
    """A project assignment on the device's timeline, with the newest attribution job whose
    window touches it and the last change recorded on it."""

    last_change: AssignmentChangeRead | None = None


class EntityTimelineRow(EntityAssignmentRead):
    last_change: AssignmentChangeRead | None = None


class DeviceAssignmentsRead(BaseModel):
    """The device's whole timeline: project and entity assignments in time order, each with
    its attribution job and last change; the device's active job once."""

    device_id: uuid.UUID
    now: datetime
    project_assignments: list[ProjectTimelineRow]
    entity_assignments: list[EntityTimelineRow]
    active_job: AttributionJobRead | None = None
    can_edit_project: bool = Field(
        description="The caller may move project boundaries (server admin or project admin of "
        "every project involved, decision D355)"
    )
    can_edit_entity: bool = Field(
        description="The caller may move entity boundaries (devices:write in the entities' "
        "projects)"
    )


class LastMessageRead(BaseModel):
    """The newest live message of the device before an instant: what the boundary dialog
    offers as "the last uplink before" (decision D355). `snap_to` is one second after it, so
    that message stays in the earlier assignment under the half-open range."""

    time: datetime | None
    snap_to: datetime | None
    acquisition_channel: str | None = None
    data_source_name: str | None = None


class BoundaryEdit(BaseModel):
    """Move the start, the end or both edges of one assignment to new instants, each with the
    neighbouring row's touching edge (decision D355). `preview` answers what would change
    without writing. `reason` is a note kept on the audit row, optional for a person (Tim,
    2026-10-26); the MCP tool asks its AI client for one."""

    valid_from: datetime | None = None
    valid_to: datetime | None = None
    reason: str = Field(default="", max_length=500)
    preview: bool = False

    @field_validator("valid_from", "valid_to")
    @classmethod
    def _aware_edit(cls, value: datetime | None) -> datetime | None:
        return require_aware(value) if value is not None else None

    @model_validator(mode="after")
    def _one_edge(self) -> "BoundaryEdit":
        if self.valid_from is None and self.valid_to is None:
            raise ValueError("valid_from or valid_to is required")
        return self


class BoundaryCorrection(BaseModel):
    """A project boundary and an entity boundary moved to one instant together (the chained
    correction of decision D355): each row's edge nearest the instant unless named."""

    project_assignment_id: uuid.UUID | None = None
    entity_assignment_id: uuid.UUID | None = None
    instant: datetime
    reason: str = Field(default="", max_length=500)
    project_edge: Literal["start", "end"] | None = None
    entity_edge: Literal["start", "end"] | None = None
    preview: bool = False

    @field_validator("instant")
    @classmethod
    def _aware_instant(cls, value: datetime) -> datetime:
        return require_aware(value)

    @model_validator(mode="after")
    def _one_row(self) -> "BoundaryCorrection":
        if self.project_assignment_id is None and self.entity_assignment_id is None:
            raise ValueError("project_assignment_id or entity_assignment_id is required")
        return self


class EdgeChangeRead(BaseModel):
    kind: Literal["project", "entity"]
    assignment_id: uuid.UUID
    target_id: uuid.UUID = Field(description="The project or the entity of the row")
    target_name: str | None = None
    edge: Literal["start", "end"]
    old: datetime | None = Field(description="Null for an end that was open")
    new: datetime


class BoundaryResult(BaseModel):
    """What a boundary move does or did: the edges that change with their rows, the window
    the records are attributed again over, whether unassigned time opens or closes, the job,
    and the timeline after it (as it stands, for a preview)."""

    preview: bool
    changes: list[EdgeChangeRead]
    window_from: datetime | None
    window_to: datetime | None
    gap: Literal["opens", "closes"] | None = None
    attribution_job: AttributionJobRead | None = None
    timeline: DeviceAssignmentsRead
