"""A device clock that runs ahead, measured and repaired (decisions D450 to D452).

The decoder keeps a record invalid when its device time runs ahead of its delivery (decision
D119). A record that arrived live over LoRaWAN was made about when it arrived, so the gap
between its device time and its arrival is the clock's error. `measure` reads that gap for
every record of a device the clock rule holds and groups the records into stretches with one
error each; `create_repair_jobs` turns a stretch into bulk jobs of kind `clock_repair`, which
move the records back by the error and make them valid again, audited and reversible like
any curation. The error of the newest stretch is kept on the device as a
`DeviceClockCorrection`, and `correct_on_arrival` gives a record that arrives live with that
same error the same two corrections, so the device is on the map again. A record whose error
is another one stays invalid: nothing is guessed.
"""

import statistics
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

from geoalchemy2.shape import to_shape
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from shared.bus import Topic
from shared.config import get_settings
from shared.curation.apply import apply_correction, effective_of, recompute_current_state
from shared.curation.jobs import preview, validate_job
from shared.domain.outliers import ATTRIBUTE as OUTLIER_ATTRIBUTE
from shared.enums import (
    ClockCorrectionStatus,
    CorrectionStatus,
    CurationField,
    CurationJobStatus,
    CurationReason,
    CurationTarget,
)
from shared.models import (
    CurationJob,
    DataCorrection,
    DeviceClockCorrection,
    Measurement,
    Position,
    SourceDelivery,
)
from shared.timeutil import delivers_live, utc_now

#: Distinct record times read for one measurement; a device beyond it is repaired in parts.
MAX_POINTS = 200_000
ARRIVAL_COMMENT = "The device's known clock error, corrected on arrival"
OPEN = (ClockCorrectionStatus.PENDING, ClockCorrectionStatus.ACTIVE)


@dataclass(frozen=True, slots=True)
class Point:
    """The records of one kind a device made at one device time, and when they arrived live
    (None for a record no live delivery brought first: a log file, a card, a satellite)."""

    target: str
    time: datetime
    delivered: datetime | None
    records: int


@dataclass(slots=True)
class Stretch:
    """Records of one clock error: the device times they span, the error, and what it rests on."""

    offset_seconds: int
    time_from: datetime
    time_to: datetime
    counts: dict[str, int] = field(default_factory=dict)
    measured: int = 0
    spread_seconds: int = 0
    last_delivery: datetime | None = None

    @property
    def records(self) -> int:
        return sum(self.counts.values())

    def overlaps(self, other: "Stretch") -> bool:
        return self.time_from <= other.time_to and other.time_from <= self.time_to

    def holds(self, time: datetime) -> bool:
        return self.time_from <= time <= self.time_to

    def add(self, point: Point) -> None:
        self.counts[point.target] = self.counts.get(point.target, 0) + point.records


@dataclass(slots=True)
class ClockMeasurement:
    stretches: list[Stretch]
    #: Every record the clock rule holds, by kind, measured or not.
    counts: dict[str, int]
    #: Records no stretch covers: no live delivery to measure against, or two errors that
    #: claim the same device times. They stay for a bulk job by hand.
    unmeasured: int
    until: datetime | None


def stretches_of(points: list[Point], tolerance_seconds: int) -> tuple[list[Stretch], int]:
    """The stretches of one clock error among `points`, and how many records none covers.

    The live points are sorted by their error and cut where two neighbours differ by more
    than the tolerance: a clock that jumped gives two stretches. A stretch's error is the
    median of its points. A delivery can only be late, never early, so a smaller error on
    device times a larger stretch already spans is that stretch's own clock delivered late,
    and joins it; any other two stretches on the same device times contradict each other and
    the smaller one is left alone. A record without a live delivery takes the error of the
    stretch whose device times hold it."""
    live = sorted(
        (p for p in points if p.delivered is not None),
        key=lambda p: p.time - p.delivered,  # type: ignore[operator]
    )
    groups: list[list[tuple[float, Point]]] = []
    for point in live:
        assert point.delivered is not None
        error = (point.time - point.delivered).total_seconds()
        if groups and error - groups[-1][-1][0] <= tolerance_seconds:
            groups[-1].append((error, point))
        else:
            groups.append([(error, point)])
    candidates: list[Stretch] = []
    for group in groups:
        errors = [error for error, _ in group]
        offset = round(statistics.median(errors))
        if offset <= 0:
            continue
        stretch = Stretch(
            offset_seconds=offset,
            time_from=min(p.time for _, p in group),
            time_to=max(p.time for _, p in group),
            spread_seconds=round(max(errors) - min(errors)),
            last_delivery=max(p.delivered for _, p in group if p.delivered is not None),
        )
        for _, point in group:
            stretch.add(point)
        stretch.measured = stretch.records
        candidates.append(stretch)
    accepted: list[Stretch] = []
    unmeasured = 0
    for candidate in sorted(candidates, key=lambda s: s.measured, reverse=True):
        over = [s for s in accepted if s.overlaps(candidate)]
        if not over:
            accepted.append(candidate)
        elif len(over) == 1 and candidate.offset_seconds < over[0].offset_seconds:
            # the same clock, delivered late
            host = over[0]
            host.time_from = min(host.time_from, candidate.time_from)
            host.time_to = max(host.time_to, candidate.time_to)
            for target, count in candidate.counts.items():
                host.counts[target] = host.counts.get(target, 0) + count
        else:
            unmeasured += candidate.records
    # a stretch that grew by a late delivery may now reach into another: the smaller one goes
    accepted.sort(key=lambda s: s.measured, reverse=True)
    kept: list[Stretch] = []
    for stretch in accepted:
        if any(k.overlaps(stretch) for k in kept):
            unmeasured += stretch.records
        else:
            kept.append(stretch)
    for point in points:
        if point.delivered is not None:
            continue
        holder = next((s for s in kept if s.holds(point.time)), None)
        if holder is None:
            unmeasured += point.records
        else:
            holder.add(point)
    kept.sort(key=lambda s: s.time_from)
    return kept, unmeasured


