"""Settings read and changed in one send (phase 53, decision D457): the preview of a draft,
the send, the batch as it is fed to the device, and what a person can still do about it."""

import uuid
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from protect_api.audit import record_audit
from protect_api.auth.users import current_active_user
from protect_api.bus import get_bus
from protect_api.routers.control import _control_permissions, _table_release
from protect_api.routers.devices import _visible_device
from protect_api.schemas.control import (
    SettingBatchCreate,
    SettingBatchItemPreview,
    SettingBatchItemRead,
    SettingBatchPreview,
    SettingBatchRead,
)
from shared.bus import RedisStreamsBus
from shared.control.actions import actions_of
from shared.control.batches import (
    READ_ACTION,
    WRITE_ACTION,
    Requested,
    create_batch,
    item_state,
    items_of,
    judge_items,
    resume,
    withdraw,
)
from shared.control.commands import Actor, driver_for, select_route
from shared.database import get_session
from shared.domain.reporting import declared_intervals
from shared.enums import AcquisitionChannel
from shared.models import Command, DataSource, Device, DeviceType, SettingBatch, User
from shared.permissions import Permission
from shared.timeutil import utc_now
from shared.trace import ApplicationError

router = APIRouter(tags=["control"])

#: How long a finished batch stays on the Settings tab.
SHOWN_FOR = timedelta(hours=24)


async def _may(
    session: AsyncSession, user: User, device: Device, body: SettingBatchCreate
) -> uuid.UUID | None:
    """The permission of each kind of item, as the single commands ask it."""
    project_id, permissions = await _control_permissions(session, user, device)
    _, driver = await driver_for(session, device)
    actions = actions_of(driver)
    for kind, key in (("write", WRITE_ACTION), ("read", READ_ACTION)):
        if not any(i.kind == kind for i in body.items):
            continue
        action = actions.get(key)
        if action is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, f"No action {key} for this device")
        if action.permission not in permissions:
            raise HTTPException(
                status.HTTP_403_FORBIDDEN, f"Permission {action.permission} required"
            )
    return project_id


async def _read_back(session: AsyncSession, device: Device, body: SettingBatchCreate) -> bool:
    """The person's choice, or by the route: asked back over LoRaWAN, not over a satellite,
    where the answer costs a second message (decision D445)."""
    if body.read_back is not None:
        return body.read_back
    route, _ = await select_route(session, device, preferred_source_id=body.route_data_source_id)
    return route is None or route.channel != AcquisitionChannel.IRIDIUM


def _requested(body: SettingBatchCreate) -> list[Requested]:
    return [Requested(i.kind, i.setting, i.value) for i in body.items]


async def _read(session: AsyncSession, batch: SettingBatch) -> SettingBatchRead:
    items = await items_of(session, batch.id)
    ids = [i.command_id for i in items if i.command_id is not None]
    commands = (
        {c.id: c for c in (await session.scalars(select(Command).where(Command.id.in_(ids)))).all()}
        if ids
        else {}
    )
    source = (
        await session.get(DataSource, batch.route_data_source_id)
        if batch.route_data_source_id
        else None
    )
    rows = []
    for item in items:
        command = commands.get(item.command_id) if item.command_id else None
        state = item_state(item, command)
        detail = None
        if command is not None and state in ("failed", "differs"):
            detail = command.error_message
        rows.append(
            SettingBatchItemRead(
                id=item.id,
                position=item.position,
                kind=item.kind,
                setting=item.setting,
                value=item.value,
                state=state,
                command_id=item.command_id,
                detail=detail,
                updated_at=command.updated_at if command is not None else None,
            )
        )
    return SettingBatchRead(
        id=batch.id,
        device_id=batch.device_id,
        status=batch.status,
        created_at=batch.created_at,
        read_back=batch.read_back,
        route_data_source_id=batch.route_data_source_id,
        route_name=source.name if source else None,
        items=rows,
    )


@router.post("/devices/{device_id}/setting-batches/preview", response_model=SettingBatchPreview)
async def preview_setting_batch(
    device_id: uuid.UUID,
    body: SettingBatchCreate,
    user: User = Depends(current_active_user),
    session: AsyncSession = Depends(get_session),
) -> SettingBatchPreview:
    """What the send would be and whether it may go, without sending or storing anything."""
    device = await _visible_device(session, user, device_id)
    await _may(session, user, device, body)
    read_back = await _read_back(session, device, body)
    judgement = await judge_items(
        session,
        device,
        _requested(body),
        server_admin=user.is_superuser,
        route_source_id=body.route_data_source_id,
        read_back=read_back,
        typed_name=body.typed_name,
    )
    device_type = (
        await session.get(DeviceType, device.device_type_id) if device.device_type_id else None
    )
    declared = await declared_intervals(session, device, device_type, utc_now())
    known = [pair[0] for pair in (declared.fix, declared.status) if pair is not None]
    _, driver = await driver_for(session, device)
    return SettingBatchPreview(
        allowed=judgement.allowed,
        reason=judgement.reason,
        items=[
            SettingBatchItemPreview(
                kind=i.kind,
                setting=i.setting,
                value=i.value,
                allowed=i.allowed,
                reason=i.reason,
                risk=i.risk,
                risk_why=i.risk_why,
                typed_name=i.typed_name,
                f_port=i.f_port,
                payload_hex=i.payload_hex,
            )
            for i in judgement.items
        ],
        route=judgement.channel,
        route_name=judgement.route_name,
        route_data_source_id=judgement.data_source_id,
        read_back=read_back,
        downlinks=judgement.downlinks,
        windows=judgement.windows,
        interval_seconds=min(known) if known else None,
        table_release=_table_release(driver, device.firmware_version),
    )


