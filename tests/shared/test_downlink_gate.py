"""The downlink gate and what stands behind it (decisions D443 to D448): the risk table covers
every name of every firmware table, the gate's verdicts, and the device's own confirmation of a
write."""

import json
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import pytest

from shared.control.actions import (
    ConfirmationPolicy,
    EncodeContext,
    ResponseContext,
    RiskLevel,
)
from shared.control.gate import DownlinkMode, access_reason, judge
from shared.device_drivers.base import DecodedRecords, DecodedState
from shared.device_drivers.opencollar import wire
from shared.device_drivers.opencollar.control import (
    CONTROL_ACTIONS,
    RISK_PATH,
    command_risk,
    setting_risk,
)

NOW = datetime(2026, 12, 1, tzinfo=UTC)


def device(test: bool = True) -> Any:
    return SimpleNamespace(name="SP051307", downlink_test=test)


def write(setting: str, value: Any) -> Any:
    action = CONTROL_ACTIONS["SET_SETTING"]
    return action, action.parameters.model_validate({"setting": setting, "value": value})


def verdict(setting: str, value: Any, **options: Any) -> Any:
    action, params = write(setting, value)
    defaults: dict[str, Any] = {
        "device": device(),
        "mode": DownlinkMode.TEST,
        "actor_kind": "user",
        "server_admin": True,
        "channel": "lorawan",
    }
    return judge(action, params, **{**defaults, **options})


def test_every_name_of_every_firmware_table_has_a_risk() -> None:
    table = json.loads(RISK_PATH.read_text())
    levels = {level.value for level in RiskLevel}
    for release in wire.releases():
        names = wire.table_for(release)
        missing = [n for n in names.settings if n not in table["settings"]]
        missing += [n for n in names.commands if n not in table["commands"]]
        assert not missing, f"{release}: no risk for {missing}"
    for row in [*table["settings"].values(), *table["commands"].values()]:
        assert row["risk"] in levels and len(row["why"]) > 20


def test_what_can_cut_a_device_off_is_classed_so() -> None:
    for name in ("lr_region", "lr_enabled", "app_key", "ble_adv", "lr_send_flag", "device_pin"):
        assert setting_risk(name, 1).level == RiskLevel.CUT_OFF, name
    assert setting_risk("status_send_interval", 3600).level == RiskLevel.CAUTION
    assert setting_risk("status_send_interval", 0).level == RiskLevel.CUT_OFF
    assert setting_risk("a_setting_of_next_year", 1).level == RiskLevel.CUT_OFF
    assert command_risk("cmd_clear_nvs").level == RiskLevel.DESTRUCTIVE
    assert command_risk("cmd_set_hibernation_mode").level == RiskLevel.CUT_OFF
    assert command_risk("cmd_send_status").level == RiskLevel.SAFE
    assert command_risk("cmd_of_next_year").level == RiskLevel.CUT_OFF


def test_the_test_phase_lets_a_server_admin_write_to_a_marked_device() -> None:
    assert verdict("status_send_interval", 1800).allowed
    unmarked = verdict("status_send_interval", 1800, device=device(test=False))
    assert not unmarked.allowed and "mark this device" in unmarked.reason
    project_admin = verdict("status_send_interval", 1800, server_admin=False)
    assert not project_admin.allowed and "only a server admin" in project_admin.reason


def test_the_test_phase_sends_nothing_that_can_cut_a_device_off() -> None:
    for setting, value in (("lr_region", 2), ("ble_adv", False), ("status_send_interval", 0)):
        refused = verdict(setting, value, typed_name="SP051307")
        assert not refused.allowed and "test phase" in refused.reason, setting
        assert refused.risk.level == RiskLevel.CUT_OFF


def test_switched_off_sends_nothing() -> None:
    refused = verdict("status_send_interval", 1800, mode=DownlinkMode.OFF)
    assert not refused.allowed and "switched off" in refused.reason


