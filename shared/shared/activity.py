"""Work in progress, counted from where it already stands (phase 54, decision D485).

The server does things that change what a page shows, minutes after somebody asked: messages
wait for the decoder, a device is attributed again, a card file is read, history comes in, an
export or an analysis runs. Each kind keeps its own count already; this module adds them up for
the health dot's ring, scoped to the projects a person may read.

Messages on their way through are not work in progress: an uplink waits a second for the
decoder and a delivery a moment for its platform. A message counts once it has waited
`SETTLE`, so routine traffic leaves the ring still.
"""

import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

import redis.asyncio as redis_async
from sqlalchemy import ColumnElement, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from shared import reprocessing
from shared.connectivity import history
from shared.enums import (
    AnalysisStatus,
    AttributionJobStatus,
    CurationJobStatus,
    DeliveryStatus,
    ExportStatus,
    LogFileStatus,
    MapExtractStatus,
    ProcessingStatus,
)
from shared.models import (
    AnalysisRun,
    AttributionJob,
    CurationJob,
    DataSourceProjectScope,
    DeviceLogFile,
    DeviceProjectAssignment,
    ExportJob,
    IntegrationDelivery,
    MapExtract,
    SourceEvent,
)

#: A message is on its way, not waiting, for this long.
SETTLE = timedelta(seconds=20)
#: Waiting messages are looked for this far back: the index on status and time keeps the
#: count off the old chunks, and a message nobody decoded in a week is a failure to find on
#: Needs attention, not work in progress.
WINDOW = timedelta(days=7)

KINDS = (
    "decoding",
    "reprocessing",
    "history_import",
    "attribution",
    "log_files",
    "curation",
    "exports",
    "analysis",
    "map_extracts",
    "deliveries",
)


@dataclass(frozen=True, slots=True)
class Work:
    """One kind of work in progress: how many things, and for the kinds that know it, how far."""

    kind: str
    count: int
    done: int | None = None
    total: int | None = None
    oldest_at: datetime | None = None


def _devices_of(project_ids: list[uuid.UUID], now: datetime) -> Any:
    """The devices in these projects now."""
    return select(DeviceProjectAssignment.device_id).where(
        DeviceProjectAssignment.project_id.in_(project_ids),
        DeviceProjectAssignment.validity.contains(now),
    )


async def waiting_messages(
    session: AsyncSession, now: datetime, project_ids: list[uuid.UUID] | None = None
) -> tuple[int, datetime | None]:
    """Source events stored for a device and not decoded yet: how many, and since when."""
    statement = select(func.count(), func.min(SourceEvent.ingested_at)).where(
        SourceEvent.processing_status == ProcessingStatus.RECEIVED,
        SourceEvent.ingested_at >= now - WINDOW,
        SourceEvent.ingested_at <= now - SETTLE,
    )
    if project_ids is not None:
        statement = statement.where(SourceEvent.device_id.in_(_devices_of(project_ids, now)))
    count, oldest = (await session.execute(statement)).one()
    return int(count or 0), oldest


async def _count(
    session: AsyncSession,
    model: Any,
    active: ColumnElement[bool],
    project_ids: list[uuid.UUID] | None,
) -> int:
    statement = select(func.count()).select_from(model).where(active)
    if project_ids is not None:
        statement = statement.where(model.project_id.in_(project_ids))
    return int(await session.scalar(statement) or 0)


async def work_in_progress(
    session: AsyncSession,
    redis: redis_async.Redis,
    now: datetime,
    project_ids: list[uuid.UUID] | None,
) -> list[Work]:
    """Every kind with something in progress, in the order of `KINDS`. `project_ids` None is
    the whole server; a list is those projects, and an empty list is nothing."""
    if project_ids is not None and not project_ids:
        return []
    found: list[Work] = []

    count, oldest = await waiting_messages(session, now, project_ids)
    if count:
        found.append(Work("decoding", count, oldest_at=oldest))

    walks = await reprocessing.walks(redis)
    if walks and project_ids is not None:
        mine = set(
            await session.scalars(
                _devices_of(project_ids, now).where(
                    DeviceProjectAssignment.device_id.in_([w.device_id for w in walks])
                )
            )
        )
        walks = [w for w in walks if w.device_id in mine]
    if walks:
        found.append(
            Work(
                "reprocessing",
                len(walks),
                done=sum(w.done for w in walks),
                total=sum(w.total for w in walks),
            )
        )

    imports = [run for run in await history.runs(redis) if run.running]
    if imports and project_ids is not None:
        mine_sources = set(
            await session.scalars(
                select(DataSourceProjectScope.data_source_id).where(
                    DataSourceProjectScope.project_id.in_(project_ids),
                    DataSourceProjectScope.data_source_id.in_(
                        [run.data_source_id for run in imports]
                    ),
                )
            )
        )
        imports = [run for run in imports if run.data_source_id in mine_sources]
    if imports:
        found.append(
            Work(
                "history_import",
                sum(run.counts.imported for run in imports),
                done=sum(run.counts.devices_done for run in imports),
                total=sum(run.counts.devices_total for run in imports) or None,
                oldest_at=min(run.requested_at for run in imports),
            )
        )

    tables: tuple[tuple[str, Any, ColumnElement[bool]], ...] = (
        (
            "attribution",
            AttributionJob,
            AttributionJob.status.in_((AttributionJobStatus.QUEUED, AttributionJobStatus.RUNNING)),
        ),
        (
            "log_files",
            DeviceLogFile,
            DeviceLogFile.status.in_((LogFileStatus.QUEUED, LogFileStatus.PROCESSING)),
        ),
        (
            "curation",
            CurationJob,
            CurationJob.status.in_(
                (
                    CurationJobStatus.PENDING,
                    CurationJobStatus.APPLYING,
                    CurationJobStatus.REVERTING,
                )
            ),
        ),
        (
            "exports",
            ExportJob,
            ExportJob.status.in_((ExportStatus.QUEUED, ExportStatus.RUNNING)),
        ),
        (
            "analysis",
            AnalysisRun,
            AnalysisRun.status.in_((AnalysisStatus.QUEUED, AnalysisStatus.RUNNING)),
        ),
        (
            "map_extracts",
            MapExtract,
            MapExtract.status.in_((MapExtractStatus.QUEUED, MapExtractStatus.RUNNING)),
        ),
        (
            "deliveries",
            IntegrationDelivery,
            (IntegrationDelivery.status == DeliveryStatus.QUEUED)
            & (IntegrationDelivery.created_at <= now - SETTLE),
        ),
    )
    for kind, model, active in tables:
        count = await _count(session, model, active, project_ids)
        if count:
            found.append(Work(kind, count))
    return found
