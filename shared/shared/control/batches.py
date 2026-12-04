"""Several setting changes and questions for one device, fed to it a few at a time (phase 53,
decision D457).

A person collects changes in the topics of the Settings tab and sends them in one go. A
device's firmware handles three queued downlinks per receive window and a change with its
read-back takes two, so Protect holds the batch and releases the items as ordinary commands
through `request_command` while the device has room. Nothing here encodes or delivers: the
gate, the table of the device's firmware and the route are those of every other command.
"""

import uuid
from dataclasses import dataclass, field
from typing import Any

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from shared.control.actions import ControlAction, EncodeContext, actions_of
from shared.control.commands import (
    FINAL,
    Actor,
    command_message,
    driver_for,
    request_command,
    select_route,
)
from shared.control.gate import MAX_WAITING, WAITING, downlink_mode, judge
from shared.enums import CommandStatus, ErrorCode
from shared.logger import get_logger
from shared.models import Command, Device, SettingBatch, SettingBatchItem
from shared.trace import ApplicationError

log = get_logger("control.batches")

WRITE_ACTION = "SET_SETTING"
READ_ACTION = "REQUEST_SETTING"
#: The most items one send may carry; a topic has a few dozen settings at most.
MAX_ITEMS = 60

Messages = list[tuple[str, dict[str, Any]]]


@dataclass(frozen=True, slots=True)
class Requested:
    """One item as a person asked for it."""

    kind: str  # write or read
    setting: str
    value: Any = None


@dataclass(slots=True)
class Judged:
    """What one item would be and whether it may be sent, before anything is stored."""

    kind: str
    setting: str
    value: Any
    allowed: bool = False
    reason: str | None = None
    risk: str | None = None
    risk_why: str | None = None
    typed_name: bool = False
    f_port: int | None = None
    payload_hex: str | None = None


@dataclass(slots=True)
class Judgement:
    items: list[Judged] = field(default_factory=list)
    route_name: str | None = None
    channel: str | None = None
    data_source_id: uuid.UUID | None = None
    reason: str | None = None
    #: Downlinks the batch takes, with a read-back counted as one of its own.
    downlinks: int = 0
    #: Receive windows of the device it takes at least, three downlinks a window.
    windows: int = 0

    @property
    def allowed(self) -> bool:
        return self.reason is None and bool(self.items) and all(i.allowed for i in self.items)


def _parameters(item: Requested | SettingBatchItem, read_back: bool) -> dict[str, Any]:
    if item.kind == "write":
        return {"setting": item.setting, "value": item.value, "read_back": read_back}
    return {"setting": item.setting}


def _places(kind: str, read_back: bool) -> int:
    """Downlinks an item puts in the device's queue."""
    return 2 if kind == "write" and read_back else 1


def windows_for(kinds: list[str], read_back: bool) -> int:
    """Receive windows a batch takes at least: items go in order, and an item goes only when
    it fits the window whole."""
    windows, room = 0, 0
    for kind in kinds:
        places = _places(kind, read_back)
        if places > room:
            windows, room = windows + 1, MAX_WAITING
        room -= places
    return windows


async def judge_items(
    session: AsyncSession,
    device: Device,
    items: list[Requested],
    *,
    server_admin: bool,
    route_source_id: uuid.UUID | None,
    read_back: bool,
    typed_name: str | None,
) -> Judgement:
    """Every item encoded from the device's own table and held against the gate, as the
    command service will do at release, so a refusal comes before anything is sent."""
    judgement = Judgement()
    _, driver = await driver_for(session, device)
    actions = actions_of(driver)
    if WRITE_ACTION not in actions or READ_ACTION not in actions:
        judgement.reason = "this device type has no settings to send"
        return judgement
    if len(items) > MAX_ITEMS:
        judgement.reason = f"{len(items)} items are more than one send carries ({MAX_ITEMS})"
        return judgement
    writes = [i.setting for i in items if i.kind == "write"]
    if len(writes) != len(set(writes)):
        judgement.reason = "a setting is changed twice in one send"
        return judgement
    route, reason = await select_route(session, device, preferred_source_id=route_source_id)
    if route is None:
        judgement.reason = reason or "no route"
        return judgement
    judgement.route_name, judgement.channel = route.source.name, str(route.channel)
    judgement.data_source_id = route.source.id
    mode = await downlink_mode(session)
    for item in items:
        judged = Judged(kind=item.kind, setting=item.setting, value=item.value)
        judgement.items.append(judged)
        action: ControlAction = actions[WRITE_ACTION if item.kind == "write" else READ_ACTION]
        try:
            params = action.parameters.model_validate(_parameters(item, read_back))
            encoded = action.encode(params, EncodeContext(firmware_version=device.firmware_version))
        except ValidationError as error:
            judged.reason = f"invalid value: {error.errors()[0]['msg']}"
            continue
        except ValueError as error:
            judged.reason = str(error)
            continue
        judged.f_port, judged.payload_hex = encoded.f_port, encoded.payload.hex()
        verdict = judge(
            action,
            params,
            device=device,
            mode=mode,
            actor_kind="user",
            server_admin=server_admin,
            channel=route.channel,
            typed_name=typed_name,
        )
        if verdict.risk is not None:
            judged.risk, judged.risk_why = verdict.risk.level.value, verdict.risk.why
        judged.typed_name = verdict.typed_name
        judged.allowed, judged.reason = verdict.reason is None, verdict.reason
    kinds = [i.kind for i in items]
    judgement.downlinks = sum(_places(kind, read_back) for kind in kinds)
    judgement.windows = windows_for(kinds, read_back)
    return judgement


