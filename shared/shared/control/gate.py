"""Who may send which downlink to which device (decisions D447 to D449).

A wrong setting or command can make a device in the field unreachable, so the new downlinks
start on a few marked test devices. One function answers for every caller (the API, the
automations, the AI tools): `judge`. Its refusals are sentences a person can act on.

The server's mode is a server setting, changed by a server admin:

- `off`: no gated downlink leaves Protect.
- `test` (the default): gated downlinks go to devices marked as downlink test devices, from
  server admins, and nothing that can cut a device off or erase it is sent.
- `everyone`: the action's own permission decides; what can cut a device off or erase it
  needs a server admin who typed the device's name.

A command written over Bluetooth by a person standing next to the device is not judged here.
"""

from dataclasses import dataclass
from enum import StrEnum

from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from shared.control.actions import HIGH_RISK, ControlAction, Risk
from shared.enums import AcquisitionChannel, CommandStatus
from shared.models import Command, Device, ServerSetting

GATE_SETTING = "downlink_gate"
#: The firmware handles at most three queued downlinks per receive window (since 6.9.0).
MAX_WAITING = 3
#: The payload of the lowest EU868 data rate; a record longer than this may never be sent.
LORAWAN_MAX_BYTES = 51
#: A command the network holds and the device has not heard yet.
WAITING = frozenset(
    {
        CommandStatus.SUBMITTED,
        CommandStatus.ACCEPTED_BY_NETWORK,
        CommandStatus.QUEUED,
        CommandStatus.SCHEDULED,
    }
)


class DownlinkMode(StrEnum):
    OFF = "off"
    TEST = "test"
    EVERYONE = "everyone"


@dataclass(frozen=True, slots=True)
class Verdict:
    allowed: bool
    reason: str | None = None
    risk: Risk | None = None
    #: The device's name must be typed before this is sent.
    typed_name: bool = False


async def downlink_mode(session: AsyncSession) -> DownlinkMode:
    row = await session.get(ServerSetting, GATE_SETTING)
    try:
        return DownlinkMode(str((row.value if row else {}).get("mode", DownlinkMode.TEST)))
    except ValueError:
        return DownlinkMode.TEST


def access_reason(
    action: ControlAction,
    *,
    device: Device,
    mode: DownlinkMode,
    actor_kind: str,
    server_admin: bool,
) -> str | None:
    """Why this actor cannot send this action to this device at all, whatever its parameters
    and risk; None when the gate lets it through to the risk check."""
    if actor_kind == "automation" and not action.automation:
        return f"an automation cannot send {action.label.lower()}"
    if action.expert and not server_admin:
        return "only a server admin can send an expert command"
    if not action.gated:
        return None
    if mode == DownlinkMode.OFF:
        return "setting and command downlinks are switched off on this server"
    if mode == DownlinkMode.TEST and not device.downlink_test:
        return (
            "setting and command downlinks are being tested: a server admin has to mark this "
            "device as a downlink test device first"
        )
    if mode == DownlinkMode.TEST and not server_admin:
        return (
            "setting and command downlinks are being tested: only a server admin can send "
            "them for now"
        )
    return None


def judge(
    action: ControlAction,
    params: BaseModel,
    *,
    device: Device,
    mode: DownlinkMode,
    actor_kind: str,
    server_admin: bool,
    channel: str | None,
    typed_name: str | None = None,
) -> Verdict:
    """Whether this actor may send this action with these parameters to this device over this
    channel. A write over Bluetooth, by a person next to the device, passes the gate."""
    risk = action.risk_for(params)
    bluetooth = channel == AcquisitionChannel.WEBBLE
    reason = access_reason(
        action,
        device=device,
        mode=DownlinkMode.EVERYONE if bluetooth else mode,
        actor_kind=actor_kind,
        server_admin=server_admin,
    )
    if reason is not None:
        return Verdict(False, reason, risk)
    if bluetooth or not action.gated or risk is None or risk.level not in HIGH_RISK:
        return Verdict(True, None, risk)
    if action.held:
        # confirmed by pressing and holding, by who holds the action's own permission
        return Verdict(True, None, risk)
    if mode == DownlinkMode.TEST:
        return Verdict(
            False,
            f"this is not sent over the air during the test phase. {risk.why} Change it "
            "over Bluetooth, next to the device",
            risk,
        )
    if not server_admin:
        return Verdict(False, f"only a server admin can send this. {risk.why}", risk, True)
    if (typed_name or "").strip() != device.name:
        return Verdict(
            False, f"type the device's name ({device.name}) to send this. {risk.why}", risk, True
        )
    return Verdict(True, None, risk, True)


async def waiting_reason(
    session: AsyncSession,
    device: Device,
    action: ControlAction,
    *,
    channel: str | None,
    payload: bytes,
    setting: str | None,
) -> str | None:
    """Why this downlink cannot join the ones already waiting for the device, or None
    (decision D449): its size, the firmware's three per window, a write to the same setting."""
    if channel == AcquisitionChannel.WEBBLE:
        return None
    if channel == AcquisitionChannel.LORAWAN and len(payload) > LORAWAN_MAX_BYTES:
        return (
            f"{len(payload)} bytes do not fit a LoRaWAN downlink at the lowest data rate "
            f"({LORAWAN_MAX_BYTES} bytes)"
        )
    if not action.gated:
        return None
    waiting = (
        await session.scalars(
            select(Command).where(Command.device_id == device.id, Command.status.in_(WAITING))
        )
    ).all()
    if setting is not None and any(
        c.action_key == action.key and (c.parameters or {}).get("setting") == setting
        for c in waiting
    ):
        return (
            f"a change of {setting} is still waiting for the device; let it arrive or clear "
            "the queue first"
        )
    if len(waiting) >= MAX_WAITING:
        return (
            f"{len(waiting)} downlinks are waiting for this device already and its firmware "
            f"handles {MAX_WAITING} at a time; let them arrive or clear the queue first"
        )
    return None


async def test_devices(session: AsyncSession) -> int:
    count = await session.scalar(
        select(func.count()).select_from(Device).where(Device.downlink_test.is_(True))
    )
    return int(count or 0)
