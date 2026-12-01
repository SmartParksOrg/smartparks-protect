"""How active an animal was, read from its device's accelerometer (docs/MOTION_PLAN.md, phase 51).

Today a device sends one accelerometer sample with every status message, about one an hour. A
sample is a snapshot of gravity plus whatever happened in that instant, so this module does not
say how hard an animal worked. It says what such a snapshot can say (decision D435): how much the
vector changed between two samples in a row, how often that change counts as motion, at what
hours and on which days, how the device hung, and how long nothing changed.

The run answers coverage before it answers motion (decision D436), because a quiet hour and a
missing hour look the same in a chart. And it judges nothing (decision D440): no behaviour has a
name here and no figure has a normal range.

The module reads through a motion source (decision D439). `snapshots`, the status samples, is
the only one now. The firmware's Motion Statistics report becomes the second when its message is
final; the sections of the result stay as they are and get better figures.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, tzinfo
from typing import Any, Protocol
from zoneinfo import ZoneInfo

import numpy as np
from numpy.typing import NDArray
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from shared.analysis.base import (
    Chart,
    Period,
    Provenance,
    ResultDocument,
    RunContext,
    RunResult,
    Subject,
    Table,
    Warning,
)
from shared.analysis.limits import MAX_ROWS_PER_DEVICE, MAX_SUBJECTS_MOTION
from shared.analysis.modules.cardiac import subject_place, zone_offsets
from shared.analysis.parameters import CommonParameters
from shared.analysis.primitives.cardiac import (
    FALLBACK_DAY_HOURS,
    box,
    daylight,
    fixed_daylight,
    local_days,
    local_hours,
    report_step_s,
)
from shared.analysis.primitives.motion import (
    MAX_STRETCHES,
    MIN_PAIRS,
    SPARSE_INTERVAL_S,
    active,
    actogram,
    changes,
    g_deviation,
    posture,
    posture_change,
    share,
    still_stretches,
)
from shared.curation.effective import effective_number, effective_time, in_window, visible
from shared.domain.movement import AXES, MOVEMENT_ALONE_MPS2, MOVEMENT_THRESHOLD_MPS2
from shared.models import Entity, EntityType, Measurement, Project
from shared.models.settings import DeviceSetting

METHOD_VERSION = "motion-1.0.0"
YIELD_PER = 5_000
UNIT = "m/s²"

#: How often the device sends a status message, and with it a sample. The coverage block reads
#: it to say how much of what was promised arrived.
STATUS_INTERVAL_SETTING = "status_send_interval"
#: The figures the charts are drawn from; the stored summary keeps the charts rather than a
#: second copy of every day and hour.
CHART_ONLY = ("rhythm", "daily", "actogram")
PARTS = ("day", "night")
HOURS = [f"{hour:02d}" for hour in range(24)]


class MotionParameters(CommonParameters):
    """The subjects and the period, a moment to compare before and after, and how long a
    stretch without motion must last to be listed. `gap_hours` of the common parameters is the
    silence above which two samples are no pair."""

    #: A moment inside the period to compare before and after (decision D438).
    event_at: datetime | None = None
    #: A stretch without motion shorter than this is not listed.
    still_hours: float = Field(default=6, ge=1, le=72)

    @model_validator(mode="after")
    def _event_inside(self) -> MotionParameters:
        if self.event_at is None:
            return self
        if self.event_at.tzinfo is None:
            raise ValueError("the event date needs a timezone")
        if not self.time_from < self.event_at < self.time_to:
            raise ValueError("the event date must fall inside the period")
        return self


@dataclass(slots=True)
class MotionSeries:
    """One subject's motion in one period, as every source hands it to the module: a value per
    interval, whether the interval counts as active, and what only that source knows. For the
    snapshots an interval is the time between two samples in a row."""

    source: str
    times_s: NDArray[np.float64]
    #: The activity of the interval that ends at each time, in m/s²; NaN where there is none.
    activity: NDArray[np.float64]
    is_active: NDArray[np.bool_]
    pitch: NDArray[np.float64]
    roll: NDArray[np.float64]
    turn: NDArray[np.float64]
    g_deviation: NDArray[np.float64]
    device_ids: list[uuid.UUID]
    rows: int

    @property
    def paired(self) -> NDArray[np.bool_]:
        result: NDArray[np.bool_] = np.isfinite(self.activity)
        return result


class MotionSource(Protocol):
    """Where motion is read from. A source knows its measurements and turns them into a
    `MotionSeries`; the module knows nothing of either."""

    key: str
    metric_keys: tuple[str, ...]

    async def load(
        self, session: AsyncSession, entity_id: uuid.UUID, period: Period, gap_s: float
    ) -> MotionSeries: ...


class SnapshotSource:
    """The accelerometer sample of every status message (port 4 of an OpenCollar)."""

    key = "snapshots"
    metric_keys: tuple[str, ...] = AXES

    async def load(
        self, session: AsyncSession, entity_id: uuid.UUID, period: Period, gap_s: float
    ) -> MotionSeries:
        """One streamed read of the three axes through the effective time and value (decision
        D80), so a corrected or hidden sample counts the same way in every figure. The change
        between samples is derived here rather than read from the stored `activity`, for that
        reason."""
        statement = (
            select(
                Measurement.metric_key,
                effective_time(Measurement).label("at"),
                effective_number().label("value"),
                Measurement.device_id,
            )
            .where(
                Measurement.entity_id == entity_id,
                Measurement.metric_key.in_(AXES),
                in_window(Measurement, period.time_from, period.time_to),
                visible(Measurement),
            )
            .order_by(effective_time(Measurement))
            .execution_options(yield_per=YIELD_PER)
        )
        by_sample: dict[tuple[datetime, uuid.UUID], dict[str, float]] = {}
        rows = 0
        async for key, at, value, device_id in await session.stream(statement):
            rows += 1
            if rows > MAX_ROWS_PER_DEVICE:
                raise ValueError(
                    f"more than {MAX_ROWS_PER_DEVICE} accelerometer values for one subject; "
                    "choose a shorter period"
                )
            if value is not None:
                by_sample.setdefault((at, device_id), {})[key] = float(value)
        complete = sorted(
            (at, device_id, tuple(values[axis] for axis in AXES))
            for (at, device_id), values in by_sample.items()
            if all(axis in values for axis in AXES)
        )
        return series_from_samples(
            [at.timestamp() for at, _, _ in complete],
            [vector for _, _, vector in complete],
            [device_id for _, device_id, _ in complete],
            gap_s,
            rows,
        )


def series_from_samples(
    times: list[float],
    vectors: list[tuple[float, ...]],
    devices: list[uuid.UUID],
    gap_s: float,
    rows: int = 0,
) -> MotionSeries:
    """The snapshots as a motion series: the samples in time order with their device each."""
    times_s = np.array(times, dtype=np.float64)
    matrix = np.array(vectors, dtype=np.float64).reshape(-1, 3)
    device_ids = list(dict.fromkeys(devices))
    codes = np.array([device_ids.index(d) for d in devices], dtype=np.int_)
    change = changes(matrix, times_s, codes, gap_s)
    pitch, roll = posture(matrix)
    return MotionSeries(
        source=SnapshotSource.key,
        times_s=times_s,
        activity=change,
        is_active=active(change),
        pitch=pitch,
        roll=roll,
        turn=posture_change(matrix, change),
        g_deviation=g_deviation(matrix),
        device_ids=device_ids,
        rows=rows,
    )


#: The sources in the order a subject is read from them. One today (decision D439).
SOURCES: tuple[MotionSource, ...] = (SnapshotSource(),)


async def status_intervals(
    session: AsyncSession, device_ids: list[uuid.UUID]
) -> dict[uuid.UUID, float]:
    """The `status_send_interval` of each device that ever reported it, in seconds."""
    if not device_ids:
        return {}
    rows = (
        await session.execute(
            select(DeviceSetting.device_id, DeviceSetting.value).where(
                DeviceSetting.device_id.in_(device_ids),
                DeviceSetting.key == STATUS_INTERVAL_SETTING,
            )
        )
    ).all()
    out: dict[uuid.UUID, float] = {}
    for device_id, value in rows:
        try:
            seconds = float(value)
        except (TypeError, ValueError):
            continue
        if seconds > 0:
            out[device_id] = seconds
    return out


def _r(value: float | None, digits: int = 2) -> float | None:
    return None if value is None or not np.isfinite(value) else round(float(value), digits)


def _described(values: NDArray[np.float64]) -> dict[str, Any] | None:
    """A set of activity values in the numbers the page shows, or None for an empty set."""
    clean = values[np.isfinite(values)]
    if clean.size == 0:
        return None
    return {
        "n": int(clean.size),
        "mean": _r(float(np.mean(clean))),
        "median": _r(float(np.median(clean))),
        "p90": _r(float(np.quantile(clean, 0.9))),
        "highest": _r(float(np.max(clean))),
    }


def _percent(value: float | None) -> float | None:
    return None if value is None else round(value * 100, 1)


def _iso(seconds: float) -> str:
    return datetime.fromtimestamp(seconds, tz=UTC).isoformat()


def _side(series: MotionSeries, mask: NDArray[np.bool_]) -> dict[str, Any] | None:
    """Activity and active share of the pairs in `mask`; None with too few to mean anything."""
    chosen = series.paired & mask
    if int(np.count_nonzero(chosen)) < MIN_PAIRS:
        return None
    return {
        "n": int(np.count_nonzero(chosen)),
        "mean": _r(float(np.mean(series.activity[chosen]))),
        "active_share": _percent(share(series.is_active, chosen)),
    }


def subject_figures(
    series: MotionSeries,
    period: Period,
    zone: tzinfo,
    params: MotionParameters,
    status_interval_s: float | None,
    place: tuple[float, float, str] | None,
    event_at: datetime | None = None,
) -> dict[str, Any]:
    """Every figure of one subject in one period. Times are UTC seconds read on the project's
    clock through `zone`; day and night come from the sun at `place`, or from the clock when
    there is none."""
    times = series.times_s
    paired = series.paired
    period_s = (period.time_to - period.time_from).total_seconds()
    step = report_step_s(times)
    expected = int(period_s // status_interval_s) if status_interval_s else None
    figures: dict[str, Any] = {
        "source": series.source,
        "coverage": {
            "samples": int(times.size),
            "pairs": int(np.count_nonzero(paired)),
            "interval_minutes": _r(step / 60 if step else None, 1),
            "expected": expected,
            "received_share": (_r(min(times.size / expected, 1.0), 3) if expected else None),
            "longest_gap_hours": (
                _r(float(np.max(np.diff(times))) / 3600) if times.size > 1 else None
            ),
            "devices": len(series.device_ids),
            "first_at": _iso(float(times[0])) if times.size else None,
            "last_at": _iso(float(times[-1])) if times.size else None,
        },
        "day_night_from": place[2] if place else "fixed hours",
    }
    if not times.size:
        return figures

    offsets = zone_offsets(times, zone)
    hours = local_hours(times, offsets)
    days = local_days(times, offsets)
    is_day = daylight(times, place[0], place[1]) if place else fixed_daylight(hours)
    masks = {"day": is_day, "night": ~is_day}

    figures["activity"] = _described(series.activity)
    active_share = share(series.is_active, paired)
    figures["active_share"] = _percent(active_share)
    figures["active_hours_per_day"] = _r(active_share * 24 if active_share is not None else None, 1)
    figures["parts"] = {
        part: {
            **(_described(series.activity[mask]) or {}),
            "active_share": _percent(share(series.is_active, paired & mask)),
        }
        for part, mask in masks.items()
        if np.any(paired & mask)
    }
    figures["part_boxes"] = {
        part: shape.as_dict()
        for part, mask in masks.items()
        if (shape := box(series.activity[mask])) is not None
    }
    figures["posture"] = {
        "pitch": _r(float(np.median(series.pitch)), 1),
        "roll": _r(float(np.median(series.roll)), 1),
        "pitch_spread": _r(float(np.std(series.pitch)), 1),
        "roll_spread": _r(float(np.std(series.roll)), 1),
        "turn": _r(float(np.nanmean(series.turn)), 1) if np.any(paired) else None,
    }
    figures["g_deviation"] = _r(float(np.mean(series.g_deviation)))

    stretches = still_stretches(times, series.activity, series.is_active, params.still_hours * 3600)
    figures["still"] = {
        "count": len(stretches),
        "longest_hours": _r(stretches[0].hours, 1) if stretches else None,
        "stretches": [
            [_iso(s.start_s), _iso(s.end_s), _r(s.hours, 1), s.samples]
            for s in stretches[:MAX_STRETCHES]
        ],
    }

    if event_at is not None:
        event_s = event_at.timestamp()
        before, after = _side(series, times < event_s), _side(series, times >= event_s)
        if before or after:
            figures["event"] = {
                "before": before,
                "after": after,
                "difference": (
                    {
                        "mean": _r(after["mean"] - before["mean"]),
                        "active_share": _r(after["active_share"] - before["active_share"], 1),
                    }
                    if before and after
                    else None
                ),
            }

    # what the charts are drawn from
    rhythm = []
    for hour in range(24):
        chosen = paired & (hours == hour)
        if np.any(chosen):
            rhythm.append(
                [
                    hour,
                    _r(float(np.mean(series.activity[chosen]))),
                    _percent(share(series.is_active, chosen)),
                    int(np.count_nonzero(chosen)),
                ]
            )
    daily = []
    for day in np.unique(days):
        on_day = days == day
        chosen = paired & on_day
        daily.append(
            [
                int(day),
                _r(float(np.mean(series.activity[chosen]))) if np.any(chosen) else None,
                _percent(share(series.is_active, chosen)),
                _r(float(np.median(series.pitch[on_day])), 1),
                _r(float(np.median(series.roll[on_day])), 1),
                int(np.count_nonzero(on_day)),
            ]
        )
    figures["rhythm"] = rhythm
    figures["daily"] = daily
    grid = actogram(days, hours, series.activity)
    if grid:
        figures["actogram"] = {"first_day": grid[0], "rows": grid[1]}
    return figures


def subject_warnings(subject: Subject, figures: dict[str, Any]) -> list[Warning]:
    """What a reader must know before believing the figures above."""
    out: list[Warning] = []
    seen: dict[str, Any] = figures.get("coverage", {})
    if not seen.get("samples"):
        return [
            Warning(
                code="no_samples",
                subject_id=subject.id,
                text=(
                    f"{subject.name} has no accelerometer samples in this period. A device sends "
                    "one with every status message, so its device was silent or it wore none."
                ),
            )
        ]
    pairs = int(seen.get("pairs") or 0)
    if pairs < MIN_PAIRS:
        out.append(
            Warning(
                code="few_pairs",
                subject_id=subject.id,
                text=(
                    f"{subject.name} has {pairs} pairs of samples close enough in time to "
                    "compare, which is too few to describe a pattern. The figures are shown as "
                    "measurements, not as a summary of the animal."
                ),
            )
        )
    interval = seen.get("interval_minutes")
    if interval is not None and interval * 60 > SPARSE_INTERVAL_S:
        out.append(
            Warning(
                code="sparse_samples",
                subject_id=subject.id,
                level="notice",
                text=(
                    f"The device of {subject.name} sends a sample about every "
                    f"{interval / 60:.1f} hours. A rhythm by the hour needs about a sample an "
                    "hour, so read the hours below as a rough picture."
                ),
            )
        )
    gap = seen.get("longest_gap_hours")
    if gap is not None and gap > 24:
        out.append(
            Warning(
                code="long_silence",
                subject_id=subject.id,
                level="notice",
                text=(
                    f"The longest silence for {subject.name} was {gap:.0f} hours. Nothing is "
                    "known of those hours: they count neither as active nor as still."
                ),
            )
        )
    if pairs >= MIN_PAIRS and figures.get("active_share") == 0:
        out.append(
            Warning(
                code="never_moved",
                subject_id=subject.id,
                text=(
                    f"The device of {subject.name} did not move in the whole period. It may "
                    "not be on the animal: check where it is before reading these figures."
                ),
            )
        )
    if int(seen.get("devices") or 0) > 1:
        out.append(
            Warning(
                code="several_devices",
                subject_id=subject.id,
                level="notice",
                text=(
                    f"{subject.name} wore {seen['devices']} devices in this period. Each hangs "
                    "its own way, so the posture shifts where the device changed, and no change "
                    "is read across the two."
                ),
            )
        )
    if figures.get("day_night_from") == "fixed hours":
        start, end = FALLBACK_DAY_HOURS
        out.append(
            Warning(
                code="day_night_by_the_clock",
                subject_id=subject.id,
                level="notice",
                text=(
                    f"{subject.name} has no position to read the sun at, so its day runs from "
                    f"{start:02d}:00 to {end:02d}:00 on the local clock and its night the rest."
                ),
            )
        )
    return out


def _day_ms(day: int) -> int:
    """A local date (days since 1970) as the epoch milliseconds of its noon, where a daily
    point sits on a time axis."""
    return (day * 86_400 + 43_200) * 1000


def _day_label(day: int) -> str:
    return datetime.fromtimestamp(day * 86_400, tz=UTC).date().isoformat()


def motion_charts(
    subjects: list[Subject], figures_of: dict[uuid.UUID, dict[str, Any]], event_at: datetime | None
) -> list[Chart]:
    """The rhythm over the hours, day against night, the course over the dates, the posture
    over the dates and the actogram, for every subject that has samples."""
    marks = [{"at": int(event_at.timestamp() * 1000), "label": "event_at"}] if event_at else []
    rhythm, rhythm_active, parts, parts_active = [], [], [], []
    daily, daily_active, posture_course, grids = [], [], [], []
    for subject in subjects:
        figures = figures_of.get(subject.id) or {}
        if not figures.get("rhythm"):
            continue
        sid = str(subject.id)
        by_hour = {int(row[0]): row for row in figures["rhythm"]}
        rhythm.append(
            {
                "subject": sid,
                "data": [
                    [label, by_hour[hour][1] if hour in by_hour else None]
                    for hour, label in enumerate(HOURS)
                ],
            }
        )
        rhythm_active.append(
            {
                "subject": sid,
                "data": [
                    [label, by_hour[hour][2] if hour in by_hour else None]
                    for hour, label in enumerate(HOURS)
                ],
            }
        )
        boxes = figures.get("part_boxes") or {}
        parts.append(
            {
                "subject": sid,
                "data": [
                    [
                        part,
                        [shape[k] for k in ("low", "q1", "median", "q3", "high")]
                        if (shape := boxes.get(part))
                        else None,
                    ]
                    for part in PARTS
                ],
            }
        )
        parts_active.append(
            {
                "subject": sid,
                "data": [
                    [part, (figures.get("parts") or {}).get(part, {}).get("active_share")]
                    for part in PARTS
                ],
            }
        )
        rows = figures["daily"]
        daily.append(
            {"subject": sid, "data": [[_day_ms(r[0]), r[1]] for r in rows if r[1] is not None]}
        )
        daily_active.append(
            {"subject": sid, "data": [[_day_ms(r[0]), r[2]] for r in rows if r[2] is not None]}
        )
        for part, column in (("pitch", 3), ("roll", 4)):
            posture_course.append(
                {"subject": sid, "part": part, "data": [[_day_ms(r[0]), r[column]] for r in rows]}
            )
        grid = figures.get("actogram")
        if grid:
            grids.append(
                {
                    "subject": sid,
                    "x": HOURS,
                    "y": [_day_label(grid["first_day"] + i) for i in range(len(grid["rows"]))],
                    "rows": grid["rows"],
                }
            )
    if not rhythm:
        return []
    charts = [
        Chart(key="rhythm_activity", kind="line", unit=UNIT, series=rhythm),
        Chart(key="rhythm_active", kind="line", unit="%", series=rhythm_active),
        Chart(key="parts_activity", kind="box", unit=UNIT, series=parts),
        Chart(key="parts_active", kind="bar", unit="%", series=parts_active),
        Chart(key="daily_activity", kind="line", unit=UNIT, series=daily, marks=marks),
        Chart(key="daily_active", kind="line", unit="%", series=daily_active, marks=marks),
        Chart(key="daily_posture", kind="line", unit="°", series=posture_course, marks=marks),
    ]
    if grids:
        charts.append(Chart(key="actogram", kind="heat", unit=UNIT, series=grids))
    return charts


def _stored(figures: dict[str, Any]) -> dict[str, Any]:
    """A subject's figures as the summary keeps them: without what the charts already hold."""
    return {k: v for k, v in figures.items() if k not in CHART_ONLY}


