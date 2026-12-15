"""A frame rebuilt from what the public OpenCollar decoder made of it (decision D484).

A platform that keeps only decoded history (akenza's database) hands back the fields of the
public decoder (`codec.js` beside this file, and the device types built on it). For the two
messages below the decoder keeps every byte the driver reads, so the frame can be written
again and decoded like a live uplink: the same records, the same canonical keys.

* the short position (port 13, message 0x93): `fix_timestamp`, `latitude`, `longitude`,
  `h_acc_est`. A resent position (port 16) decodes to the same fields and is read as port 13.
* the status message (port 4, message 0xF4): the 14 bytes behind `reset`, the `err_*` flags,
  `bat`, `msg`, `locked`, `lr_sat`, `temp`, `uptime`, `acc_*`, the `ver_*` numbers, `chg`,
  `sat_support`, `fence`, `sat_try`. The decoder drops three bits, which are written as 0: the
  u-blox busy error (0x80), operation bit 3 and feature bit 3. `rf_scan` (feature bit 1) is
  read where a device type emits it.

Anything else, and any value that does not fit its byte, gives None: nothing is guessed.
"""

import struct
from collections.abc import Mapping
from typing import Any

PORT_STATUS = 4
PORT_SHORT_POSITION = 13
MSG_STATUS = 0xF4
MSG_SHORT_POSITION = 0x93

_POSITION_FIELDS = ("fix_timestamp", "latitude", "longitude", "h_acc_est")
_ERROR_BITS = (
    ("err_lr", 1),
    ("err_ble", 2),
    ("err_ublox", 4),
    ("err_acc", 8),
    ("err_bat", 16),
    ("err_ublox_fix", 32),
    ("err_flash", 64),
)
_STATUS_FIELDS = (
    "reset",
    "bat",
    "chg",
    "temp",
    "uptime",
    "locked",
    "msg",
    "acc_x",
    "acc_y",
    "acc_z",
    "lr_sat",
    "err_lr_join",
    "ver_fw_major",
    "ver_fw_minor",
    "ver_hw_major",
    "ver_hw_minor",
    "ver_hw_type",
    "ver_fw_type",
    "sat_support",
    "sat_try",
    "fence",
    *(name for name, _ in _ERROR_BITS),
)


def _number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return float(value)


def _whole(value: Any, top: int) -> int | None:
    """A whole number from 0 to `top`, or None."""
    number = _number(value)
    if number is None or number != int(number) or not 0 <= number <= top:
        return None
    return int(number)


def _unmapped(value: Any) -> int | None:
    """The byte the firmware mapped onto -100..100 (temperature, acceleration)."""
    number = _number(value)
    if number is None:
        return None
    byte = round((number + 100) * 255 / 200)
    return byte if 0 <= byte <= 255 else None


def _position(fields: Mapping[str, Any]) -> bytes | None:
    fix = _whole(fields["fix_timestamp"], 0xFFFF_FFFF)
    latitude, longitude = _number(fields["latitude"]), _number(fields["longitude"])
    accuracy = _whole(fields["h_acc_est"], 0xFFFF)
    if fix is None or latitude is None or longitude is None or accuracy is None:
        return None
    if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
        return None
    data = struct.pack("<IiiH", fix, round(latitude * 1e7), round(longitude * 1e7), accuracy)
    return bytes((MSG_SHORT_POSITION, len(data))) + data


def _status(fields: Mapping[str, Any]) -> bytes | None:
    flags = {
        name: _whole(fields[name], 1)
        for name in (
            "locked",
            "msg",
            "err_lr_join",
            "sat_support",
            "fence",
            *(name for name, _ in _ERROR_BITS),
        )
    }
    rf_scan = _whole(fields.get("rf_scan", 0), 1)
    nibbles = {
        name: _whole(fields[name], 15)
        for name in (
            "lr_sat",
            "sat_try",
            "ver_fw_major",
            "ver_fw_minor",
            "ver_hw_major",
            "ver_hw_minor",
            "ver_hw_type",
            "ver_fw_type",
        )
    }
    reset, uptime = _whole(fields["reset"], 255), _whole(fields["uptime"], 255)
    battery, charge = _number(fields["bat"]), _number(fields["chg"])
    mapped = [_unmapped(fields[name]) for name in ("temp", "acc_x", "acc_y", "acc_z")]
    if (
        None in flags.values()
        or None in nibbles.values()
        or None in mapped
        or None in (rf_scan, reset, uptime, battery, charge)
    ):
        return None
    assert battery is not None and charge is not None
    bat = _whole((battery - 2500) / 10, 255)
    # the decoder shows 0 for no charging voltage and millivolts otherwise
    chg = 0 if charge == 0 else _whole((charge - 5000) / 100, 255)
    if bat is None or chg is None:
        return None
    f = {k: v or 0 for k, v in flags.items()}
    n = {k: v or 0 for k, v in nibbles.items()}
    data = bytes(
        (
            reset or 0,
            sum(bit for name, bit in _ERROR_BITS if f[name]),
            bat,
            f["msg"] | f["locked"] << 1 | f["err_lr_join"] << 2 | n["lr_sat"] << 4,
            mapped[0] or 0,
            uptime or 0,
            mapped[1] or 0,
            mapped[2] or 0,
            mapped[3] or 0,
            n["ver_hw_major"] << 4 | n["ver_hw_minor"],
            n["ver_fw_major"] << 4 | n["ver_fw_minor"],
            n["ver_fw_type"] << 4 | n["ver_hw_type"],
            chg,
            f["sat_support"] | (rf_scan or 0) << 1 | f["fence"] << 2 | n["sat_try"] << 4,
        )
    )
    return bytes((MSG_STATUS, len(data))) + data


def frame_from_decoded(fields: Mapping[str, Any]) -> tuple[int, bytes] | None:
    """The LoRaWAN port and frame behind the public decoder's fields, or None when the fields
    are not a message that can be written again without loss."""
    if all(name in fields for name in _STATUS_FIELDS):
        frame = _status(fields)
        return (PORT_STATUS, frame) if frame is not None else None
    if set(fields) == set(_POSITION_FIELDS):
        frame = _position(fields)
        return (PORT_SHORT_POSITION, frame) if frame is not None else None
    return None
