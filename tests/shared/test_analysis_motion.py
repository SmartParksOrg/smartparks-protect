"""The motion primitives and the module's figures (phase 51, decisions D435 to D438) on
hand-made samples, so every figure is checked without a database. The module's own path through
the API is `tests/api/test_analysis_motion_run.py`.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import numpy as np
import pytest

from shared.analysis.base import Period, Subject
from shared.analysis.modules.motion import (
    MotionParameters,
    build_document,
    series_from_samples,
    subject_figures,
    subject_warnings,
)
from shared.analysis.primitives.motion import (
    active,
    actogram,
    changes,
    g_deviation,
    posture,
    posture_change,
    still_stretches,
)

HOUR = 3600.0
GAP = 4 * HOUR
T0 = datetime(2026, 6, 1, tzinfo=UTC)
FLAT = (0.0, 0.0, 9.81)
ON_ITS_SIDE = (0.0, 9.81, 0.0)
NOSE_UP = (9.81, 0.0, 0.0)


def _arrays(vectors: list[tuple[float, float, float]], step: float = HOUR):
    times = np.arange(len(vectors), dtype=float) * step
    return np.array(vectors, dtype=float), times, np.zeros(len(vectors), dtype=int)


def test_the_change_is_the_length_of_the_difference_and_the_first_sample_has_none() -> None:
    vectors, times, devices = _arrays([FLAT, FLAT, (3.0, 4.0, 9.81)])
    out = changes(vectors, times, devices, GAP)
    assert np.isnan(out[0])
    assert out[1] == 0.0
    assert out[2] == pytest.approx(5.0)


def test_a_silence_or_another_device_is_no_pair() -> None:
    vectors = np.array([FLAT, NOSE_UP, FLAT, NOSE_UP], dtype=float)
    times = np.array([0.0, HOUR, HOUR + GAP + 1, 2 * HOUR + GAP + 1])
    devices = np.array([0, 0, 0, 1])
    out = changes(vectors, times, devices, GAP)
    assert np.isfinite(out[1])
    assert np.isnan(out[2])  # the silence
    assert np.isnan(out[3])  # the new device, which hangs its own way


def test_active_is_one_clear_change_or_the_second_of_two_moderate_ones() -> None:
    change = np.array([np.nan, 0.8, 1.5, 0.0, 1.5, 1.6, 2.5, np.nan, 1.5])
    assert list(active(change)) == [False, False, False, False, False, True, True, False, False]


def test_posture_reads_where_gravity_points() -> None:
    pitch, roll = posture(np.array([FLAT, NOSE_UP, ON_ITS_SIDE], dtype=float))
    assert pitch[0] == pytest.approx(0.0) and roll[0] == pytest.approx(0.0)
    assert pitch[1] == pytest.approx(90.0)
    assert roll[2] == pytest.approx(90.0)


def test_the_posture_change_is_the_angle_between_two_samples() -> None:
    vectors, times, devices = _arrays([FLAT, NOSE_UP, NOSE_UP])
    turn = posture_change(vectors, changes(vectors, times, devices, GAP))
    assert np.isnan(turn[0])
    assert turn[1] == pytest.approx(90.0)
    assert turn[2] == pytest.approx(0.0)


def test_a_device_at_rest_sits_at_one_g() -> None:
    out = g_deviation(np.array([FLAT, (0.0, 0.0, 12.81)], dtype=float))
    assert out[0] == pytest.approx(0.0)
    assert out[1] == pytest.approx(3.0)


def test_a_still_stretch_runs_from_the_sample_before_it_and_ends_at_motion_or_silence() -> None:
    # still for five hours, a jump, still for two, a silence, still for three
    vectors = [FLAT] * 6 + [NOSE_UP] + [NOSE_UP] * 2
    array, times, devices = _arrays(vectors)
    late = np.array([20, 21, 22, 23], dtype=float) * HOUR
    array = np.vstack([array, np.array([FLAT] * 4)])
    times = np.concatenate([times, late])
    devices = np.zeros(times.size, dtype=int)
    change = changes(array, times, devices, GAP)
    stretches = still_stretches(times, change, active(change), 3 * HOUR)
    assert [(s.start_s / HOUR, s.end_s / HOUR) for s in stretches] == [(0.0, 5.0), (20.0, 23.0)]
    assert stretches[0].samples == 5
    # the two hours after the jump are under the minimum
    assert all(s.hours >= 3 for s in stretches)


def test_the_actogram_is_a_row_of_24_per_date_with_nothing_where_nothing_was_read() -> None:
    days = np.array([10, 10, 12])
    hours = np.array([3, 3, 22])
    grid = actogram(days, hours, np.array([1.0, 3.0, 5.0]))
    assert grid is not None
    first, rows = grid
    assert first == 10 and len(rows) == 3 and all(len(row) == 24 for row in rows)
    assert rows[0][3] == 2.0
    assert rows[1] == [None] * 24
    assert rows[2][22] == 5.0
    assert actogram(days, hours, np.array([np.nan] * 3)) is None


def _week(still_days: int = 0):
    """A sample an hour for a week: quiet at night, a new posture every hour by day. The first
    `still_days` the device lies flat."""
    times, vectors = [], []
    for hour in range(7 * 24):
        at = T0 + timedelta(hours=hour)
        times.append(at.timestamp())
        by_day = 6 <= at.hour < 18 and hour >= still_days * 24
        vectors.append((NOSE_UP if hour % 2 else ON_ITS_SIDE) if by_day else FLAT)
    return times, vectors


def _figures(still_days: int = 0, **extra):
    times, vectors = _week(still_days)
    device = uuid.uuid4()
    period = Period(time_from=T0, time_to=T0 + timedelta(days=7))
    params = MotionParameters(time_from=period.time_from, time_to=period.time_to, **extra)
    series = series_from_samples(times, vectors, [device] * len(times), GAP, rows=3 * len(times))
    return (
        subject_figures(series, period, UTC, params, 3600.0, None, params.event_at),
        params,
        period,
    )


def test_a_week_of_samples_reads_as_coverage_then_day_against_night() -> None:
    figures, _, _ = _figures()
    seen = figures["coverage"]
    assert seen["samples"] == 168 and seen["pairs"] == 167
    assert seen["interval_minutes"] == 60.0
    assert seen["expected"] == 168 and seen["received_share"] == 1.0
    assert figures["source"] == "snapshots"
    # twelve of the 24 hours change posture: the first of a day is one clear change as well
    assert figures["parts"]["day"]["active_share"] == 100.0
    assert figures["parts"]["night"]["active_share"] < 10.0
    assert figures["active_hours_per_day"] == pytest.approx(12.5, abs=0.6)
    # the nights are the still stretches: 18:00 to 06:00, the last sample of the day to the last
    # quiet one of the night
    assert figures["still"]["longest_hours"] == pytest.approx(11.0, abs=1.0)
    assert len(figures["rhythm"]) == 24 and len(figures["daily"]) == 7
    assert len(figures["actogram"]["rows"]) == 7


def test_an_event_splits_the_figures_and_a_device_that_lay_still_says_so() -> None:
    event = T0 + timedelta(days=3)
    figures, _, _ = _figures(still_days=3, event_at=event)
    assert figures["event"]["before"]["active_share"] == 0.0
    assert figures["event"]["after"]["active_share"] > 40.0
    assert figures["event"]["difference"]["mean"] > 0
    assert figures["still"]["longest_hours"] >= 72

    never, _, _ = _figures(still_days=7)
    subject = Subject(id=uuid.uuid4(), name="Hooglander 3")
    codes = {w.code for w in subject_warnings(subject, never)}
    assert "never_moved" in codes and "day_night_by_the_clock" in codes


def test_the_document_holds_the_tables_and_the_charts_and_keeps_the_hours_out_of_the_summary():
    event = T0 + timedelta(days=3)
    figures, params, period = _figures(still_days=3, event_at=event)
    subject = Subject(id=uuid.uuid4(), name="Hooglander 3")
    document = build_document(
        [subject], [period], {(subject.id, "main"): figures}, params, [], 504, 0
    )
    assert [t.key for t in document.tables] == ["motion", "event", "still", "coverage"]
    charts = {c.key: c for c in document.charts}
    assert set(charts) == {
        "rhythm_activity",
        "rhythm_active",
        "parts_activity",
        "parts_active",
        "daily_activity",
        "daily_active",
        "daily_posture",
        "actogram",
    }
    grid = charts["actogram"].series[0]
    assert charts["actogram"].kind == "heat"
    assert len(grid["x"]) == 24 and grid["y"][0] == "2026-06-01" and len(grid["rows"]) == 7
    assert charts["daily_activity"].marks[0]["label"] == "event_at"
    stored = document.summary["subjects"][str(subject.id)]
    assert "rhythm" not in stored and "actogram" not in stored and "still" in stored
    assert document.summary["settings"]["still_hours"] == 6


def test_no_samples_is_a_warning_and_not_an_error() -> None:
    period = Period(time_from=T0, time_to=T0 + timedelta(days=1))
    params = MotionParameters(time_from=period.time_from, time_to=period.time_to)
    figures = subject_figures(series_from_samples([], [], [], GAP), period, UTC, params, None, None)
    subject = Subject(id=uuid.uuid4(), name="Hooglander 3")
    assert [w.code for w in subject_warnings(subject, figures)] == ["no_samples"]
    document = build_document(
        [subject], [period], {(subject.id, "main"): figures}, params, [], 0, 0
    )
    assert document.charts == []
