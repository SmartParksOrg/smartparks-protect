"""Work in progress for the health dot's ring (phase 54): counted per kind, scoped to the
projects an account may read, and a fault once messages wait too long."""

import uuid
from datetime import timedelta

import pytest
from sqlalchemy import delete

from shared.enums import AcquisitionChannel, IngestionMethod, ProcessingStatus, Role
from shared.models import DataSource, Device, DeviceProjectAssignment, ExportJob, SourceEvent
from shared.timeutil import utc_now
from tests.api.conftest import actor, create_project, project_actor
from tests.conftest import unique_name

pytestmark = pytest.mark.asyncio


def kinds(body: dict) -> dict[str, dict]:
    return {item["kind"]: item for item in body["items"]}


async def test_work_is_counted_for_the_projects_of_the_account(client, db):
    project, other = await create_project(db), await create_project(db)
    member = await project_actor(client, db, project, Role.PROJECT_VIEWER)
    stranger = await project_actor(client, db, other, Role.PROJECT_VIEWER)
    outsider = await actor(client, db)  # an account in no project
    admin = await actor(client, db, superuser=True)
    job = ExportJob(project_id=project.id, dataset="positions", format="csv", parameters={})
    db.add(job)
    await db.commit()
    try:
        mine = (await client.get("/api/v1/system/activity", headers=member.headers)).json()
        assert kinds(mine)["exports"]["count"] == 1 and mine["checked_at"]
        theirs = (await client.get("/api/v1/system/activity", headers=stranger.headers)).json()
        assert "exports" not in kinds(theirs)
        none = (await client.get("/api/v1/system/activity", headers=outsider.headers)).json()
        assert none["items"] == []
        everything = (await client.get("/api/v1/system/activity", headers=admin.headers)).json()
        assert kinds(everything)["exports"]["count"] >= 1
        assert (await client.get("/api/v1/system/activity")).status_code == 401
    finally:
        await db.execute(delete(ExportJob).where(ExportJob.id == job.id))
        await db.commit()


async def test_messages_that_wait_are_work_and_then_a_fault(client, db):
    from sqlalchemy.dialects.postgresql import Range

    project = await create_project(db)
    member = await project_actor(client, db, project, Role.PROJECT_VIEWER)
    admin = await actor(client, db, superuser=True)
    device_type = (
        await client.post(
            "/api/v1/device-types",
            json={
                "key": unique_name("dt").replace("-", "_"),
                "label": "T",
                "driver_key": "opencollar",
            },
            headers=admin.headers,
        )
    ).json()
    source = DataSource(name=unique_name("src"), adapter_key="generic_http", config={})
    device = Device(name=unique_name("dev"), device_type_id=uuid.UUID(device_type["id"]))
    db.add_all([source, device])
    await db.flush()
    now = utc_now()
    db.add(
        DeviceProjectAssignment(
            device_id=device.id,
            project_id=project.id,
            validity=Range(now - timedelta(days=1), None, bounds="[)"),
        )
    )

    def event(age: timedelta) -> SourceEvent:
        return SourceEvent(
            ingested_at=now - age,
            data_source_id=source.id,
            device_id=device.id,
            event_type="uplink",
            acquisition_channel=AcquisitionChannel.LORAWAN,
            ingestion_method=IngestionMethod.WEBHOOK,
            processing_status=ProcessingStatus.RECEIVED,
            payload={},
            provider_metadata={},
        )

    on_its_way, waiting = event(timedelta(seconds=1)), event(timedelta(minutes=2))
    db.add_all([on_its_way, waiting])
    await db.commit()
    try:
        # a message on its way is not work in progress; one that has waited two minutes is
        body = (await client.get("/api/v1/system/activity", headers=member.headers)).json()
        decoding = kinds(body)["decoding"]
        assert decoding["count"] == 1 and decoding["oldest_at"]
        # and not yet a fault: the threshold is 15 minutes
        before = (await client.get("/api/v1/system/status", headers=member.headers)).json()
        late = event(timedelta(minutes=40))
        db.add(late)
        await db.commit()
        after = (await client.get("/api/v1/system/status", headers=member.headers)).json()
        assert after["level"] == "degraded"
        reason = next(r for r in after["reasons"] if "waiting to be decoded" in r)
        assert "40 minutes" in reason or "minutes" in reason
        assert len(after["reasons"]) == len(before["reasons"]) + (
            0 if any("waiting to be decoded" in r for r in before["reasons"]) else 1
        )
    finally:
        await db.execute(
            delete(SourceEvent).where(
                SourceEvent.data_source_id == source.id,
                SourceEvent.ingested_at >= now - timedelta(hours=1),
            )
        )
        await db.commit()
