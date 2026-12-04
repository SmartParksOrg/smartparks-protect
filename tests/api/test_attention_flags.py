"""What about a device wants a person's action, as the lists show it (decision D464)."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

from protect_api.device_reads import attention_of

NOW = datetime(2026, 12, 4, 12, tzinfo=UTC)


def flags(**over: Any) -> list[str]:
    facts: dict[str, Any] = {
        "status": "active",
        "now": NOW,
        "first_seen_at": NOW - timedelta(days=30),
        "first_project_at": NOW - timedelta(days=30),
        "first_entity_at": NOW - timedelta(days=30),
        "in_project": True,
        "on_entity": True,
        "state": SimpleNamespace(
            latest_position_time=NOW - timedelta(hours=1), last_seen_at=NOW - timedelta(hours=1)
        ),
    }
    return [f.code for f in attention_of(**{**facts, **over})]


def test_a_device_in_order_wants_nothing():
    assert flags() == []
    assert flags(state=None) == []
    # a first message minutes before the assignment was made is no issue
    assert flags(first_seen_at=NOW - timedelta(days=30, minutes=20)) == []


def test_data_from_before_an_assignment_is_named_with_the_dates():
    early = NOW - timedelta(days=90)
    assert flags(first_seen_at=early) == ["data_before_project", "data_before_entity"]
    assert flags(first_seen_at=early, first_project_at=early) == ["data_before_entity"]
    found = attention_of(
        status="active",
        now=NOW,
        first_seen_at=early,
        first_project_at=NOW - timedelta(days=30),
        first_entity_at=None,
        in_project=True,
        on_entity=False,
        state=None,
    )
    assert "2026-09-05" in found[0].text and "2026-11-04" in found[0].text


def test_a_clock_ahead_and_an_active_device_on_no_entity():
    ahead = SimpleNamespace(latest_position_time=NOW + timedelta(days=3), last_seen_at=NOW)
    assert flags(state=ahead) == ["clock_ahead"]
    assert flags(on_entity=False, first_entity_at=None) == ["no_entity"]
    # in the inventory, in no project, or silent for weeks: nobody waits for an entity
    silent = SimpleNamespace(latest_position_time=None, last_seen_at=NOW - timedelta(days=20))
    for quiet in ({"status": "inventory"}, {"in_project": False}, {"state": silent}):
        assert flags(on_entity=False, first_entity_at=None, **quiet) == []
