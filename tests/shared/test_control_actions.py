"""OpenCollar control actions: encoding golden values from the protocol research (section 4),
parameter validation, response interpretation."""

from datetime import UTC, datetime

import pytest
from pydantic import ValidationError

from shared.control.actions import ConfirmationPolicy, EncodeContext, ResponseContext, actions_of
from shared.device_drivers.base import (
    DecodedMeasurement,
    DecodedPosition,
    DecodedRecords,
    DecodedState,
)
from shared.device_drivers.opencollar import OpenCollarDriver
from shared.device_drivers.opencollar.control import CONTROL_ACTIONS, GnssIntervalParameters
from shared.permissions import Permission

T = datetime(2026, 9, 4, tzinfo=UTC)


def test_driver_declares_actions():
    actions = actions_of(OpenCollarDriver())
    assert set(actions) == {
        "REQUEST_STATUS",
        "REQUEST_POSITION",
        "SET_GNSS_INTERVAL",
        "REQUEST_SETTING",
        "REQUEST_BLE_ADDRESS",
        "REQUEST_SETTINGS",
        "SET_SETTING",
        "RESET",
        "JOIN",
        "REQUEST_LAST_POSITION",
        "SEND_SATELLITE_BUFFER",
        "REQUEST_VALUES",
        "REQUEST_FLASH_STATUS",
        "REQUEST_TIMESTAMP",
        "REQUEST_VALUE",
        "SEND_COMMAND",
        "REQUEST_NEW_LOGS",
        "REQUEST_ALL_LOGS",
        "RESET_GPS",
        "CLEAR_FLASH",
    }
    assert actions_of(object()) == {}


@pytest.mark.parametrize(
    ("key", "params", "f_port", "payload"),
    [
        ("RESET", {}, 32, "a100"),
        ("REQUEST_STATUS", {}, 32, "a400"),
        ("REQUEST_POSITION", {}, 32, "b800"),
        ("SET_GNSS_INTERVAL", {"interval_seconds": 600}, 3, "020458020000"),
        ("SET_GNSS_INTERVAL", {"interval_seconds": 0}, 3, "020400000000"),
    ],
)
def test_encoding_golden(key, params, f_port, payload):
    action = CONTROL_ACTIONS[key]
    encoded = action.encode(action.parameters.model_validate(params), EncodeContext("7.3"))
    assert (encoded.f_port, encoded.payload.hex()) == (f_port, payload)
    assert encoded.confirmed is False


def test_parameters_are_validated():
    with pytest.raises(ValidationError):
        GnssIntervalParameters(interval_seconds=200_000)
    with pytest.raises(ValidationError):
        CONTROL_ACTIONS["RESET"].parameters.model_validate({"bogus": 1})


def test_policies_and_schema():
    assert CONTROL_ACTIONS["RESET"].permission == Permission.DEVICES_CONTROL_HIGH_IMPACT
    assert CONTROL_ACTIONS["RESET"].confirmation == ConfirmationPolicy.PRIVILEGED
    assert CONTROL_ACTIONS["REQUEST_STATUS"].confirmation == ConfirmationPolicy.NONE
    # the whole table of settings or values is heavy over the air: a person says yes first,
    # while one setting or one value goes at once (Tim, 2026-12-04)
    for key in ("REQUEST_SETTINGS", "REQUEST_VALUES"):
        assert CONTROL_ACTIONS[key].confirmation == ConfirmationPolicy.CONFIRM
    for key in ("REQUEST_SETTING", "REQUEST_VALUE"):
        assert CONTROL_ACTIONS[key].confirmation == ConfirmationPolicy.NONE
    described = CONTROL_ACTIONS["SET_GNSS_INTERVAL"].describe()
    assert described["parameters_schema"]["properties"]["interval_seconds"]["maximum"] == 172_800
    assert described["confirms"] is False and described["schema_version"] == 1


def test_names_are_choices_from_the_firmwares_own_table():
    """A form offers the names the device's firmware knows, so nobody types one (Tim,
    2026-12-04): the release's table for a write, the generation's catalogue for a read when
    Protect has no table, and nothing to write without a table."""
    from shared.device_drivers.opencollar import wire

    def names(key: str, parameter: str, firmware: str | None) -> list[str]:
        schema = CONTROL_ACTIONS[key].parameters_schema(firmware)
        return [c["const"] for c in schema["properties"][parameter].get("oneOf", [])]

    table = wire.table_for("8.2.0")
    assert names("SET_SETTING", "setting", "8.2.0") == sorted(table.settings)
    assert names("REQUEST_SETTING", "setting", "8.2.0") == sorted(table.settings)
    assert names("REQUEST_VALUE", "value", "8.2.0") == sorted(table.values)
    assert names("SEND_COMMAND", "command", "8.2.0") == sorted(table.commands)
    # an id means another setting in another release, so the list is the release's own
    assert names("SET_SETTING", "setting", "6.15.1") == sorted(wire.table_for("6.15.1").settings)
    # no firmware reported: a read still has the newest catalogue, a write has nothing
    assert names("REQUEST_SETTING", "setting", None)
    assert names("SET_SETTING", "setting", None) == []
    # every name offered encodes
    for name in names("REQUEST_SETTING", "setting", "8.2.0"):
        wire.read_setting_record(table, name)
    choice = CONTROL_ACTIONS["SET_SETTING"].parameters_schema("8.2.0")["properties"]["setting"][
        "oneOf"
    ][0]
    assert choice["title"] == choice["const"] and choice["x-group"] and choice["description"]
    # an action without names keeps its plain schema
    assert "oneOf" not in str(CONTROL_ACTIONS["SET_GNSS_INTERVAL"].parameters_schema("8.2.0"))


