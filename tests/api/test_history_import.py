"""History a platform kept, brought in on a data source (decision D484): stored samples become
source events with the frame written again, once, and the device's first assignment moves back
to them."""

import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import select

from shared.connectivity.adapters import akenza
from shared.connectivity.base import StoredSample
from shared.models import DeviceProjectAssignment, SourceEvent
from tests.api.conftest import actor, create_project
from tests.conftest import unique_name

pytestmark = pytest.mark.asyncio

POSITION = {
    "fix_timestamp": 1797343226,
    "latitude": 46.1535757,
    "h_acc_est": 20,
    "longitude": 8.8538702,
}


def sample(at: datetime, fields: dict) -> StoredSample:
    return StoredSample(at, fields, {"timestamp": at.isoformat(), "data": fields})


async def test_history_is_imported_once(client, db, monkeypatch):
    admin = await actor(client, db, superuser=True)
    h = admin.headers
    project = await create_project(db)
    device_type = (
        await client.post(
            "/api/v1/device-types",
            json={
                "key": unique_name("dt").replace("-", "_"),
                "label": "T",
                "driver_key": "opencollar",
            },
            headers=h,
        )
    ).json()
    source = (
        await client.post(
            "/api/v1/data-sources",
            json={
                "name": unique_name("akenza"),
                "adapter_key": "akenza",
                "config": {"workspace_id": "ws1"},
                "credentials": {"api_key": "k"},
            },
            headers=h,
        )
    ).json()
    dev_eui = uuid.uuid4().hex[:16].upper()
    header = (
        "device_name,external_identifier,device_type,datasource,project,effective_from,entity\n"
    )
    row = (
        f"{unique_name('SP05')},{dev_eui},{device_type['key']},{source['name']},{project.name},"
        "2026-12-15T11:00:00+00:00,\n"
    )
    imported = await client.post(
        "/api/v1/devices/import",
        files={"file": ("devices.csv", (header + row).encode(), "text/csv")},
        headers=h,
    )
    assert imported.status_code == 200, imported.text
    device_id = uuid.UUID(imported.json()["rows"][0]["device_id"])

    older = datetime(2026, 10, 1, 8, 0, 5, 120000, tzinfo=UTC)
    newer = datetime(2026, 12, 15, 14, 0, 31, 43000, tzinfo=UTC)
    asked: list[str] = []

    async def history(self, external_id, attributes):
        asked.append(external_id)
        return [
            sample(older, {**POSITION, "fix_timestamp": 1790841600}),
            sample(datetime(2026, 11, 1, tzinfo=UTC), {"type": "JOIN_ACCEPT"}),
            sample(newer, POSITION),
        ]

    monkeypatch.setattr(akenza.AkenzaManagement, "list_history", history)
    base = f"/api/v1/data-sources/{source['id']}"
    first = await client.post(f"{base}/import-history", headers=h)
    assert first.status_code == 200, first.text
    assert first.json() == {
        "devices": 1,
        "found": 3,
        "known": 0,
        "unreadable": 1,
        "imported": 2,
        "remaining": 0,
    }
    assert asked == [dev_eui]
    events = (
        await db.scalars(
            select(SourceEvent)
            .where(SourceEvent.data_source_id == uuid.UUID(source["id"]))
            .order_by(SourceEvent.network_received_at)
        )
    ).all()
    assert [e.network_received_at for e in events] == [older, newer]
    assert all(e.device_id == device_id for e in events)
    meta = events[1].provider_metadata
    assert meta["rebuilt_from"] == "decoded_history" and meta["f_port"] == 13
    assert meta["frame_hex"] == "930efa47216b0d7a821b4efe46051400"
    assert events[1].payload["data"] == POSITION
    # the device's only project assignment now begins at its oldest record: the fix of the
    # oldest sample, which the device took before the uplink that carried it
    assignment = await db.scalar(
        select(DeviceProjectAssignment).where(DeviceProjectAssignment.device_id == device_id)
    )
    await db.refresh(assignment)
    assert assignment.validity.lower == datetime.fromtimestamp(1790841600, UTC) < older

    again = (await client.post(f"{base}/import-history", headers=h)).json()
    assert again["known"] == 2 and again["imported"] == 0 and again["unreadable"] == 1


async def test_a_source_without_history_says_so(client, db):
    admin = await actor(client, db, superuser=True)
    source = (
        await client.post(
            "/api/v1/data-sources",
            json={
                "name": unique_name("mqtt"),
                "adapter_key": "generic_mqtt",
                "config": {"host": "broker.example.org"},
            },
            headers=admin.headers,
        )
    ).json()
    response = await client.post(
        f"/api/v1/data-sources/{source['id']}/import-history", headers=admin.headers
    )
    assert response.status_code in (409, 422)