async def active_batch(session: AsyncSession, device_id: uuid.UUID) -> SettingBatch | None:
    batch: SettingBatch | None = await session.scalar(
        select(SettingBatch)
        .where(SettingBatch.device_id == device_id, SettingBatch.status == "active")
        .with_for_update()
    )
    return batch


async def items_of(session: AsyncSession, batch_id: uuid.UUID) -> list[SettingBatchItem]:
    return list(
        (
            await session.scalars(
                select(SettingBatchItem)
                .where(SettingBatchItem.batch_id == batch_id)
                .order_by(SettingBatchItem.position)
            )
        ).all()
    )


async def create_batch(
    session: AsyncSession,
    device: Device,
    items: list[Requested],
    *,
    actor: Actor,
    project_id: uuid.UUID | None,
    route_source_id: uuid.UUID | None,
    read_back: bool,
    typed_name: str | None,
) -> tuple[SettingBatch, Messages]:
    """Store the items and release what fits now. Changes go before questions, each kind in
    the order given. A send while a batch is still fed joins that batch, on its route and
    with its read-back. Raises `ApplicationError` when an item may not be sent; the caller
    checks permissions and commits."""
    batch = await active_batch(session, device.id)
    if batch is not None:
        route_source_id, read_back = batch.route_data_source_id, batch.read_back
    judgement = await judge_items(
        session,
        device,
        items,
        server_admin=actor.server_admin,
        route_source_id=route_source_id,
        read_back=read_back,
        typed_name=typed_name,
    )
    if not judgement.allowed:
        refused = next((i for i in judgement.items if not i.allowed), None)
        raise ApplicationError(
            code=ErrorCode.COMMAND_REJECTED,
            message=judgement.reason
            or (f"{refused.setting}: {refused.reason}" if refused else "nothing to send"),
            component="control",
            user_actionable=True,
        )
    position = 0
    if batch is None:
        batch = SettingBatch(
            device_id=device.id,
            project_id=project_id,
            created_by_user_id=actor.user_id,
            created_by_admin=actor.server_admin,
            route_data_source_id=judgement.data_source_id,
            read_back=read_back,
            typed_name=typed_name,
        )
        session.add(batch)
        await session.flush()
    else:
        existing = await items_of(session, batch.id)
        waiting = {(i.kind, i.setting) for i in existing if i.status == "waiting"}
        if any(i.kind == "write" and ("write", i.setting) in waiting for i in items):
            raise ApplicationError(
                code=ErrorCode.COMMAND_REJECTED,
                message="a change of one of these settings still waits its turn; withdraw it first",
                component="control",
                user_actionable=True,
            )
        # a question that already waits is not asked twice
        items = [i for i in items if i.kind == "write" or ("read", i.setting) not in waiting]
        position = max((i.position for i in existing), default=-1) + 1
        batch.typed_name = typed_name or batch.typed_name
    ordered = [i for i in items if i.kind == "write"] + [i for i in items if i.kind == "read"]
    for offset, item in enumerate(ordered):
        session.add(
            SettingBatchItem(
                batch_id=batch.id,
                position=position + offset,
                kind=item.kind,
                setting=item.setting,
                value=item.value if item.kind == "write" else None,
            )
        )
    await session.flush()
    return batch, await feed(session, device.id)


async def _commands(
    session: AsyncSession, items: list[SettingBatchItem]
) -> dict[uuid.UUID, Command]:
    ids = [i.command_id for i in items if i.command_id is not None]
    if not ids:
        return {}
    rows = (await session.scalars(select(Command).where(Command.id.in_(ids)))).all()
    return {c.id: c for c in rows}


