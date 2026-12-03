"""Enumerations stored as text columns with a check constraint (see `shared.models.base`).

Text plus a check is used instead of PostgreSQL enum types because adding a value to a native enum
cannot run inside a transaction and complicates migrations.
"""

from enum import StrEnum


class Role(StrEnum):
    """The built-in project roles (decision D185), each a superset of the one before; a custom
    role is a `project_roles` row the membership points at. Server admin is
    `User.is_superuser`, not a membership row."""

    PROJECT_VIEWER = "project-viewer"
    PROJECT_OPERATOR = "project-operator"
    PROJECT_ANALYST = "project-analyst"
    PROJECT_ADMIN = "project-admin"


class ActorType(StrEnum):
    USER = "user"
    SYSTEM = "system"
    MCP = "mcp"


class OAuthClientKind(StrEnum):
    """How an AI client was registered (architecture 27.5)."""

    DYNAMIC = "dynamic"  # RFC 7591 dynamic client registration
    METADATA_DOCUMENT = "metadata_document"  # client id metadata document at the client id URL


class EntityGroup(StrEnum):
    TRACKED = "tracked"
    INFRASTRUCTURE = "infrastructure"
    ENVIRONMENTAL = "environmental"
    EQUIPMENT = "equipment"
    SITE = "site"


class EntityStatus(StrEnum):
    ACTIVE = "active"
    INACTIVE = "inactive"
    ARCHIVED = "archived"


class FeatureType(StrEnum):
    SITE = "site"
    ZONE = "zone"
    GEOFENCE = "geofence"
    ROUTE = "route"
    #: An electric fence line with a status read off the FenceEdge devices on it (D263).
    FENCE = "fence"


class LocationSource(StrEnum):
    """Which positions decide an entity's or a device's current position (decision D164)."""

    DEVICE = "device"
    NETWORK = "network"
    DEVICE_ELSE_NETWORK = "device_else_network"
    #: The place a person set, for hardware that does not move and does not report where it is
    #: (decision D261): a scanner on a post, a fence monitor. Nothing the device sends moves it.
    STATIC = "static"


class DeviceStatus(StrEnum):
    ACTIVE = "active"
    INVENTORY = "inventory"
    REPAIR = "repair"
    RETIRED = "retired"


class ValueType(StrEnum):
    NUMERIC = "numeric"
    BOOLEAN = "boolean"
    TEXT = "text"
    JSON = "json"


class ProcessingStatus(StrEnum):
    """Status of a SourceEvent."""

    RECEIVED = "received"
    PROCESSED = "processed"
    DUPLICATE = "duplicate"
    FAILED = "failed"
    UNASSIGNED = "unassigned"
    IGNORED = "ignored"


class CorrectionStatus(StrEnum):
    """Lifecycle of a data correction (architecture 28.2, 28.6)."""

    PENDING = "pending"
    ACTIVE = "active"
    REVERTED = "reverted"
    SUPERSEDED = "superseded"


class CurationJobStatus(StrEnum):
    """Lifecycle of a bulk curation job (architecture 28.5)."""

    PREVIEWED = "previewed"
    PENDING = "pending"
    APPLYING = "applying"
    APPLIED = "applied"
    REVERTING = "reverting"
    REVERTED = "reverted"
    FAILED = "failed"


class ClockCorrectionStatus(StrEnum):
    """A device's known clock error (decision D451): waiting for the approval of the repair
    that measured it, applied to records as they arrive, or ended."""

    PENDING = "pending"
    ACTIVE = "active"
    ENDED = "ended"


class CurationTarget(StrEnum):
    POSITION = "position"
    MEASUREMENT = "measurement"


class CurationField(StrEnum):
    """The curatable fields (architecture 28.3): nothing else is editable."""

    TIME = "time"
    COORDINATES = "coordinates"
    VALUE = "value"
    VALID = "valid"


class CurationReason(StrEnum):
    """Structured data quality reasons (architecture 28.7)."""

    DEVICE_FIRMWARE_BUG = "DEVICE_FIRMWARE_BUG"
    DEVICE_CLOCK_ERROR = "DEVICE_CLOCK_ERROR"
    TIMEZONE_ERROR = "TIMEZONE_ERROR"
    GPS_OUTLIER = "GPS_OUTLIER"
    # a flagged outlier a person judged real, back into the data (decision D222)
    OUTLIER_APPROVED = "OUTLIER_APPROVED"
    CALIBRATION_ERROR = "CALIBRATION_ERROR"
    WRONG_ENTITY_ASSIGNMENT = "WRONG_ENTITY_ASSIGNMENT"
    WRONG_PROJECT_ASSIGNMENT = "WRONG_PROJECT_ASSIGNMENT"
    CLASSIFICATION_CORRECTION = "CLASSIFICATION_CORRECTION"
    MANUAL_QC = "MANUAL_QC"
    OTHER = "OTHER"


class LogFileStatus(StrEnum):
    """Parse status of a device log file (architecture 25.6)."""

    QUEUED = "queued"
    PROCESSING = "processing"
    COMPLETE = "complete"
    FAILED = "failed"


