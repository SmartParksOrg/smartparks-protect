"""Data curation (architecture 28, phase 12)."""

import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field

from protect_api.schemas.common import ORMModel


class CorrectionCreate(BaseModel):
    target_type: str = Field(pattern="^(position|measurement)$")
    target_id: int = Field(ge=1)
    target_time: datetime = Field(description="The record's original time, its key")
    field: str = Field(pattern="^(time|coordinates|value|valid)$")
    corrected_value: Any
    reason_code: str = Field(min_length=1, max_length=48)
    comment: str | None = Field(default=None, max_length=2000)


class CorrectionRevert(BaseModel):
    comment: str | None = Field(default=None, max_length=2000)


class CorrectionRead(ORMModel):
    id: uuid.UUID
    project_id: uuid.UUID | None
    target_type: str
    target_id: int
    target_time: datetime
    device_id: uuid.UUID | None
    entity_id: uuid.UUID | None
    metric_key: str | None
    field: str
    original_value: Any
    corrected_value: Any
    reason_code: str
    comment: str | None
    status: str
    impact: dict[str, Any]
    curation_job_id: uuid.UUID | None
    supersedes_id: uuid.UUID | None
    created_by_user_id: uuid.UUID | None
    approved_by_user_id: uuid.UUID | None
    approved_at: datetime | None
    applied_at: datetime | None
    reverted_by_user_id: uuid.UUID | None
    reverted_at: datetime | None
    revert_comment: str | None
    trace_id: uuid.UUID | None
    created_at: datetime
    updated_at: datetime


class TransformationIn(BaseModel):
    kind: str = Field(pattern="^(time_offset|set_valid|value_offset|value_scale|flag_outliers)$")
    seconds: int = 0
    valid: bool = False
    delta: float = 0.0
    factor: float = 1.0


class JobCreate(BaseModel):
    target_type: str = Field(pattern="^(position|measurement)$")
    device_ids: list[uuid.UUID] = Field(default_factory=list, max_length=500)
    entity_ids: list[uuid.UUID] = Field(default_factory=list, max_length=500)
    metric_keys: list[str] = Field(default_factory=list, max_length=100)
    time_from: datetime
    time_to: datetime
    transformation: TransformationIn
    reason_code: str = Field(min_length=1, max_length=48)
    comment: str | None = Field(default=None, max_length=2000)
    replay_rules: bool = Field(
        default=False, description="Run the rule replay over the corrected window as a report"
    )


class JobRead(ORMModel):
    id: uuid.UUID
    project_id: uuid.UUID
    status: str
    target_type: str
    device_ids: list[str]
    entity_ids: list[str]
    metric_keys: list[str]
    time_from: datetime
    time_to: datetime
    transformation: dict[str, Any]
    reason_code: str
    comment: str | None
    replay_rules: bool
    preview: dict[str, Any]
    impact: dict[str, Any]
    affected_count: int
    applied_count: int
    reverted_count: int
    created_by_user_id: uuid.UUID | None
    approved_by_user_id: uuid.UUID | None
    approved_at: datetime | None
    applied_by_user_id: uuid.UUID | None
    applied_at: datetime | None
    reverted_by_user_id: uuid.UUID | None
    reverted_at: datetime | None
    error_message: str | None
    trace_id: uuid.UUID | None
    created_at: datetime
    updated_at: datetime


class ClockStretchRead(BaseModel):
    """Records of a device with one clock error (decision D450): the device times they span,
    the error measured from the live deliveries, and the times the repair gives them."""

    offset_seconds: int = Field(description="How far the device's clock ran ahead")
    time_from: datetime
    time_to: datetime
    corrected_from: datetime
    corrected_to: datetime
    positions: int
    measurements: int
    measured: int = Field(description="Records with a live delivery behind the figure")
    spread_seconds: int = Field(description="Largest minus smallest error among them")
    last_delivery: datetime | None


class KnownClockErrorRead(ORMModel):
    """A device's known clock error (decision D451), applied to records as they arrive."""

    id: uuid.UUID
    device_id: uuid.UUID
    offset_seconds: int
    status: str
    curation_job_id: uuid.UUID | None
    corrected_count: int
    last_corrected_at: datetime | None
    created_by_user_id: uuid.UUID | None
    created_at: datetime


class ClockRepairProgress(BaseModel):
    """A clock repair of a device that has not finished, for the page that follows it."""

    status: str = Field(description="applying, or pending while it waits for approval")
    affected: int
    applied: int


class ClockRepairRead(BaseModel):
    """What a clock repair of a device would do, read before anything is changed."""

    device_id: uuid.UUID
    positions: int
    measurements: int
    until: datetime | None
    stretches: list[ClockStretchRead]
    unmeasured: int = Field(
        description="Held records no stretch covers; they stay for a bulk job by hand"
    )
    known: KnownClockErrorRead | None
    in_progress: str | None = Field(
        description="The status of a repair job of this device that has not finished"
    )
    requires_approval: bool


class ClockRepairCreate(BaseModel):
    device_id: uuid.UUID
    remember: bool = Field(
        default=True,
        description="Keep the newest error as the device's known one for records that arrive",
    )
    comment: str | None = Field(default=None, max_length=2000)


class ClockRepairResult(BaseModel):
    jobs: list[JobRead]
    known: KnownClockErrorRead | None
    pending: bool = Field(description="The jobs wait for another person's approval")


class CurationSummary(BaseModel):
    requires_approval: bool
    pending_corrections: int
    active_corrections: int
    reverted_corrections: int
    jobs: dict[str, int]
    stale_deliveries: int
    reasons: list[str]
    curatable: dict[str, list[str]]
    transformations: list[str]


class OutlierRead(BaseModel):
    """A GNSS fix the decoder or a bulk job flagged as an outlier (decision D221): where it
    lies, how far and how fast from the fix before it, and whether a person approved it."""

    target_type: str = "position"
    target_id: int
    target_time: datetime
    effective_time: datetime
    device_id: uuid.UUID
    device_name: str | None
    entity_id: uuid.UUID | None
    entity_name: str | None
    latitude: float
    longitude: float
    accuracy_m: float | None
    distance_m: float | None
    seconds: float | None
    speed_mps: float | None
    previous_time: datetime | None
    #: False while it waits (hidden from every view), true once approved.
    valid: bool


class OutlierList(BaseModel):
    items: list[OutlierRead]
    total: int
    waiting: int


class OutlierApproveAll(BaseModel):
    """Every flagged fix waiting for review, of one device or of the whole project, approved
    in one go (decision D362)."""

    device_id: uuid.UUID | None = None
    comment: str | None = Field(default=None, max_length=2000)


class OutlierApproveAllResult(BaseModel):
    approved: int = Field(description="Corrections applied at once")
    pending: int = Field(description="Corrections left for another person's approval (D81)")


class RecordHistory(BaseModel):
    """A record's effective and original values with every correction on it."""

    target_type: str
    target_id: int
    target_time: datetime
    effective: dict[str, Any]
    original: dict[str, Any]
    curated_fields: list[str]
    valid: bool
    curation_version: int
    corrections: list[CorrectionRead]