def held_by_the_clock(model: type[Position] | type[Measurement], horizon: datetime) -> list[Any]:
    """The records of `model` the clock rule holds: a device time past `horizon` that no
    correction brought back, invalid, and for a position not a flagged outlier."""
    conditions: list[Any] = [
        model.time > horizon,
        or_(model.curated_time.is_(None), model.curated_time > horizon),
        model.valid.is_(False),
    ]
    if model is Position:
        conditions.append(~Position.attributes.has_key(OUTLIER_ATTRIBUTE))
    return conditions


async def measure(
    session: AsyncSession,
    device_id: uuid.UUID,
    project_id: uuid.UUID,
    *,
    now: datetime | None = None,
) -> ClockMeasurement:
    """The clock error of a device's held records in a project, from their first deliveries."""
    tolerance = get_settings().clock_ahead_tolerance_seconds
    horizon = (now or utc_now()) + timedelta(seconds=tolerance)
    points: list[Point] = []
    counts: dict[str, int] = {}
    until: datetime | None = None
    for target, model in (
        (CurationTarget.POSITION, Position),
        (CurationTarget.MEASUREMENT, Measurement),
    ):
        rows = (
            await session.execute(
                select(
                    model.time,
                    SourceDelivery.acquisition_channel,
                    func.min(SourceDelivery.source_event_ingested_at),
                    func.count(),
                )
                .select_from(model)
                .outerjoin(
                    SourceDelivery,
                    and_(
                        SourceDelivery.canonical_type == target.value,
                        SourceDelivery.canonical_id == model.id,
                        SourceDelivery.first.is_(True),
                    ),
                )
                .where(
                    model.device_id == device_id,
                    # a record dated in the future may carry no project: its wrong time
                    # lay outside every assignment when it was stamped (SP051117 on dev
                    # held 1,362 such fixes, which the first repair left behind)
                    or_(model.project_id == project_id, model.project_id.is_(None)),
                    *held_by_the_clock(model, horizon),
                )
                .group_by(model.time, SourceDelivery.acquisition_channel)
                .order_by(model.time)
                .limit(MAX_POINTS)
            )
        ).all()
        for time, channel, delivered, records in rows:
            points.append(
                Point(
                    target=target.value,
                    time=time,
                    delivered=delivered if delivers_live(channel) else None,
                    records=int(records),
                )
            )
            counts[target.value] = counts.get(target.value, 0) + int(records)
            if until is None or time > until:
                until = time
    stretches, unmeasured = stretches_of(points, tolerance)
    return ClockMeasurement(stretches=stretches, counts=counts, unmeasured=unmeasured, until=until)


