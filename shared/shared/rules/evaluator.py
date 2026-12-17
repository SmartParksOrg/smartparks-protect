"""The stateful rule evaluator (architecture 15).

`evaluate` takes a rule document, the subject (entity or device), the sample that triggered the
evaluation, the subject's stored state and a `DataAccess` for history, and answers whether the
rule fires now. It is pure apart from the data access, so the rules service, the replay runner
and the tests share it.

Firing semantics:
- The condition tree is evaluated for the sample. A FOR duration makes the condition count only
  once it has held continuously (as seen by the samples) for that long.
- Firing is edge-triggered: the rule fires when the condition becomes true. While it stays true
  it fires again only after `cooldown_seconds` (a reminder), never on every sample. ENTER and
  EXIT are true for the transition sample only, so they fire once per crossing.
- The state remembers whether the condition is active, since when it holds, when the rule last
  fired and which features the subject was inside of (needed for ENTER and EXIT).
- A position is judged with a margin (decision D489, `PositionCheck`): within the fix's own
  accuracy of a feature's edge, or of a near or far distance, it is unsure and changes nothing;
  a change of side counts after `confirm_fixes` sure fixes in a row. The confirmed side per
  feature or distance is in `inside`, a change on its way in `pending`.
"""

import json
import math
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Protocol

import numpy as np
import shapely
from shapely.geometry import Point
from shapely.geometry.base import BaseGeometry

from shared.geodesy import metres_between
from shared.rules.schema import (
    AllOf,
    AnyOf,
    FarCondition,
    NearCondition,
    NoDataCondition,
    NotOf,
    ReservedCondition,
    RuleDocument,
    SpatialCondition,
    ThresholdCondition,
    TriggerKind,
    WindowCondition,
)


class RuleNotSupported(Exception):
    """A reserved condition type reached the evaluator."""


@dataclass(frozen=True, slots=True)
class Subject:
    project_id: uuid.UUID
    entity_id: uuid.UUID | None
    device_id: uuid.UUID | None

    @property
    def key(self) -> str:
        if self.entity_id is not None:
            return f"entity:{self.entity_id}"
        return f"device:{self.device_id}"


@dataclass(slots=True)
class Sample:
    """What triggered the evaluation. `values` holds the metrics known without a lookup: the
    triggering measurement, or the derived metrics of a position."""

    time: datetime
    kind: TriggerKind
    values: dict[str, float] = field(default_factory=dict)
    point: tuple[float, float] | None = None
    metric_key: str | None = None
    source_event_id: int | None = None
    source_event_ingested_at: datetime | None = None
    age_seconds: float = 0.0


@dataclass(slots=True)
class EntityPoint:
    """Another entity's latest position, for the proximity condition."""

    id: uuid.UUID
    name: str
    point: tuple[float, float]
    time: datetime


def metres_to_geometry(point: tuple[float, float], geometry: BaseGeometry) -> float:
    """Distance in metres from a (lon, lat) point to a geometry: the geometry is projected onto
    a local flat plane around the point (metres east and north), exact enough within the tens of
    kilometres a proximity rule spans; a point inside a polygon is at distance 0. The projection
    runs on all coordinates at once (`shapely.transform`); the per-coordinate `shapely.ops`
    transform took 3.4 of a replay's 4.5 seconds on a week of Grazelands fixes (2026-12-17)."""
    lon0, lat0 = point
    scale = np.array([111_320.0 * math.cos(math.radians(lat0)), 110_574.0])
    origin = np.array([lon0, lat0])
    local = shapely.transform(geometry, lambda xy: (xy - origin) * scale)
    return float(local.distance(Point(0.0, 0.0)))


@dataclass(slots=True)
class FeatureGeometry:
    id: uuid.UUID
    name: str
    feature_type: str
    geometry: BaseGeometry


class DataAccess(Protocol):
    async def entity_points(
        self, project_id: uuid.UUID, entity_ids: list[uuid.UUID], before: datetime
    ) -> list[EntityPoint]: ...

    async def latest_value(
        self, subject: Subject, metric: str, before: datetime
    ) -> float | None: ...

    async def latest_point(
        self, subject: Subject, before: datetime
    ) -> tuple[tuple[float, float], datetime] | None: ...

    async def window(
        self, subject: Subject, metric: str, aggregate: str, seconds: int, at: datetime
    ) -> float | None: ...

    async def features(
        self, project_id: uuid.UUID, feature_ids: list[uuid.UUID], feature_type: str | None
    ) -> list[FeatureGeometry]: ...

    async def last_seen(self, subject: Subject, at: datetime) -> datetime | None: ...


