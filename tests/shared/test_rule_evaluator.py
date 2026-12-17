"""The stateful evaluator with an in-memory data access: edge triggering, cooldown, FOR,
enter and exit, no-data, window aggregates and boolean composition."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from shapely.geometry import Polygon

from shared.rules.evaluator import (
    EntityPoint,
    FeatureGeometry,
    Sample,
    Subject,
    SubjectState,
    evaluate,
    format_title,
    metres_between,
    metres_to_geometry,
)
from shared.rules.schema import RuleDocument, TriggerKind

pytestmark = pytest.mark.asyncio

T0 = datetime(2026, 5, 1, 12, 0, tzinfo=UTC)
PROJECT = uuid.uuid4()
ENTITY = uuid.uuid4()
FENCE = uuid.uuid4()
SUBJECT = Subject(PROJECT, ENTITY, uuid.uuid4())


class Memory:
    def __init__(self) -> None:
        self.values: dict[str, float] = {}
        self.point: tuple[float, float] | None = None
        self.windows: dict[str, float | None] = {}
        self.seen: datetime | None = None
        self.fences = [
            FeatureGeometry(
                FENCE, "Core area", "geofence", Polygon([(0, 0), (1, 0), (1, 1), (0, 1)])
            )
        ]

    async def latest_value(self, subject, metric, before):
        return self.values.get(metric)

    async def latest_point(self, subject, before):
        return (self.point, before) if self.point else None

    async def window(self, subject, metric, aggregate, seconds, at):
        return self.windows.get(f"{aggregate}_{metric}")

    async def features(self, project_id, feature_ids, feature_type):
        return self.fences

    async def last_seen(self, subject, at):
        return self.seen

    async def entity_points(self, project_id, entity_ids, before):
        return [p for p in getattr(self, "others", []) if p.id in entity_ids]


#: The exact edge and one fix, as before decision D489: the tests of the geometry itself.
EXACT = {"margin_m": 0, "confirm_fixes": 1}


def doc(**overrides):
    base = {
        "trigger": {"kind": "measurement", "metric_key": "battery_voltage"},
        "conditions": {"type": "threshold", "metric": "battery_voltage", "op": "<", "value": 3.2},
        "event": {"event_type": "BATTERY_LOW", "title": "{entity} at {value} V"},
    }
    base.update(overrides)
    return RuleDocument.model_validate(base)


def measurement(value: float, minutes: int = 0) -> Sample:
    return Sample(
        time=T0 + timedelta(minutes=minutes),
        kind=TriggerKind.MEASUREMENT,
        values={"battery_voltage": value},
        metric_key="battery_voltage",
    )


async def test_threshold_fires_on_the_edge_only():
    d, state, data = doc(), SubjectState(), Memory()
    assert (await evaluate(d, SUBJECT, measurement(3.5, 0), state, data)).fire is False
    first = await evaluate(d, SUBJECT, measurement(3.1, 1), state, data)
    assert first.fire is True and first.reason == "condition became true"
    assert first.context["value"] == 3.1 and first.context["metric"] == "battery_voltage"
    again = await evaluate(d, SUBJECT, measurement(3.0, 2), state, data)
    assert again.fire is False and again.reason == "still active"
    assert (await evaluate(d, SUBJECT, measurement(3.6, 3), state, data)).fire is False
    assert (await evaluate(d, SUBJECT, measurement(3.0, 4), state, data)).fire is True


async def test_cooldown_reminds_while_active():
    d, state, data = doc(cooldown_seconds=600), SubjectState(), Memory()
    assert (await evaluate(d, SUBJECT, measurement(3.0, 0), state, data)).fire is True
    assert (await evaluate(d, SUBJECT, measurement(3.0, 5), state, data)).fire is False
    reminder = await evaluate(d, SUBJECT, measurement(3.0, 11), state, data)
    assert reminder.fire is True and reminder.reason == "reminder after cooldown"


async def test_for_duration_needs_the_condition_to_hold():
    d, state, data = doc(for_seconds=120), SubjectState(), Memory()
    assert (await evaluate(d, SUBJECT, measurement(3.0, 0), state, data)).fire is False
    assert (await evaluate(d, SUBJECT, measurement(3.0, 1), state, data)).fire is False
    assert (await evaluate(d, SUBJECT, measurement(3.0, 2), state, data)).fire is True
    # a break resets the hold
    assert (await evaluate(d, SUBJECT, measurement(3.5, 3), state, data)).fire is False
    assert (await evaluate(d, SUBJECT, measurement(3.0, 4), state, data)).fire is False
    assert state.holding_since == T0 + timedelta(minutes=4)


async def test_state_round_trips_through_json():
    d, state, data = doc(), SubjectState(), Memory()
    await evaluate(d, SUBJECT, measurement(3.0, 0), state, data)
    restored = SubjectState.from_dict(state.to_dict())
    assert restored.active is True and restored.last_fired_at == T0


def position(x: float, y: float, minutes: int, speed_mps: float | None = None) -> Sample:
    values = {"latitude": y, "longitude": x}
    if speed_mps is not None:
        values["speed_kmh"] = speed_mps * 3.6
    return Sample(
        time=T0 + timedelta(minutes=minutes), kind=TriggerKind.POSITION, values=values, point=(x, y)
    )


async def test_enter_and_exit_fire_on_the_crossing():
    exit_rule = doc(
        trigger={"kind": "position"},
        conditions={"type": "spatial", "relation": "exit", "feature_type": "geofence"},
        event={"event_type": "GEOFENCE_EXIT", "title": "{entity} left {feature}"},
        position_check=EXACT,
    )
    state, data = SubjectState(), Memory()
    # first sample inside: no history, so no transition
    assert (await evaluate(exit_rule, SUBJECT, position(0.5, 0.5, 0), state, data)).fire is False
    assert state.inside == {str(FENCE): True}
    still = await evaluate(exit_rule, SUBJECT, position(0.6, 0.5, 1), state, data)
    assert still.fire is False
    left = await evaluate(exit_rule, SUBJECT, position(2, 2, 2), state, data)
    assert left.fire is True and left.context["feature"] == "Core area"
    assert (await evaluate(exit_rule, SUBJECT, position(3, 3, 3), state, data)).fire is False
    # back in, then out again fires again
    await evaluate(exit_rule, SUBJECT, position(0.5, 0.5, 4), state, data)
    assert (await evaluate(exit_rule, SUBJECT, position(2, 2, 5), state, data)).fire is True


async def test_inside_and_speed_with_for():
    rule = doc(
        trigger={"kind": "position"},
        conditions={
            "all": [
                {"type": "threshold", "metric": "speed_kmh", "op": ">", "value": 40},
                {"type": "spatial", "relation": "inside", "feature_type": "geofence"},
            ]
        },
        for_seconds=30,
        event={"event_type": "SPEED", "title": "{entity} at {value} km/h in {feature}"},
        position_check=EXACT,
    )
    state, data = SubjectState(), Memory()
    fast = 15.0  # 54 km/h
    assert (await evaluate(rule, SUBJECT, position(0.5, 0.5, 0, fast), state, data)).fire is False
    verdict = await evaluate(rule, SUBJECT, position(0.5, 0.6, 1, fast), state, data)
    assert verdict.fire is True and verdict.context["feature"] == "Core area"
    assert round(verdict.context["value"], 1) == 54.0
    # fast but outside: false
    assert (await evaluate(rule, SUBJECT, position(5, 5, 2, fast), state, data)).fire is False


async def test_no_data_on_a_schedule():
    rule = doc(
        trigger={"kind": "schedule", "every_seconds": 300},
        conditions={"type": "no_data", "for_seconds": 3600},
        event={"event_type": "NO_DATA", "title": "{entity} silent"},
    )
    state, data = SubjectState(), Memory()
    tick = Sample(time=T0, kind=TriggerKind.SCHEDULE)
    assert (await evaluate(rule, SUBJECT, tick, state, data)).fire is False  # never seen
    data.seen = T0 - timedelta(minutes=30)
    assert (await evaluate(rule, SUBJECT, tick, state, data)).fire is False
    data.seen = T0 - timedelta(hours=2)
    silent = await evaluate(rule, SUBJECT, tick, state, data)
    assert silent.fire is True and silent.context["values"]["silence_hours"] == 2.0
    later = Sample(time=T0 + timedelta(minutes=5), kind=TriggerKind.SCHEDULE)
    assert (await evaluate(rule, SUBJECT, later, state, data)).fire is False
    data.seen = T0 + timedelta(minutes=4)  # data resumed: the condition clears
    assert (await evaluate(rule, SUBJECT, later, state, data)).condition is False


async def test_window_and_not():
    rule = doc(
        trigger={"kind": "schedule", "every_seconds": 3600},
        conditions={
            "all": [
                {
                    "type": "window",
                    "metric": "activity",
                    "aggregate": "avg",
                    "seconds": 21600,
                    "op": "<",
                    "value": 10,
                },
                {
                    "not": {
                        "type": "threshold",
                        "metric": "battery_voltage",
                        "op": "<",
                        "value": 3.2,
                    }
                },
            ]
        },
        event={"event_type": "IMMOBILE", "title": "{entity} activity {value}"},
    )
    state, data = SubjectState(), Memory()
    tick = Sample(time=T0, kind=TriggerKind.SCHEDULE)
    data.windows["avg_activity"] = 4.0
    data.values["battery_voltage"] = 3.0
    assert (await evaluate(rule, SUBJECT, tick, state, data)).fire is False
    data.values["battery_voltage"] = 3.8
    verdict = await evaluate(rule, SUBJECT, tick, state, data)
    assert verdict.fire is True and verdict.context["values"]["avg_activity"] == 4.0


async def test_missing_data_is_false_and_reported():
    d, state, data = doc(), SubjectState(), Memory()
    sample = Sample(time=T0, kind=TriggerKind.MEASUREMENT, values={}, metric_key="temperature")
    verdict = await evaluate(d, SUBJECT, sample, state, data)
    assert verdict.fire is False and verdict.context["missing"] == ["battery_voltage"]


async def test_format_title_is_forgiving():
    assert (
        format_title("{entity} at {value} V", entity="Rhino 14", value=3.1) == "Rhino 14 at 3.1 V"
    )
    assert format_title("{entity} {unknown}", entity="x") == "x ?"
    assert format_title("{broken", entity="x") == "{broken"


def test_distances_in_metres():
    # one degree of longitude at the equator is about 111 km
    assert round(metres_between((0, 0), (1, 0))) == 111195
    # 0.001 degrees north of the top edge of the square: about 111 m, inside: 0
    assert round(metres_to_geometry((0.5, 1.001), Memory().fences[0].geometry)) == 111
    assert metres_to_geometry((0.5, 0.5), Memory().fences[0].geometry) == 0


async def test_far_from_every_route_and_a_poor_fix_does_not_count():
    """Phase 38 (decision D300): the off-road condition fires outside the distance from every
    route, not inside it; a fix whose accuracy reaches back within the distance is unsure
    (decision D489) and says nothing."""
    rule = doc(
        trigger={"kind": "position"},
        conditions={"type": "far", "meters": 50, "feature_type": "route"},
        event={"event_type": "OFF_ROAD", "title": "{entity} {value} m from {feature}"},
        position_check={"confirm_fixes": 1},
    )
    state, data = SubjectState(), Memory()
    on_road = await evaluate(rule, SUBJECT, position(0.5, 0.5, 0), state, data)
    assert on_road.fire is False and on_road.condition is False
    off_road = await evaluate(rule, SUBJECT, position(0.5, 1.001, 1), state, data)  # 111 m
    assert off_road.fire is True and off_road.context["feature"] == "Core area"
    assert off_road.context["value"] == pytest.approx(111, abs=1)
    poor = position(0.5, 1.001, 2)  # 111 m off, but it could be 89 m either way
    poor.values["accuracy_m"] = 200.0
    state2 = SubjectState()
    assert (await evaluate(rule, SUBJECT, poor, state2, data)).condition is False


async def test_near_a_feature_and_near_another_entity():
    rule = doc(
        trigger={"kind": "position"},
        conditions={"type": "near", "meters": 200, "feature_type": "geofence"},
        event={"event_type": "PROXIMITY", "title": "{entity} within {value} m of {feature}"},
        position_check=EXACT,
    )
    state, data = SubjectState(), Memory()
    far = await evaluate(rule, SUBJECT, position(0.5, 1.01, 0), state, data)  # about 1.1 km
    assert far.fire is False and far.condition is False
    close = await evaluate(rule, SUBJECT, position(0.5, 1.001, 1), state, data)  # about 111 m
    assert close.fire is True and close.context["feature"] == "Core area"
    assert close.context["value"] == pytest.approx(111, abs=1)
    assert close.context["values"]["distance_m"] == close.context["value"]
    # still within: no second firing without a cooldown
    assert (await evaluate(rule, SUBJECT, position(0.5, 1.0005, 2), state, data)).fire is False

    other = uuid.uuid4()
    rule = doc(
        trigger={"kind": "position"},
        conditions={"type": "near", "meters": 500, "entity_ids": [str(other), str(ENTITY)]},
        event={"event_type": "PROXIMITY", "title": "{entity} near {feature}"},
        position_check=EXACT,
    )
    state, data = SubjectState(), Memory()
    data.others = [EntityPoint(other, "Lion 3", (10.0, 10.0), T0)]
    assert (await evaluate(rule, SUBJECT, position(10.02, 10.0, 0), state, data)).fire is False
    verdict = await evaluate(rule, SUBJECT, position(10.003, 10.0, 1), state, data)
    assert verdict.fire is True and verdict.context["feature"] == "Lion 3"


def fix(x: float, y: float, minutes: int, accuracy: float | None) -> Sample:
    sample = position(x, y, minutes)
    if accuracy is not None:
        sample.values["accuracy_m"] = accuracy
    return sample


# about 11 m outside the top edge, 55 m outside, 22 m inside (0.0001 degree is about 11 m)
EDGE_OUT, FAR_OUT, EDGE_IN = (0.5, 1.0001), (0.5, 1.0005), (0.5, 0.9998)


async def test_noise_along_the_edge_changes_nothing_and_an_exit_needs_two_sure_fixes():
    """Decision D489, the default: within the fix's accuracy of the edge a fix is unsure; a
    change counts after two sure fixes in a row; one stray fix outside is forgotten."""
    rule = doc(
        trigger={"kind": "position"},
        conditions={"type": "spatial", "relation": "exit", "feature_type": "geofence"},
        event={"event_type": "GEOFENCE_EXIT", "title": "{entity} left {feature}"},
    )
    state, data = SubjectState(), Memory()
    assert (await evaluate(rule, SUBJECT, fix(0.5, 0.5, 0, 30), state, data)).fire is False
    # 11 m outside with 30 m accuracy, and 22 m inside: unsure, nothing moves
    for minutes, point in enumerate([EDGE_OUT, EDGE_IN, EDGE_OUT], start=1):
        verdict = await evaluate(rule, SUBJECT, fix(*point, minutes, 30), state, data)
        assert verdict.fire is False
        assert verdict.context["values"]["margin_m"] == 30
    assert state.inside == {str(FENCE): True}
    # one sure fix outside, then back in: forgotten
    assert (await evaluate(rule, SUBJECT, fix(*FAR_OUT, 4, 30), state, data)).fire is False
    assert state.pending == {str(FENCE): [False, 1]}
    assert (await evaluate(rule, SUBJECT, fix(0.5, 0.5, 5, 30), state, data)).fire is False
    assert state.pending == {}
    # two sure fixes outside: the exit, on the second
    assert (await evaluate(rule, SUBJECT, fix(*FAR_OUT, 6, 30), state, data)).fire is False
    left = await evaluate(rule, SUBJECT, fix(*FAR_OUT, 7, 30), state, data)
    assert left.fire is True and left.context["feature"] == "Core area"
    assert state.inside == {str(FENCE): False}
    # the state, pending included, survives a round trip through JSON
    assert SubjectState.from_dict(state.to_dict()) == state


async def test_a_fix_without_accuracy_takes_the_fallback_and_a_fixed_margin_wins():
    rule = doc(
        trigger={"kind": "position"},
        conditions={"type": "spatial", "relation": "exit", "feature_type": "geofence"},
        event={"event_type": "GEOFENCE_EXIT", "title": "{entity} left {feature}"},
        position_check={"confirm_fixes": 1},
    )
    state, data = SubjectState(), Memory()
    await evaluate(rule, SUBJECT, fix(0.5, 0.5, 0, None), state, data)
    # 11 m outside, no accuracy: within the fallback of 25 m, unsure
    unsure = await evaluate(rule, SUBJECT, fix(*EDGE_OUT, 1, None), state, data)
    assert unsure.fire is False and unsure.context["values"]["margin_m"] == 25
    fixed = doc(
        trigger={"kind": "position"},
        conditions={"type": "spatial", "relation": "exit", "feature_type": "geofence"},
        event={"event_type": "GEOFENCE_EXIT", "title": "{entity} left {feature}"},
        position_check={"margin_m": 5, "confirm_fixes": 1},
    )
    state = SubjectState()
    await evaluate(fixed, SUBJECT, fix(0.5, 0.5, 0, 30), state, data)
    # a margin of 5 m set on the rule: 11 m outside is sure, whatever the fix's accuracy
    assert (await evaluate(fixed, SUBJECT, fix(*EDGE_OUT, 1, 30), state, data)).fire is True


async def test_near_waits_for_a_sure_fix_within_the_distance():
    rule = doc(
        trigger={"kind": "position"},
        conditions={"type": "near", "meters": 200, "feature_type": "geofence"},
        event={"event_type": "PROXIMITY", "title": "{entity} within {value} m of {feature}"},
    )
    state, data = SubjectState(), Memory()
    assert (await evaluate(rule, SUBJECT, fix(0.5, 1.01, 0, 30), state, data)).condition is False
    # 190 m with 30 m accuracy could be 220 m: unsure
    unsure = await evaluate(rule, SUBJECT, fix(0.5, 1.0017, 1, 30), state, data)
    assert unsure.condition is False
    # 111 m, twice: within, on the second
    assert (await evaluate(rule, SUBJECT, fix(0.5, 1.001, 2, 30), state, data)).fire is False
    assert (await evaluate(rule, SUBJECT, fix(0.5, 1.001, 3, 30), state, data)).fire is True


def test_the_check_is_on_by_default_and_can_be_switched_off():
    rule = doc()
    assert rule.position_check.margin_m is None
    assert rule.position_check.fallback_margin_m == 25
    assert rule.position_check.confirm_fixes == 2
    exact = doc(position_check=EXACT)
    assert (exact.position_check.margin_m, exact.position_check.confirm_fixes) == (0, 1)


async def test_coming_near_an_area_from_outside_is_the_approach_only():
    """Tim, 2026-12-17: a herd living in its zone was always 'near' it (321 reminders a week).
    With `outside_only` a fix inside counts as within the distance and the rule fires on the
    approach from surely beyond it, once; living inside, or walking out into the band, is
    not coming near."""
    rule = doc(
        trigger={"kind": "position"},
        conditions={
            "type": "near",
            "meters": 200,
            "feature_type": "geofence",
            "outside_only": True,
        },
        event={"event_type": "PROXIMITY", "title": "{entity} near {feature}"},
    )
    state, data = SubjectState(), Memory()
    steps = [
        ((0.5, 0.5), False),  # living inside: no history, no approach
        ((0.6, 0.5), False),
        ((0.5, 1.001), False),  # out into the band (111 m): still not coming near
        ((0.5, 1.001), False),
        ((0.5, 1.01), False),  # away, about 1.1 km, twice
        ((0.5, 1.01), False),
        ((0.5, 1.001), False),  # back within 200 m: the first sure fix
        ((0.5, 1.001), True),  # and the second: the approach
        ((0.5, 1.0005), False),  # staying near: no reminder
    ]
    for minutes, ((x, y), fires) in enumerate(steps):
        verdict = await evaluate(rule, SUBJECT, fix(x, y, minutes, 30), state, data)
        assert verdict.fire is fires, (minutes, verdict.reason)
