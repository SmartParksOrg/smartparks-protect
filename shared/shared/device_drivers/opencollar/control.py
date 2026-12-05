"""OpenCollar Edge control actions (protocol research section 4: commands on FPort 32 as
`cmd_id length argument`, settings on FPort 3 as `id length value`, and from firmware 7.4 as
`family id length value` with the setting looked up in that firmware's catalogue, decision
D346). Responses arrive on the message's natural port, which is how the interpreters recognise
them."""

import json
from functools import cache
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from shared.control.actions import (
    CommandResult,
    ConfirmationPolicy,
    ControlAction,
    EncodeContext,
    EncodedCommand,
    NoParameters,
    Quick,
    ResponseContext,
    Risk,
    RiskLevel,
)
from shared.device_drivers.opencollar import wire
from shared.permissions import Permission

RISK_PATH = Path(__file__).with_name("risk.json")
#: What a name without a row in the risk table counts as (decision D443).
UNCLASSIFIED = Risk(
    RiskLevel.CUT_OFF, "Nobody has classified this yet, so it counts as able to cut the device off."
)

PORT_SETTINGS = 3
PORT_COMMANDS = 32

CMD_RESET = 0xA1
CMD_SEND_STATUS = 0xA4
CMD_SEND_POSITION = 0xA5
CMD_GET_UBLOX_FIX = 0xB8
CMD_GET_MAC = 0xB7  # the device answers with msg_mac_id 0xFD on port 31 (research 3.23)
SETTING_UBLOX_SEND_INTERVAL = 0x02


def command(cmd_id: int, argument: bytes = b"") -> bytes:
    return bytes([cmd_id, len(argument)]) + argument


def setting(item: dict[str, Any], value: bytes) -> bytes:
    """A settings record for a catalogue entry: `[id][len][value]`, or `[family][id][len][value]`
    when the entry carries a family (the firmware 8 catalogue)."""
    return address(item) + bytes([len(value)]) + value


def address(item: dict[str, Any]) -> bytes:
    """The bytes that name a setting on the wire: one id byte, or the family and the id."""
    if item.get("family") is not None:
        return bytes([int(item["family"]), int(item["wire_id"])])
    return bytes([int(item["id"])])


class GnssIntervalParameters(BaseModel):
    model_config = ConfigDict(extra="forbid")

    interval_seconds: int = Field(
        ge=0,
        le=172_800,
        description="Seconds between u-blox position uplinks; 0 disables periodic positions",
    )


def _encode_reset(_: BaseModel, __: EncodeContext) -> EncodedCommand:
    return EncodedCommand(payload=command(CMD_RESET), f_port=PORT_COMMANDS)


def _encode_request_status(_: BaseModel, __: EncodeContext) -> EncodedCommand:
    return EncodedCommand(payload=command(CMD_SEND_STATUS), f_port=PORT_COMMANDS)


def _encode_request_position(_: BaseModel, __: EncodeContext) -> EncodedCommand:
    return EncodedCommand(payload=command(CMD_GET_UBLOX_FIX), f_port=PORT_COMMANDS)


CMD_SEND_ALL_SETTINGS = 0xA7
CMD_SEND_SINGLE_SETTING = 0xA8


class SettingNameParameters(BaseModel):
    """One catalogue setting by name."""

    model_config = ConfigDict(extra="forbid")

    setting: str = Field(min_length=1, max_length=64, description="The setting's catalogue name")


class SettingParameters(BaseModel):
    """One setting by name and its new value, checked against the type, length and range the
    device's own firmware release gives it."""

    model_config = ConfigDict(extra="forbid")

    setting: str = Field(min_length=1, max_length=64, description="The setting's catalogue name")
    value: Any = Field(description="The new value: a number, a boolean, a string or hex bytes")
    read_back: bool = Field(
        default=True,
        description=(
            "Ask the device for the setting afterwards and compare, so the change ends as "
            "confirmed by the device. Costs one more message each way."
        ),
    )


class ValueNameParameters(BaseModel):
    """One runtime value by name (`cmd_send_single_val`)."""

    model_config = ConfigDict(extra="forbid")

    value: str = Field(min_length=1, max_length=64, description="The value's catalogue name")


