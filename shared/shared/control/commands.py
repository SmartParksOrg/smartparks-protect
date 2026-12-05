"""The command path (architecture 17.4): one function creates, encodes, routes and submits a
command whether a person, an automation or later an MCP client asks for it. Provider events
(transmitted, acknowledged, failed) and device responses move the lifecycle forward; commands
that never reach a final state expire. Every command has an audit-class trace."""

import uuid
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

from pydantic import ValidationError
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from shared.bus import Topic
from shared.connectivity.base import (
    UNKNOWN_DELIVERY,
    CommandConnector,
    DataSourceContext,
    DeliveryProfile,
)
from shared.connectivity.channels import api_channel_key, channel_enabled
from shared.connectivity.registry import ADAPTERS
from shared.control.actions import ControlAction, EncodeContext, ResponseContext, actions_of
from shared.control.gate import downlink_mode, judge, waiting_reason
from shared.device_drivers.base import DecodedRecords
from shared.device_drivers.registry import DRIVERS
from shared.domain.assignments import resolve_attribution
from shared.enums import AcquisitionChannel, CommandStatus, ErrorCode, TraceClass
from shared.ingest import data_source_context
from shared.logger import get_logger
from shared.models import (
    Command,
    CommandExecution,
    DataSource,
    Device,
    DeviceType,
    ExternalIdentity,
    SourceEvent,
)
from shared.timeutil import utc_now
from shared.trace import ApplicationError, Tracer

log = get_logger("control")

RANK: dict[str, int] = {
    CommandStatus.CREATED: 0,
    CommandStatus.ENCODED: 1,
    CommandStatus.SUBMITTED: 2,
    CommandStatus.ACCEPTED_BY_NETWORK: 3,
    CommandStatus.QUEUED: 4,
    CommandStatus.SCHEDULED: 5,
    CommandStatus.TRANSMITTED: 6,
    CommandStatus.ACKNOWLEDGED: 7,
    CommandStatus.CONFIRMED_BY_DEVICE: 8,
    CommandStatus.FAILED: 9,
    CommandStatus.EXPIRED: 9,
}
FINAL = frozenset({CommandStatus.CONFIRMED_BY_DEVICE, CommandStatus.FAILED, CommandStatus.EXPIRED})
PENDING_FOR_DEVICE = frozenset(
    {
        CommandStatus.SUBMITTED,
        CommandStatus.ACCEPTED_BY_NETWORK,
        CommandStatus.QUEUED,
        CommandStatus.SCHEDULED,
        CommandStatus.TRANSMITTED,
        CommandStatus.ACKNOWLEDGED,
    }
)


@dataclass(frozen=True, slots=True)
class Actor:
    kind: str  # user, automation, system, mcp
    user_id: uuid.UUID | None = None
    automation_id: uuid.UUID | None = None
    event_id: uuid.UUID | None = None
    client: str | None = None
    #: A server admin, who may send what the downlink gate keeps from others (decision D447).
    server_admin: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "kind": self.kind,
            "user_id": str(self.user_id) if self.user_id else None,
            "automation_id": str(self.automation_id) if self.automation_id else None,
            "event_id": str(self.event_id) if self.event_id else None,
            "client": self.client,
        }


@dataclass(slots=True)
class Route:
    source: DataSource
    context: DataSourceContext
    identity: ExternalIdentity
    connector: CommandConnector
    channel: AcquisitionChannel


@dataclass(slots=True)
class Availability:
    action: ControlAction
    available: bool
    reason: str | None


@dataclass(slots=True)
class RouteOption:
    """One way a command could reach the device (architecture 25.5, decision D79): a data
    source holding an identity of the device. `requires_client` marks the browser route, which
    is only usable while the device is connected in the caller's browser."""

    data_source_id: uuid.UUID
    name: str
    adapter_key: str
    channel: str
    external_id: str
    identity_type: str
    last_seen_at: Any
    available: bool
    reason: str | None
    requires_client: bool
    default: bool = False
    profile: dict[str, Any] | None = None