@dataclass(slots=True)
class SubjectState:
    active: bool = False
    holding_since: datetime | None = None
    last_fired_at: datetime | None = None
    inside: dict[str, bool] = field(default_factory=dict)
    #: A change of side on its way (decision D489): the side seen and in how many sure fixes
    #: in a row, per feature or distance condition.
    pending: dict[str, list[Any]] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "active": self.active,
            "holding_since": self.holding_since.isoformat() if self.holding_since else None,
            "last_fired_at": self.last_fired_at.isoformat() if self.last_fired_at else None,
            "inside": self.inside,
            "pending": self.pending,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any] | None) -> "SubjectState":
        data = data or {}
        return cls(
            active=bool(data.get("active", False)),
            holding_since=_parse(data.get("holding_since")),
            last_fired_at=_parse(data.get("last_fired_at")),
            inside=dict(data.get("inside") or {}),
            pending=dict(data.get("pending") or {}),
        )


def _parse(value: str | None) -> datetime | None:
    return datetime.fromisoformat(value) if value else None


@dataclass(slots=True)
class Verdict:
    fire: bool
    condition: bool
    reason: str
    context: dict[str, Any]
    point: tuple[float, float] | None


@dataclass(slots=True)
class _Eval:
    doc: RuleDocument
    subject: Subject
    sample: Sample
    state: SubjectState
    data: DataAccess
    values: dict[str, Any] = field(default_factory=dict)
    inside_now: dict[str, bool] = field(default_factory=dict)
    pending_now: dict[str, list[Any] | None] = field(default_factory=dict)
    #: The judgement of each feature or distance in this sample, (before, after), so two
    #: conditions on one feature count a fix once.
    judged: dict[str, tuple[bool | None, bool | None]] = field(default_factory=dict)
    feature: str | None = None
    metric: str | None = None
    value: float | None = None
    point: tuple[float, float] | None = None
    missing: list[str] = field(default_factory=list)


def compare(op: str, left: float, right: float) -> bool:
    if op == "<":
        return left < right
    if op == "<=":
        return left <= right
    if op == ">":
        return left > right
    if op == ">=":
        return left >= right
    if op == "==":
        return left == right
    if op == "!=":
        return left != right
    raise ValueError(f"unknown operator {op!r}")


async def _point(e: _Eval) -> tuple[float, float] | None:
    if e.point is not None:
        return e.point
    if e.sample.point is not None:
        e.point = e.sample.point
        return e.point
    latest = await e.data.latest_point(e.subject, e.sample.time)
    if latest is not None:
        e.point = latest[0]
    return e.point


def _margin(e: _Eval) -> float:
    """The margin a fix is judged with (decision D489): the rule's own, else the fix's
    accuracy, else the fallback for a fix that reports none."""
    check = e.doc.position_check
    if check.margin_m is not None:
        margin = check.margin_m
    else:
        accuracy = e.sample.values.get("accuracy_m")
        margin = float(accuracy) if accuracy is not None else check.fallback_margin_m
    e.values["margin_m"] = round(margin, 1)
    return margin


def _judge(e: _Eval, key: str, seen: bool | None) -> tuple[bool | None, bool | None]:
    """The confirmed side of `key` before and after this fix. `seen` is the side the fix is
    sure of, or None when it is not. The first sure fix sets the side without a change; after
    that a change needs `confirm_fixes` sure fixes on the other side in a row."""
    if key in e.judged:
        return e.judged[key]
    before = e.state.inside.get(key)
    after = before
    waiting = e.state.pending.get(key)
    pending: list[Any] | None = None
    if seen is not None:
        if before is None:
            after = seen
        elif seen != before:
            count = int(waiting[1]) + 1 if waiting and waiting[0] == seen else 1
            if count >= e.doc.position_check.confirm_fixes:
                after = seen
            else:
                pending = [seen, count]
    if after is not None:
        e.inside_now[key] = after
    e.pending_now[key] = pending
    e.judged[key] = (before, after)
    return before, after


def _distance_key(cond: Any) -> str:
    """A near or far condition's own key in the state: the same condition, the same key."""
    return f"{cond.type}:" + json.dumps(cond.model_dump(mode="json"), sort_keys=True)


def _sure(distance: float, limit: float, margin: float) -> bool | None:
    """Whether a fix is surely within `limit` (True), surely beyond it (False), or unsure."""
    if distance + margin <= limit:
        return True
    if distance - margin > limit:
        return False
    return None