class ExpertCommandParameters(BaseModel):
    """Any command of the device's firmware by name, with its argument as hex."""

    model_config = ConfigDict(extra="forbid")

    command: str = Field(
        min_length=1, max_length=64, pattern=r"^cmd_[a-z0-9_]+$", description="The command's name"
    )
    argument_hex: str = Field(
        default="",
        max_length=510,
        pattern=r"^([0-9A-Fa-f]{2})*$",
        description="The argument as hex bytes; empty for a command without one",
    )


@cache
def _risk_table() -> dict[str, Any]:
    table: dict[str, Any] = json.loads(RISK_PATH.read_text())
    return table


def setting_risk(name: str, value: Any = None) -> Risk:
    """The risk of writing a setting over the air; a value of 0 can have its own class."""
    row = _risk_table()["settings"].get(name)
    if row is None:
        return UNCLASSIFIED
    zero = row.get("zero")
    if zero is not None and str(value).strip() in ("0", "False", "false"):
        return Risk(RiskLevel(zero["risk"]), str(zero["why"]))
    return Risk(RiskLevel(row["risk"]), str(row["why"]))


def command_risk(name: str) -> Risk:
    row = _risk_table()["commands"].get(name)
    if row is None:
        return UNCLASSIFIED
    return Risk(RiskLevel(row["risk"]), str(row["why"]))


def _catalog_item(name: str, firmware: str | None) -> dict[str, Any]:
    """The catalogue entry of a setting for the generation of the firmware (the family format
    from 7.4, the plain ids before it; unknown is the newest). Good enough to ask for a value;
    a write goes through the release's own table (`wire`)."""
    from shared.domain.reporting import driver_catalog

    for item in driver_catalog("opencollar", firmware):
        if item.get("name") == name:
            return item
    raise ValueError(f"no setting {name!r} in the OpenCollar catalogue")


def _catalog_document(firmware: str | None) -> dict[str, Any]:
    from shared.domain.reporting import driver_catalog_document

    return driver_catalog_document("opencollar", firmware)


def _described(names: list[str], entries: Any) -> list[dict[str, Any]]:
    """Names as choices of a form, each with what the catalogue says about it: the group as
    the title's start, the description, and for a setting its type, range and unit."""
    known = {e.get("name"): e for e in entries or [] if isinstance(e, dict)}
    choices = []
    for name in sorted(names):
        entry = known.get(name, {})
        facts = [str(entry["type"])] if entry.get("type") else []
        if entry.get("min") is not None and entry.get("max") is not None:
            facts.append(f"{entry['min']} to {entry['max']}")
        if entry.get("unit"):
            facts.append(str(entry["unit"]))
        text = " ".join(
            part
            for part in (entry.get("description"), f"({', '.join(facts)})" if facts else "")
            if part
        )
        choice: dict[str, Any] = {"const": name, "title": name}
        if entry.get("group"):
            choice["x-group"] = str(entry["group"])
        if text:
            choice["description"] = text
        choices.append(choice)
    return choices


def _table_or_none(firmware: str | None) -> wire.WireTable | None:
    try:
        return wire.table_for(firmware)
    except wire.WireError:
        return None


def _readable_settings(firmware: str | None) -> dict[str, list[dict[str, Any]]]:
    """The settings a device of this firmware can be asked for: its release's table, or the
    generation's catalogue when Protect has no table, as the encoder does."""
    document, table = _catalog_document(firmware), _table_or_none(firmware)
    entries = document.get("settings")
    names = (
        list(table.settings)
        if table is not None
        else [e["name"] for e in entries or [] if isinstance(e, dict) and e.get("name")]
    )
    return {"setting": _described(names, entries)}


def _writable_settings(firmware: str | None) -> dict[str, list[dict[str, Any]]]:
    """The settings of the release's own table and no others: without a table nothing is
    written, so nothing is offered."""
    table = _table_or_none(firmware)
    names = list(table.settings) if table is not None else []
    return {"setting": _described(names, _catalog_document(firmware).get("settings"))}


def _readable_values(firmware: str | None) -> dict[str, list[dict[str, Any]]]:
    table = _table_or_none(firmware)
    names = list(table.values) if table is not None else []
    return {"value": _described(names, _catalog_document(firmware).get("values"))}


