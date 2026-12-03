"""Data curation through the API (architecture 28, decisions D80 to D83): a single correction
and its effect on every reader, the approval switch, a bulk timestamp job with preview, apply
and revert, stale outbound deliveries with resend, and the export views."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from geoalchemy2 import WKTElement
from sqlalchemy import select

from shared.curation.jobs import apply_job, revert_job
from shared.enums import DeliveryOrigin, DeliveryStatus, Role
from shared.models import (
    DeviceProjectAssignment,
    Integration,
    IntegrationDelivery,
    Measurement,
    Metric,
    Position,
    Project,
)
from tests.api.conftest import create_project, project_actor
from tests.api.test_network_and_map import _setup

pytestmark = pytest.mark.asyncio

T0 = datetime(2026, 7, 1, 3, 14, tzinfo=UTC)


def _t(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


async def _rows(db, project_id: str, device_id: str, entity_id: str, count: int = 3):
    """Positions and one measurement per hour from T0, attributed to the project and entity."""
    device, entity, project = uuid.UUID(device_id), uuid.UUID(entity_id), uuid.UUID(project_id)
    if await db.get(Metric, "battery_voltage") is None:
        db.add(
            Metric(
                key="battery_voltage",
                label="Battery",
                unit="V",
                value_type="number",
                category="device",
            )
        )
    positions, measurements = [], []
    for i in range(count):
        t = T0 + timedelta(hours=i)
        positions.append(
            Position(
                time=t,
                device_id=device,
                project_id=project,
                entity_id=entity,
                record_type="gnss",
                canonical_key=f"{device}:{t.isoformat()}:gnss",
                geom=WKTElement(f"POINT({31.5 + i * 0.001} -24.9)", srid=4326),
                accuracy_m=10.0,
            )
        )
        measurements.append(
            Measurement(
                time=t,
                device_id=device,
                project_id=project,
                entity_id=entity,
                metric_key="battery_voltage",
                canonical_key=f"{device}:{t.isoformat()}:battery_voltage",
                value_num=3.6 + i * 0.1,
            )
        )
    db.add_all(positions + measurements)
    await db.commit()
    return positions, measurements


async def test_single_corrections_flow_through_every_reader(client, db):
    admin, project, entity, _source, device, _ = await _setup(client, db)
    h = admin.headers
    positions, measurements = await _rows(db, str(project.id), device["id"], entity["id"])
    base = f"/api/v1/projects/{project.id}"
    curation = f"{base}/curation"
    summary = (await client.get(f"{curation}/summary", headers=h)).json()
    assert summary["requires_approval"] is False
    assert summary["curatable"] == {
        "measurement": ["time", "valid", "value"],
        "position": ["coordinates", "time", "valid"],
    }

    # time + 12 h on the first position: applied at once, visible on the positions list
    first = positions[0]
    corrected = (T0 + timedelta(hours=12)).isoformat()
    created = await client.post(
        f"{curation}/corrections",
        json={
            "target_type": "position",
            "target_id": first.id,
            "target_time": first.time.isoformat(),
            "field": "time",
            "corrected_value": corrected,
            "reason_code": "DEVICE_FIRMWARE_BUG",
            "comment": "firmware 6.12 clock bug",
        },
        headers=h,
    )
    assert created.status_code == 201, created.text
    correction = created.json()
    assert correction["status"] == "active" and _t(correction["original_value"]) == T0
    assert correction["impact"]["attribution"]["after"]["project_id"] == str(project.id)
    window = {
        "from": (T0 - timedelta(hours=1)).isoformat(),
        "to": (T0 + timedelta(days=1)).isoformat(),
    }
    listed = (
        await client.get(
            f"{base}/positions", params={"device_id": device["id"], **window}, headers=h
        )
    ).json()
    by_id = {p["id"]: p for p in listed}
    assert (
        _t(by_id[first.id]["time"]) == _t(corrected) and _t(by_id[first.id]["original_time"]) == T0
    )
    assert (
        by_id[first.id]["curated_fields"] == ["time"] and by_id[first.id]["curation_version"] == 2
    )
    assert listed[0]["id"] == first.id  # newest by effective time
    # a window that only covers the original time no longer finds it
    early = (
        await client.get(
            f"{base}/positions",
            params={
                "device_id": device["id"],
                "from": (T0 - timedelta(hours=1)).isoformat(),
                "to": (T0 + timedelta(hours=1)).isoformat(),
            },
            headers=h,
        )
    ).json()
    assert first.id not in {p["id"] for p in early}
    track = (
        await client.get(f"{base}/tracks", params={"device_id": device["id"], **window}, headers=h)
    ).json()
    assert track["last_position_id"] == first.id and track["total_points"] == 3
    history = (
        await client.get(
            f"{curation}/history",
            params={
                "target_type": "position",
                "target_id": first.id,
                "target_time": first.time.isoformat(),
            },
            headers=h,
        )
    ).json()
    assert (
        _t(history["effective"]["time"]) == _t(corrected) and _t(history["original"]["time"]) == T0
    )
    assert [c["status"] for c in history["corrections"]] == ["active"]

    # the same value again is refused; a second correction on the field supersedes the first
    same = await client.post(
        f"{curation}/corrections",
        json={
            "target_type": "position",
            "target_id": first.id,
            "target_time": first.time.isoformat(),
            "field": "time",
            "corrected_value": corrected,
            "reason_code": "OTHER",
        },
        headers=h,
    )
    assert same.status_code == 422
    later = (T0 + timedelta(hours=13)).isoformat()
    second = (
        await client.post(
            f"{curation}/corrections",
            json={
                "target_type": "position",
                "target_id": first.id,
                "target_time": first.time.isoformat(),
                "field": "time",
                "corrected_value": later,
                "reason_code": "DEVICE_CLOCK_ERROR",
            },
            headers=h,
        )
    ).json()
    assert second["supersedes_id"] == correction["id"] and _t(second["original_value"]) == _t(
        corrected
    )
    assert (await client.get(f"{curation}/corrections/{correction['id']}", headers=h)).json()[
        "status"
    ] == "superseded"
    # the older one cannot be reverted while the newer is active
    assert (
        await client.post(f"{curation}/corrections/{correction['id']}/revert", json={}, headers=h)
    ).status_code == 409
    reverted = await client.post(
        f"{curation}/corrections/{second['id']}/revert", json={"comment": "wrong offset"}, headers=h
    )
    assert reverted.status_code == 200 and reverted.json()["status"] == "reverted"
    assert (await client.get(f"{curation}/corrections/{correction['id']}", headers=h)).json()[
        "status"
    ] == "active"
    listed = (
        await client.get(
            f"{base}/positions", params={"device_id": device["id"], **window}, headers=h
        )
    ).json()
    assert _t({p["id"]: p["time"] for p in listed}[first.id]) == _t(corrected)

    # validity hides a record from the readers, and the original view of an export keeps it
    last = positions[-1]
    hidden = await client.post(
        f"{curation}/corrections",
        json={
            "target_type": "position",
            "target_id": last.id,
            "target_time": last.time.isoformat(),
            "field": "valid",
            "corrected_value": False,
            "reason_code": "GPS_OUTLIER",
        },
        headers=h,
    )
    assert hidden.status_code == 201
    listed = (
        await client.get(
            f"{base}/positions", params={"device_id": device["id"], **window}, headers=h
        )
    ).json()
    assert last.id not in {p["id"] for p in listed}
    with_invalid = (
        await client.get(
            f"{base}/positions",
            params={"device_id": device["id"], "include_invalid": "true", **window},
            headers=h,
        )
    ).json()
    assert {p["id"]: p["valid"] for p in with_invalid}[last.id] is False
    effective = await client.get(
        f"{base}/exports/direct",
        params={
            "dataset": "positions",
            "format": "csv",
            "time_from": window["from"],
            "time_to": window["to"],
            "curation_metadata": "true",
        },
        headers=h,
    )
    assert effective.status_code == 200, effective.text
    lines = effective.text.strip().splitlines()
    assert "is_curated" in lines[0] and "original_time" in lines[0]
    assert len(lines) == 3  # header plus two valid positions
    original = await client.get(
        f"{base}/exports/direct",
        params={
            "dataset": "positions",
            "format": "csv",
            "time_from": window["from"],
            "time_to": (T0 + timedelta(hours=4)).isoformat(),
            "view": "original",
        },
        headers=h,
    )
    assert len(original.text.strip().splitlines()) == 4  # every row by original time, valid column

    # a measurement value correction shows in the analytics rows and in the series
    m = measurements[1]
    fixed = await client.post(
        f"{curation}/corrections",
        json={
            "target_type": "measurement",
            "target_id": m.id,
            "target_time": m.time.isoformat(),
            "field": "value",
            "corrected_value": 4.2,
            "reason_code": "CALIBRATION_ERROR",
        },
        headers=h,
    )
    assert fixed.status_code == 201, fixed.text
    rows = (
        await client.get(
            f"{base}/analytics/rows",
            params={"metric": "battery_voltage", "device_id": device["id"], **window},
            headers=h,
        )
    ).json()["items"]
    row = next(r for r in rows if r["id"] == m.id)
    assert (
        row["value"] == 4.2
        and row["original_value"] == pytest.approx(3.7)
        and row["curated_fields"] == ["value"]
    )
    series = (
        await client.get(
            f"{base}/analytics/series",
            params={"metric": "battery_voltage", "aggregate": "max", "bucket": "all", **window},
            headers=h,
        )
    ).json()
    assert series["series"][0]["points"][0]["values"]["max"] == pytest.approx(4.2)

    # viewers read but cannot curate
    viewer = await project_actor(client, db, project, Role.PROJECT_VIEWER)
    assert (await client.get(f"{curation}/corrections", headers=viewer.headers)).status_code == 200
    forbidden = await client.post(
        f"{curation}/corrections",
        json={
            "target_type": "position",
            "target_id": last.id,
            "target_time": last.time.isoformat(),
            "field": "valid",
            "corrected_value": True,
            "reason_code": "OTHER",
        },
        headers=viewer.headers,
    )
    assert forbidden.status_code == 403


async def test_approval_switch_and_four_eyes(client, db):
    admin, project, entity, _source, device, _ = await _setup(client, db)
    h = admin.headers
    positions, _ = await _rows(db, str(project.id), device["id"], entity["id"], count=1)
    curation = f"/api/v1/projects/{project.id}/curation"
    assert (
        await client.patch(
            f"/api/v1/projects/{project.id}",
            json={"settings": {"curation_requires_approval": True}},
            headers=h,
        )
    ).status_code == 200
    body = {
        "target_type": "position",
        "target_id": positions[0].id,
        "target_time": T0.isoformat(),
        "field": "valid",
        "corrected_value": False,
        "reason_code": "MANUAL_QC",
    }
    proposed = (await client.post(f"{curation}/corrections", json=body, headers=h)).json()
    assert proposed["status"] == "pending"
    row = await db.get(Position, (positions[0].id, T0))
    await db.refresh(row)
    assert row.valid is True  # nothing applied yet
    assert (
        await client.post(f"{curation}/corrections/{proposed['id']}/approve", headers=h)
    ).status_code == 409
    other = await project_actor(client, db, project, Role.PROJECT_ADMIN)
    approved = await client.post(
        f"{curation}/corrections/{proposed['id']}/approve", headers=other.headers
    )
    assert approved.status_code == 200 and approved.json()["status"] == "active"
    await db.refresh(row)
    assert row.valid is False
    summary = (await client.get(f"{curation}/summary", headers=h)).json()
    assert summary["requires_approval"] is True and summary["active_corrections"] == 1


async def test_bulk_time_shift_preview_apply_flag_and_revert(client, db):
    admin, project, entity, _source, device, _ = await _setup(client, db)
    h = admin.headers
    positions, _ = await _rows(db, str(project.id), device["id"], entity["id"], count=3)
    project_id = project.id
    # the device moves to another project at T0 + 13 h: a +12 h shift moves the records at
    # T0 + 1 h and T0 + 2 h there and leaves the first one
    other_project = Project(
        name=f"Other {uuid.uuid4().hex[:6]}", slug=f"other-{uuid.uuid4().hex[:6]}"
    )
    db.add(other_project)
    await db.flush()
    assignment = await db.scalar(
        select(DeviceProjectAssignment).where(
            DeviceProjectAssignment.device_id == uuid.UUID(device["id"])
        )
    )
    from sqlalchemy.dialects.postgresql import Range

    handover = T0 + timedelta(hours=13)
    assignment.validity = Range(assignment.validity.lower, handover, bounds="[)")
    db.add(
        DeviceProjectAssignment(
            device_id=uuid.UUID(device["id"]),
            project_id=other_project.id,
            validity=Range(handover, None, bounds="[)"),
        )
    )
    # an integration that already delivered the first position (which stays in the project)
    integration = Integration(
        project_id=project_id,
        name="fake",
        connector_key="webhook",
        enabled=True,
        object_types=["position"],
        config={"url": "https://example.org/hook"},
    )
    db.add(integration)
    await db.flush()
    sent = IntegrationDelivery(
        integration_id=integration.id,
        project_id=project_id,
        object_type="position",
        object_id=str(positions[0].id),
        object_version=1,
        object_time=positions[0].time,
        entity_id=uuid.UUID(entity["id"]),
        device_id=uuid.UUID(device["id"]),
        origin=DeliveryOrigin.LIVE,
        status=DeliveryStatus.SENT,
        attempts=1,
        delivered_at=T0,
    )
    db.add(sent)
    await db.commit()

    curation = f"/api/v1/projects/{project_id}/curation"
    created = await client.post(
        f"{curation}/jobs",
        json={
            "target_type": "position",
            "device_ids": [device["id"]],
            "time_from": (T0 - timedelta(hours=1)).isoformat(),
            "time_to": (T0 + timedelta(hours=6)).isoformat(),
            "transformation": {"kind": "time_offset", "seconds": 12 * 3600},
            "reason_code": "DEVICE_FIRMWARE_BUG",
            "comment": "firmware v6.12 timestamp bug",
            "replay_rules": True,
        },
        headers=h,
    )
    assert created.status_code == 201, created.text
    job = created.json()
    assert job["status"] == "previewed" and job["affected_count"] == 3
    preview = job["preview"]
    assert preview["transformation"] == "time + 43200 s" and len(preview["samples"]) == 3
    assert _t(preview["samples"][0]["after"]) == T0 + timedelta(hours=12)
    assert preview["impact"] == {
        "scanned": 3,
        "estimated": False,
        "attribution_changes": 2,
        "deliveries_sent": 1,
        "enabled_rules": 0,
    }

    applied = await client.post(f"{curation}/jobs/{job['id']}/apply", headers=h)
    assert applied.status_code == 200 and applied.json()["status"] == "applying"
    await apply_job(uuid.UUID(job["id"]), user_id=admin.user.id)  # what the batch worker does
    done = (await client.get(f"{curation}/jobs/{job['id']}", headers=h)).json()
    assert done["status"] == "applied", done
    assert done["applied_count"] == 3 and done["impact"]["deliveries_flagged"] == 1
    assert done["replay_rules"] is True and done["impact"]["replay"]["rules"] == []
    # attribution moved for the last record, the others stayed
    for row in positions:
        await db.refresh(row)
    assert positions[2].project_id == other_project.id and positions[
        2
    ].curated_time == T0 + timedelta(hours=14)
    assert positions[1].project_id == other_project.id
    assert positions[0].project_id == project_id and positions[0].curated_fields == ["time"]
    # the delivery is stale and can be resent as version 2
    stale = (
        await client.get(
            f"/api/v1/projects/{project_id}/integrations/deliveries",
            params={"stale": "true"},
            headers=h,
        )
    ).json()["items"]
    assert [d["id"] for d in stale] == [str(sent.id)] and "time corrected" in stale[0][
        "stale_reason"
    ]
    resent = await client.post(
        f"/api/v1/projects/{project_id}/integrations/deliveries/{sent.id}/resend", headers=h
    )
    assert resent.status_code == 200, resent.text
    assert resent.json()["object_version"] == 2 and resent.json()["status"] == "queued"
    assert (
        await client.get(
            f"/api/v1/projects/{project_id}/integrations/deliveries",
            params={"stale": "true"},
            headers=h,
        )
    ).json()["items"] == []
    corrections = (
        await client.get(f"{curation}/corrections", params={"job_id": job["id"]}, headers=h)
    ).json()["items"]
    assert len(corrections) == 3 and all(c["status"] == "active" for c in corrections)

    # revert brings every record back, attribution included
    reverting = await client.post(
        f"{curation}/jobs/{job['id']}/revert", json={"comment": "offset was wrong"}, headers=h
    )
    assert reverting.status_code == 200 and reverting.json()["status"] == "reverting"
    await revert_job(uuid.UUID(job["id"]), user_id=admin.user.id, comment="offset was wrong")
    done = (await client.get(f"{curation}/jobs/{job['id']}", headers=h)).json()
    assert done["status"] == "reverted" and done["reverted_count"] == 3
    for row in positions:
        await db.refresh(row)
    assert all(
        r.curated_time is None and r.curated_fields == [] and r.project_id == project_id
        for r in positions
    )
    summary = (await client.get(f"{curation}/summary", headers=h)).json()
    assert summary["reverted_corrections"] == 3 and summary["jobs"] == {"reverted": 1}


async def test_a_time_offset_of_decades_brings_status_records_back_and_rebuilds_the_latest_values(
    client, db
):
    """SP050969's raw log (2026-09-16): the device's flash clock ran 39 years ahead, so its
    status records were stored invalid in 2064 while the fixes sat in 2025. Two jobs repair
    them: validity, then a time offset of decades; the device's latest values follow."""
    from shared.models import DeviceCurrentState, Measurement

    admin, project, entity, source, device, _ = await _setup(client, db)
    h = admin.headers
    project_id = project.id
    device_id = uuid.UUID(device["id"])
    offset = 1_238_631_378  # about 39 years, the file's median store-minus-fix offset
    rows = []
    for i, (key, value) in enumerate((("battery_voltage", 3.63), ("device_temperature", 21.0))):
        rows.append(
            Measurement(
                time=T0 + timedelta(seconds=offset, hours=i),
                device_id=device_id,
                project_id=project_id,
                entity_id=uuid.UUID(entity["id"]),
                data_source_id=uuid.UUID(source["id"]),
                source_event_id=700 + i,
                source_event_ingested_at=T0,
                canonical_key=f"{device['id']}|status|{i}",
                metric_key=key,
                value_num=value,
                valid=False,
            )
        )
    db.add_all(rows)
    db.add(DeviceCurrentState(device_id=device_id, latest_state={}, latest_measurements={}))
    await db.commit()

    curation = f"/api/v1/projects/{project_id}/curation"
    window = {
        "time_from": (T0 + timedelta(seconds=offset, hours=-1)).isoformat(),
        "time_to": (T0 + timedelta(seconds=offset, hours=6)).isoformat(),
    }
    for transformation in (
        {"kind": "set_valid", "valid": True},
        {"kind": "time_offset", "seconds": -offset},
    ):
        created = await client.post(
            f"{curation}/jobs",
            json={
                "target_type": "measurement",
                "device_ids": [device["id"]],
                **window,
                "transformation": transformation,
                "reason_code": "DEVICE_CLOCK_ERROR",
                "comment": "flash clock 39 years ahead",
            },
            headers=h,
        )
        assert created.status_code == 201, created.text
        assert created.json()["affected_count"] == 2
        applied = await client.post(f"{curation}/jobs/{created.json()['id']}/apply", headers=h)
        assert applied.status_code == 200, applied.text
        await apply_job(uuid.UUID(created.json()["id"]), user_id=admin.user.id)
    db.expire_all()
    state = await db.get(DeviceCurrentState, device_id)
    assert state is not None
    latest = state.latest_measurements
    assert latest["battery_voltage"]["value"] == 3.63
    assert _t(latest["battery_voltage"]["time"]) == T0
    assert _t(latest["device_temperature"]["time"]) == T0 + timedelta(hours=1)
    assert state.battery_voltage == 3.63
    assert state.last_seen_at == T0 + timedelta(hours=1)
    for row in rows:
        await db.refresh(row)
    assert all(r.valid and r.curated_time == T0 + timedelta(hours=i) for i, r in enumerate(rows))