async def _leaf(cond: Any, e: _Eval) -> bool:
    if isinstance(cond, ThresholdCondition):
        value = e.sample.values.get(cond.metric)
        if value is None:
            value = await e.data.latest_value(e.subject, cond.metric, e.sample.time)
        if value is None:
            e.missing.append(cond.metric)
            return False
        e.values[cond.metric] = value
        if e.metric is None:
            e.metric, e.value = cond.metric, value
        return compare(cond.op, value, cond.value)

    if isinstance(cond, SpatialCondition):
        point = await _point(e)
        if point is None:
            e.missing.append("position")
            return False
        features = await e.data.features(e.subject.project_id, cond.feature_ids, cond.feature_type)
        if not features:
            e.missing.append("features")
            return False
        location = Point(point[0], point[1])
        margin = _margin(e)
        sides: dict[str, tuple[bool | None, bool | None]] = {}
        for f in features:
            within = bool(f.geometry.covers(location))
            # an area's edge is its boundary; a line or a point has no inside
            polygonal = f.geometry.geom_type in ("Polygon", "MultiPolygon")
            edge = metres_to_geometry(point, f.geometry.boundary if polygonal else f.geometry)
            seen = None if polygonal and margin > 0 and edge < margin else within
            sides[str(f.id)] = _judge(e, str(f.id), seen)
        if cond.relation == "inside":
            hits = [f for f in features if sides[str(f.id)][1] is True]
        elif cond.relation == "outside":
            hits = [] if any(after is True for _, after in sides.values()) else list(features)
        elif cond.relation == "enter":
            hits = [f for f in features if sides[str(f.id)] == (False, True)]
        else:  # exit
            hits = [f for f in features if sides[str(f.id)] == (True, False)]
        if hits:
            e.feature = hits[0].name
            e.values["features"] = [f.name for f in hits]
        return bool(hits)

    if isinstance(cond, NearCondition):
        point = await _point(e)
        if point is None:
            e.missing.append("position")
            return False
        nearest: tuple[float, str] | None = None
        # with `outside_only` (Tim, 2026-12-17) a fix inside an area counts as within the
        # distance for the state, and the condition is the approach: from surely beyond the
        # distance to within it. A herd living in its zone, or walking out of it into the band,
        # is not "coming near"; a fix within the margin of the area's edge is unsure.
        inside: bool | None = False
        margin = _margin(e)
        area_name: str | None = None
        if cond.feature_ids or cond.feature_type is not None:
            for f in await e.data.features(
                e.subject.project_id, cond.feature_ids, cond.feature_type
            ):
                if (
                    cond.outside_only
                    and f.geometry.geom_type in ("Polygon", "MultiPolygon")
                    and f.geometry.covers(Point(point[0], point[1]))
                ):
                    area_name = f.name
                    depth = metres_to_geometry(point, f.geometry.boundary)
                    if depth >= margin:
                        inside = True
                    elif inside is False:
                        inside = None
                    continue
                d = metres_to_geometry(point, f.geometry)
                if nearest is None or d < nearest[0]:
                    nearest = (d, f.name)
        if cond.entity_ids:
            for other in await e.data.entity_points(
                e.subject.project_id,
                [i for i in cond.entity_ids if i != e.subject.entity_id],
                e.sample.time,
            ):
                d = metres_between(point, other.point)
                if nearest is None or d < nearest[0]:
                    nearest = (d, other.name)
        if nearest is None and inside is False:
            e.missing.append("targets")
            return False
        if nearest is not None:
            distance = round(nearest[0], 1)
            e.values["distance_m"] = distance
            if e.metric is None:
                e.metric, e.value = "distance_m", distance
        if inside is True:
            sure_near: bool | None = True
        elif inside is None or nearest is None:
            sure_near = None
        else:
            sure_near = _sure(nearest[0], cond.meters, margin)
        before, near = _judge(e, _distance_key(cond), sure_near)
        if cond.outside_only:
            approached = before is False and near is True
            if approached:
                e.feature = nearest[1] if nearest is not None else area_name
            return approached
        if near is True and nearest is not None:
            e.feature = nearest[1]
            return True
        return False

    if isinstance(cond, FarCondition):
        point = await _point(e)
        if point is None:
            e.missing.append("position")
            return False
        nearest_far: tuple[float, str] | None = None
        for f in await e.data.features(e.subject.project_id, cond.feature_ids, cond.feature_type):
            d = metres_to_geometry(point, f.geometry)
            if nearest_far is None or d < nearest_far[0]:
                nearest_far = (d, f.name)
        if nearest_far is None:
            e.missing.append("targets")
            return False
        distance = round(nearest_far[0], 1)
        e.values["distance_m"] = distance
        if e.metric is None:
            e.metric, e.value = "distance_m", distance
        e.feature = nearest_far[1]
        # far is "surely not within": a fix as likely beside the road as off it says nothing
        close = _sure(nearest_far[0], cond.meters, _margin(e))
        _, on_the_line = _judge(e, _distance_key(cond), close)
        return on_the_line is False

    if isinstance(cond, NoDataCondition):
        last = await e.data.last_seen(e.subject, e.sample.time)
        if last is None:
            return False  # never reported is not "stopped reporting"
        gap = (e.sample.time - last).total_seconds()
        e.values["silence_hours"] = round(gap / 3600, 1)
        e.values["last_seen"] = last.isoformat()
        return gap >= cond.for_seconds

    if isinstance(cond, WindowCondition):
        value = await e.data.window(
            e.subject, cond.metric, cond.aggregate, cond.seconds, e.sample.time
        )
        if value is None:
            if cond.aggregate != "count":
                e.missing.append(f"{cond.aggregate}({cond.metric})")
                return False
            value = 0.0
        key = f"{cond.aggregate}_{cond.metric}"
        e.values[key] = value
        if e.metric is None:
            e.metric, e.value = cond.metric, value
        return compare(cond.op, value, cond.value)

    if isinstance(cond, ReservedCondition):
        raise RuleNotSupported(f"condition type {cond.type!r} is not implemented yet")
    raise RuleNotSupported(f"unknown condition {type(cond).__name__}")