async def create_repair_jobs(
    session: AsyncSession,
    *,
    project_id: uuid.UUID,
    device_id: uuid.UUID,
    stretches: list[Stretch],
    user_id: uuid.UUID | None,
    comment: str | None,
    requires_approval: bool,
) -> list[tuple[Stretch, CurationJob]]:
    """One previewed job per stretch and record kind, set to apply (or to wait for approval).
    The caller commits and hands the applying jobs to the worker."""
    jobs: list[tuple[Stretch, CurationJob]] = []
    for stretch in stretches:
        for target in (CurationTarget.POSITION, CurationTarget.MEASUREMENT):
            if not stretch.counts.get(target.value):
                continue
            job = CurationJob(
                project_id=project_id,
                status=CurationJobStatus.PREVIEWED,
                target_type=target.value,
                device_ids=[str(device_id)],
                entity_ids=[],
                metric_keys=[],
                time_from=stretch.time_from,
                # the window is half-open and the last record must be inside it
                time_to=stretch.time_to + timedelta(seconds=1),
                transformation={
                    "kind": "clock_repair",
                    "seconds": -stretch.offset_seconds,
                    "valid": True,
                    "delta": 0.0,
                    "factor": 1.0,
                },
                reason_code=CurationReason.DEVICE_CLOCK_ERROR.value,
                comment=comment
                or (
                    f"Clock {stretch.offset_seconds} s ahead, measured on {stretch.measured} "
                    "records that arrived live"
                ),
                replay_rules=False,
                created_by_user_id=user_id,
            )
            validate_job(job)
            session.add(job)
            await session.flush()
            await preview(session, job)
            if job.affected_count == 0:
                await session.delete(job)
                continue
            job.status = (
                CurationJobStatus.PENDING if requires_approval else CurationJobStatus.APPLYING
            )
            jobs.append((stretch, job))
    await session.flush()
    return jobs


async def repair_progress(
    session: AsyncSession, device_id: uuid.UUID
) -> tuple[str, int, int] | None:
    """The clock repair of a device that has not finished: its status (applying when any job
    runs, else pending), the records its jobs hold and how many are done."""
    rows = (
        await session.execute(
            select(CurationJob.status, CurationJob.affected_count, CurationJob.applied_count).where(
                CurationJob.status.in_([CurationJobStatus.PENDING, CurationJobStatus.APPLYING]),
                CurationJob.transformation["kind"].astext == "clock_repair",
                CurationJob.device_ids.contains([str(device_id)]),
            )
        )
    ).all()
    if not rows:
        return None
    status = (
        CurationJobStatus.APPLYING
        if any(r[0] == CurationJobStatus.APPLYING for r in rows)
        else CurationJobStatus.PENDING
    )
    return str(status.value), sum(int(r[1]) for r in rows), sum(int(r[2]) for r in rows)


async def open_correction(
    session: AsyncSession, device_id: uuid.UUID
) -> DeviceClockCorrection | None:
    """The device's known clock error, waiting or active."""
    return (
        await session.scalars(
            select(DeviceClockCorrection).where(
                DeviceClockCorrection.device_id == device_id,
                DeviceClockCorrection.status.in_(OPEN),
            )
        )
    ).first()


def end_correction(
    correction: DeviceClockCorrection, *, user_id: uuid.UUID | None, reason: str
) -> None:
    correction.status = ClockCorrectionStatus.ENDED
    correction.ended_at = utc_now()
    correction.ended_by_user_id = user_id
    correction.end_reason = reason[:64]


async def remember(
    session: AsyncSession,
    *,
    device_id: uuid.UUID,
    project_id: uuid.UUID,
    offset_seconds: int,
    job_id: uuid.UUID | None,
    user_id: uuid.UUID | None,
    pending: bool,
) -> DeviceClockCorrection:
    """Keep a measured error as the device's known one; the one it had before ends."""
    before = await open_correction(session, device_id)
    if before is not None:
        end_correction(before, user_id=user_id, reason="replaced by a new measurement")
        await session.flush()
    correction = DeviceClockCorrection(
        device_id=device_id,
        project_id=project_id,
        offset_seconds=offset_seconds,
        status=ClockCorrectionStatus.PENDING if pending else ClockCorrectionStatus.ACTIVE,
        curation_job_id=job_id,
        created_by_user_id=user_id,
    )
    session.add(correction)
    await session.flush()
    return correction


async def follow_job(
    session: AsyncSession, job_id: uuid.UUID, *, approved: bool, user_id: uuid.UUID | None
) -> None:
    """A known error follows the repair job that measured it: approved, it starts; reverted or
    refused, it ends, since the person said the measurement was wrong."""
    corrections = (
        await session.scalars(
            select(DeviceClockCorrection).where(
                DeviceClockCorrection.curation_job_id == job_id,
                DeviceClockCorrection.status.in_(OPEN),
            )
        )
    ).all()
    for correction in corrections:
        if approved:
            correction.status = ClockCorrectionStatus.ACTIVE
        else:
            end_correction(correction, user_id=user_id, reason="the repair was reverted")


@dataclass(slots=True)
class Arrival:
    """What `correct_on_arrival` did with the held records of one source event."""

    offset_seconds: int
    corrected: int = 0
    #: Held records whose error is not the known one; they stay invalid.
    left: int = 0
    messages: list[tuple[str, dict[str, Any]]] = field(default_factory=list)