async def test_outliers_are_found_in_the_past_listed_and_approved(client, db):
    """Decisions D221 to D224: a bulk job walks the past with the outlier rule and flags the
    jump; the list shows it waiting; a set-valid correction approves it back into the data."""
    from shared.models import Position

    admin, project, entity, source, device, _ = await _setup(client, db)
    h = admin.headers
    device_id = uuid.UUID(device["id"])
    places = [(31.5, -24.9), (31.501, -24.901), (5.77, 52.04), (31.502, -24.902)]
    rows = []
    for i, (lon, lat) in enumerate(places):
        when = T0 + timedelta(hours=i)
        rows.append(
            Position(
                time=when,
                device_id=device_id,
                project_id=project.id,
                entity_id=uuid.UUID(entity["id"]),
                data_source_id=uuid.UUID(source["id"]),
                source_event_id=5000 + i,
                source_event_ingested_at=when,
                canonical_key=f"{device['id']}|gnss|outlier{i}",
                geom=WKTElement(f"POINT({lon} {lat})", srid=4326),
                accuracy_m=19.0,
            )
        )
    db.add_all(rows)
    await db.commit()
    base = f"/api/v1/projects/{project.id}/curation"
    assert (await client.get(f"{base}/outliers", headers=h)).json()["total"] == 0

    created = await client.post(
        f"{base}/jobs",
        json={
            "target_type": "position",
            "device_ids": [device["id"]],
            "time_from": T0.isoformat(),
            "time_to": (T0 + timedelta(days=1)).isoformat(),
            "transformation": {"kind": "flag_outliers"},
            "reason_code": "GPS_OUTLIER",
        },
        headers=h,
    )
    assert created.status_code == 201, created.text
    job = created.json()
    assert job["affected_count"] == 1 and job["preview"]["transformation"] == "flag GNSS outliers"
    assert job["preview"]["samples"][0]["target_id"] == rows[2].id
    applied = await client.post(f"{base}/jobs/{job['id']}/apply", headers=h)
    assert applied.status_code == 200, applied.text
    await apply_job(uuid.UUID(job["id"]), user_id=admin.user.id)

    listed = (await client.get(f"{base}/outliers", headers=h)).json()
    assert listed["total"] == 1 and listed["waiting"] == 1
    item = listed["items"][0]
    assert item["target_id"] == rows[2].id and item["valid"] is False
    assert item["speed_mps"] > 800 and item["device_name"] == device["name"]
    assert item["entity_name"] == "Rhino 14" and item["accuracy_m"] == 19.0
    span = (await client.get(f"/api/v1/devices/{device['id']}/data-span", headers=h)).json()
    assert span["outliers_waiting"] == 1
    await db.rollback()
    kept = await db.get(Position, (rows[3].id, rows[3].time))
    assert kept is not None and kept.valid is True  # judged against the fix before the jump

    approved = await client.post(
        f"{base}/corrections",
        json={
            "target_type": "position",
            "target_id": rows[2].id,
            "target_time": rows[2].time.isoformat(),
            "field": "valid",
            "corrected_value": True,
            "reason_code": "OUTLIER_APPROVED",
            "comment": "the device travelled by car",
        },
        headers=h,
    )
    assert approved.status_code == 201, approved.text
    assert (await client.get(f"{base}/outliers", headers=h)).json()["waiting"] == 0
    everything = (await client.get(f"{base}/outliers?waiting=false", headers=h)).json()
    assert everything["total"] == 1 and everything["items"][0]["valid"] is True