def _context(event_type="uplink", **records) -> ResponseContext:
    return ResponseContext(event_type=event_type, records=DecodedRecords(**records), parameters={})


def test_status_request_confirmed_by_status_uplink():
    interpret = CONTROL_ACTIONS["REQUEST_STATUS"].interpret
    assert interpret is not None
    assert interpret(
        _context(
            measurements=[
                DecodedMeasurement(
                    time=T, metric_key="battery_voltage", value=3.9, record_type="status"
                )
            ]
        )
    ).confirmed
    assert (
        interpret(
            _context(
                measurements=[DecodedMeasurement(time=T, metric_key="battery_voltage", value=3.9)]
            )
        )
        is None
    )


def test_reset_confirmed_by_join_or_software_reset():
    interpret = CONTROL_ACTIONS["RESET"].interpret
    assert interpret is not None
    assert interpret(_context(event_type="join")).confirmed
    assert interpret(
        _context(states=[DecodedState(time=T, state={"reset_reason": {"software": True}})])
    ).confirmed
    assert (
        interpret(_context(states=[DecodedState(time=T, state={"reset_reason": {"pin": True}})]))
        is None
    )


def test_position_request_confirmed_by_port_2_fix():
    interpret = CONTROL_ACTIONS["REQUEST_POSITION"].interpret
    assert interpret is not None
    fix = DecodedPosition(time=T, latitude=-24.9, longitude=31.5, attributes={"port": 2})
    assert interpret(_context(positions=[fix])).confirmed
    assert (
        interpret(
            _context(
                positions=[
                    DecodedPosition(time=T, latitude=1, longitude=1, attributes={"port": 13})
                ]
            )
        )
        is None
    )


def test_a_log_request_is_answered_by_the_logs_themselves():
    """Tim's SP051307 on 2026-12-05: the log messages came in and the command stayed at
    transmitted, because only the device's own confirmation counted."""
    for key in ("REQUEST_NEW_LOGS", "REQUEST_ALL_LOGS"):
        interpret = CONTROL_ACTIONS[key].interpret
        assert interpret is not None
        assert interpret(_context()) is None
        answer = interpret(_context(stored=True))
        assert answer is not None and answer.confirmed
        assert "logs" in answer.detail["response"]
    # a stored stream says nothing about another command
    assert CONTROL_ACTIONS["RESET_GPS"].interpret(_context(stored=True)) is None


def _settings_frame(name: str, raw: str, firmware: str = "8.2.0") -> DecodedState:
    from shared.device_drivers.opencollar import control, wire

    key = control._tlv_key(wire.setting_of(wire.table_for(firmware), name))
    return DecodedState(time=T, state={"port_3_tlv": {key: raw}})


def test_a_setting_answer_carries_its_value_in_the_catalogues_reading():
    """The answer to a question is a value a person can read, not bytes alone (D475)."""
    interpret = CONTROL_ACTIONS["REQUEST_SETTING"].interpret
    assert interpret is not None
    result = interpret(
        ResponseContext(
            event_type="uplink",
            records=DecodedRecords(states=[_settings_frame("ublox_send_interval", "2c010000")]),
            parameters={"setting": "ublox_send_interval"},
            firmware_version="8.2.0",
        )
    )
    assert result is not None and result.confirmed
    assert result.detail["hex"] == "2c010000"
    assert result.detail["value"] == 300


def test_a_setting_write_says_the_value_the_device_reports():
    action = CONTROL_ACTIONS["SET_SETTING"]
    assert action.interpret is not None

    def answer(raw: str):
        return action.interpret(
            ResponseContext(
                event_type="uplink",
                records=DecodedRecords(states=[_settings_frame("ublox_send_interval", raw)]),
                parameters={"setting": "ublox_send_interval", "value": 7200},
                payload_hex=sent,
                firmware_version="8.2.0",
            )
        )

    from shared.device_drivers.opencollar import wire

    sent = wire.setting_record(wire.table_for("8.2.0"), "ublox_send_interval", 7200)[1].hex()
    same = answer("201c0000")
    assert same is not None and same.confirmed and same.detail["value"] == 7200
    other = answer("2c010000")
    assert other is not None and not other.confirmed
    assert other.detail["reported_value"] == 300