def _known_commands(firmware: str | None) -> dict[str, list[dict[str, Any]]]:
    table = _table_or_none(firmware)
    names = list(table.commands) if table is not None else []
    return {"command": _described(names, _catalog_document(firmware).get("commands"))}


def _encode_request_setting(params: BaseModel, context: EncodeContext) -> EncodedCommand:
    """From the release's table when there is one; otherwise from the generation's catalogue,
    since asking for the wrong setting changes nothing on the device."""
    assert isinstance(params, SettingNameParameters)
    try:
        item, record = wire.read_setting_record(
            wire.table_for(context.firmware_version), params.setting
        )
    except wire.WireError:
        entry = _catalog_item(params.setting, context.firmware_version)
        return EncodedCommand(
            payload=command(CMD_SEND_SINGLE_SETTING, address(entry)),
            f_port=PORT_COMMANDS,
            metadata={"requested_setting": params.setting, "setting_id": int(entry["id"])},
        )
    return EncodedCommand(
        payload=record,
        f_port=PORT_COMMANDS,
        metadata={"requested_setting": params.setting, "setting_id": item.catalog_id},
    )


def _write(name: str, value: Any, context: EncodeContext) -> EncodedCommand:
    item, record, raw = wire.setting_record(wire.table_for(context.firmware_version), name, value)
    return EncodedCommand(
        payload=record,
        f_port=PORT_SETTINGS,
        metadata={
            "setting": name,
            "setting_id": item.catalog_id,
            "value": value,
            "value_hex": raw.hex(),
        },
    )


def _encode_setting(params: BaseModel, context: EncodeContext) -> EncodedCommand:
    assert isinstance(params, SettingParameters)
    return _write(params.setting, params.value, context)


def _setting_risk(params: BaseModel) -> Risk:
    assert isinstance(params, SettingParameters)
    return setting_risk(params.setting, params.value)


def _read_back(params: BaseModel) -> tuple[str, dict[str, Any]] | None:
    assert isinstance(params, SettingParameters)
    if not params.read_back:
        return None
    return "REQUEST_SETTING", {"setting": params.setting}


def _named(name: str) -> Any:
    """An encoder for one command of the release's table, without an argument."""

    def encode(_: BaseModel, context: EncodeContext) -> EncodedCommand:
        table = wire.table_for(context.firmware_version)
        return EncodedCommand(
            payload=wire.command_record(table, name),
            f_port=PORT_COMMANDS,
            metadata={"command": name},
        )

    return encode


def _needs(*names: str, air_only: bool = False) -> Any:
    """Why a command is not for a device: its firmware release has none of `names`, or the
    release is not known; with `air_only`, also when the route is a satellite, where every
    stored record would cost a message."""

    def unavailable(firmware: str | None, channel: str | None) -> str | None:
        if air_only and channel == "iridium":
            return "not over a satellite: every stored record would cost a message"
        try:
            table = wire.table_for(firmware)
        except wire.WireError as error:
            return str(error)
        if not any(name in table.commands for name in names):
            return f"firmware {table.release} does not have this command"
        return None

    return unavailable


#: `cmd_offload_start` takes the medium (1 is LoRaWAN), the selection and the port (0 is all).
OFFLOAD_LORAWAN = 1
OFFLOAD_ALL, OFFLOAD_UNCONFIRMED = 0, 2


def _offload(selection: int, fallback: str | None = None) -> Any:
    """Ask the device for its stored records over LoRaWAN: `cmd_offload_start` from firmware
    8.1, and before it, for all records only, `cmd_flash_get_all`."""

    def encode(_: BaseModel, context: EncodeContext) -> EncodedCommand:
        table = wire.table_for(context.firmware_version)
        if "cmd_offload_start" in table.commands:
            name, argument = "cmd_offload_start", bytes([OFFLOAD_LORAWAN, selection, 0])
        elif fallback is not None:
            name, argument = fallback, bytes([0])
        else:
            raise wire.WireError(f"firmware {table.release} has no command 'cmd_offload_start'")
        return EncodedCommand(
            payload=wire.command_record(table, name, argument),
            f_port=PORT_COMMANDS,
            metadata={"command": name},
        )

    return encode