def delivery_of(adapter_key: str) -> DeliveryProfile:
    profile = getattr(ADAPTERS.get(adapter_key), "delivery", None)
    return profile if isinstance(profile, DeliveryProfile) else UNKNOWN_DELIVERY


def command_connector_for(context: DataSourceContext) -> CommandConnector | None:
    adapter = ADAPTERS.get(context.adapter_key)
    factory = getattr(adapter, "command_connector", None)
    if adapter is None or factory is None:
        return None
    connector: CommandConnector | None = factory(context)
    return connector


async def driver_for(session: AsyncSession, device: Device) -> tuple[str, Any]:
    device_type = await session.get(DeviceType, device.device_type_id)
    assert device_type is not None
    return device_type.driver_key, DRIVERS.get(device_type.driver_key)


async def _identity_rows(
    session: AsyncSession, device: Device
) -> list[tuple[ExternalIdentity, DataSource]]:
    rows = (
        await session.execute(
            select(ExternalIdentity, DataSource)
            .join(DataSource, DataSource.id == ExternalIdentity.data_source_id)
            .where(
                ExternalIdentity.device_id == device.id,
                ExternalIdentity.ignored.is_(False),
                DataSource.enabled.is_(True),
            )
            .order_by(ExternalIdentity.last_seen_at.desc().nulls_last())
        )
    ).all()
    return [(identity, source) for identity, source in rows]


def _route_of(
    identity: ExternalIdentity, source: DataSource, capability: str
) -> tuple[Route | None, str | None]:
    context = data_source_context(source)
    if not getattr(context.capabilities, capability, False):
        return None, f"{source.name} has no {capability} capability"
    if not channel_enabled(source.channels, api_channel_key(source.adapter_key)):
        return None, f"{source.name}: the API channel is switched off"
    connector = command_connector_for(context)
    if connector is None:
        return None, f"{source.name} ({source.adapter_key}) cannot send commands"
    return (
        Route(
            source=source,
            context=context,
            identity=identity,
            connector=connector,
            channel=getattr(
                ADAPTERS.get(source.adapter_key), "acquisition_channel", AcquisitionChannel.OTHER
            ),
        ),
        None,
    )


def _requires_client(source: DataSource) -> bool:
    return bool(getattr(ADAPTERS.get(source.adapter_key), "requires_client", False))


async def select_route(
    session: AsyncSession,
    device: Device,
    capability: str = "downlink",
    *,
    preferred_source_id: uuid.UUID | None = None,
) -> tuple[Route | None, str | None]:
    """The enabled data source that can deliver to this device: it holds an identity of the
    device, its adapter has a command connector, and its capabilities include the one the
    action needs. With a preference only that source is considered (decision D79); otherwise
    the identity seen most recently wins and routes that need a connected client (the
    browser) are skipped."""
    rows = await _identity_rows(session, device)
    if preferred_source_id is not None:
        rows = [(i, s) for i, s in rows if s.id == preferred_source_id]
        if not rows:
            return None, "the device has no identity on the chosen data source"
    else:
        rows = [(i, s) for i, s in rows if not _requires_client(s)]
    if not rows:
        return None, "the device has no identity on an enabled data source"
    reasons: list[str] = []
    for identity, source in rows:
        route, reason = _route_of(identity, source, capability)
        if route is not None:
            return route, None
        reasons.append(reason or "unusable route")
    return None, "; ".join(reasons)


async def candidate_routes(
    session: AsyncSession, device: Device, capability: str = "downlink"
) -> list[RouteOption]:
    """Every route the control dialog can offer, most recently seen first; the first usable
    route that needs no client is the default."""
    options: list[RouteOption] = []
    default_set = False
    for identity, source in await _identity_rows(session, device):
        route, reason = _route_of(identity, source, capability)
        requires_client = _requires_client(source)
        option = RouteOption(
            data_source_id=source.id,
            name=source.name,
            adapter_key=source.adapter_key,
            channel=str(
                getattr(
                    ADAPTERS.get(source.adapter_key),
                    "acquisition_channel",
                    AcquisitionChannel.OTHER,
                )
            ),
            external_id=identity.external_id,
            identity_type=identity.identity_type,
            last_seen_at=identity.last_seen_at,
            available=route is not None,
            reason=reason,
            requires_client=requires_client,
            profile=delivery_of(source.adapter_key).to_dict(),
        )
        if route is not None and not requires_client and not default_set:
            option.default = True
            default_set = True
        options.append(option)
    return options


