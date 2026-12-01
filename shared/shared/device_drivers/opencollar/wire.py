"""Where a setting, command or value lives on the wire in one firmware release, and the bytes
of a downlink record for it (decisions D441 and D446).

The tables come from the firmware's own settings file per release, as the Smart Parks settings
app bundles them (`scripts/opencollar_wire_tables.py`). A write is encoded from the table of the
device's own release and from nothing else: an id has meant different settings over time, so a
table of another release can write the wrong setting. The arithmetic follows the app's encoder
(`settingToBytes`, `encodeProtocolRecord`, `encodeReadRequest`), and
`tests/shared/test_opencollar_downlink_vectors.py` holds the two against each other.
"""

import json
import re
import struct
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import Any

TABLES_PATH = Path(__file__).with_name("wire-tables.json")

CMD_SEND_SINGLE_VALUE = "cmd_send_single_val"
CMD_SEND_SINGLE_SETTING = "cmd_send_single_setting"

#: Releases that take the table of another one. The 8.1 builds were the development line of
#: 8.2.0 (the settings app's schema was named 8.1.0 until 2026-11); 8.2.0 only added settings.
SAME_TABLE: dict[tuple[int, int], tuple[int, int]] = {(8, 1): (8, 2)}

_FORMATS = {
    "uint8": "<B",
    "int8": "<b",
    "uint16": "<H",
    "int16": "<h",
    "uint32": "<I",
    "int32": "<i",
}


class WireError(ValueError):
    """A record that cannot be encoded for this device, with a reason a person can read."""


@dataclass(frozen=True, slots=True)
class WireSetting:
    name: str
    family: int | None
    wire_id: int
    length: int
    kind: str
    low: int | None
    high: int | None

    @property
    def address(self) -> bytes:
        if self.family is None:
            return bytes([self.wire_id])
        return bytes([self.family, self.wire_id])

    @property
    def catalog_id(self) -> int:
        """The id the catalogues use: the plain id, or family << 8 | id."""
        return self.wire_id if self.family is None else (self.family << 8) | self.wire_id


@dataclass(frozen=True, slots=True)
class WireTable:
    release: str
    settings: dict[str, WireSetting]
    commands: dict[str, tuple[int, int]]
    values: dict[str, bytes]


@cache
def _document() -> dict[str, Any]:
    document: dict[str, Any] = json.loads(TABLES_PATH.read_text())
    return document


def releases() -> list[str]:
    """The releases a table exists for, oldest first."""
    return list(_document()["tables"])


def _numbers(release: str) -> tuple[int, ...]:
    return tuple(int(part) for part in release.split("."))


@cache
def _table(release: str) -> WireTable:
    raw = _document()["tables"][release]
    if "same_as" in raw:
        raw = _document()["tables"][raw["same_as"]]
    return WireTable(
        release=release,
        settings={
            name: WireSetting(name, family, wire_id, length, kind, low, high)
            for name, (family, wire_id, length, kind, low, high) in raw["settings"].items()
        },
        commands={name: (cmd_id, length) for name, (cmd_id, length) in raw["commands"].items()},
        values={
            name: bytes([wire_id]) if family is None else bytes([family, wire_id])
            for name, (family, wire_id) in raw["values"].items()
        },
    )


def table_for(firmware: str | None) -> WireTable:
    """The table of the release a device reported: the same major and minor, the highest patch
    (the settings app's own rule). Raises `WireError` when the firmware is not known or no
    table exists for it; a guess is how the wrong setting gets written."""
    match = re.match(r"^v?(\d+)\.(\d+)", str(firmware or "").strip())
    if match is None:
        raise WireError(
            "the device has not reported its firmware version yet; ask it for a status message "
            "first"
        )
    line = (int(match.group(1)), int(match.group(2)))
    line = SAME_TABLE.get(line, line)
    candidates = [r for r in releases() if _numbers(r)[:2] == line]
    if not candidates:
        lines = sorted({_numbers(r)[:2] for r in releases()})
        raise WireError(
            f"no settings table for firmware {match.group(1)}.{match.group(2)}; Protect has "
            f"tables for {', '.join(f'{major}.{minor}' for major, minor in lines)}"
        )
    return _table(max(candidates, key=_numbers))


def setting_of(table: WireTable, name: str) -> WireSetting:
    item = table.settings.get(name)
    if item is None:
        raise WireError(f"firmware {table.release} has no setting {name!r}")
    return item


def value_bytes(item: WireSetting, value: Any) -> bytes:
    """The bytes of a value for the setting's type, checked against its length and range."""
    if item.kind == "bool":
        if isinstance(value, bool):
            return bytes([int(value)])
        text = str(value).strip().lower()
        if text in ("true", "1"):
            return b"\x01"
        if text in ("false", "0"):
            return b"\x00"
        raise WireError(f"{item.name} is on or off")
    if item.kind == "byte_array":
        text = re.sub(r"\s+", "", str(value))
        try:
            raw = bytes.fromhex(text)
        except ValueError:
            raise WireError(f"{item.name} takes hex bytes") from None
        if len(raw) != item.length:
            raise WireError(f"{item.name} takes {item.length} bytes as hex")
        return raw
    if item.kind == "string":
        raw = str(value).encode("utf-8")
        if not raw or len(raw) > item.length:
            raise WireError(f"{item.name} takes 1 to {item.length} bytes of text")
        return raw
    fmt = _FORMATS.get(item.kind)
    if fmt is None:
        raise WireError(f"{item.name} has a type Protect cannot encode ({item.kind})")
    if isinstance(value, bool) or (isinstance(value, float) and not value.is_integer()):
        raise WireError(f"{item.name} takes a whole number")
    try:
        number = int(value)
    except (TypeError, ValueError):
        raise WireError(f"{item.name} takes a whole number") from None
    if item.low is not None and number < item.low:
        raise WireError(f"{item.name} is at least {item.low}")
    if item.high is not None and number > item.high:
        raise WireError(f"{item.name} is at most {item.high}")
    try:
        return struct.pack(fmt, number)
    except struct.error:
        raise WireError(f"{item.name} does not fit its {item.kind}") from None


def setting_record(table: WireTable, name: str, value: Any) -> tuple[WireSetting, bytes, bytes]:
    """A settings record for port 3: the setting, the record and the value's own bytes."""
    item = setting_of(table, name)
    raw = value_bytes(item, value)
    return item, item.address + bytes([len(raw)]) + raw, raw


def command_record(table: WireTable, name: str, argument: bytes = b"") -> bytes:
    """A command record for port 32: `[id][len][argument]`. The table's length is the longest
    argument the command takes; a command without one takes none."""
    entry = table.commands.get(name)
    if entry is None:
        raise WireError(f"firmware {table.release} has no command {name!r}")
    cmd_id, length = entry
    if len(argument) > length:
        raise WireError(
            f"{name} takes no argument"
            if length == 0
            else f"{name} takes at most {length} bytes, not {len(argument)}"
        )
    return bytes([cmd_id, len(argument)]) + argument


def read_setting_record(table: WireTable, name: str) -> tuple[WireSetting, bytes]:
    """`cmd_send_single_setting` for one setting: its address is the argument."""
    item = setting_of(table, name)
    return item, command_record(table, CMD_SEND_SINGLE_SETTING, item.address)


def read_value_record(table: WireTable, name: str) -> bytes:
    """`cmd_send_single_val` for one runtime value."""
    address = table.values.get(name)
    if address is None:
        raise WireError(f"firmware {table.release} has no value {name!r}")
    return command_record(table, CMD_SEND_SINGLE_VALUE, address)