def _encode_request_value(params: BaseModel, context: EncodeContext) -> EncodedCommand:
    assert isinstance(params, ValueNameParameters)
    table = wire.table_for(context.firmware_version)
    return EncodedCommand(
        payload=wire.read_value_record(table, params.value),
        f_port=PORT_COMMANDS,
        metadata={"requested_value": params.value},
    )


def _encode_expert(params: BaseModel, context: EncodeContext) -> EncodedCommand:
    assert isinstance(params, ExpertCommandParameters)
    table = wire.table_for(context.firmware_version)
    return EncodedCommand(
        payload=wire.command_record(table, params.command, bytes.fromhex(params.argument_hex)),
        f_port=PORT_COMMANDS,
        metadata={"command": params.command},
    )


def _expert_risk(params: BaseModel) -> Risk:
    assert isinstance(params, ExpertCommandParameters)
    return command_risk(params.command)


def _encode_request_settings(_: BaseModel, __: EncodeContext) -> EncodedCommand:
    return EncodedCommand(payload=command(CMD_SEND_ALL_SETTINGS), f_port=PORT_COMMANDS)


def _encode_request_mac(_: BaseModel, __: EncodeContext) -> EncodedCommand:
    return EncodedCommand(payload=command(CMD_GET_MAC), f_port=PORT_COMMANDS)


def _encode_gnss_interval(params: BaseModel, context: EncodeContext) -> EncodedCommand:
    assert isinstance(params, GnssIntervalParameters)
    return _write("ublox_send_interval", params.interval_seconds, context)


def _status_records(context: ResponseContext) -> bool:
    return any(m.record_type == "status" for m in context.records.measurements)


def _interpret_status(context: ResponseContext) -> CommandResult | None:
    if _status_records(context):
        return CommandResult(confirmed=True, detail={"response": "status uplink on port 4"})
    return None


def _interpret_reset(context: ResponseContext) -> CommandResult | None:
    """A reboot shows as a join (OTAA rejoins on boot) or a status uplink whose reset reason
    is a software request."""
    if context.event_type == "join":
        return CommandResult(confirmed=True, detail={"response": "device rejoined"})
    for state in context.records.states:
        reason: dict[str, Any] = state.state.get("reset_reason") or {}
        if reason.get("software"):
            return CommandResult(
                confirmed=True, detail={"response": "status uplink after software reset"}
            )
    return None


def _interpret_position(context: ResponseContext) -> CommandResult | None:
    for position in context.records.positions:
        if position.attributes.get("port") == 2:
            return CommandResult(
                confirmed=True,
                detail={"response": "position uplink on port 2", "time": position.time.isoformat()},
            )
    return None


def _tlv(context: ResponseContext, port: int) -> dict[str, str]:
    """Every record of the settings (3) or values (30) frames in one uplink."""
    found: dict[str, str] = {}
    for state in context.records.states:
        frame = state.state.get(f"port_{port}_tlv")
        if isinstance(frame, dict):
            found.update({str(k).upper(): str(v).lower() for k, v in frame.items()})
    return found


def _tlv_key(item: wire.WireSetting) -> str:
    """The key the driver gives a settings record: two hex digits, or four with a family."""
    if item.family is None:
        return f"0X{item.wire_id:02X}"
    return f"0X{item.catalog_id:04X}"


def _setting_in(context: ResponseContext, name: str) -> tuple[wire.WireSetting, str] | None:
    """The setting's record in this uplink, as the release's table names it."""
    try:
        item = wire.setting_of(wire.table_for(context.firmware_version), name)
    except wire.WireError:
        return None
    raw = _tlv(context, PORT_SETTINGS).get(_tlv_key(item))
    return None if raw is None else (item, raw)


def _reported_value(context: ResponseContext, name: str) -> Any:
    """The setting's value in this uplink as the catalogue reads it (a number, a switch, a
    text), so the answer can be said in words and not in bytes alone (decision D475); None
    when the catalogue of the device's firmware does not know the setting."""
    # the catalogue reader lives beside the reporting rules, which import the drivers
    from shared.domain.reporting import driver_catalog
    from shared.domain.reporting_rules import decode_tlv_values

    catalog = driver_catalog("opencollar", context.firmware_version)
    for state in context.records.states:
        frame = state.state.get(f"port_{PORT_SETTINGS}_tlv")
        if isinstance(frame, dict):
            found = decode_tlv_values(frame, catalog).get(name)
            if found is not None:
                return found["value"]
    return None


