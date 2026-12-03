"""The stretches of one clock error among a device's held records (decision D450)."""

from datetime import UTC, datetime, timedelta

from shared.curation.clock import Point, stretches_of

NOW = datetime(2026, 12, 3, 12, tzinfo=UTC)
DAY = 86400
TOLERANCE = 3600


def _live(target: str, delivered: datetime, error_s: float, records: int = 1) -> Point:
    return Point(
        target=target,
        time=delivered + timedelta(seconds=error_s),
        delivered=delivered,
        records=records,
    )


def test_one_constant_error_is_one_stretch_with_the_median():
    """SP051117 on dev (2026-12-03): every fix 133 days and a minute or two after its arrival."""
    points = [
        _live("position", NOW - timedelta(hours=i), 133 * DAY + 300 + (i % 5) * 20)
        for i in range(50)
    ]
    stretches, unmeasured = stretches_of(points, TOLERANCE)
    assert unmeasured == 0
    assert len(stretches) == 1
    stretch = stretches[0]
    assert stretch.offset_seconds == 133 * DAY + 340
    assert stretch.counts == {"position": 50} and stretch.measured == 50
    assert stretch.spread_seconds == 80
    assert stretch.last_delivery == NOW
    assert stretch.time_from == min(p.time for p in points)
    assert stretch.time_to == max(p.time for p in points)


def test_a_clock_that_jumped_gives_two_stretches():
    before = [_live("position", NOW - timedelta(days=20, hours=i), 400 * DAY) for i in range(6)]
    after = [_live("position", NOW - timedelta(hours=i), 900 * DAY) for i in range(4)]
    stretches, unmeasured = stretches_of(before + after, TOLERANCE)
    assert unmeasured == 0
    assert [s.offset_seconds for s in stretches] == [400 * DAY, 900 * DAY]
    assert [s.records for s in stretches] == [6, 4]
    # the newest error is the one the device has now
    assert max(stretches, key=lambda s: s.last_delivery).offset_seconds == 900 * DAY


def test_a_late_delivery_joins_the_stretch_its_device_time_lies_in():
    """A fix sent five hours after it was made shows a smaller error; a delivery can only be
    late, so it is the same clock and takes the stretch's error."""
    live = [_live("position", NOW - timedelta(hours=i), 100 * DAY) for i in range(0, 48, 2)]
    made = NOW - timedelta(hours=20, minutes=30)
    late = Point("position", made + timedelta(days=100), made + timedelta(hours=5), 1)
    stretches, unmeasured = stretches_of([*live, late], TOLERANCE)
    assert unmeasured == 0
    assert len(stretches) == 1
    assert stretches[0].offset_seconds == 100 * DAY
    assert stretches[0].records == 25 and stretches[0].measured == 24


def test_a_record_without_a_live_delivery_takes_the_stretch_that_holds_its_time():
    live = [_live("position", NOW - timedelta(hours=i), 50 * DAY) for i in range(10)]
    inside = Point("measurement", live[5].time + timedelta(minutes=10), None, 3)
    outside = Point("measurement", NOW + timedelta(days=4000), None, 2)
    stretches, unmeasured = stretches_of([*live, inside, outside], TOLERANCE)
    assert unmeasured == 2
    assert stretches[0].counts == {"position": 10, "measurement": 3}
    assert stretches[0].measured == 10


def test_two_errors_on_the_same_device_times_leave_the_smaller_group_alone():
    """A larger error on device times another stretch spans cannot be a late delivery; the two
    contradict each other and the smaller group is not touched."""
    main = [_live("position", NOW - timedelta(days=i), 30 * DAY) for i in range(40)]
    made = NOW - timedelta(days=40)
    odd = Point("position", made + timedelta(days=35), made, 1)
    assert main[-1].time <= odd.time <= main[0].time
    stretches, unmeasured = stretches_of([*main, odd], TOLERANCE)
    assert len(stretches) == 1 and stretches[0].records == 40
    assert unmeasured == 1


def test_nothing_live_measures_nothing():
    points = [Point("position", NOW + timedelta(days=900), None, 7)]
    assert stretches_of(points, TOLERANCE) == ([], 7)