def _settings(params: MotionParameters) -> dict[str, Any]:
    """The numbers behind the figures, so a reader never has to guess what "active" meant."""
    return {
        "source": SnapshotSource.key,
        "active_alone_mps2": MOVEMENT_ALONE_MPS2,
        "active_in_a_row_mps2": MOVEMENT_THRESHOLD_MPS2,
        "gap_hours": params.gap_hours,
        "still_hours": params.still_hours,
        "minimum_pairs": MIN_PAIRS,
        "day_and_night": "the sun at the subject's mean position; fixed hours "
        f"{FALLBACK_DAY_HOURS[0]:02d}:00 to {FALLBACK_DAY_HOURS[1]:02d}:00 without one",
        "event_at": params.event_at.isoformat() if params.event_at else None,
    }


def _change(after: Any, before: Any, digits: int = 2) -> float | None:
    if after is None or before is None:
        return None
    return round(float(after) - float(before), digits)


def build_document(
    subjects: list[Subject],
    periods: list[Period],
    per_subject: dict[tuple[uuid.UUID, str], dict[str, Any]],
    params: MotionParameters,
    warnings: list[Warning],
    input_count: int,
    excluded_count: int,
) -> ResultDocument:
    """The summary, the tables and the charts a run stores."""
    summary: dict[str, Any] = {"subjects": {}, "settings": _settings(params)}
    rows: list[list[Any]] = []
    quality: list[list[Any]] = []
    still_rows: list[list[Any]] = []
    event_rows: list[list[Any]] = []
    comparison_rows: list[list[Any]] = []
    main = {
        subject.id: per_subject[(subject.id, "main")]
        for subject in subjects
        if (subject.id, "main") in per_subject
    }
    for subject in subjects:
        figures = main.get(subject.id)
        if figures is None:
            continue
        summary["subjects"][str(subject.id)] = _stored(figures)
        seen = figures["coverage"]
        quality.append(
            [
                subject.name,
                seen["samples"],
                seen["pairs"],
                seen["interval_minutes"],
                seen["expected"],
                _percent(seen["received_share"]),
                seen["longest_gap_hours"],
                seen["devices"],
            ]
        )
        described = figures.get("activity") or {}
        parts = figures.get("parts") or {}
        pose = figures.get("posture") or {}
        still = figures.get("still") or {}
        rows.append(
            [
                subject.name,
                described.get("mean"),
                described.get("median"),
                described.get("p90"),
                figures.get("active_share"),
                (parts.get("day") or {}).get("active_share"),
                (parts.get("night") or {}).get("active_share"),
                figures.get("active_hours_per_day"),
                pose.get("pitch"),
                pose.get("roll"),
                still.get("longest_hours"),
                seen["samples"],
            ]
        )
        for start, end, hours, samples in still.get("stretches", []):
            still_rows.append([subject.name, start, end, hours, samples])
        event = figures.get("event")
        if event:
            for figure in ("mean", "active_share"):
                event_rows.append(
                    [
                        subject.name,
                        figure,
                        (event["before"] or {}).get(figure),
                        (event["after"] or {}).get(figure),
                        (event["difference"] or {}).get(figure),
                    ]
                )
        other = per_subject.get((subject.id, "comparison"))
        if other is not None:
            pairs = (
                ("mean", described.get("mean"), (other.get("activity") or {}).get("mean")),
                ("active_share", figures.get("active_share"), other.get("active_share")),
                (
                    "longest_still",
                    still.get("longest_hours"),
                    (other.get("still") or {}).get("longest_hours"),
                ),
            )
            for figure, now, then in pairs:
                comparison_rows.append([subject.name, figure, then, now, _change(now, then)])

    tables = [
        Table(
            key="motion",
            columns=[
                "Subject",
                "Mean activity (m/s²)",
                "Median activity (m/s²)",
                "High activity (p90, m/s²)",
                "Active (%)",
                "Active by day (%)",
                "Active by night (%)",
                "Active hours per day",
                "Pitch (°)",
                "Roll (°)",
                "Longest still stretch (hours)",
                "Samples",
            ],
            rows=rows,
        ),
        Table(
            key="still",
            # keys rather than words: the page and the report name them from their labels
            columns=["subject", "from", "to", "hours", "samples"],
            rows=still_rows,
        ),
        Table(
            key="coverage",
            columns=[
                "Subject",
                "Samples",
                "Pairs",
                "Usual interval (minutes)",
                "Expected",
                "Share received (%)",
                "Longest silence (hours)",
                "Devices",
            ],
            rows=quality,
        ),
    ]
    if event_rows:
        tables.insert(
            1,
            Table(
                key="event",
                columns=["subject", "figure", "before", "after", "change"],
                rows=event_rows,
            ),
        )
    if comparison_rows:
        tables.insert(
            1,
            Table(
                key="comparison",
                columns=["subject", "figure", "previous", "main", "change"],
                rows=comparison_rows,
            ),
        )
    comparison = {
        str(subject.id): _stored(per_subject[(subject.id, "comparison")])
        for subject in subjects
        if (subject.id, "comparison") in per_subject
    }
    if comparison:
        summary["comparison"] = comparison
    return ResultDocument(
        module="motion",
        method_version=METHOD_VERSION,
        subjects=subjects,
        periods=periods,
        summary=summary,
        tables=tables,
        charts=motion_charts(subjects, main, params.event_at),
        warnings=warnings,
        provenance=Provenance(
            module="motion",
            method_version=METHOD_VERSION,
            subjects=subjects,
            periods=periods,
            parameters=params.model_dump(mode="json"),
            input_count=input_count,
            excluded_count=excluded_count,
            computed_at=datetime.now(UTC),
            sources=[
                "measurements (accelerometer sample of the status message)",
                "device_settings",
                "positions (where the sun is read)",
            ],
        ),
    )