def _with_value(detail: dict[str, Any], key: str, value: Any) -> dict[str, Any]:
    return detail if value is None else {**detail, key: value}


def _interpret_setting_write(context: ResponseContext) -> CommandResult | None:
    """The device reports the setting after the write (decision D445): the same bytes confirm
    it, other bytes fail it with both values. A string compares without its padding."""
    name = str(context.parameters.get("setting"))
    found = _setting_in(context, name)
    if found is None or not context.payload_hex:
        return None
    item, reported = found
    value = _reported_value(context, name)
    sent = bytes.fromhex(context.payload_hex)[len(item.address) + 1 :].hex()
    if item.kind == "string":
        same = bytes.fromhex(reported).rstrip(b"\x00") == bytes.fromhex(sent).rstrip(b"\x00")
    else:
        same = reported == sent
    if same:
        return CommandResult(
            confirmed=True,
            detail=_with_value(
                {"response": "the device reports the new value", "hex": sent}, "value", value
            ),
        )
    return CommandResult(
        confirmed=False,
        detail=_with_value(
            {
                "response": f"the device reports another value ({reported}) than was sent ({sent})",
                "sent_hex": sent,
                "reported_hex": reported,
            },
            "reported_value",
            value,
        ),
    )


def _interpret_setting_read(context: ResponseContext) -> CommandResult | None:
    name = str(context.parameters.get("setting"))
    found = _setting_in(context, name)
    if found is None:
        return None
    return CommandResult(
        confirmed=True,
        detail=_with_value(
            {"response": "settings uplink on port 3", "hex": found[1]},
            "value",
            _reported_value(context, name),
        ),
    )


def _interpret_values(context: ResponseContext) -> CommandResult | None:
    if _tlv(context, PORT_VALUES):
        return CommandResult(confirmed=True, detail={"response": "values uplink on port 30"})
    return None


def _interpret_join(context: ResponseContext) -> CommandResult | None:
    if context.event_type == "join":
        return CommandResult(confirmed=True, detail={"response": "device rejoined"})
    return None


def _interpret_last_position(context: ResponseContext) -> CommandResult | None:
    for position in context.records.positions:
        if position.attributes.get("requested"):
            return CommandResult(
                confirmed=True,
                detail={
                    "response": "last position on port 31",
                    "time": position.time.isoformat(),
                },
            )
    return None


def _measured(record_type: str, what: str) -> Any:
    def interpret(context: ResponseContext) -> CommandResult | None:
        if any(m.record_type == record_type for m in context.records.measurements):
            return CommandResult(confirmed=True, detail={"response": what})
        return None

    return interpret


def _interpret_confirmation(context: ResponseContext) -> CommandResult | None:
    """The firmware's own answer to a command that returns no data: `F3 02 <cmd_id> <status>`
    on port 31, matched by the command id the downlink carried."""
    if not context.payload_hex:
        return None
    cmd_id = bytes.fromhex(context.payload_hex)[0]
    for state in context.records.states:
        last = state.state.get("last_command")
        if isinstance(last, dict) and last.get("id") == cmd_id:
            if last.get("executed"):
                return CommandResult(
                    confirmed=True, detail={"response": "the device executed the command"}
                )
            return CommandResult(
                confirmed=False, detail={"response": "the device reports the command failed"}
            )
    return None


def _interpret_logs(context: ResponseContext) -> CommandResult | None:
    """A request for stored records is answered by the records themselves: the first flash
    log message after the command went out (port 29, `records.stored`) shows the device is
    sending them, whether or not its own confirmation was heard (Tim's SP051307, 2026-12-05:
    45 log messages came and the command stayed at transmitted)."""
    answer = _interpret_confirmation(context)
    if answer is not None:
        return answer
    if context.records.stored:
        return CommandResult(
            confirmed=True, detail={"response": "the device is sending its logs (port 29)"}
        )
    return None


