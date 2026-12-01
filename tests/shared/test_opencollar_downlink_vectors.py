"""Protect's OpenCollar downlink bytes against the Smart Parks settings app's (decision D446).

The fixture is made by the app's own encoder (`scripts/opencollar_downlink_vectors.cjs`) for
every firmware schema it bundles: each setting at its default, lowest and highest value, a read
request for each setting and value, and each command without an argument. Every vector must
come out of Protect's encoder byte for byte, from the table of the same release.
"""

import json
from pathlib import Path
from typing import Any

import pytest

from shared.control.actions import EncodeContext
from shared.device_drivers.opencollar import wire
from shared.device_drivers.opencollar.control import CONTROL_ACTIONS

FIXTURE = Path(__file__).parents[1] / "fixtures" / "opencollar_downlinks" / "vectors.json"
DOCUMENT: dict[str, Any] = json.loads(FIXTURE.read_text())
RELEASES = sorted(DOCUMENT["schemas"], key=lambda r: tuple(int(p) for p in r.split(".")))


def encode(release: str, vector: dict[str, Any]) -> tuple[int, str]:
    context = EncodeContext(firmware_version=release)
    kind, name = vector["kind"], vector["name"]
    if kind == "set":
        action, parameters = "SET_SETTING", {"setting": name, "value": vector["value"]}
    elif kind == "read_setting":
        action, parameters = "REQUEST_SETTING", {"setting": name}
    elif kind == "read_value":
        action, parameters = "REQUEST_VALUE", {"value": name}
    else:
        action, parameters = "SEND_COMMAND", {"command": name}
    definition = CONTROL_ACTIONS[action]
    encoded = definition.encode(definition.parameters.model_validate(parameters), context)
    return encoded.f_port, encoded.payload.hex()


def test_the_fixture_and_the_tables_come_from_one_commit_of_the_app() -> None:
    tables = json.loads(wire.TABLES_PATH.read_text())
    assert tables["app_commit"] == DOCUMENT["app_commit"]
    # 7.3.0 is the one release the app bundles no schema for; its table is the catalogue's
    assert tables["from_catalog"] == ["7.3.0"]
    assert sorted(set(tables["tables"]) - {"7.3.0"}) == sorted(DOCUMENT["schemas"])


@pytest.mark.parametrize("release", RELEASES)
def test_every_vector_of_a_release_matches_the_app(release: str) -> None:
    vectors = DOCUMENT["schemas"][release]["vectors"]
    assert len(vectors) > 250
    wrong = []
    for vector in vectors:
        try:
            got = encode(release, vector)
        except ValueError as error:
            wrong.append((vector, str(error)))
            continue
        if got != (vector["port"], vector["hex"]):
            wrong.append((vector, got))
    assert not wrong, f"{len(wrong)} of {len(vectors)} differ, first: {wrong[:3]}"


@pytest.mark.parametrize("release", RELEASES)
def test_what_the_app_refuses_protect_refuses(release: str) -> None:
    for vector in DOCUMENT["schemas"][release]["skipped"]:
        if vector["name"] == "lp0_signal_checks":
            continue  # the app checks each byte of this one against 0 and 1; Protect the length
        with pytest.raises(ValueError):
            encode(release, vector)


def test_a_patch_release_takes_the_table_of_its_line() -> None:
    assert wire.table_for("8.0.9").release == "8.0.4"
    assert wire.table_for("v6.15.3").release == "6.15.0"
    assert wire.table_for("8.1.0").release == "8.2.0"


def test_no_table_no_write() -> None:
    for firmware in (None, "", "7.4.0", "9.0.0", "6.0", "6.16.1"):
        with pytest.raises(wire.WireError):
            wire.table_for(firmware)


def test_an_id_that_changed_its_meaning_is_never_written_by_another_name() -> None:
    """0x38 is `rf_scan_enabled` up to 6.15, and `ublox_min_satellites_timer` in the 7.3.0
    catalogue Protect reads the older firmware with. The newer name does not exist on a 6.x
    device, so nothing is written there."""
    from shared.device_drivers.opencollar import catalog_for

    legacy = {item["name"]: item["id"] for item in catalog_for("6.15.0")["settings"]}
    assert legacy["ublox_min_satellites_timer"] == 0x38
    assert wire.setting_of(wire.table_for("6.15.0"), "rf_scan_enabled").wire_id == 0x38
    with pytest.raises(wire.WireError, match="has no setting"):
        wire.setting_record(wire.table_for("6.15.0"), "ublox_min_satellites_timer", 1)


@pytest.mark.parametrize(
    ("name", "value", "message"),
    [
        ("ublox_send_interval", 172_801, "at most"),
        ("ublox_send_interval", -1, "at least"),
        ("ublox_send_interval", "soon", "whole number"),
        ("ublox_send_interval", 1.5, "whole number"),
        ("ble_adv", "maybe", "on or off"),
        ("app_key", "0102", "16 bytes"),
        ("app_key", "zz", "hex"),
        ("device_name", "", "bytes of text"),
        ("device_name", "a name too long", "bytes of text"),
    ],
)
def test_a_value_outside_the_table_is_refused(name: str, value: Any, message: str) -> None:
    with pytest.raises(wire.WireError, match=message):
        wire.setting_record(wire.table_for("8.2.0"), name, value)


def test_a_command_takes_no_more_than_its_argument() -> None:
    table = wire.table_for("8.2.0")
    assert wire.command_record(table, "cmd_reset") == bytes.fromhex("a100")
    with pytest.raises(wire.WireError, match="takes no argument"):
        wire.command_record(table, "cmd_reset", b"\x01")
    with pytest.raises(wire.WireError, match="at most 1 bytes"):
        wire.command_record(table, "cmd_fence_measure", b"\x01\x02")
    with pytest.raises(wire.WireError, match="has no command"):
        wire.command_record(wire.table_for("4.4.2"), "cmd_recover_sd")
