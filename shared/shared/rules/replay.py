"""Test a rule version against history without side effects (architecture 15.5). Canonical
positions and measurements of the project are replayed in time order through the evaluator with
in-memory state; schedule rules step through time. Bounded: a replay scans at most
`MAX_SAMPLES` rows and returns at most `MAX_EVENTS` would-be events."""

import asyncio
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

from geoalchemy2.shape import to_shape
from sqlalchemy import select, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from shared.curation.effective import (
    device_fix,
    effective_geom,
    effective_number,
    effective_time,
    in_window,
    visible,
)
from shared.models import Device, Entity, EntityCurrentState, EntityType, Measurement, Position
from shared.rules.data import SqlDataAccess
from shared.rules.evaluator import Sample, Subject, SubjectState, evaluate, format_title
from shared.rules.schema import RuleDocument, Scope, TriggerKind

MAX_SAMPLES = 50_000
MAX_EVENTS = 500
MAX_SCHEDULE_STEPS = 5_000


class ReplayTooLarge(ValueError):
    pass


#: How many samples a replay evaluates before it gives the event loop back for a moment.
YIELD_EVERY = 200


@dataclass(slots=True)
class ReplayEvent:
    time: datetime
    subject_key: str
    entity_id: uuid.UUID | None
    device_id: uuid.UUID | None
    title: str
    reason: str
    context: dict[str, Any]


@dataclass(slots=True)
class ReplayResult:
    events: list[ReplayEvent] = field(default_factory=list)
    total: int = 0
    samples: int = 0
    truncated: bool = False


def in_scope(
    scope: Scope,
    entity_id: uuid.UUID | None,
    entity_type: uuid.UUID | frozenset[uuid.UUID] | None,
    device_id: uuid.UUID | None,
) -> bool:
    """Whether the rule applies to the subject. `entity_type` is the entity's type, or its
    lineage (the type and its parent), so a rule scoped to Vehicles takes every car and
    4x4 of the project (phase 37): a sub-type is one of its type."""
    if not (scope.entity_ids or scope.entity_type_ids or scope.device_ids):
        return True
    types = frozenset({entity_type}) if isinstance(entity_type, uuid.UUID) else (entity_type or ())
    return (
        (entity_id is not None and entity_id in scope.entity_ids)
        or any(t in scope.entity_type_ids for t in types)
        or (device_id is not None and device_id in scope.device_ids)
    )


def position_values(
    speed_mps: float | None,
    altitude_m: float | None,
    lon: float,
    lat: float,
    accuracy_m: float | None = None,
) -> dict[str, float]:
    """The metrics a fix carries without a lookup. The accuracy is not a metric a rule compares,
    but the far condition reads it (phase 38): a fix that could itself lie beside the road by
    more than the distance says nothing about leaving it."""
    values: dict[str, float] = {"latitude": lat, "longitude": lon}
    if speed_mps is not None:
        values["speed_mps"] = speed_mps
        values["speed_kmh"] = speed_mps * 3.6
    if altitude_m is not None:
        values["altitude_m"] = altitude_m
    if accuracy_m is not None:
        values["accuracy_m"] = accuracy_m
    return values


def _lineage(type_id: uuid.UUID, parent_id: uuid.UUID | None) -> frozenset[uuid.UUID]:
    return frozenset({type_id, parent_id}) if parent_id else frozenset({type_id})


async def entity_types(
    session: AsyncSession, project_id: uuid.UUID
) -> dict[uuid.UUID, frozenset[uuid.UUID]]:
    """Every entity of the project to its type and the type's parent, for `in_scope`."""
    rows = await session.execute(
        select(Entity.id, Entity.entity_type_id, EntityType.parent_id)
        .join(EntityType, EntityType.id == Entity.entity_type_id)
        .where(Entity.project_id == project_id)
    )
    return {row[0]: _lineage(row[1], row[2]) for row in rows}


async def type_lineage(
    session: AsyncSession, entity_id: uuid.UUID | None
) -> frozenset[uuid.UUID] | None:
    """One entity's type and the type's parent, for `in_scope`; None without an entity."""
    if entity_id is None:
        return None
    row = (
        await session.execute(
            select(Entity.entity_type_id, EntityType.parent_id)
            .join(EntityType, EntityType.id == Entity.entity_type_id)
            .where(Entity.id == entity_id)
        )
    ).first()
    return _lineage(row[0], row[1]) if row else None


async def _names(
    session: AsyncSession, entity_id: uuid.UUID | None, device_id: uuid.UUID | None
) -> tuple[str | None, str | None]:
    entity = await session.get(Entity, entity_id) if entity_id else None
    device = await session.get(Device, device_id) if device_id else None
    return (entity.name if entity else None, device.name if device else None)


