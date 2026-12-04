"""Device reads with what the current state knows: last seen, health, the entity tracked today,
the project and the data sources. Shared by the devices and the entities routers, so both judge
a device's health by the same rule (decision D286)."""

import uuid
from datetime import datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from protect_api.crud import geom_to_geojson
from protect_api.schemas.domain import AttentionFlag, DeviceRead
from protect_api.schemas.log_files import WalkRead
from shared import reprocessing
from shared.config import get_settings
from shared.device_drivers.registry import DRIVERS
from shared.domain.battery import resolve as resolve_battery
from shared.domain.health import device_health
from shared.models import (
    DataSource,
    Device,
    DeviceCurrentState,
    DeviceEntityAssignment,
    DeviceProjectAssignment,
    DeviceType,
    Entity,
    ExternalIdentity,
)
from shared.timeutil import utc_now

#: How far before an assignment a device's first message may lie without a word about it.
SLACK = timedelta(hours=1)
#: An active device on no entity is named while it was heard this recently.
HEARD_WITHIN = timedelta(days=7)


def _day(moment: datetime) -> str:
    return moment.date().isoformat()


def attention_of(
    *,
    status: str,
    now: datetime,
    first_seen_at: datetime | None,
    first_project_at: datetime | None,
    first_entity_at: datetime | None,
    in_project: bool,
    on_entity: bool,
    state: DeviceCurrentState | None,
) -> list[AttentionFlag]:
    """What about a device wants a person's action (decision D464), from what a list can read
    in one go: a clock that runs ahead, messages from before its first project or its first
    entity (they belong to nobody until an assignment is moved back), and an active device
    that sends while it is on no entity. The first message heard stands for the first data;
    the device page counts the records themselves."""
    flags: list[AttentionFlag] = []
    ahead = now + timedelta(seconds=get_settings().clock_ahead_tolerance_seconds)
    newest = state.latest_position_time if state is not None else None
    if newest is not None and newest > ahead:
        flags.append(
            AttentionFlag(
                code="clock_ahead",
                text="Its clock runs ahead: the newest position lies in the future.",
            )
        )
    if (
        first_seen_at is not None
        and first_project_at is not None
        and first_seen_at < first_project_at - SLACK
    ):
        flags.append(
            AttentionFlag(
                code="data_before_project",
                text=f"It sent data from {_day(first_seen_at)}, before it joined a project on "
                f"{_day(first_project_at)}.",
            )
        )
    if (
        first_seen_at is not None
        and first_entity_at is not None
        and first_seen_at < first_entity_at - SLACK
    ):
        flags.append(
            AttentionFlag(
                code="data_before_entity",
                text=f"It sent data from {_day(first_seen_at)}, before its first entity on "
                f"{_day(first_entity_at)}.",
            )
        )
    heard = state.last_seen_at if state is not None else None
    if (
        status == "active"
        and in_project
        and not on_entity
        and heard is not None
        and heard > now - HEARD_WITHIN
    ):
        flags.append(AttentionFlag(code="no_entity", text="It sends data and is on no entity."))
    return flags