class ReportStatus(StrEnum):
    """Where the PDF report of an analysis run stands (decision D211)."""

    QUEUED = "queued"
    RUNNING = "running"
    READY = "ready"
    FAILED = "failed"


class AttributionJobStatus(StrEnum):
    """Status of an attribution job (decision D206)."""

    QUEUED = "queued"
    RUNNING = "running"
    COMPLETE = "complete"
    FAILED = "failed"


class AcquisitionChannel(StrEnum):
    """Route from the device to the upstream system (architecture 25.1)."""

    LORAWAN = "lorawan"
    WEBBLE = "webble"
    LOG_FILE = "log_file"
    IRIDIUM = "iridium"
    LP0 = "lp0"  # an offload station's SD card (phase 42, decision D321)
    CELLULAR = "cellular"
    API = "api"
    OTHER = "other"


class IngestionMethod(StrEnum):
    """How Smart Parks Protect received the delivery (architecture 25.1)."""

    MQTT = "mqtt"
    WEBHOOK = "webhook"
    POLLING = "polling"
    WEBSOCKET = "websocket"
    BROWSER_SYNC = "browser_sync"
    FILE_UPLOAD = "file_upload"


class ConnectivityStatus(StrEnum):
    ONLINE = "online"
    OFFLINE = "offline"
    UNKNOWN = "unknown"


class Severity(StrEnum):
    INFO = "info"
    WARNING = "warning"
    CRITICAL = "critical"


class AlertStatus(StrEnum):
    OPEN = "open"
    ACKNOWLEDGED = "acknowledged"
    RESOLVED = "resolved"


class TraceStatus(StrEnum):
    """Status of a ProcessingTrace and of a ProcessingStep (architecture 26.1)."""

    PENDING = "pending"
    PROCESSING = "processing"
    SUCCESS = "success"
    SKIPPED = "skipped"
    DUPLICATE = "duplicate"
    RETRYING = "retrying"
    FAILED = "failed"
    DEAD_LETTER = "dead_letter"


class TraceClass(StrEnum):
    """Retention class of a trace (architecture 26.9)."""

    ROUTINE = "routine"
    FAILED = "failed"
    COMMAND = "command"
    AUDIT = "audit"


class ErrorCode(StrEnum):
    """Stable application error codes (architecture 26.5)."""

    CONNECTIVITY_AUTH_FAILED = "CONNECTIVITY_AUTH_FAILED"
    CONNECTIVITY_UNAVAILABLE = "CONNECTIVITY_UNAVAILABLE"
    DEVICE_NOT_FOUND = "DEVICE_NOT_FOUND"
    DEVICE_IDENTITY_AMBIGUOUS = "DEVICE_IDENTITY_AMBIGUOUS"
    PROJECT_NOT_ASSIGNED = "PROJECT_NOT_ASSIGNED"
    PAYLOAD_DECODE_FAILED = "PAYLOAD_DECODE_FAILED"
    TIMESTAMP_INVALID = "TIMESTAMP_INVALID"
    CANONICALIZATION_FAILED = "CANONICALIZATION_FAILED"
    SCHEMA_VERSION_UNSUPPORTED = "SCHEMA_VERSION_UNSUPPORTED"
    RULE_EVALUATION_FAILED = "RULE_EVALUATION_FAILED"
    ACTION_FAILED = "ACTION_FAILED"
    INTEGRATION_DELIVERY_FAILED = "INTEGRATION_DELIVERY_FAILED"
    COMMAND_REJECTED = "COMMAND_REJECTED"
    COMMAND_EXPIRED = "COMMAND_EXPIRED"
    FILE_PARSE_FAILED = "FILE_PARSE_FAILED"
    CREDENTIALS_MISSING = "CREDENTIALS_MISSING"  # a device without the keys a frame needs
    EXPORT_FAILED = "EXPORT_FAILED"
    INTERNAL_ERROR = "INTERNAL_ERROR"


class ErrorSeverity(StrEnum):
    WARNING = "warning"
    ERROR = "error"
    CRITICAL = "critical"


class ExportFormat(StrEnum):
    CSV = "csv"
    XLSX = "xlsx"
    JSON = "json"
    GEOJSON = "geojson"
    GPX = "gpx"
    PARQUET = "parquet"  # GeoParquet 1.1.0 (decision D312); the value is the file extension


class ExportDataset(StrEnum):
    """What an export contains (architecture 14, data level)."""

    SOURCE_EVENTS = "source_events"  # raw: inbound messages with their payload
    POSITIONS = "positions"  # normalized
    MEASUREMENTS = "measurements"  # normalized
    AGGREGATES = "aggregates"  # bucketed series, same query as the Data Explorer
    MOVEBANK_EVENTS = "movebank_events"  # positions in Movebank's import format (D85)
    MOVEBANK_REFERENCE = "movebank_reference"  # animals, tags and deployments for Movebank
    RECORDS = "records"  # one row per device timestamp with the values of that moment (D144)


class ExportStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    DONE = "done"
    FAILED = "failed"
    EXPIRED = "expired"  # the file was removed after its retention (architecture 14)


class MapExtractStatus(StrEnum):
    """The offline map of a project's area for Protect Go (phase 43 P3)."""

    QUEUED = "queued"
    RUNNING = "running"
    READY = "ready"
    FAILED = "failed"


class AnalysisStatus(StrEnum):
    """The life of an analysis run (docs/ANALYTICS_PHASE1_PLAN.md, section 7)."""

    QUEUED = "queued"
    RUNNING = "running"
    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"


class LayerKind(StrEnum):
    """How a habitat covariate enters the model (phase 41, decision D317): a number the fit
    standardises, or classes it dummy-encodes."""

    CONTINUOUS = "continuous"
    CATEGORICAL = "categorical"


class AnalysisModuleKey(StrEnum):
    """The analysis modules: the two of phase 1, device performance (phase 28), contact tracing
    (phase 31) and the cardiac study (phase 34). A run row's module is checked against this in
    the database, so a new module needs a migration that widens the check as well as an entry
    here."""

    MOVEMENT = "movement"
    GRAZING = "grazing"
    DEVICE_PERFORMANCE = "device_performance"
    CONTACT_TRACING = "contact_tracing"
    CARDIAC = "cardiac"
    #: What the vehicles did: trips, distance, speed, speeding (phase 39, decision D301).
    VEHICLE_USE = "vehicle_use"
    #: Which habitat an animal selected against what was available, through hrHSA (phase 41,
    #: decision D313).
    HABITAT_SELECTION = "habitat_selection"
    #: How active an animal was, from its device's accelerometer samples (phase 51, decision
    #: D434).
    MOTION = "motion"


class NotificationChannel(StrEnum):
    EMAIL = "email"
    TELEGRAM = "telegram"


class ActionType(StrEnum):
    """What an automation does with an event (architecture 16). Integration and command are
    reserved for phases 8 and 6; the automation service rejects them until then."""

    NOTIFY = "notify"
    WEBHOOK = "webhook"
    INTEGRATION = "integration"
    COMMAND = "command"


class CommandStatus(StrEnum):
    """Command lifecycle (architecture 17.4). A stage the provider cannot observe stays
    unreached, it is never fabricated."""

    CREATED = "created"
    ENCODED = "encoded"
    SUBMITTED = "submitted"
    ACCEPTED_BY_NETWORK = "accepted_by_network"
    QUEUED = "queued"
    SCHEDULED = "scheduled"
    TRANSMITTED = "transmitted"
    ACKNOWLEDGED = "acknowledged"
    CONFIRMED_BY_DEVICE = "confirmed_by_device"
    FAILED = "failed"
    EXPIRED = "expired"


class DeliveryStatus(StrEnum):
    QUEUED = "queued"
    SENT = "sent"
    FAILED = "failed"
    SKIPPED = "skipped"


class IntegrationObjectType(StrEnum):
    """What an outbound integration forwards (architecture 18)."""

    POSITION = "position"
    EVENT = "event"
    MEASUREMENT = "measurement"


class DeliveryOrigin(StrEnum):
    """How an integration delivery row came to exist."""

    LIVE = "live"
    BACKFILL = "backfill"
    RETRY = "retry"
    TEST = "test"


class BackfillStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    DONE = "done"
    FAILED = "failed"


class SubjectState(StrEnum):
    """Where an entity stands with an integration whose target registers it (D412)."""

    HISTORY_REQUESTED = "history_requested"  # its old data is being looked up
    SENDING_HISTORY = "sending_history"  # queued; the registration follows the last one
    REGISTERED = "registered"
    HELD = "held"  # part of the history failed; not registered until somebody looked
    FAILED = "failed"  # the target refused the registration


class DeploymentState(StrEnum):
    """A device on an integrated entity as the target should know it (decision D416)."""

    PENDING = "pending"  # Protect saw it; a person confirms before it is sent
    SENT = "sent"  # made on the target
    REFUSED = "refused"  # the target refused it; confirm again or decline
    DECLINED = "declined"  # a person said no; the device's data of the period is not sent


class BackupKind(StrEnum):
    """A scheduled backup or recovery job (architecture 28)."""

    DATABASE_FULL = "database_full"
    DATABASE_INCR = "database_incr"
    OBJECT_MIRROR = "object_mirror"
    INTEGRITY_CHECK = "integrity_check"
    RESTORE_TEST = "restore_test"


class BackupStatus(StrEnum):
    OK = "ok"
    FAILED = "failed"
    SKIPPED = "skipped"


class ContactResolution(StrEnum):
    """What was made of a sighting's address once, on the way in (decisions D253, D254)."""

    RESOLVED = "resolved"  # exactly one device of the project ends with those octets
    UNKNOWN = "unknown"  # none does, and the sighting is kept as an unknown neighbour
    AMBIGUOUS = "ambiguous"  # more than one does, so it is never attributed to either