async def test_every_waiting_outlier_of_a_device_is_approved_in_one_go(client, db):
    """Decision D362 (Tim, 2026-10-27: 51 buttons for one drive from the airport): Approve
    all writes the row's set-valid correction for every flagged fix still waiting, of one
    device or of the project, and a second call finds nothing left."""
    from shared.models import DataCorrection, Position

    admin, project, entity, source, device, _ = await _setup(client, db)
    h = admin.headers
    device_id = uuid.UUID(device["id"])
    # home, then three fixes far away in a row: each judged against the home fix by the job
    places = [(31.5, -24.9), (5.77, 52.04), (5.78, 52.05), (5.79, 52.06)]
    rows = []
    for i, (lon, lat) in enumerate(places):
        when = T0 + timedelta(minutes=10 * i)
        rows.append(
            Position(
                time=when,
                device_id=device_id,
                project_id=project.id,
                entity_id=uuid.UUID(entity["id"]),
                data_source_id=uuid.UUID(source["id"]),
                source_event_id=6000 + i,
                source_event_ingested_at=when,
                canonical_key=f"{device['id']}|gnss|run{i}",
                geom=WKTElement(f"POINT({lon} {lat})", srid=4326),
                accuracy_m=12.0,
            )
        )
    db.add_all(rows)
    await db.commit()
    base = f"/api/v1/projects/{project.id}/curation"
    job = (
        await client.post(
            f"{base}/jobs",
            json={
                "target_type": "position",
                "device_ids": [device["id"]],
                "time_from": T0.isoformat(),
                "time_to": (T0 + timedelta(days=1)).isoformat(),
                "transformation": {"kind": "flag_outliers"},
                "reason_code": "GPS_OUTLIER",
            },
            headers=h,
        )
    ).json()
    await client.post(f"{base}/jobs/{job['id']}/apply", headers=h)
    await apply_job(uuid.UUID(job["id"]), user_id=admin.user.id)
    assert (await client.get(f"{base}/outliers", headers=h)).json()["waiting"] == 3

    approved = await client.post(
        f"{base}/outliers/approve-all",
        json={"device_id": device["id"], "comment": "the device travelled by plane"},
        headers=h,
    )
    assert approved.status_code == 200, approved.text
    assert approved.json() == {"approved": 3, "pending": 0}
    assert (await client.get(f"{base}/outliers", headers=h)).json()["waiting"] == 0
    await db.rollback()
    for row in rows[1:]:
        kept = await db.get(Position, (row.id, row.time))
        assert kept is not None and kept.valid is True
    corrections = (
        (
            await db.execute(
                select(DataCorrection).where(
                    DataCorrection.device_id == device_id,
                    DataCorrection.reason_code == "OUTLIER_APPROVED",
                )
            )
        )
        .scalars()
        .all()
    )
    assert len(corrections) == 3
    assert {c.reason_code for c in corrections} == {"OUTLIER_APPROVED"}
    assert {c.comment for c in corrections} == {"the device travelled by plane"}
    again = await client.post(f"{base}/outliers/approve-all", json={}, headers=h)
    assert again.status_code == 200 and again.json() == {"approved": 0, "pending": 0}


