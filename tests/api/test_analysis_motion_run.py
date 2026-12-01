"""The motion module over real rows (phase 51): the API refuses a period without a sample and
an event outside the period, creates the run over a week of samples, and the runner computes
what the document promises: coverage first, the active share by day and by night, the still
stretches, the event and the actogram.
"""

import json
import uuid
from datetime import UTC, datetime, timedelta

import pytest

from shared.analysis.runner import run_analysis
from shared.models import AnalysisRun, Measurement
from shared.models.settings import DeviceSetting
from tests.api.test_network_and_map import _setup

pytestmark = pytest.mark.asyncio

T0 = datetime(2026, 4, 1, 0, 0, tzinfo=UTC)
DAYS = 7
STILL_DAYS = 3
FLAT = (0.0, 0.0, 9.81)
NOSE_UP = (9.81, 0.0, 0.0)
ON_ITS_SIDE = (0.0, 9.81, 0.0)
AXES = ("acceleration_x", "acceleration_y", "acceleration_z")


async def _a_week_of_samples(db, project, entity, device, source):
    """A sample an hour: the device lies flat for three days, then changes its posture every
    hour by day and rests at night. One sample lacks an axis and must not count."""
    rows = []
    index = 0
    for hour in range(DAYS * 24):
        at = T0 + timedelta(hours=hour)
        moving = 6 <= at.hour < 18 and hour >= STILL_DAYS * 24
        vector = (NOSE_UP if hour % 2 else ON_ITS_SIDE) if moving else FLAT
        for key, value in zip(AXES, vector, strict=True):
            rows.append(
                Measurement(
                    time=at,
                    device_id=uuid.UUID(device["id"]),
                    project_id=project.id,
                    entity_id=uuid.UUID(entity["id"]),
                    data_source_id=uuid.UUID(source["id"]),
                    source_event_id=9000 + index,
                    source_event_ingested_at=at,
                    metric_key=key,
                    canonical_key=f"{device['id']}|status|{key}|{index}",
                    value_num=value,
                )
            )
            index += 1
    at = T0 + timedelta(hours=1, minutes=30)
    rows.append(
        Measurement(
            time=at,
            device_id=uuid.UUID(device["id"]),
            project_id=project.id,
            entity_id=uuid.UUID(entity["id"]),
            data_source_id=uuid.UUID(source["id"]),
            source_event_id=9000 + index,
            source_event_ingested_at=at,
            metric_key="acceleration_x",
            canonical_key=f"{device['id']}|status|acceleration_x|lonely",
            value_num=50.0,
        )
    )
    rows.append(
        DeviceSetting(
            device_id=uuid.UUID(device["id"]),
            key="status_send_interval",
            value=3600,
            source="frame",
            observed_at=T0,
        )
    )
    db.add_all(rows)
    await db.commit()


def _params(**extra):
    return {
        "time_from": T0.isoformat(),
        "time_to": (T0 + timedelta(days=DAYS)).isoformat(),
        **extra,
    }


async def test_an_estimate_refuses_a_period_without_a_single_sample(client, db):
    admin, project, entity, _source, _device, _ = await _setup(client, db)
    estimate = await client.get(
        f"/api/v1/projects/{project.id}/analyses/estimate",
        params={"module": "motion", "parameters": json.dumps(_params(entity_ids=[entity["id"]]))},
        headers=admin.headers,
    )
    assert estimate.status_code == 200, estimate.text
    body = estimate.json()
    assert body["ok"] is False
    assert any("No accelerometer samples" in reason for reason in body["reasons"])