async def _tree(cond: Any, e: _Eval) -> bool:
    if isinstance(cond, AllOf):
        result = True
        for child in cond.all:  # evaluate every branch so spatial state stays complete
            if not await _tree(child, e):
                result = False
        return result
    if isinstance(cond, AnyOf):
        result = False
        for child in cond.any:
            if await _tree(child, e):
                result = True
        return result
    if isinstance(cond, NotOf):
        return not await _tree(cond.not_, e)
    return await _leaf(cond, e)


async def evaluate(
    doc: RuleDocument,
    subject: Subject,
    sample: Sample,
    state: SubjectState,
    data: DataAccess,
) -> Verdict:
    """Evaluate one sample. Mutates `state`; the caller persists it."""
    e = _Eval(doc=doc, subject=subject, sample=sample, state=state, data=data)
    condition = await _tree(doc.conditions, e)
    if e.inside_now:
        state.inside = {**state.inside, **e.inside_now}
    for key, waiting in e.pending_now.items():
        if waiting is None:
            state.pending.pop(key, None)
        else:
            state.pending[key] = waiting

    if condition:
        if state.holding_since is None or sample.time < state.holding_since:
            state.holding_since = sample.time
        held = (sample.time - state.holding_since).total_seconds() >= doc.for_seconds
    else:
        state.holding_since = None
        held = False

    fire = False
    reason = "condition false" if not condition else "holding"
    if held:
        if not state.active:
            fire, reason = True, "condition became true"
        elif (
            doc.cooldown_seconds
            and state.last_fired_at is not None
            and (sample.time - state.last_fired_at).total_seconds() >= doc.cooldown_seconds
        ):
            fire, reason = True, "reminder after cooldown"
        else:
            reason = "still active"
        state.active = True
    else:
        state.active = False
    if fire:
        state.last_fired_at = sample.time

    context: dict[str, Any] = {
        "values": e.values,
        "trigger": sample.kind.value,
        "metric": e.metric or sample.metric_key,
        "value": e.value,
        "feature": e.feature,
    }
    if e.missing:
        context["missing"] = e.missing
    return Verdict(fire=fire, condition=condition, reason=reason, context=context, point=e.point)


class _Safe(dict[str, Any]):
    def __missing__(self, key: str) -> str:
        return "?"


def format_title(template: str, **fields: Any) -> str:
    """`{entity}`, `{device}`, `{feature}`, `{metric}`, `{value}`, `{rule}`; unknown placeholders
    render as `?` instead of raising, a rule must never fail on its title."""
    values = {k: _format_value(v) for k, v in fields.items()}
    try:
        return template.format_map(_Safe(values))
    except (ValueError, IndexError, KeyError):
        return template


def _format_value(value: Any) -> str:
    if value is None:
        return "?"
    if isinstance(value, float):
        return f"{value:.2f}".rstrip("0").rstrip(".")
    return str(value)