async def _held_fix(db, *, device_id, project_id, entity_id, delivered, error_s, channel="lorawan"):
    """A fix the clock rule holds: dated `error_s` after its first delivery, invalid."""
    from shared.models import SourceDelivery

    time = delivered + timedelta(seconds=error_s)
    position = Position(
        time=time,
        device_id=device_id,
        project_id=project_id,
        entity_id=entity_id,
        record_type="gnss",
        canonical_key=f"{device_id}:{time.isoformat()}:gnss",
        geom=WKTElement("POINT(5.77 52.04)", srid=4326),
        accuracy_m=10.0,
        valid=False,
        source_event_id=9000,
        source_event_ingested_at=delivered,
    )
    db.add(position)
    await db.flush()
    db.add(
        SourceDelivery(
            canonical_type="position",
            canonical_id=position.id,
            canonical_time=time,
            source_event_id=9000,
            source_event_ingested_at=delivered,
            acquisition_channel=channel,
            first=True,
        )
    )
    return position


async def test_a_clock_ahead_is_measured_and_repaired_in_one_go(client, db):
    """SP051117 on dev (Tim, 2026-12-03, decisions D450 and D451): every fix dated 133 days
    after its LoRaWAN arrival. The repair measures that error from the deliveries, moves the
    records back and makes them valid in one call, and keeps the error as the device's known
    one; a fix from a log file in the same stretch follows, one far outside it stays."""
    from shared.models import DeviceClockCorrection, DeviceCurrentState

    admin, project, entity, _, device, _ = await _setup(client, db)
    h, user_id, project_id = admin.headers, admin.user.id, project.id
    device_id, entity_id = uuid.UUID(device["id"]), uuid.UUID(entity["id"])
    now = datetime.now(UTC).replace(microsecond=0)
    error = 133 * 86400 + 360
    common = {"device_id": device_id, "project_id": project.id, "entity_id": entity_id}
    # the older half carries no project: a fix dated in the future was stamped by its wrong
    # time (SP051117 on dev held 1,362 such fixes, which the first repair left behind)
    live = [
        await _held_fix(
            db,
            **{**common, "project_id": project.id if i < 4 else None},
            delivered=now - timedelta(hours=6 * i),
            error_s=error + (i % 3) * 30,
        )
        for i in range(8)
    ]
    # read from a flash log a day ago: no live delivery, but made inside the stretch
    logged = await _held_fix(
        db,
        **common,
        delivered=now - timedelta(days=1),
        error_s=error + 86400 - 3 * 3600,
        channel="log_file",
    )
    # and one with a device time no live record is near: nothing to measure it against
    stray = await _held_fix(
        db, **common, delivered=now, error_s=40 * 365 * 86400, channel="log_file"
    )
    db.add(DeviceCurrentState(device_id=device_id, latest_state={}, latest_measurements={}))
    await db.commit()

    curation = f"/api/v1/projects/{project.id}/curation"
    read = await client.get(
        f"{curation}/clock-repair", params={"device_id": device["id"]}, headers=h
    )
    assert read.status_code == 200, read.text
    body = read.json()
    assert body["positions"] == 10 and body["measurements"] == 0
    assert body["unmeasured"] == 1 and body["known"] is None and body["in_progress"] is None
    assert len(body["stretches"]) == 1
    stretch = body["stretches"][0]
    assert stretch["offset_seconds"] == error + 30
    assert stretch["positions"] == 9 and stretch["measured"] == 8
    assert stretch["spread_seconds"] == 60
    assert _t(stretch["corrected_to"]) == now - timedelta(seconds=30)

    repaired = await client.post(
        f"{curation}/clock-repair", json={"device_id": device["id"]}, headers=h
    )
    assert repaired.status_code == 200, repaired.text
    result = repaired.json()
    assert result["pending"] is False and len(result["jobs"]) == 1
    job = result["jobs"][0]
    assert job["status"] == "applying" and job["affected_count"] == 9
    assert job["transformation"]["kind"] == "clock_repair"
    assert job["reason_code"] == "DEVICE_CLOCK_ERROR"
    assert result["known"]["status"] == "active"
    assert result["known"]["offset_seconds"] == error + 30
    # a second click while the job runs is refused
    again = await client.post(
        f"{curation}/clock-repair", json={"device_id": device["id"]}, headers=h
    )
    assert again.status_code == 409, again.text

    # the device page follows the repair by the span: the job's records and how many are done
    span = (await client.get(f"/api/v1/devices/{device['id']}/data-span", headers=h)).json()
    assert span["clock_repair"] == {"status": "applying", "affected": 9, "applied": 0}
    # a project the device is not in cannot read or repair its clock
    elsewhere = await create_project(db)
    elsewhere_id = elsewhere.id
    other = await project_actor(client, db, elsewhere, Role.PROJECT_ADMIN)
    foreign = await client.get(
        f"/api/v1/projects/{elsewhere_id}/curation/clock-repair",
        params={"device_id": device["id"]},
        headers=other.headers,
    )
    assert foreign.status_code == 404, foreign.text

    await apply_job(uuid.UUID(job["id"]), user_id=user_id)
    db.expire_all()
    for row in [*live, logged]:
        await db.refresh(row)
        assert row.valid is True
        assert row.curated_time == row.time - timedelta(seconds=error + 30)
        # the time correction gave every record the project of its real time
        assert row.project_id == project_id
    span = (await client.get(f"/api/v1/devices/{device['id']}/data-span", headers=h)).json()
    assert span["clock_repair"] is None
    await db.refresh(stray)
    assert stray.valid is False and stray.curated_time is None
    state = await db.get(DeviceCurrentState, device_id)
    assert state is not None
    assert state.latest_position_time == now - timedelta(seconds=30)
    assert state.last_seen_at == now - timedelta(seconds=30)
    # each record carries both corrections of the job, and the job's detail counts the records
    listed = await client.get(
        f"{curation}/corrections", params={"status": "active", "limit": 200}, headers=h
    )
    fields = sorted(c["field"] for c in listed.json()["items"])
    assert fields == ["time"] * 9 + ["valid"] * 9
    done = (await client.get(f"{curation}/jobs/{job['id']}", headers=h)).json()
    assert done["status"] == "applied" and done["applied_count"] == 9

    after = (
        await client.get(f"{curation}/clock-repair", params={"device_id": device["id"]}, headers=h)
    ).json()
    assert after["positions"] == 1 and after["stretches"] == [] and after["unmeasured"] == 1
    assert after["known"]["offset_seconds"] == error + 30
    nothing = await client.post(
        f"{curation}/clock-repair", json={"device_id": device["id"]}, headers=h
    )
    assert nothing.status_code == 409 and "no error to measure" in nothing.text

    # reverting the repair takes both corrections back and ends the known error with it
    reverted = await client.post(f"{curation}/jobs/{job['id']}/revert", json={}, headers=h)
    assert reverted.status_code == 200, reverted.text
    await revert_job(uuid.UUID(job["id"]), user_id=user_id, comment=None)
    db.expire_all()
    for row in live:
        await db.refresh(row)
        assert row.valid is False and row.curated_time is None
    known = (
        await db.scalars(
            select(DeviceClockCorrection).where(DeviceClockCorrection.device_id == device_id)
        )
    ).one()
    assert known.status == "ended" and known.end_reason == "the repair was reverted"
    gone = await client.delete(f"{curation}/clock-repair/known/{device['id']}", headers=h)
    assert gone.status_code == 404