PORT_VALUES = 30

CONTROL_ACTIONS: dict[str, ControlAction] = {
    "REQUEST_STATUS": ControlAction(
        key="REQUEST_STATUS",
        label="Request status",
        description=(
            "Ask the device for a status message (battery, temperature, errors, versions)."
        ),
        parameters=NoParameters,
        encode=_encode_request_status,
        permission=Permission.DEVICES_CONTROL,
        confirmation=ConfirmationPolicy.NONE,
        interpret=_interpret_status,
        curated=True,
    ),
    "REQUEST_POSITION": ControlAction(
        key="REQUEST_POSITION",
        label="Request position",
        description="Ask the device for a GNSS fix now. The fix arrives as a normal position.",
        parameters=NoParameters,
        encode=_encode_request_position,
        permission=Permission.DEVICES_CONTROL,
        confirmation=ConfirmationPolicy.NONE,
        interpret=_interpret_position,
        curated=True,
        quick=Quick(1, "locate", "New fix"),
    ),
    "SET_GNSS_INTERVAL": ControlAction(
        key="SET_GNSS_INTERVAL",
        label="Set GNSS interval",
        description=(
            "Change how often the device sends a u-blox position (setting ublox_send_interval)."
        ),
        parameters=GnssIntervalParameters,
        encode=_encode_gnss_interval,
        permission=Permission.DEVICES_CONTROL_HIGH_IMPACT,
        confirmation=ConfirmationPolicy.PRIVILEGED,
    ),
    "REQUEST_SETTING": ControlAction(
        key="REQUEST_SETTING",
        label="Request one setting",
        description=(
            "Ask the device for one setting by name (cmd_send_single_setting): a few bytes each "
            "way, the right choice over LoRaWAN or satellite."
        ),
        parameters=SettingNameParameters,
        choices=_readable_settings,
        encode=_encode_request_setting,
        permission=Permission.DEVICES_CONTROL,
        confirmation=ConfirmationPolicy.NONE,
        interpret=_interpret_setting_read,
        curated=True,
    ),
    "REQUEST_BLE_ADDRESS": ControlAction(
        key="REQUEST_BLE_ADDRESS",
        label="Request the Bluetooth address",
        description=(
            "Ask the device for its own Bluetooth address (cmd_get_mac). A few bytes each way. "
            "The address is what lets a neighbour's scan of this device be recognised as this "
            "device, so contact tracing needs it known."
        ),
        parameters=NoParameters,
        encode=_encode_request_mac,
        permission=Permission.DEVICES_CONTROL,
        confirmation=ConfirmationPolicy.NONE,
        curated=True,
    ),
    "REQUEST_SETTINGS": ControlAction(
        key="REQUEST_SETTINGS",
        label="Request all settings",
        description=(
            "Ask the device to report every setting (cmd_send_all_settings). Over Bluetooth the "
            "whole table arrives; over LoRaWAN or satellite only the first part does and it costs "
            "the device power: read all over Bluetooth, or ask for one setting at a time."
        ),
        parameters=NoParameters,
        encode=_encode_request_settings,
        permission=Permission.DEVICES_CONTROL,
        # the whole table costs the device airtime and power, and credits over a satellite:
        # a person says yes first (Tim, 2026-12-04)
        confirmation=ConfirmationPolicy.CONFIRM,
    ),
    "SET_SETTING": ControlAction(
        key="SET_SETTING",
        label="Set a setting",
        description=(
            "Change one setting of the device by its name. The value is checked against the "
            "type and range of the device's own firmware release, and the device is asked for "
            "the setting afterwards, so the change ends as confirmed by the device."
        ),
        parameters=SettingParameters,
        choices=_writable_settings,
        encode=_encode_setting,
        permission=Permission.DEVICES_CONTROL_HIGH_IMPACT,
        confirmation=ConfirmationPolicy.PRIVILEGED,
        interpret=_interpret_setting_write,
        gated=True,
        risk_of=_setting_risk,
        follow_up=_read_back,
        automation=False,
    ),
    "RESET": ControlAction(
        key="RESET",
        label="Reset device",
        description=(
            "Reboot the device. It rejoins the network and sends a status message afterwards."
        ),
        parameters=NoParameters,
        encode=_encode_reset,
        permission=Permission.DEVICES_CONTROL_HIGH_IMPACT,
        confirmation=ConfirmationPolicy.PRIVILEGED,
        interpret=_interpret_reset,
        curated=True,
        quick=Quick(7, "power", "Reset device", "danger"),
    ),
    "JOIN": ControlAction(
        key="JOIN",
        label="Join the network again",
        description=(
            "Make the device leave and join its LoRaWAN network again (cmd_join). It is not heard "
            "until the join succeeds; a status message follows."
        ),
        parameters=NoParameters,
        encode=_named("cmd_join"),
        permission=Permission.DEVICES_CONTROL_HIGH_IMPACT,
        confirmation=ConfirmationPolicy.PRIVILEGED,
        interpret=_interpret_join,
        gated=True,
        risk=command_risk("cmd_join"),
        curated=True,
    ),
    "REQUEST_LAST_POSITION": ControlAction(
        key="REQUEST_LAST_POSITION",
        label="Request the last position",
        description=(
            "Ask the device for the last fix it has (cmd_send_position), without switching the "
            "GPS on."
        ),
        parameters=NoParameters,
        encode=_named("cmd_send_position"),
        permission=Permission.DEVICES_CONTROL,
        confirmation=ConfirmationPolicy.NONE,
        interpret=_interpret_last_position,
        gated=True,
        risk=command_risk("cmd_send_position"),
        curated=True,
        quick=Quick(2, "map-pin", "Last position"),
        unavailable=_needs("cmd_send_position"),
    ),
    "REQUEST_NEW_LOGS": ControlAction(
        key="REQUEST_NEW_LOGS",
        label="Request the new logs",
        description=(
            "Ask the device for the stored records that were never confirmed as delivered "
            "(cmd_offload_start, firmware 8.1 and later). They arrive as flash log messages."
        ),
        parameters=NoParameters,
        encode=_offload(OFFLOAD_UNCONFIRMED),
        permission=Permission.DEVICES_CONTROL,
        confirmation=ConfirmationPolicy.NONE,
        interpret=_interpret_logs,
        gated=True,
        risk=command_risk("cmd_offload_start"),
        unavailable=_needs("cmd_offload_start", air_only=True),
        quick=Quick(3, "download", "New logs"),
        automation=False,
    ),
    "REQUEST_ALL_LOGS": ControlAction(
        key="REQUEST_ALL_LOGS",
        label="Request all logs",
        description=(
            "Ask the device for every stored record (cmd_offload_start, or cmd_flash_get_all "
            "before firmware 8.1). Over LoRaWAN this can be hundreds of messages and much "
            "battery."
        ),
        parameters=NoParameters,
        encode=_offload(OFFLOAD_ALL, fallback="cmd_flash_get_all"),
        permission=Permission.DEVICES_CONTROL,
        confirmation=ConfirmationPolicy.CONFIRM,
        interpret=_interpret_logs,
        gated=True,
        risk=command_risk("cmd_flash_get_all"),
        unavailable=_needs("cmd_offload_start", "cmd_flash_get_all", air_only=True),
        quick=Quick(4, "archive", "All logs", "costly"),
        automation=False,
    ),
    "RESET_GPS": ControlAction(
        key="RESET_GPS",
        label="Reset the GPS",
        description="Power cycle the u-blox receiver (cmd_reset_gps). The device stays on.",
        parameters=NoParameters,
        encode=_named("cmd_reset_gps"),
        permission=Permission.DEVICES_CONTROL,
        confirmation=ConfirmationPolicy.NONE,
        interpret=_interpret_confirmation,
        gated=True,
        risk=command_risk("cmd_reset_gps"),
        unavailable=_needs("cmd_reset_gps"),
        quick=Quick(5, "satellite", "Reset GPS"),
    ),
    "CLEAR_FLASH": ControlAction(
        key="CLEAR_FLASH",
        label="Clear the flash log",
        description=(
            "Erase every stored record on the device (cmd_flash_clear). It cannot be undone: "
            "what was not delivered is gone."
        ),
        parameters=NoParameters,
        encode=_named("cmd_flash_clear"),
        permission=Permission.DEVICES_CONTROL_HIGH_IMPACT,
        confirmation=ConfirmationPolicy.PRIVILEGED,
        interpret=_interpret_confirmation,
        gated=True,
        risk=command_risk("cmd_flash_clear"),
        unavailable=_needs("cmd_flash_clear"),
        quick=Quick(6, "trash", "Clear flash", "danger"),
        held=True,
        automation=False,
    ),
    "SEND_SATELLITE_BUFFER": ControlAction(
        key="SEND_SATELLITE_BUFFER",
        label="Send the satellite queue now",
        description=(
            "Make the device send the messages it holds for the satellite at once "
            "(cmd_send_sat_buffer). Every message costs satellite credits."
        ),
        parameters=NoParameters,
        encode=_named("cmd_send_sat_buffer"),
        permission=Permission.DEVICES_CONTROL,
        confirmation=ConfirmationPolicy.CONFIRM,
        interpret=_interpret_confirmation,
        gated=True,
        risk=command_risk("cmd_send_sat_buffer"),
        curated=True,
    ),
    "REQUEST_VALUES": ControlAction(
        key="REQUEST_VALUES",
        label="Request all values",
        description=(
            "Ask the device for its runtime values (cmd_send_all_val): the last fix, the reset "
            "reason, temperatures and the accelerometer."
        ),
        parameters=NoParameters,
        encode=_named("cmd_send_all_val"),
        permission=Permission.DEVICES_CONTROL,
        # the whole table costs the device airtime and power, and credits over a satellite:
        # a person says yes first (Tim, 2026-12-04)
        confirmation=ConfirmationPolicy.CONFIRM,
        interpret=_interpret_values,
        gated=True,
        risk=command_risk("cmd_send_all_val"),
        curated=True,
    ),
    "REQUEST_FLASH_STATUS": ControlAction(
        key="REQUEST_FLASH_STATUS",
        label="Request the flash status",
        description=("Ask the device how full its flash log is (cmd_get_flash_status)."),
        parameters=NoParameters,
        encode=_named("cmd_get_flash_status"),
        permission=Permission.DEVICES_CONTROL,
        confirmation=ConfirmationPolicy.NONE,
        interpret=_measured("flash_status", "flash status on port 14"),
        gated=True,
        risk=command_risk("cmd_get_flash_status"),
        curated=True,
    ),
    "REQUEST_TIMESTAMP": ControlAction(
        key="REQUEST_TIMESTAMP",
        label="Request the device's clock",
        description=(
            "Ask the device for its own time (cmd_send_timestamp), to see how far its clock is off."
        ),
        parameters=NoParameters,
        encode=_named("cmd_send_timestamp"),
        permission=Permission.DEVICES_CONTROL,
        confirmation=ConfirmationPolicy.NONE,
        interpret=_measured("clock", "timestamp on port 18"),
        gated=True,
        risk=command_risk("cmd_send_timestamp"),
        curated=True,
    ),
    "REQUEST_VALUE": ControlAction(
        key="REQUEST_VALUE",
        label="Request one value",
        description=(
            "Ask the device for one runtime value by name (cmd_send_single_val): a few bytes "
            "each way."
        ),
        parameters=ValueNameParameters,
        choices=_readable_values,
        encode=_encode_request_value,
        permission=Permission.DEVICES_CONTROL,
        confirmation=ConfirmationPolicy.NONE,
        interpret=_interpret_values,
        gated=True,
        risk=command_risk("cmd_send_single_val"),
        curated=True,
    ),
    "SEND_COMMAND": ControlAction(
        key="SEND_COMMAND",
        label="Send any command (expert)",
        description=(
            "Send any command of the device's firmware by name, with its argument as hex. For "
            "server admins who know the firmware: nothing explains what the command does."
        ),
        parameters=ExpertCommandParameters,
        choices=_known_commands,
        encode=_encode_expert,
        permission=Permission.DEVICES_CONTROL_HIGH_IMPACT,
        confirmation=ConfirmationPolicy.PRIVILEGED,
        interpret=_interpret_confirmation,
        gated=True,
        risk_of=_expert_risk,
        automation=False,
        expert=True,
    ),
}