async def available_actions(session: AsyncSession, device: Device) -> list[Availability]:
    _, driver = await driver_for(session, device)
    actions = actions_of(driver)
    if not actions:
        return []
    route, reason = await select_route(session, device)
    result = []
    for action in actions.values():
        if route is None:
            result.append(Availability(action, False, reason))
        elif not getattr(route.context.capabilities, action.required_capability, False):
            result.append(
                Availability(
                    action,
                    False,
                    f"{route.source.name} has no {action.required_capability} capability",
                )
            )
        else:
            # a command the device's firmware does not have, or that makes no sense over
            # this channel, is not offered
            missing = (
                action.unavailable(device.firmware_version, str(route.channel))
                if action.unavailable is not None
                else None
            )
            result.append(Availability(action, missing is None, missing))
    return result


async def _record(
    session: AsyncSession,
    command: Command,
    status: CommandStatus,
    source: str,
    detail: dict[str, Any] | None = None,
) -> bool:
    """Move the command to `status` when that is a step forward. Returns whether it moved."""
    if command.status in FINAL or RANK[status] < RANK[command.status]:
        return False
    if status == command.status and status not in (CommandStatus.FAILED,):
        return False
    command.status = status
    command.updated_at = utc_now()
    session.add(
        CommandExecution(
            command_id=command.id, time=utc_now(), status=status, source=source, detail=detail or {}
        )
    )
    return True


def command_message(command: Command) -> tuple[str, dict[str, Any]]:
    return (
        Topic.COMMAND_UPDATED,
        {
            "command_id": str(command.id),
            "device_id": str(command.device_id),
            "project_id": str(command.project_id) if command.project_id else None,
            "entity_id": str(command.entity_id) if command.entity_id else None,
            "action_key": command.action_key,
            "status": command.status,
            "error_message": command.error_message,
        },
    )