@router.post(
    "/devices/{device_id}/setting-batches",
    response_model=SettingBatchRead,
    status_code=status.HTTP_201_CREATED,
)
async def send_setting_batch(
    device_id: uuid.UUID,
    body: SettingBatchCreate,
    user: User = Depends(current_active_user),
    session: AsyncSession = Depends(get_session),
    bus: RedisStreamsBus = Depends(get_bus),
) -> SettingBatchRead:
    """Send the changes and questions. Protect releases them to the device a few at a time;
    a send while one is still on its way joins it."""
    device = await _visible_device(session, user, device_id)
    project_id = await _may(session, user, device, body)
    try:
        batch, messages = await create_batch(
            session,
            device,
            _requested(body),
            actor=Actor(kind="user", user_id=user.id, server_admin=user.is_superuser),
            project_id=project_id,
            route_source_id=body.route_data_source_id,
            read_back=await _read_back(session, device, body),
            typed_name=body.typed_name,
        )
    except ApplicationError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, error.message) from None
    await record_audit(
        session,
        user=user,
        action="setting_batch.created",
        object_type="setting_batch",
        object_id=str(batch.id),
        project_id=project_id,
        details={
            "device_id": str(device.id),
            "writes": [i.setting for i in body.items if i.kind == "write"],
            "reads": [i.setting for i in body.items if i.kind == "read"],
        },
    )
    answer = await _read(session, batch)
    await session.commit()
    for topic, payload in messages:
        await bus.publish(topic, payload)
    return answer


@router.get("/devices/{device_id}/setting-batches/current", response_model=SettingBatchRead | None)
async def current_setting_batch(
    device_id: uuid.UUID,
    user: User = Depends(current_active_user),
    session: AsyncSession = Depends(get_session),
) -> SettingBatchRead | None:
    """The send that is on its way, or the last one of the past day; none otherwise."""
    device = await _visible_device(session, user, device_id)
    batch = await session.scalar(
        select(SettingBatch)
        .where(
            SettingBatch.device_id == device.id,
            (SettingBatch.status.in_(["active", "stopped"]))
            | (SettingBatch.updated_at > utc_now() - SHOWN_FOR),
        )
        .order_by(SettingBatch.created_at.desc())
        .limit(1)
    )
    return await _read(session, batch) if batch is not None else None


async def _owned(
    session: AsyncSession, user: User, device_id: uuid.UUID, batch_id: uuid.UUID
) -> tuple[Device, SettingBatch, uuid.UUID | None]:
    device = await _visible_device(session, user, device_id)
    project_id, permissions = await _control_permissions(session, user, device)
    if Permission.DEVICES_CONTROL not in permissions:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, f"Permission {Permission.DEVICES_CONTROL} required"
        )
    batch = await session.get(SettingBatch, batch_id, with_for_update=True)
    if batch is None or batch.device_id != device.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such send for this device")
    return device, batch, project_id


@router.post(
    "/devices/{device_id}/setting-batches/{batch_id}/withdraw", response_model=SettingBatchRead
)
async def withdraw_setting_batch(
    device_id: uuid.UUID,
    batch_id: uuid.UUID,
    user: User = Depends(current_active_user),
    session: AsyncSession = Depends(get_session),
) -> SettingBatchRead:
    """Drop what Protect has not released to the network yet."""
    device, batch, project_id = await _owned(session, user, device_id, batch_id)
    dropped = await withdraw(session, batch)
    await record_audit(
        session,
        user=user,
        action="setting_batch.withdrawn",
        object_type="setting_batch",
        object_id=str(batch.id),
        project_id=project_id,
        details={"device_id": str(device.id), "withdrawn": dropped},
    )
    answer = await _read(session, batch)
    await session.commit()
    return answer


@router.post(
    "/devices/{device_id}/setting-batches/{batch_id}/resume", response_model=SettingBatchRead
)
async def resume_setting_batch(
    device_id: uuid.UUID,
    batch_id: uuid.UUID,
    user: User = Depends(current_active_user),
    session: AsyncSession = Depends(get_session),
    bus: RedisStreamsBus = Depends(get_bus),
) -> SettingBatchRead:
    """Send the rest of a batch that stopped on a failed change."""
    device, batch, project_id = await _owned(session, user, device_id, batch_id)
    try:
        messages = await resume(session, batch)
    except ApplicationError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, error.message) from None
    await record_audit(
        session,
        user=user,
        action="setting_batch.resumed",
        object_type="setting_batch",
        object_id=str(batch.id),
        project_id=project_id,
        details={"device_id": str(device.id)},
    )
    answer = await _read(session, batch)
    await session.commit()
    for topic, payload in messages:
        await bus.publish(topic, payload)
    return answer
