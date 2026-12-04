"""ORM models. Import this package so every table is registered on `Base.metadata`."""

from shared.models.access import (
    AuditLog,
    Invitation,
    Organization,
    Project,
    ProjectMembership,
    ProjectRole,
    User,
)
from shared.models.analysis import (
    AnalysisGeometry,
    AnalysisRun,
    EnvironmentRaster,
    EnvironmentSample,
    ProjectLayer,
)
from shared.models.analytics import ExportJob, SavedView
from shared.models.attribution import AttributionJob
from shared.models.backup import BackupRun
from shared.models.base import Base
from shared.models.control import Command, CommandExecution, SettingBatch, SettingBatchItem
from shared.models.curation import CurationJob, DataCorrection, DeviceClockCorrection
from shared.models.domain import (
    DataSource,
    DataSourceProjectScope,
    Device,
    DeviceEntityAssignment,
    DeviceProjectAssignment,
    DeviceType,
    Entity,
    EntityType,
    ExternalIdentity,
    Feature,
    FenceMonitor,
    FenceStatus,
    Group,
    Metric,
)
from shared.models.events import (
    ActionDelivery,
    Alert,
    Automation,
    Event,
    NotificationTarget,
    Rule,
    RuleState,
    RuleVersion,
)
from shared.models.field import MapExtract
from shared.models.integrations import (
    Integration,
    IntegrationDelivery,
    IntegrationDeployment,
    IntegrationSubject,
)
from shared.models.log_files import DeviceLogFile
from shared.models.lp0 import DeviceLp0Credentials
from shared.models.network import DataSourceCursor, Gateway
from shared.models.oauth import OAuthAuthorizationCode, OAuthClient, OAuthRefreshToken
from shared.models.platform import Dashboard, McpPendingAction, ProjectIcon, ServerSetting
from shared.models.settings import DeviceSetting, DeviceSettingsFile
from shared.models.timeseries import (
    HYPERTABLES,
    ConnectivityState,
    DeviceContact,
    DeviceCurrentState,
    DeviceStateHistory,
    EntityCurrentState,
    GatewayReception,
    Measurement,
    Position,
    SourceDelivery,
    SourceEvent,
)
from shared.models.trace import ApplicationError, ProcessingStep, ProcessingTrace

__all__ = [
    "HYPERTABLES",
    "ActionDelivery",
    "Alert",
    "AnalysisGeometry",
    "AnalysisRun",
    "ApplicationError",
    "AttributionJob",
    "AuditLog",
    "Automation",
    "BackupRun",
    "Base",
    "Command",
    "CommandExecution",
    "ConnectivityState",
    "CurationJob",
    "Dashboard",
    "DataCorrection",
    "DataSource",
    "DataSourceCursor",
    "DataSourceProjectScope",
    "Device",
    "DeviceClockCorrection",
    "DeviceContact",
    "DeviceCurrentState",
    "DeviceEntityAssignment",
    "DeviceLogFile",
    "DeviceLp0Credentials",
    "DeviceProjectAssignment",
    "DeviceSetting",
    "DeviceSettingsFile",
    "DeviceStateHistory",
    "DeviceType",
    "Entity",
    "EntityCurrentState",
    "EntityType",
    "EnvironmentRaster",
    "EnvironmentSample",
    "Event",
    "ExportJob",
    "ExternalIdentity",
    "Feature",
    "FenceMonitor",
    "FenceStatus",
    "Gateway",
    "GatewayReception",
    "Group",
    "Integration",
    "IntegrationDelivery",
    "IntegrationDeployment",
    "IntegrationSubject",
    "Invitation",
    "MapExtract",
    "McpPendingAction",
    "Measurement",
    "Metric",
    "NotificationTarget",
    "OAuthAuthorizationCode",
    "OAuthClient",
    "OAuthRefreshToken",
    "Organization",
    "Position",
    "ProcessingStep",
    "ProcessingTrace",
    "Project",
    "ProjectIcon",
    "ProjectLayer",
    "ProjectMembership",
    "ProjectRole",
    "Rule",
    "RuleState",
    "RuleVersion",
    "SavedView",
    "ServerSetting",
    "SettingBatch",
    "SettingBatchItem",
    "SourceDelivery",
    "SourceEvent",
    "User",
]