async def request_command(
    session: AsyncSession,
    *,
    device: Device,
    action_key: str,
    parameters: dict[str, Any],
    actor: Actor,
    route_source_id: uuid.UUID | None = None,
    typed_name: str | None = None,
    follows: Command | None = None,
) -> Command:
    """Create, encode, route and submit. The caller checks permissions and confirmation and
    commits afterwards. A command that cannot be delivered is stored as failed with the reason,
    so the audit trail holds the attempt. `route_source_id` pins the route (decision D79).
    The downlink gate judges every command here, whoever asks (decisions D447 to D449);
    `typed_name` is the device's name a person typed for a high-risk one. `follows` is the
    command this one is sent after by Protect itself."""
    driver_key, driver = await driver_for(session, device)
    action = actions_of(driver).get(action_key)
    if action is None:
        raise ApplicationError(
            code=ErrorCode.COMMAND_REJECTED,
            message=f"driver {driver_key} has no action {action_key}",
            component="control",
            user_actionable=True,
        )
    try:
        params = action.parameters.model_validate(parameters or {})
    except ValidationError as error:
        raise ApplicationError(
            code=ErrorCode.COMMAND_REJECTED,
            message=f"invalid parameters: {error.errors()[0]['msg']}",
            component="control",
            user_actionable=True,
            context={"errors": [{"loc": list(e["loc"]), "msg": e["msg"]} for e in error.errors()]},
        ) from None
    now = utc_now()
    attribution = await resolve_attribution(session, device.id, now)
    tracer = Tracer(
        session,
        root_object_type="command",
        root_object_id="pending",
        trace_class=TraceClass.COMMAND,
        project_id=attribution.project_id,
        device_id=device.id,
        actor=actor.to_dict(),
    )
    await tracer.start()
    command = Command(
        device_id=device.id,
        project_id=attribution.project_id,
        entity_id=attribution.entity_id,
        action_key=action.key,
        driver_key=driver_key,
        schema_version=action.schema_version,
        parameters=params.model_dump(mode="json"),
        status=CommandStatus.CREATED,
        actor=actor.to_dict(),
        requested_by_user_id=actor.user_id,
        automation_id=actor.automation_id,
        event_id=actor.event_id,
        trace_id=tracer.trace_id,
        expires_at=now + timedelta(seconds=action.expiry_seconds),
        follows_command_id=follows.id if follows is not None else None,
    )
    session.add(command)
    await session.flush()
    tracer.trace.root_object_id = str(command.id)
    session.add(
        CommandExecution(
            command_id=command.id, time=now, status=CommandStatus.CREATED, source=actor.kind
        )
    )

    try:
        async with tracer.step(
            "control", "action encoded", input_ref=f"action:{action.key}"
        ) as step:
            try:
                encoded = action.encode(
                    params, EncodeContext(firmware_version=device.firmware_version)
                )
            except ValueError as error:
                raise ApplicationError(
                    code=ErrorCode.COMMAND_REJECTED,
                    message=str(error),
                    component="control",
                    user_actionable=True,
                ) from None
            command.payload_hex = encoded.payload.hex()
            command.f_port = encoded.f_port
            command.confirmed_downlink = encoded.confirmed
            step.metadata.update(
                f_port=encoded.f_port, bytes=len(encoded.payload), **encoded.metadata
            )
            step.output_ref = f"payload:{command.payload_hex}"
            await _record(
                session, command, CommandStatus.ENCODED, "control", {"f_port": encoded.f_port}
            )

        async with tracer.step("control", "route selected") as step:
            route, reason = await select_route(
                session,
                device,
                action.required_capability,
                preferred_source_id=route_source_id,
            )
            if route is None:
                raise ApplicationError(
                    code=ErrorCode.COMMAND_REJECTED,
                    message=reason or "no route",
                    component="control",
                    user_actionable=True,
                )
            command.data_source_id = route.source.id
            command.external_id = route.identity.external_id
            command.route = route.channel
            step.output_ref = f"data_source:{route.source.id}"
            step.metadata.update(
                adapter=route.source.adapter_key, external_id=route.identity.external_id
            )

        async with tracer.step("control", "downlink gate") as step:
            verdict = judge(
                action,
                params,
                device=device,
                mode=await downlink_mode(session),
                actor_kind=actor.kind,
                server_admin=actor.server_admin,
                channel=route.channel,
                typed_name=typed_name,
            )
            refusal = verdict.reason or await waiting_reason(
                session,
                device,
                action,
                channel=route.channel,
                payload=encoded.payload,
                setting=encoded.metadata.get("setting"),
            )
            if verdict.risk is not None:
                step.metadata.update(risk=verdict.risk.level.value)
            if refusal is not None:
                raise ApplicationError(
                    code=ErrorCode.COMMAND_REJECTED,
                    message=refusal,
                    component="control",
                    user_actionable=True,
                )

        async with tracer.step(
            f"adapter.{route.source.adapter_key}", "submitted to platform"
        ) as step:
            command.submitted_at = utc_now()
            await _record(session, command, CommandStatus.SUBMITTED, "control")
            try:
                response = await route.connector.submit(
                    route.identity.external_id,
                    encoded.payload,
                    {
                        "f_port": encoded.f_port,
                        "confirmed": encoded.confirmed,
                        "reference": str(command.id),
                        "identity_type": route.identity.identity_type,
                        "identity_attributes": dict(route.identity.attributes or {}),
                    },
                )
            except ApplicationError:
                raise
            except Exception as exc:
                raise ApplicationError(
                    code=ErrorCode.CONNECTIVITY_UNAVAILABLE,
                    message=f"{route.source.name}: {type(exc).__name__}: {exc}",
                    component=f"adapter.{route.source.adapter_key}",
                    retryable=True,
                ) from exc
            command.provider_ref = str(response.get("provider_ref") or "") or None
            command.provider_response = response
            step.output_ref = f"provider_ref:{command.provider_ref}"
            for status in response.get("statuses", [CommandStatus.ACCEPTED_BY_NETWORK]):
                await _record(
                    session,
                    command,
                    CommandStatus(status),
                    f"adapter:{route.source.adapter_key}",
                    {"provider_ref": command.provider_ref},
                )
            if "setting" in encoded.metadata:
                # the value Protect asked for is known as sent until the device confirms it;
                # a command that never left Protect leaves no such trace
                from shared.domain.device_settings import record_setting

                await record_setting(
                    session,
                    device.id,
                    str(encoded.metadata["setting"]),
                    encoded.metadata.get("value"),
                    source="command",
                    observed_at=utc_now(),
                    setting_id=encoded.metadata.get("setting_id"),
                    raw_hex=str(encoded.metadata.get("value_hex") or ""),
                    status="sent",
                    command_id=command.id,
                    set_by_user_id=actor.user_id,
                )
    except ApplicationError as error:
        command.error_code = error.code
        command.error_message = str(error)
        await _record(
            session, command, CommandStatus.FAILED, error.component, {"error": str(error)}
        )
        await tracer.finish()
        log.warning("command failed", command_id=str(command.id), error=str(error))
        return command
    await tracer.finish()
    log.info(
        "command submitted",
        command_id=str(command.id),
        action=action.key,
        device_id=str(device.id),
        provider_ref=command.provider_ref,
    )
    follow_up = action.follow_up(params) if action.follow_up is not None else None
    if follow_up is not None and command.route != AcquisitionChannel.WEBBLE:
        # the read-back travels the same route, right behind the write (decision D445)
        await request_command(
            session,
            device=device,
            action_key=follow_up[0],
            parameters=follow_up[1],
            actor=actor,
            route_source_id=route.source.id,
            follows=command,
        )
    return command