async def test_a_motion_run_over_a_week_of_samples(client, db):
    admin, project, entity, source, device, _ = await _setup(client, db)
    await _a_week_of_samples(db, project, entity, device, source)
    base = f"/api/v1/projects/{project.id}/analyses"
    event = T0 + timedelta(days=STILL_DAYS)
    params = _params(entity_ids=[entity["id"]], event_at=event.isoformat())

    outside = await client.post(
        base,
        json={
            "module": "motion",
            "parameters": {**params, "event_at": (T0 - timedelta(days=2)).isoformat()},
        },
        headers=admin.headers,
    )
    assert outside.status_code == 422, outside.text
    assert "inside the period" in outside.text

    estimate = await client.get(
        f"{base}/estimate",
        params={"module": "motion", "parameters": json.dumps(params)},
        headers=admin.headers,
    )
    assert estimate.status_code == 200 and estimate.json()["ok"], estimate.text

    created = await client.post(
        base, json={"module": "motion", "parameters": params}, headers=admin.headers
    )
    assert created.status_code == 201, created.text
    run_id = uuid.UUID(created.json()["id"])

    await run_analysis(db, await db.get(AnalysisRun, run_id))
    read = await client.get(f"{base}/{run_id}", headers=admin.headers)
    assert read.status_code == 200, read.text
    body = read.json()
    assert body["status"] == "completed", (body["error_code"], body["error_message"])
    document = body["result"]
    assert document["method_version"] == "motion-1.0.0"
    figures = document["summary"]["subjects"][entity["id"]]

    # what was received, before what it says; the sample with one axis is no sample
    seen = figures["coverage"]
    assert seen["samples"] == DAYS * 24
    assert seen["pairs"] == DAYS * 24 - 1
    assert seen["interval_minutes"] == 60.0
    assert seen["expected"] == DAYS * 24 and seen["received_share"] == 1.0
    assert seen["devices"] == 1
    assert figures["source"] == "snapshots"

    # the entity has no position, so day and night are read by the clock: active by day alone
    assert figures["day_night_from"] == "fixed hours"
    assert figures["parts"]["night"]["active_share"] < 10.0
    assert 50.0 < figures["parts"]["day"]["active_share"] < 60.0  # four of the seven days

    # the three days flat are the longest still stretch, and the event splits the week
    assert figures["still"]["longest_hours"] >= STILL_DAYS * 24
    assert figures["event"]["before"]["active_share"] == 0.0
    assert figures["event"]["after"]["active_share"] > 40.0
    assert "rhythm" not in figures and "actogram" not in figures  # the charts hold them

    assert [t["key"] for t in document["tables"]] == ["motion", "event", "still", "coverage"]
    charts = {c["key"]: c for c in document["charts"]}
    assert charts["actogram"]["kind"] == "heat"
    grid = charts["actogram"]["series"][0]
    assert len(grid["rows"]) == DAYS and grid["y"][0] == "2026-04-01"
    assert grid["rows"][0][12] == 0.0 and grid["rows"][STILL_DAYS][12] > 10.0
    assert len(charts["rhythm_activity"]["series"][0]["data"]) == 24
    assert charts["daily_activity"]["marks"][0]["label"] == "event_at"
    codes = {w["code"] for w in document["warnings"]}
    assert "day_night_by_the_clock" in codes
    assert "never_moved" not in codes and "no_samples" not in codes


async def test_a_comparison_period_stands_beside_the_main_one(client, db):
    admin, project, entity, source, device, _ = await _setup(client, db)
    await _a_week_of_samples(db, project, entity, device, source)
    base = f"/api/v1/projects/{project.id}/analyses"
    split = T0 + timedelta(days=STILL_DAYS)
    params = {
        "entity_ids": [entity["id"]],
        "time_from": split.isoformat(),
        "time_to": (T0 + timedelta(days=DAYS)).isoformat(),
        "comparison": {"time_from": T0.isoformat(), "time_to": split.isoformat()},
    }
    created = await client.post(
        base, json={"module": "motion", "parameters": params}, headers=admin.headers
    )
    assert created.status_code == 201, created.text
    run_id = uuid.UUID(created.json()["id"])
    await run_analysis(db, await db.get(AnalysisRun, run_id))
    document = (await client.get(f"{base}/{run_id}", headers=admin.headers)).json()["result"]
    assert document["summary"]["comparison"][entity["id"]]["active_share"] == 0.0
    table = next(t for t in document["tables"] if t["key"] == "comparison")
    share = next(row for row in table["rows"] if row[1] == "active_share")
    assert share[2] == 0.0 and share[3] > 40.0 and share[4] == share[3]
    # the device that lay still is named for the comparison period only where it is the main one
    assert "never_moved" not in {w["code"] for w in document["warnings"]}