def test_open_to_everyone_asks_the_name_for_what_can_cut_off() -> None:
    everyone = {"mode": DownlinkMode.EVERYONE, "device": device(test=False)}
    assert verdict("status_send_interval", 1800, server_admin=False, **everyone).allowed
    project_admin = verdict("lr_region", 2, server_admin=False, **everyone)
    assert not project_admin.allowed and "only a server admin" in project_admin.reason
    untyped = verdict("lr_region", 2, **everyone)
    assert not untyped.allowed and untyped.typed_name and "SP051307" in untyped.reason
    assert not verdict("lr_region", 2, typed_name="sp051307", **everyone).allowed
    assert verdict("lr_region", 2, typed_name="SP051307", **everyone).allowed


def test_a_command_confirmed_by_holding_passes_where_a_typed_name_was_asked() -> None:
    """The live map's "Clear flash" (decision D463): destructive, but confirmed by pressing
    and holding by who holds the high-impact permission, so the gate asks no name and does
    not keep it for after the test phase. The marked device and the server admin of the test
    phase stay."""
    action = CONTROL_ACTIONS["CLEAR_FLASH"]
    params = action.parameters()
    assert action.held and action.risk is not None and action.risk.level == RiskLevel.DESTRUCTIVE
    common: dict[str, Any] = {"actor_kind": "user", "channel": "lorawan"}
    assert judge(
        action, params, device=device(), mode=DownlinkMode.TEST, server_admin=True, **common
    ).allowed
    assert judge(
        action, params, device=device(), mode=DownlinkMode.EVERYONE, server_admin=False, **common
    ).allowed
    # an unmarked device and a project admin wait, as for every gated command
    for refused in (
        {"device": device(test=False), "server_admin": True},
        {"device": device(), "server_admin": False},
    ):
        verdict = judge(action, params, mode=DownlinkMode.TEST, **common, **refused)
        assert not verdict.allowed
    assert (
        judge(
            action, params, device=device(), mode=DownlinkMode.OFF, server_admin=True, **common
        ).allowed
        is False
    )


def test_the_maps_commands_are_offered_by_firmware_and_channel() -> None:
    quick = sorted(
        (a.quick.order, key) for key, a in CONTROL_ACTIONS.items() if a.quick is not None
    )
    assert [key for _, key in quick] == [
        "REQUEST_POSITION",
        "REQUEST_LAST_POSITION",
        "REQUEST_NEW_LOGS",
        "REQUEST_ALL_LOGS",
        "RESET_GPS",
        "CLEAR_FLASH",
        "RESET",
    ]
    new_logs, all_logs = CONTROL_ACTIONS["REQUEST_NEW_LOGS"], CONTROL_ACTIONS["REQUEST_ALL_LOGS"]
    assert new_logs.unavailable is not None and all_logs.unavailable is not None
    # the unconfirmed records are asked for from firmware 8.1 on; all of them before it too
    assert new_logs.unavailable("8.2.0", "lorawan") is None
    assert "does not have this command" in str(new_logs.unavailable("7.2.0", "lorawan"))
    assert all_logs.unavailable("7.2.0", "lorawan") is None
    # a firmware nobody knows, and a satellite, where every record would cost a message
    assert "firmware version" in str(all_logs.unavailable(None, "lorawan"))
    assert "satellite" in str(all_logs.unavailable("8.2.0", "iridium"))
    context82, context72 = (EncodeContext(firmware_version=v) for v in ("8.2.0", "7.2.0"))
    none = new_logs.parameters()
    assert new_logs.encode(none, context82).payload.hex() == "cf03010200"
    assert all_logs.encode(none, context82).payload.hex() == "cf03010000"
    assert all_logs.encode(none, context72).payload.hex() == "bb0100"
    assert CONTROL_ACTIONS["RESET_GPS"].encode(none, context72).payload.hex() == "a600"
    assert CONTROL_ACTIONS["CLEAR_FLASH"].encode(none, context72).payload.hex() == "ba00"
    # what costs much or cannot be undone asks for a yes, which the map takes as a hold
    assert all_logs.confirmation == ConfirmationPolicy.CONFIRM
    for key in ("CLEAR_FLASH", "RESET"):
        assert CONTROL_ACTIONS[key].confirmation == ConfirmationPolicy.PRIVILEGED
    for key in ("REQUEST_POSITION", "REQUEST_LAST_POSITION", "REQUEST_NEW_LOGS", "RESET_GPS"):
        assert CONTROL_ACTIONS[key].confirmation == ConfirmationPolicy.NONE