def item_state(item: SettingBatchItem, command: Command | None) -> str:
    """How an item stands, for a person: waiting its turn, with the network, sent, confirmed,
    another value on the device, failed, withdrawn."""
    if item.status != "released":
        return "withdrawn" if item.status == "withdrawn" else "waiting"
    if command is None:
        return "failed"
    if command.status == CommandStatus.CONFIRMED_BY_DEVICE:
        return "confirmed"
    if command.status == CommandStatus.FAILED:
        return "differs" if "reported_hex" in (command.result or {}) else "failed"
    if command.status == CommandStatus.EXPIRED:
        # a change sent without a read-back ends here when the network heard it go out
        return "sent" if command.transmitted_at is not None else "failed"
    if command.status in WAITING:
        return "queued"
    return "sent"


def _ended(
    item: SettingBatchItem, command: Command | None, state: str, batch: SettingBatch
) -> bool:
    """Nothing more will happen to this item. A change with a read-back stays open until its
    command ends; without one it ends when the network heard it go out."""
    if item.status == "waiting":
        return False
    if item.status == "withdrawn" or command is None or command.status in FINAL:
        return True
    return item.kind == "write" and not batch.read_back and state == "sent"


async def feed(session: AsyncSession, device_id: uuid.UUID) -> Messages:
    """Release the next items of the device's active batch while its queue has room, and
    close the batch when nothing is left to do. A change that failed stops the batch: the
    rest stays unsent until a person sends it on or withdraws it. Returns the bus messages of
    the commands made; the caller publishes them after the commit."""
    batch = await active_batch(session, device_id)
    if batch is None:
        return []
    items = await items_of(session, batch.id)
    commands = await _commands(session, items)
    states = {
        i.id: item_state(i, commands.get(i.command_id) if i.command_id else None) for i in items
    }
    waiting = [i for i in items if i.status == "waiting"]
    failed = any(
        i.kind == "write"
        and i.position > batch.cleared_position
        and states[i.id] in ("failed", "differs")
        for i in items
    )
    if failed and waiting:
        batch.status = "stopped"
        log.info("setting batch stopped", batch_id=str(batch.id), device_id=str(device_id))
        return []
    messages: Messages = []
    if waiting:
        device = await session.get(Device, device_id)
        assert device is not None
        actor = Actor(
            kind="user", user_id=batch.created_by_user_id, server_admin=batch.created_by_admin
        )
        for item in waiting:
            queued = len(
                (
                    await session.scalars(
                        select(Command.id).where(
                            Command.device_id == device_id, Command.status.in_(WAITING)
                        )
                    )
                ).all()
            )
            if queued + _places(item.kind, batch.read_back) > MAX_WAITING:
                break
            command = await request_command(
                session,
                device=device,
                action_key=WRITE_ACTION if item.kind == "write" else READ_ACTION,
                parameters=_parameters(item, batch.read_back),
                actor=actor,
                route_source_id=batch.route_data_source_id,
                typed_name=batch.typed_name,
            )
            item.status, item.command_id = "released", command.id
            commands[command.id] = command
            states[item.id] = item_state(item, command)
            messages.append(command_message(command))
            if item.kind == "write" and command.status == CommandStatus.FAILED:
                # refused at release (the route went, the gate closed): the rest waits
                if any(i.status == "waiting" for i in items):
                    batch.status = "stopped"
                break
            await session.flush()
        await session.flush()
    if batch.status == "active" and all(
        _ended(i, commands.get(i.command_id) if i.command_id else None, states[i.id], batch)
        for i in items
    ):
        batch.status = "done"
    return messages


async def feed_all(session: AsyncSession) -> Messages:
    """Every active batch, for the scheduler: the safety net behind the feeds that follow a
    command's change of state."""
    device_ids = (
        await session.scalars(select(SettingBatch.device_id).where(SettingBatch.status == "active"))
    ).all()
    messages: Messages = []
    for device_id in device_ids:
        messages += await feed(session, device_id)
    return messages


async def withdraw(session: AsyncSession, batch: SettingBatch) -> int:
    """Drop what Protect has not released yet. What is with the network already follows the
    network's own rules (the queue's flush where there is one)."""
    dropped = 0
    for item in await items_of(session, batch.id):
        if item.status == "waiting":
            item.status, dropped = "withdrawn", dropped + 1
    if batch.status in ("active", "stopped"):
        batch.status = "withdrawn" if dropped else "done"
    await session.flush()
    return dropped


async def resume(session: AsyncSession, batch: SettingBatch) -> Messages:
    """Send the rest of a stopped batch on. The change that failed stays failed; a person
    who wants it again puts it in a new send."""
    if batch.status != "stopped":
        return []
    if await active_batch(session, batch.device_id) is not None:
        raise ApplicationError(
            code=ErrorCode.COMMAND_REJECTED,
            message="another send to this device is on its way; let it end first",
            component="control",
            user_actionable=True,
        )
    released = [i.position for i in await items_of(session, batch.id) if i.status == "released"]
    # the change that failed no longer stops the feed
    batch.cleared_position = max(released, default=-1)
    batch.status = "active"
    await session.flush()
    return await feed(session, batch.device_id)