async def with_state(session: AsyncSession, devices: list[Device]) -> list[DeviceRead]:
    """Device reads with last seen and health from the current state, one query for all."""
    reads = [DeviceRead.model_validate(d) for d in devices]
    for device, read in zip(devices, reads, strict=True):
        read.static_position = geom_to_geojson(device.static_geom)
    if not devices:
        return reads
    ids = [d.id for d in devices]
    states = {
        s.device_id: s
        for s in (
            await session.scalars(
                select(DeviceCurrentState).where(DeviceCurrentState.device_id.in_(ids))
            )
        ).all()
    }
    types = {
        t.id: t
        for t in (
            await session.scalars(
                select(DeviceType).where(DeviceType.id.in_({d.device_type_id for d in devices}))
            )
        ).all()
    }
    now = utc_now()
    tracking = {
        device_id: (entity_id, name, group_id)
        for device_id, entity_id, name, group_id in (
            await session.execute(
                select(DeviceEntityAssignment.device_id, Entity.id, Entity.name, Entity.group_id)
                .join(Entity, Entity.id == DeviceEntityAssignment.entity_id)
                .where(
                    DeviceEntityAssignment.device_id.in_(ids),
                    DeviceEntityAssignment.validity.op("@>")(now),
                )
            )
        ).all()
    }
    current_projects = {
        device_id: project_id
        for device_id, project_id in (
            await session.execute(
                select(DeviceProjectAssignment.device_id, DeviceProjectAssignment.project_id).where(
                    DeviceProjectAssignment.device_id.in_(ids),
                    DeviceProjectAssignment.validity.op("@>")(now),
                )
            )
        ).all()
    }
    source_names: dict[uuid.UUID, list[str]] = {}
    for device_id, name in (
        await session.execute(
            select(ExternalIdentity.device_id, DataSource.name)
            .join(DataSource, DataSource.id == ExternalIdentity.data_source_id)
            .where(ExternalIdentity.device_id.in_(ids), ExternalIdentity.ignored.is_(False))
            .distinct()
            .order_by(DataSource.name)
        )
    ).all():
        source_names.setdefault(device_id, []).append(name)
    first_seen: dict[uuid.UUID | None, datetime | None] = {
        device_id: seen
        for device_id, seen in (
            await session.execute(
                select(ExternalIdentity.device_id, func.min(ExternalIdentity.first_seen_at))
                .where(ExternalIdentity.device_id.in_(ids))
                .group_by(ExternalIdentity.device_id)
            )
        ).all()
    }
    first_project: dict[uuid.UUID, datetime | None] = {
        device_id: start
        for device_id, start in (
            await session.execute(
                select(
                    DeviceProjectAssignment.device_id,
                    func.min(func.lower(DeviceProjectAssignment.validity)),
                )
                .where(DeviceProjectAssignment.device_id.in_(ids))
                .group_by(DeviceProjectAssignment.device_id)
            )
        ).all()
    }
    first_entity: dict[uuid.UUID, datetime | None] = {
        device_id: start
        for device_id, start in (
            await session.execute(
                select(
                    DeviceEntityAssignment.device_id,
                    func.min(func.lower(DeviceEntityAssignment.validity)),
                )
                .where(DeviceEntityAssignment.device_id.in_(ids))
                .group_by(DeviceEntityAssignment.device_id)
            )
        ).all()
    }
    for device, read in zip(devices, reads, strict=True):
        read.attention = attention_of(
            status=device.status,
            now=now,
            first_seen_at=first_seen.get(device.id),
            first_project_at=first_project.get(device.id),
            first_entity_at=first_entity.get(device.id),
            in_project=device.id in current_projects,
            on_entity=device.id in tracking,
            state=states.get(device.id),
        )
    for device, read in zip(devices, reads, strict=True):
        read.project_id = current_projects.get(device.id)
        read.data_source_names = source_names.get(device.id, [])
        if device.id in tracking:
            read.entity_id, read.entity_name, read.group_id = tracking[device.id]
        state = states.get(device.id)
        if state is None:
            continue
        device_type = types.get(device.device_type_id)
        driver = DRIVERS.get(device_type.driver_key) if device_type else None
        read.last_seen_at = state.last_seen_at
        read.data_received_at = state.updated_at
        read.health = device_health(
            getattr(driver, "health", None),
            latest_measurements=state.latest_measurements,
            latest_state=state.latest_state,
            latest_state_time=state.latest_state_time,
            last_seen_at=state.last_seen_at,
            last_movement_at=state.last_movement_at,
            last_fix_movement_at=state.last_fix_movement_at,
            last_reset_at=state.last_reset_at,
            battery=resolve_battery(
                device.attributes,
                device_type.default_settings if device_type else None,
                driver,
            ).profile,
        )
    return reads


async def walk_reads(session: AsyncSession, walks: list[reprocessing.Walk]) -> list[WalkRead]:
    """The walks with the names a person reads: the identity's external id and the device."""
    if not walks:
        return []
    external_ids: dict[uuid.UUID, str] = {
        identity_id: external_id
        for identity_id, external_id in (
            await session.execute(
                select(ExternalIdentity.id, ExternalIdentity.external_id).where(
                    ExternalIdentity.id.in_([w.identity_id for w in walks])
                )
            )
        ).all()
    }
    names: dict[uuid.UUID, str] = {
        device_id: name
        for device_id, name in (
            await session.execute(
                select(Device.id, Device.name).where(Device.id.in_([w.device_id for w in walks]))
            )
        ).all()
    }
    return [
        WalkRead(
            identity_id=w.identity_id,
            external_id=external_ids.get(w.identity_id),
            device_id=w.device_id,
            device_name=names.get(w.device_id),
            total=w.total,
            done=w.done,
            begun=w.begun,
        )
        for w in sorted(walks, key=lambda w: (names.get(w.device_id) or "", str(w.identity_id)))
    ]