def test_bluetooth_is_not_judged() -> None:
    by_hand = verdict("lr_region", 2, channel="webble", device=device(test=False))
    assert by_hand.allowed and by_hand.risk.level == RiskLevel.CUT_OFF


def test_an_automation_writes_no_setting_and_sends_no_expert_command() -> None:
    assert "automation" in verdict("status_send_interval", 1800, actor_kind="automation").reason
    expert = CONTROL_ACTIONS["SEND_COMMAND"]
    for kind in ("automation", "user"):
        reason = access_reason(
            expert,
            device=device(),
            mode=DownlinkMode.EVERYONE,
            actor_kind=kind,
            server_admin=False,
        )
        assert reason is not None
    assert (
        access_reason(
            expert,
            device=device(),
            mode=DownlinkMode.EVERYONE,
            actor_kind="user",
            server_admin=True,
        )
        is None
    )


def test_the_actions_of_before_stay_open() -> None:
    """Request status, request position and reset were there before the gate (decision D447)."""
    for key in ("REQUEST_STATUS", "REQUEST_POSITION", "RESET", "REQUEST_SETTING"):
        assert not CONTROL_ACTIONS[key].gated
        assert (
            access_reason(
                CONTROL_ACTIONS[key],
                device=device(test=False),
                mode=DownlinkMode.OFF,
                actor_kind="automation",
                server_admin=False,
            )
            is None
        )
    for key in ("SET_SETTING", "SEND_COMMAND", "JOIN", "REQUEST_VALUE", "SEND_SATELLITE_BUFFER"):
        assert CONTROL_ACTIONS[key].gated


def settings_uplink(tlv: dict[str, str]) -> DecodedRecords:
    return DecodedRecords(
        states=[DecodedState(time=NOW, state={"port_3_tlv": tlv}, record_type="settings")]
    )


@pytest.mark.parametrize(
    ("firmware", "payload", "key"),
    [("8.0.3", "02010408070000", "0x0201"), ("7.2.0", "030408070000", "0x03")],
)
def test_the_device_confirms_a_write_with_its_own_value(
    firmware: str, payload: str, key: str
) -> None:
    interpret = CONTROL_ACTIONS["SET_SETTING"].interpret
    assert interpret is not None

    def context(tlv: dict[str, str]) -> ResponseContext:
        return ResponseContext(
            event_type="uplink",
            records=settings_uplink(tlv),
            parameters={"setting": "status_send_interval", "value": 1800},
            payload_hex=payload,
            firmware_version=firmware,
        )

    same = interpret(context({key: "08070000"}))
    assert same is not None and same.confirmed
    other = interpret(context({key: "100E0000"}))
    assert other is not None and not other.confirmed
    assert "100e0000" in other.detail["response"] and "08070000" in other.detail["response"]
    assert interpret(context({"0x0299" if len(key) > 4 else "0x63": "08070000"})) is None
    assert interpret(context({})) is None


def test_a_command_is_confirmed_by_the_firmware_s_own_answer() -> None:
    interpret = CONTROL_ACTIONS["SEND_COMMAND"].interpret
    assert interpret is not None

    def context(state: dict[str, Any]) -> ResponseContext:
        return ResponseContext(
            event_type="uplink",
            records=DecodedRecords(
                states=[DecodedState(time=NOW, state=state, record_type="command")]
            ),
            parameters={"command": "cmd_reset_gps"},
            payload_hex="a600",
            firmware_version="8.0.3",
        )

    done = interpret(context({"last_command": {"id": 0xA6, "executed": True}}))
    assert done is not None and done.confirmed
    failed = interpret(context({"last_command": {"id": 0xA6, "executed": False}}))
    assert failed is not None and not failed.confirmed
    assert interpret(context({"last_command": {"id": 0xA4, "executed": True}})) is None