async def _correct(
    session: AsyncSession,
    record: Position | Measurement,
    target: CurationTarget,
    correction: DeviceClockCorrection,
) -> set[uuid.UUID | None]:
    """The two corrections of a clock repair on one record: its time, then its validity."""
    entity_ids: set[uuid.UUID | None] = set()
    moved = (record.time - timedelta(seconds=correction.offset_seconds)).isoformat()
    for field_name, value in ((CurationField.TIME, moved), (CurationField.VALID, True)):
        row = DataCorrection(
            project_id=record.project_id,
            target_type=target.value,
            target_id=record.id,
            target_time=record.time,
            device_id=record.device_id,
            entity_id=record.entity_id,
            metric_key=getattr(record, "metric_key", None),
            field=field_name,
            original_value=effective_of(record, field_name),
            corrected_value=value,
            reason_code=CurationReason.DEVICE_CLOCK_ERROR.value,
            comment=ARRIVAL_COMMENT,
            status=CorrectionStatus.PENDING,
            curation_job_id=None,
            created_by_user_id=correction.created_by_user_id,
            applied_at=None,
        )
        session.add(row)
        await session.flush()
        # a record that arrived this moment has reached no integration yet: nothing to flag
        applied = await apply_correction(session, row, flag=False)
        entity_ids |= applied.entity_ids
    return entity_ids


async def correct_on_arrival(
    session: AsyncSession,
    *,
    device_id: uuid.UUID,
    source_event_id: int,
    delivered_at: datetime,
    ingested_at: datetime,
    times: set[datetime],
) -> Arrival | None:
    """Correct the records a live source event just wrote and the clock rule holds, when the
    device has a known clock error and the record's own error is that one within the
    tolerance (decision D451). None when the device has no active known error.

    The records get the corrections a clock repair writes, the current state is rebuilt from
    the effective times, and the positions are announced as any new valid fix is, with their
    effective time beside the row's own."""
    correction = (
        await session.scalars(
            select(DeviceClockCorrection).where(
                DeviceClockCorrection.device_id == device_id,
                DeviceClockCorrection.status == ClockCorrectionStatus.ACTIVE,
            )
        )
    ).first()
    if correction is None:
        return None
    tolerance = get_settings().clock_ahead_tolerance_seconds
    arrival = Arrival(offset_seconds=int(correction.offset_seconds))
    fitting = {
        t
        for t in times
        if abs((t - delivered_at).total_seconds() - correction.offset_seconds) <= tolerance
    }
    arrival.left = len(times) - len(fitting)
    if not fitting:
        return arrival
    entity_ids: set[uuid.UUID | None] = set()
    positions = (
        await session.scalars(
            select(Position).where(
                Position.device_id == device_id,
                Position.time.in_(fitting),
                Position.source_event_id == source_event_id,
                Position.valid.is_(False),
                Position.curated_time.is_(None),
                ~Position.attributes.has_key(OUTLIER_ATTRIBUTE),
            )
        )
    ).all()
    for position in positions:
        entity_ids |= await _correct(session, position, CurationTarget.POSITION, correction)
    measurements = (
        await session.scalars(
            select(Measurement).where(
                Measurement.device_id == device_id,
                Measurement.time.in_(fitting),
                Measurement.source_event_id == source_event_id,
                Measurement.valid.is_(False),
                Measurement.curated_time.is_(None),
            )
        )
    ).all()
    for measurement in measurements:
        entity_ids |= await _correct(session, measurement, CurationTarget.MEASUREMENT, correction)
    arrival.corrected = len(positions) + len(measurements)
    if not arrival.corrected:
        return arrival
    await recompute_current_state(session, device_id, entity_ids)
    correction.corrected_count = int(correction.corrected_count or 0) + arrival.corrected
    correction.last_corrected_at = utc_now()
    for position in positions:
        effective = position.curated_time or position.time
        point = to_shape(position.geom)
        arrival.messages.append(
            (
                Topic.POSITION_CREATED,
                {
                    "position_id": position.id,
                    # the row's own time is its key; the readers take the effective one
                    "time": position.time.isoformat(),
                    "effective_time": effective.isoformat(),
                    "record_type": position.record_type,
                    "device_id": str(device_id),
                    "project_id": str(position.project_id) if position.project_id else None,
                    "entity_id": str(position.entity_id) if position.entity_id else None,
                    "latitude": point.y,
                    "longitude": point.x,
                    "source_event_id": source_event_id,
                    "age_seconds": (ingested_at - effective).total_seconds(),
                },
            )
        )
    await session.flush()
    return arrival
