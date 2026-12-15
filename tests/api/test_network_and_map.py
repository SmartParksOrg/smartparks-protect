"""Traffic, traces, health, current state, tiles and tracks, fed through the real pipeline."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
import pytest_asyncio

from protect_decoder.pipeline import process_source_event
from shared.bus import RedisStreamsBus
from shared.connectivity.base import GatewayReceptionData, InboundMessage
from shared.enums import AcquisitionChannel, IngestionMethod
from shared.ingest import commit_and_publish, store_inbound
from tests.api.conftest import actor, create_project
from tests.conftest import unique_name

pytestmark = pytest.mark.asyncio


@pytest_asyncio.fixture
async def bus():
    bus = RedisStreamsBus()
    yield bus
    await bus.close()


async def _setup(client, db):
    admin = await actor(client, db, superuser=True)
    h = admin.headers
    project = await create_project(db)
    device_type = (
        await client.post(
            "/api/v1/device-types",
            json={
                "key": unique_name("gj").replace("-", "_"),
                "label": "Generic",
                "driver_key": "generic_json",
            },
            headers=h,
        )
    ).json()
    entity_type = (
        await client.post(
            "/api/v1/entity-types",
            json={
                "key": unique_name("et").replace("-", "_"),
                "label": "Animal",
                "group_key": "tracked",
                "icon_key": "wildlife.rhino",
            },
            headers=h,
        )
    ).json()
    entity = (
        await client.post(
            f"/api/v1/projects/{project.id}/entities",
            json={"entity_type_id": entity_type["id"], "name": "Rhino 14"},
            headers=h,
        )
    ).json()
    source = (
        await client.post(
            "/api/v1/data-sources",
            json={
                "name": unique_name("CS"),
                "adapter_key": "chirpstack",
                "config": {"mqtt_host": "x"},
            },
            headers=h,
        )
    ).json()
    device = (
        await client.post(
            "/api/v1/devices",
            json={
                "device_type_id": device_type["id"],
                "name": unique_name("dev"),
                "status": "active",
            },
            headers=h,
        )
    ).json()
    external_id = uuid.uuid4().hex[:16].upper()
    await client.post(
        f"/api/v1/devices/{device['id']}/identities",
        json={"data_source_id": source["id"], "external_id": external_id},
        headers=h,
    )
    await client.post(
        f"/api/v1/devices/{device['id']}/project-assignments",
        json={"project_id": str(project.id), "valid_from": "2026-01-01T00:00:00+00:00"},
        headers=h,
    )
    await client.post(
        f"/api/v1/projects/{project.id}/entity-assignments",
        json={
            "device_id": device["id"],
            "entity_id": entity["id"],
            "valid_from": "2026-01-01T00:00:00+00:00",
        },
        headers=h,
    )
    return admin, project, entity, source, device, external_id


async def _feed(
    db,
    bus,
    source_id,
    external_id,
    when: datetime,
    lat: float,
    lon: float,
    rssi=-60.0,
    speed: float | None = None,
    heading: float | None = None,
):
    from shared.models import DataSource

    source = await db.get(DataSource, uuid.UUID(source_id))
    payload: dict[str, object] = {
        "time": when.isoformat(),
        "lat": lat,
        "lon": lon,
        "measurements": {"battery_voltage": 3.8},
    }
    if speed is not None:
        payload["speed"] = speed  # m/s, the way a Traccar-like platform reports it
    if heading is not None:
        payload["heading"] = heading
    message = InboundMessage(
        external_id=external_id,
        event_type="uplink",
        payload=payload,
        acquisition_channel=AcquisitionChannel.LORAWAN,
        ingestion_method=IngestionMethod.MQTT,
        provider_metadata={
            "f_port": 13,
            "f_cnt": 7,
            "spreading_factor": 9,
            "gateway_count": 1,
            "best_rssi": rssi,
            "best_snr": 7.5,
        },
        network_received_at=when + timedelta(seconds=2),
        gateway_receptions=[
            GatewayReceptionData(
                gateway_id="0016c001f153a14c", rssi=rssi, snr=7.5, frequency_hz=867100000
            )
        ],
    )
    stored = await store_inbound(db, source, message)
    await commit_and_publish(db, bus, [stored])
    await process_source_event(db, stored.source_event.id, stored.source_event.ingested_at)
    await db.commit()
    return stored


async def test_traffic_traces_and_health(client, db, bus):
    admin, project, _entity, source, device, external_id = await _setup(client, db)
    now = datetime.now(UTC).replace(microsecond=0)
    await _feed(db, bus, source["id"], external_id, now - timedelta(minutes=10), -24.9, 31.5)
    await _feed(db, bus, source["id"], external_id, now - timedelta(minutes=5), -24.91, 31.51)

    traffic = await client.get(f"/api/v1/projects/{project.id}/traffic", headers=admin.headers)
    assert traffic.status_code == 200, traffic.text
    rows = [r for r in traffic.json() if r["device_id"] == device["id"]]
    assert len(rows) == 2
    assert (
        rows[0]["f_port"] == 13
        and rows[0]["best_rssi"] == -60.0
        and rows[0]["processing_status"] == "processed"
    )
    assert rows[0]["receptions"][0]["gateway_id"] == "0016c001f153a14c"
    assert rows[0]["payload"] is None
    with_payload = (
        await client.get(
            f"/api/v1/projects/{project.id}/traffic",
            params={"include_payload": "true", "limit": 1},
            headers=admin.headers,
        )
    ).json()
    assert with_payload[0]["payload"]["lat"] == -24.91
    # the device's traffic list pages on by keyset and narrows by status, with the count of the
    # window beside it (decision D352)
    first = (
        await client.get(
            f"/api/v1/projects/{project.id}/traffic",
            params={"device_id": device["id"], "limit": 1},
            headers=admin.headers,
        )
    ).json()
    second = (
        await client.get(
            f"/api/v1/projects/{project.id}/traffic",
            params={
                "device_id": device["id"],
                "limit": 1,
                "before": first[0]["ingested_at"],
                "before_id": first[0]["source_event_id"],
            },
            headers=admin.headers,
        )
    ).json()
    assert len(first) == 1 and len(second) == 1
    assert second[0]["source_event_id"] != first[0]["source_event_id"]
    assert second[0]["ingested_at"] <= first[0]["ingested_at"]
    processed = (
        await client.get(
            f"/api/v1/projects/{project.id}/traffic",
            params={"device_id": device["id"], "status": ["processed", "failed"]},
            headers=admin.headers,
        )
    ).json()
    assert len(processed) == 2
    none = (
        await client.get(
            f"/api/v1/projects/{project.id}/traffic",
            params={"device_id": device["id"], "status": "failed"},
            headers=admin.headers,
        )
    ).json()
    assert none == []
    assert (
        await client.get(
            f"/api/v1/projects/{project.id}/traffic",
            params={"status": "nonsense"},
            headers=admin.headers,
        )
    ).status_code == 422
    count = (
        await client.get(
            f"/api/v1/projects/{project.id}/traffic/count",
            params={"device_id": device["id"]},
            headers=admin.headers,
        )
    ).json()
    assert count == {"count": 2}
    assert (
        await client.get(
            f"/api/v1/projects/{project.id}/traffic/count",
            params={"device_id": device["id"], "status": "failed"},
            headers=admin.headers,
        )
    ).json() == {"count": 0}

    traces = await client.get(
        f"/api/v1/projects/{project.id}/traces",
        params={"device_id": device["id"]},
        headers=admin.headers,
    )
    assert traces.status_code == 200 and len(traces.json()) == 2
    assert all(t["status"] == "success" for t in traces.json())
    by_status = (
        await client.get(
            f"/api/v1/projects/{project.id}/traces",
            params={"status": "failed"},
            headers=admin.headers,
        )
    ).json()
    assert by_status == []

    health = await client.get("/api/v1/system/health", headers=admin.headers)
    assert health.status_code == 200
    body = health.json()
    assert {w["name"] for w in body["workers"]} == {
        "ingest",
        "decoder",
        "export",
        "rules",
        "automation",
        "integration",
        "analysis",
    }
    assert any(s["id"] == source["id"] and s["events_last_hour"] == 2 for s in body["data_sources"])
    # the health dot's summary (decision D181) is for every signed-in account and reads the
    # workers, the lingering system alerts and the messages that wait too long (phase 54)
    from shared.enums import Role
    from tests.api.conftest import project_actor

    viewer = await project_actor(client, db, project, Role.PROJECT_VIEWER)
    status = await client.get("/api/v1/system/status", headers=viewer.headers)
    assert status.status_code == 200, status.text
    summary = status.json()
    assert summary["level"] in ("ok", "degraded") and summary["checked_at"]
    assert all(
        "worker" in r or "system alert" in r or "waiting to be decoded" in r
        for r in summary["reasons"]
    )
    assert (await client.get("/api/v1/system/status")).status_code == 401


def _tile(lon: float, lat: float, zoom: int) -> tuple[int, int]:
    import math

    n = 2**zoom
    x = int((lon + 180.0) / 360.0 * n)
    lat_rad = math.radians(lat)
    y = int((1.0 - math.log(math.tan(lat_rad) + 1 / math.cos(lat_rad)) / math.pi) / 2.0 * n)
    return x, y


async def test_current_state_tiles_and_track(client, db, bus):
    admin, project, entity, source, device, external_id = await _setup(client, db)
    start = datetime(2026, 4, 1, tzinfo=UTC)
    for i in range(30):
        await _feed(
            db,
            bus,
            source["id"],
            external_id,
            start + timedelta(minutes=i),
            -24.9 + i * 0.001,
            31.5 + i * 0.001,
        )

    current = await client.get(f"/api/v1/projects/{project.id}/map/current", headers=admin.headers)
    assert current.status_code == 200, current.text
    body = current.json()
    assert body["total"] == 1 and body["returned"] == 1 and body["use_tiles"] is False
    feature = body["features"][0]
    assert (
        feature["properties"]["name"] == "Rhino 14"
        and feature["properties"]["icon_key"] == "wildlife.rhino"
        and feature["properties"]["entity_type_label"] == "Animal"
    )
    assert feature["properties"]["assigned_since"] == "2026-01-01T00:00:00+00:00"
    assert feature["geometry"]["coordinates"] == [pytest.approx(31.529), pytest.approx(-24.871)]

    outside = (
        await client.get(
            f"/api/v1/projects/{project.id}/map/current",
            params={"bbox": "0,0,1,1"},
            headers=admin.headers,
        )
    ).json()
    assert outside["returned"] == 0 and outside["total"] == 1
    assert (
        await client.get(
            f"/api/v1/projects/{project.id}/map/current",
            params={"bbox": "bad"},
            headers=admin.headers,
        )
    ).status_code == 422

    x, y = _tile(31.529, -24.871, 5)
    tile = await client.get(
        f"/api/v1/projects/{project.id}/map/tiles/5/{x}/{y}.mvt", headers=admin.headers
    )
    assert (
        tile.status_code == 200
        and tile.headers["content-type"] == "application/vnd.mapbox-vector-tile"
    )
    assert len(tile.content) > 20 and b"entities" in tile.content
    empty = await client.get(
        f"/api/v1/projects/{project.id}/map/tiles/5/0/0.mvt", headers=admin.headers
    )
    assert empty.status_code == 200 and len(empty.content) == 0

    track = await client.get(
        f"/api/v1/projects/{project.id}/tracks",
        params={
            "entity_id": entity["id"],
            "from": start.isoformat(),
            "to": (start + timedelta(hours=1)).isoformat(),
            "max_points": 10,
        },
        headers=admin.headers,
    )
    assert track.status_code == 200, track.text
    body = track.json()
    assert body["total_points"] == 30 and body["step"] == 3
    assert body["returned_points"] == len(body["times"]) == len(body["geometry"]["coordinates"])
    assert 10 <= body["returned_points"] <= 11
    assert body["geometry"]["type"] == "LineString"
    assert body["times"][0].startswith("2026-04-01T00:00:00") and body["times"][-1].startswith(
        "2026-04-01T00:29:00"
    )

    full = (
        await client.get(
            f"/api/v1/projects/{project.id}/tracks",
            params={
                "device_id": device["id"],
                "from": start.isoformat(),
                "to": (start + timedelta(hours=1)).isoformat(),
            },
            headers=admin.headers,
        )
    ).json()
    assert full["returned_points"] == 30 and full["step"] == 1
    assert (
        await client.get(f"/api/v1/projects/{project.id}/tracks", headers=admin.headers)
    ).status_code == 422


async def test_traffic_rows_carry_the_channel_and_frame_details(client, db, bus):
    """A Bluetooth frame and a LoRaWAN uplink of the same device: the rows say which channel
    delivered them and carry the frame length and delivery time, so the tables can show
    LoRaWAN columns only where they apply (phase 15)."""
    from shared.connectivity.base import InboundMessage
    from shared.enums import IngestionMethod
    from shared.ingest import commit_and_publish, store_inbound
    from shared.models import DataSource

    admin, project, _entity, source, device, external_id = await _setup(client, db)
    when = datetime(2026, 6, 1, 8, tzinfo=UTC)
    await _feed(db, bus, source["id"], external_id, when, -24.9, 31.5)
    source_row = await db.get(DataSource, uuid.UUID(source["id"]))
    frame = InboundMessage(
        external_id=external_id,
        event_type="uplink",
        payload={"data_hex": "0e940500a7100000"},
        acquisition_channel=AcquisitionChannel.WEBBLE,
        ingestion_method=IngestionMethod.BROWSER_SYNC,
        provider_metadata={"log_file_id": str(uuid.uuid4())},
        ble_synced_at=when + timedelta(hours=2),
        device_id=uuid.UUID(device["id"]),
    )
    stored = await store_inbound(db, source_row, frame)
    await commit_and_publish(db, bus, [stored])
    rows = (
        await client.get(
            f"/api/v1/projects/{project.id}/traffic",
            params={"from": (when - timedelta(hours=1)).isoformat()},
            headers=admin.headers,
        )
    ).json()
    by_channel = {r["acquisition_channel"]: r for r in rows if r["device_id"] == device["id"]}
    lorawan, ble = by_channel["lorawan"], by_channel["webble"]
    assert lorawan["ingestion_method"] == "mqtt" and lorawan["f_port"] == 13
    assert lorawan["delivered_at"] is None and lorawan["log_file_id"] is None
    assert ble["ingestion_method"] == "browser_sync" and ble["frame_bytes"] == 8
    assert ble["delivered_at"].startswith("2026-06-01T10:00") and ble["log_file_id"]
    assert ble["f_port"] is None and ble["gateway_count"] == 0


async def test_a_project_sees_a_moved_device_s_messages_from_its_own_spans_alone(client, db, bus):
    """Tim, 2026-10-26: after SP051307's boundary moved, the new project's Traffic still listed
    the device's messages from its old project. A message belongs to the project the device was
    assigned to at its delivery time (decision D359); the all scope keeps everything."""
    from shared.enums import Role
    from tests.api.conftest import project_actor

    admin, project, _entity, source, device, external_id = await _setup(client, db)
    h = admin.headers
    other = await create_project(db)
    now = datetime.now(UTC)
    await _feed(db, bus, source["id"], external_id, now - timedelta(hours=3), 1.0, 1.0)
    await _feed(db, bus, source["id"], external_id, now - timedelta(hours=1), 1.0, 1.0)
    moment = (now - timedelta(hours=2)).isoformat()
    moved = await client.post(
        "/api/v1/devices/move",
        json={"device_ids": [device["id"]], "project_id": str(other.id), "start": moment},
        headers=h,
    )
    assert moved.status_code == 200, moved.text
    both = (
        await client.get(
            "/api/v1/projects/all/traffic", params={"device_id": device["id"]}, headers=h
        )
    ).json()
    assert len(both) == 2
    newer, older = sorted(both, key=lambda r: r["time"], reverse=True)
    ids = lambda rows: {r["source_event_id"] for r in rows}  # noqa: E731
    old_rows = (await client.get(f"/api/v1/projects/{project.id}/traffic", headers=h)).json()
    new_rows = (await client.get(f"/api/v1/projects/{other.id}/traffic", headers=h)).json()
    assert ids(old_rows) == {older["source_event_id"]}
    assert ids(new_rows) == {newer["source_event_id"]}
    count = await client.get(f"/api/v1/projects/{other.id}/traffic/count", headers=h)
    assert count.json()["count"] == 1
    # a trace is judged at its start, which for both messages lies after the move's moment
    traces = (await client.get(f"/api/v1/projects/{other.id}/traces", headers=h)).json()
    assert len([t for t in traces if t["device_id"] == device["id"]]) == 2
    traces = (await client.get(f"/api/v1/projects/{project.id}/traces", headers=h)).json()
    assert [t for t in traces if t["device_id"] == device["id"]] == []
    # a member of the new project opens the newer message, never the older one
    viewer = await project_actor(client, db, other, Role.PROJECT_VIEWER)

    def url(row: dict) -> str:
        return f"/api/v1/source-events/{row['source_event_id']}?ingested_at={row['ingested_at']}"

    assert (await client.get(url(newer), headers=viewer.headers)).status_code == 200
    assert (await client.get(url(older), headers=viewer.headers)).status_code == 404
    assert (await client.get(url(older), headers=h)).status_code == 200


async def test_an_entity_without_a_device_today_keeps_its_position_and_no_device_health(
    client, db, bus
):
    """Decision D361 (Tim, 2026-10-27: entity Tim kept showing the fresh status of the device
    that had left it two days before): the map takes the device from the assignment valid
    now; once the device is gone the entity keeps its last position and last seen alone."""
    from sqlalchemy import func, update

    from shared.models import DeviceEntityAssignment

    admin, project, _entity, source, device, external_id = await _setup(client, db)
    at = datetime(2026, 4, 1, tzinfo=UTC)
    await _feed(db, bus, source["id"], external_id, at, -24.9, 31.5)
    url = f"/api/v1/projects/{project.id}/map/current"
    before = (await client.get(url, headers=admin.headers)).json()["features"][0]["properties"]
    assert before["device_id"] == device["id"]
    assert before["assigned_since"] == "2026-01-01T00:00:00+00:00"
    assert before["device_last_seen_at"] is not None

    # the device leaves the entity the day after the fix
    await db.execute(
        update(DeviceEntityAssignment)
        .where(DeviceEntityAssignment.device_id == uuid.UUID(device["id"]))
        .values(
            validity=func.tstzrange(
                func.lower(DeviceEntityAssignment.validity), at + timedelta(days=1), "[)"
            )
        )
    )
    await db.commit()
    body = (await client.get(url, headers=admin.headers)).json()
    assert body["total"] == 1, "the entity stays on the map where it was last seen"
    after = body["features"][0]["properties"]
    assert after["position_time"] == "2026-04-01T00:00:00+00:00"
    assert after["last_seen_at"] is not None
    for key in (
        "device_id",
        "assigned_since",
        "health_level",
        "battery_voltage",
        "battery_percent",
        "last_status_at",
        "device_last_seen_at",
        "last_movement_at",
        "uptime",
    ):
        assert after[key] is None, key