async def test_a_clock_repair_waits_for_approval_and_its_known_error_with_it(client, db):
    """In a project that requires approval the repair is proposed: the jobs wait, and so does
    the known error, until another person approves; a person may stop the known error."""
    from shared.models import DeviceClockCorrection

    admin, project, entity, _, device, _ = await _setup(client, db)
    h = admin.headers
    device_id = uuid.UUID(device["id"])
    now = datetime.now(UTC).replace(microsecond=0)
    for i in range(3):
        await _held_fix(
            db,
            device_id=device_id,
            project_id=project.id,
            entity_id=uuid.UUID(entity["id"]),
            delivered=now - timedelta(hours=i),
            error_s=900 * 86400,
        )
    stored = await db.get(Project, project.id)
    assert stored is not None
    stored.settings = {**(stored.settings or {}), "curation_requires_approval": True}
    await db.commit()

    curation = f"/api/v1/projects/{project.id}/curation"
    proposed = await client.post(
        f"{curation}/clock-repair", json={"device_id": device["id"]}, headers=h
    )
    assert proposed.status_code == 200, proposed.text
    result = proposed.json()
    assert result["pending"] is True
    assert result["jobs"][0]["status"] == "pending" and result["known"]["status"] == "pending"

    other = await project_actor(client, db, project, Role.PROJECT_ADMIN)
    approved = await client.post(
        f"{curation}/jobs/{result['jobs'][0]['id']}/approve", headers=other.headers
    )
    assert approved.status_code == 200, approved.text
    db.expire_all()
    known = (
        await db.scalars(
            select(DeviceClockCorrection).where(DeviceClockCorrection.device_id == device_id)
        )
    ).one()
    assert known.status == "active" and known.offset_seconds == 900 * 86400

    stopped = await client.delete(f"{curation}/clock-repair/known/{device['id']}", headers=h)
    assert stopped.status_code == 204, stopped.text
    await db.refresh(known)
    assert known.status == "ended" and known.end_reason == "stopped by a person"