class MotionModule:
    key = "motion"
    label = "Motion"
    version = METHOD_VERSION
    parameters: type[BaseModel] = MotionParameters

    async def check(
        self, session: AsyncSession, project_id: uuid.UUID, params: BaseModel
    ) -> list[str]:
        """What the estimate can already say. The generic estimate counts fixes, and motion has
        nothing to do with fixes, so a period without one sample is refused before a run is
        queued rather than after it returns empty."""
        assert isinstance(params, MotionParameters)
        if not params.entity_ids:
            return []
        keys = [key for source in SOURCES for key in source.metric_keys]
        samples = await session.scalar(
            select(func.count())
            .select_from(Measurement)
            .where(
                Measurement.entity_id.in_(params.entity_ids),
                Measurement.metric_key.in_(keys),
                in_window(Measurement, params.time_from, params.time_to),
                visible(Measurement),
            )
        )
        if not samples:
            return [
                "No accelerometer samples for these subjects in this period. A device sends one "
                "with every status message, so check that the devices reported in the period."
            ]
        return []

    async def run(self, ctx: RunContext, params: BaseModel) -> RunResult:
        assert isinstance(params, MotionParameters)
        session = ctx.session
        rows = (
            await session.execute(
                select(Entity.id, Entity.name, EntityType.label)
                .join(EntityType, EntityType.id == Entity.entity_type_id)
                .where(Entity.id.in_(params.entity_ids), Entity.project_id == ctx.project_id)
                .order_by(Entity.name)
            )
        ).all()
        subjects = [Subject(id=r.id, name=r.name, type=r.label) for r in rows[:MAX_SUBJECTS_MOTION]]
        warnings: list[Warning] = []
        if len(rows) > MAX_SUBJECTS_MOTION:
            warnings.append(
                Warning(
                    code="subjects_capped",
                    text=(
                        f"{len(rows)} subjects were chosen and the first {MAX_SUBJECTS_MOTION} "
                        "by name were used."
                    ),
                )
            )
        zone_name = await session.scalar(
            select(Project.timezone).where(Project.id == ctx.project_id)
        )
        zone = ZoneInfo(zone_name) if zone_name else UTC
        periods = [Period(key="main", time_from=params.time_from, time_to=params.time_to)]
        if params.comparison:
            periods.append(
                Period(
                    key="comparison",
                    time_from=params.comparison.time_from,
                    time_to=params.comparison.time_to,
                )
            )
        gap_s = params.gap_hours * 3600
        source = SOURCES[0]

        per_subject: dict[tuple[uuid.UUID, str], dict[str, Any]] = {}
        input_count = 0
        steps = max(1, len(subjects) * len(periods))
        done = 0
        for period in periods:
            for subject in subjects:
                if await ctx.cancelled():
                    break
                await ctx.progress(int(done * 90 / steps), f"{subject.name} ({period.key})")
                series = await source.load(session, subject.id, period, gap_s)
                input_count += series.rows
                intervals = await status_intervals(session, series.device_ids)
                # one device, one promise; with two the expected count would be a guess
                interval = (
                    intervals.get(series.device_ids[0]) if len(series.device_ids) == 1 else None
                )
                figures = subject_figures(
                    series,
                    period,
                    zone,
                    params,
                    interval,
                    await subject_place(session, subject.id, period),
                    params.event_at if period.key == "main" else None,
                )
                per_subject[(subject.id, period.key)] = figures
                if period.key == "main":
                    warnings.extend(subject_warnings(subject, figures))
                done += 1

        await ctx.progress(95, "writing the result")
        document = build_document(subjects, periods, per_subject, params, warnings, input_count, 0)
        return RunResult(document=document, geometries=[])


__all__ = [
    "MotionModule",
    "MotionParameters",
    "MotionSeries",
    "SnapshotSource",
    "build_document",
    "motion_charts",
    "series_from_samples",
    "subject_figures",
    "subject_warnings",
]