async def apply_provider_signal(
    session: AsyncSession, event: SourceEvent, payload: dict[str, Any]
) -> list[tuple[str, dict[str, Any]]]:
    """Network events about a queued item move the command: transmitted, acknowledged, or
    failed with the platform's description. Unknown references are ignored."""
    ref = (
        payload.get("queueItemId")
        or (payload.get("context") or {}).get("queue_item_id")
        or (event.provider_metadata or {}).get("queue_ref")
    )
    if not ref or event.data_source_id is None:
        return []
    command = await session.scalar(
        select(Command).where(
            Command.provider_ref == str(ref), Command.data_source_id == event.data_source_id
        )
    )
    if command is None:
        return []
    source = f"adapter:{event.event_type}"
    when = event.network_received_at or event.ingested_at
    moved = False
    if event.event_type == "downlink_transmitted":
        command.transmitted_at = command.transmitted_at or when
        moved = await _record(
            session,
            command,
            CommandStatus.TRANSMITTED,
            source,
            {"gateway_id": payload.get("gatewayId"), "f_cnt_down": payload.get("fCntDown")},
        )
    elif event.event_type == "downlink_ack":
        acknowledged = payload.get("acknowledged")
        if acknowledged is None:
            acknowledged = (event.provider_metadata or {}).get("acknowledged", True)
        if acknowledged:
            command.acknowledged_at = command.acknowledged_at or when
            moved = await _record(
                session,
                command,
                CommandStatus.ACKNOWLEDGED,
                source,
                {"f_cnt_down": payload.get("fCntDown")},
            )
        else:
            command.error_code = ErrorCode.COMMAND_REJECTED
            command.error_message = "the device did not acknowledge the confirmed downlink"
            moved = await _record(
                session, command, CommandStatus.FAILED, source, {"acknowledged": False}
            )
    elif event.event_type == "log" and str(
        payload.get("level") or (event.provider_metadata or {}).get("level") or ""
    ).upper() in ("ERROR", "FATAL"):
        command.error_code = ErrorCode.COMMAND_REJECTED
        command.error_message = str(
            payload.get("description")
            or (event.provider_metadata or {}).get("description")
            or payload.get("code")
            or "platform error"
        )
        moved = await _record(
            session, command, CommandStatus.FAILED, source, {"code": payload.get("code")}
        )
    return [command_message(command)] if moved else []