async def replay(
    session: AsyncSession,
    project_id: uuid.UUID,
    doc: RuleDocument,
    time_from: datetime,
    time_to: datetime,
    *,
    rule_name: str = "rule",
) -> ReplayResult:
    if time_to <= time_from:
        raise ReplayTooLarge("`to` must be after `from`")
    data = SqlDataAccess(session, historical=True)
    types = await entity_types(session, project_id)
    states: dict[str, SubjectState] = {}
    result = ReplayResult()
    names: dict[str, tuple[str | None, str | None]] = {}
    seen = [0]

    async def run(subject: Subject, sample: Sample) -> None:
        # a replay is seconds of work in the API's one event loop: give the loop back every so
        # often so the other requests (a map's buffer, another user's page) are not held up
        # behind it (2026-12-17)
        seen[0] += 1
        if seen[0] % YIELD_EVERY == 0:
            await asyncio.sleep(0)
        state = states.setdefault(subject.key, SubjectState())
        verdict = await evaluate(doc, subject, sample, state, data)
        if not verdict.fire:
            return
        result.total += 1
        if len(result.events) >= MAX_EVENTS:
            result.truncated = True
            return
        if subject.key not in names:
            names[subject.key] = await _names(session, subject.entity_id, subject.device_id)
        entity_name, device_name = names[subject.key]
        title = format_title(
            doc.event.title,
            entity=entity_name or device_name,
            device=device_name,
            feature=verdict.context.get("feature"),
            metric=verdict.context.get("metric"),
            value=verdict.context.get("value"),
            rule=rule_name,
        )
        result.events.append(
            ReplayEvent(
                time=sample.time,
                subject_key=subject.key,
                entity_id=subject.entity_id,
                device_id=subject.device_id,
                title=title,
                reason=verdict.reason,
                context=verdict.context,
            )
        )

    if doc.trigger.kind is TriggerKind.SCHEDULE:
        step = timedelta(seconds=doc.trigger.every_seconds)
        steps = int((time_to - time_from) / step)
        if steps > MAX_SCHEDULE_STEPS:
            raise ReplayTooLarge(
                f"{steps} schedule steps exceed {MAX_SCHEDULE_STEPS}; shorten the range"
            )
        subjects = await schedule_subjects(session, project_id, doc.scope, types)
        at = time_from
        while at <= time_to:
            for subject in subjects:
                result.samples += 1
                await run(subject, Sample(time=at, kind=TriggerKind.SCHEDULE))
            at += step
        return result

    if doc.trigger.kind is TriggerKind.POSITION:
        statement = (
            select(
                effective_time(Position),
                Position.entity_id,
                Position.device_id,
                effective_geom(),
                Position.speed_mps,
                Position.altitude_m,
                Position.source_event_id,
                Position.accuracy_m,
            )
            .where(
                Position.project_id == project_id,
                in_window(Position, time_from, time_to),
                visible(Position),
                device_fix(),
            )
            .order_by(effective_time(Position))
            .limit(MAX_SAMPLES + 1)
        )
        rows = (await session.execute(statement)).all()
        if len(rows) > MAX_SAMPLES:
            raise ReplayTooLarge(f"more than {MAX_SAMPLES} positions in range; shorten it")
        for time, entity_id, device_id, geom, speed, altitude, source_event_id, accuracy in rows:
            if not in_scope(doc.scope, entity_id, types.get(entity_id), device_id):
                continue
            point = to_shape(geom)
            result.samples += 1
            await run(
                Subject(project_id, entity_id, device_id),
                Sample(
                    time=time,
                    kind=TriggerKind.POSITION,
                    values=position_values(speed, altitude, point.x, point.y, accuracy),
                    point=(point.x, point.y),
                    source_event_id=source_event_id,
                ),
            )
        return result

    if doc.trigger.kind is TriggerKind.MEASUREMENT:
        statement = (
            select(
                effective_time(Measurement),
                Measurement.entity_id,
                Measurement.device_id,
                Measurement.metric_key,
                effective_number(),
                Measurement.source_event_id,
            )
            .where(
                Measurement.project_id == project_id,
                in_window(Measurement, time_from, time_to),
                visible(Measurement),
            )
            .order_by(effective_time(Measurement))
            .limit(MAX_SAMPLES + 1)
        )
        if doc.trigger.metric_key:
            statement = statement.where(Measurement.metric_key == doc.trigger.metric_key)
        rows = (await session.execute(statement)).all()
        if len(rows) > MAX_SAMPLES:
            raise ReplayTooLarge(f"more than {MAX_SAMPLES} measurements in range; shorten it")
        for time, entity_id, device_id, metric_key, val, source_event_id in rows:
            if val is None or not in_scope(doc.scope, entity_id, types.get(entity_id), device_id):
                continue
            result.samples += 1
            await run(
                Subject(project_id, entity_id, device_id),
                Sample(
                    time=time,
                    kind=TriggerKind.MEASUREMENT,
                    values={metric_key: float(val)},
                    metric_key=metric_key,
                    source_event_id=source_event_id,
                ),
            )
        return result

    raise ReplayTooLarge(f"replay does not support {doc.trigger.kind} triggers")


async def schedule_subjects(
    session: AsyncSession,
    project_id: uuid.UUID,
    scope: Scope,
    types: dict[uuid.UUID, frozenset[uuid.UUID]],
) -> list[Subject]:
    """Subjects a schedule rule evaluates: the project's entities (with their current device),
    plus devices named in the scope."""
    subjects: list[Subject] = []
    rows = await session.execute(
        select(Entity.id, EntityCurrentState.device_id)
        .outerjoin(EntityCurrentState, EntityCurrentState.entity_id == Entity.id)
        .where(Entity.project_id == project_id, Entity.status == "active")
        .limit(5_000)
    )
    for entity_id, device_id in rows:
        if in_scope(scope, entity_id, types.get(entity_id), None):
            subjects.append(Subject(project_id, entity_id, device_id))
    for device_id in scope.device_ids:
        subjects.append(Subject(project_id, None, device_id))
    return subjects


__all__ = [
    "MAX_EVENTS",
    "MAX_SAMPLES",
    "ReplayEvent",
    "ReplayResult",
    "ReplayTooLarge",
    "in_scope",
    "position_values",
    "replay",
    "schedule_subjects",
    "type_lineage",
    "union_all",
]