async def interpret_device_records(
    session: AsyncSession,
    device: Device,
    driver: Any,
    event: SourceEvent,
    records: DecodedRecords,
) -> list[tuple[str, dict[str, Any]]]:
    """Offer the decoded records of a later uplink to the pending commands of the device; the
    action's interpreter decides whether the device answered (decision D51)."""
    actions = actions_of(driver)
    if not any(a.interpret for a in actions.values()):
        return []
    pending = (
        await session.scalars(
            select(Command)
            .where(Command.device_id == device.id, Command.status.in_(PENDING_FOR_DEVICE))
            .order_by(Command.created_at)
        )
    ).all()
    when = event.network_received_at or event.ingested_at
    messages: list[tuple[str, dict[str, Any]]] = []
    for command in pending:
        action = actions.get(command.action_key)
        if action is None or action.interpret is None:
            continue
        if command.submitted_at is not None and when < command.submitted_at:
            continue
        result = action.interpret(
            ResponseContext(
                event_type=event.event_type,
                records=records,
                parameters=command.parameters,
                payload_hex=command.payload_hex,
                firmware_version=device.firmware_version,
            )
        )
        if result is None:
            continue
        command.result = {**result.detail, "source_event_id": event.id}
        if result.confirmed:
            command.confirmed_at = when
            moved = await _record(
                session, command, CommandStatus.CONFIRMED_BY_DEVICE, "device", result.detail
            )
        else:
            command.error_code = ErrorCode.COMMAND_REJECTED
            command.error_message = str(
                result.detail.get("response") or "the device reported a failure"
            )
            moved = await _record(session, command, CommandStatus.FAILED, "device", result.detail)
        if moved:
            messages.append(command_message(command))
    return messages


async def apply_satellite_delivery(
    session: AsyncSession, device: Device, event: SourceEvent, mt_sequence: int | None
) -> list[tuple[str, dict[str, Any]]]:
    """An Iridium session that reports an MTMSN above zero carried exactly one queued message
    to the modem (decision D160): the oldest command pending on that route, submitted before
    the session, is transmitted. Rock7 deliveries carry no MTMSN, so nothing moves there; the
    device's own answer still confirms through the action's interpreter."""
    if not mt_sequence or mt_sequence <= 0 or event.data_source_id is None:
        return []
    when = event.satellite_delivered_at or event.network_received_at or event.ingested_at
    command = await session.scalar(
        select(Command)
        .where(
            Command.device_id == device.id,
            Command.data_source_id == event.data_source_id,
            Command.status.in_(
                [
                    CommandStatus.SUBMITTED,
                    CommandStatus.ACCEPTED_BY_NETWORK,
                    CommandStatus.QUEUED,
                    CommandStatus.SCHEDULED,
                ]
            ),
            or_(Command.submitted_at.is_(None), Command.submitted_at <= when),
        )
        .order_by(Command.submitted_at.nulls_last(), Command.created_at)
        .limit(1)
    )
    if command is None:
        return []
    command.transmitted_at = command.transmitted_at or when
    moved = await _record(
        session,
        command,
        CommandStatus.TRANSMITTED,
        "adapter:satellite_session",
        {"mt_sequence": mt_sequence, "source_event_id": event.id},
    )
    return [command_message(command)] if moved else []


async def expire_commands(session: AsyncSession) -> list[tuple[str, dict[str, Any]]]:
    now = utc_now()
    rows = (
        await session.scalars(
            select(Command).where(
                Command.status.notin_([s.value for s in FINAL]), Command.expires_at < now
            )
        )
    ).all()
    messages = []
    for command in rows:
        command.error_code = ErrorCode.COMMAND_EXPIRED
        waited = (command.expires_at or now) - command.created_at
        hours = max(1, round(waited.total_seconds() / 3600))
        command.error_message = (
            f"no answer from the device within {hours} h; Protect stopped waiting"
        )
        if await _record(session, command, CommandStatus.EXPIRED, "expiry"):
            messages.append(command_message(command))
    return messages
