"""OpenCollar Edge driver (RangerEdge, RhinoEdge, CollarEdge, ElephantEdge, WisentEdge, FreeEdge,
Fence Monitor). Protocol from the public firmware (7.3.0) and its decoder, see
`docs/devices/opencollar-protocol-research.md` and `docs/devices/opencollar.md`.

Every uplink is `[msg_id][len][data]` on an FPort that selects the message type, little-endian
integers. Two exceptions: FPort 29 (flash log) is a plain concatenation of stored records
`[port][msg_id][len][data][store timestamp]`, and FPorts 3 and 30 are TLV lists without a
message id.

Timestamp semantics: GNSS records carry the fix time from the u-blox receiver and that is their
canonical time, also when they arrive days later inside a flash log or as a port 16 resend. That
is what makes the same fix delivered three times one position (ADR 0008). Status, fence, switch
and flash status messages carry no clock of their own: on the air their time is the network
receive time; inside a flash log it is the store timestamp of the record.
"""

import json
import math
import re
import struct
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from functools import lru_cache
from pathlib import Path
from typing import Any, ClassVar

from shared.control.actions import ControlAction
from shared.device_drivers.base import (
    DEFAULT_DECODABLE_EVENT_TYPES,
    DecodedContact,
    DecodedEvent,
    DecodedMeasurement,
    DecodedPosition,
    DecodedRecords,
    DecodedState,
    HealthField,
    SourceEventData,
    TimestampSemantics,
)
from shared.device_drivers.opencollar import settings_file
from shared.device_drivers.opencollar.control import CONTROL_ACTIONS
from shared.device_drivers.opencollar.decoded import frame_from_decoded
from shared.enums import AcquisitionChannel, ErrorCode, Severity
from shared.trace import ApplicationError

DECODER_VERSION = "fw7.3.0"
#: The protocol catalogues, newest first: each the settings, commands and values of one
#: firmware generation (decision D346). Firmware 7.4 and later address a setting by a family
#: byte and an id inside it, and a settings record on the wire is `[family][id][len][value]`;
#: that catalogue keeps the address as one `id` (family << 8 | id) with `family` and
#: `wire_id` beside it, so every lookup by id works on both. `catalog.json` is firmware 7.3.0,
#: `catalog-v8.json` is 8.2.0, built by `scripts/opencollar_catalog_v8.py`.
CATALOG_PATH = Path(__file__).with_name("catalog.json")
CATALOG_V8_PATH = Path(__file__).with_name("catalog-v8.json")
#: Where the family format starts: development build 7.4, shipped in 8.0.0.
FAMILIES_SINCE = (7, 4)


@lru_cache
def _catalog(path: Path = CATALOG_PATH) -> dict[str, Any]:
    data: dict[str, Any] = json.loads(path.read_text())
    return data


def uses_families(version: str | None) -> bool:
    """Whether a firmware addresses its settings by family and id (7.4 and later); an unknown
    version means the newest, as `layout_for` reads it."""
    parsed = parse_firmware(version)
    return parsed is None or parsed >= FAMILIES_SINCE


def catalog_for(version: str | None) -> dict[str, Any]:
    """The protocol catalogue of a firmware version: the family-addressed one from 7.4 on,
    else the 7.3.0 one; an unknown version takes the newest."""
    return _catalog(CATALOG_V8_PATH if uses_families(version) else CATALOG_PATH)


COMPONENT = "driver.opencollar"
MIN_VALID_UNIX = 1_000_000_000  # 2001; the firmware's init_time default is 2020

PORT_POSITION = 2
PORT_SETTINGS = 3
PORT_STATUS = 4
#: Error flags that describe an attempt rather than a fault. A GPS attempt that got no fix is a
#: fact about the sky and the antenna, not about the device, and it comes with every status of
#: a device under canopy; raising a device error event on it drowns the one that matters — the
#: `ublox` flag, which says the receiver itself did not answer and usually needs a person to go
#: and look (Tim, 2026-09-19). The flag stays in the state, on the health card and in the device
#: performance figures; it only raises no event.
ROUTINE_ERROR_FLAGS: frozenset[str] = frozenset({"ublox_fix"})
PORT_FENCE = 12
PORT_SHORT_POSITION = 13
PORT_FLASH_STATUS = 14
PORT_RESEND_POSITION = 16
PORT_TIMESTAMP = 18
PORT_SWITCH_CHANGE = 19
PORT_SWITCH_STATUS = 20
PORT_FLASH_LOG = 29
PORT_VALUES = 30
PORT_MESSAGES = 31

# msg_id and fixed data length per port; None means variable length.
KNOWN_PORTS: dict[int, tuple[int, int | None]] = {
    1: (0xF1, None),
    PORT_POSITION: (0xF2, 30),
    PORT_STATUS: (0xF4, 14),
    5: (0xF5, None),
    6: (0xF7, None),
    7: (0xF9, None),
    9: (0xF6, None),
    10: (0xF8, None),
    11: (0xFA, None),
    PORT_FENCE: (0x92, 6),
    PORT_SHORT_POSITION: (0x93, 14),
    PORT_FLASH_STATUS: (0x94, 5),
    15: (0xFC, None),
    PORT_RESEND_POSITION: (0x95, 14),
    PORT_TIMESTAMP: (0x97, 4),
    PORT_SWITCH_CHANGE: (0x98, 5),
    PORT_SWITCH_STATUS: (0x99, 5),
    21: (0x9A, None),
    23: (0x9D, None),  # 97 data bytes in report version 1, 102 in versions 2 and 3
    27: (0x91, None),
    28: (0x90, None),
}

# The two external switch messages (research 3.15): the port says which one a frame is.
SWITCH_PORTS = {PORT_SWITCH_CHANGE: 0x98, PORT_SWITCH_STATUS: 0x99}

NOT_CANONICAL_PORTS = {1, 5, 6, 9, 10, 27, 28}
PORT_BLE_SCAN_AGGREGATED = 7  # msg 0xF9, the buffer the device summarised (research 3.7)
#: How many octets of an address a scan reports, and so how much of a MAC can ever be matched.
#: The devices a scan saw, one sample per scan window, zero when it looked and saw none.
BLE_CONTACTS_METRIC = "ble_contacts"

SCAN_ADDRESS_OCTETS = 3


def format_ble_mac(value: bytes) -> str:
    """The device's own six octet Bluetooth address, written the way addresses are written.

    `msg_mac_id` carries `bt_addr.val[0..5]` and Zephyr stores an address little endian, so the
    printed form runs the other way: `val[5]` first. Getting this backwards is not cosmetic. A
    scan reports `val[0..2]`, which is the *last* three octets as printed, so only an address
    written this way ends with what a neighbour's scan will say about it, and a contact could
    never be matched to the device that made it."""
    return ":".join(f"{b:02x}" for b in reversed(value))


def scan_suffix(mac: str) -> str:
    """The part of a device's address a neighbour's scan can report: its last three octets."""
    return ":".join(mac.lower().split(":")[-SCAN_ADDRESS_OCTETS:])


PORT_CMDQ = 15  # msg 0xFC, what the collar heard from a LINQII cardiac tag (research 3.13)
#: Where a record's own fields start, after its four byte timestamp.
CMDQ_DATA_OFFSET = 4
#: The R-R median is published in tens of milliseconds, so a heart rate is 60_000 / (median * 10).
CMDQ_BPM_NUMERATOR = 6000.0
#: raw_temperature to degrees Celsius, and the rule that says a reading happened at all
#: (`bt_cmdq` README and every reference decoder since 6.5.0).
CMDQ_TEMPERATURE_SCALE = 0.0248
CMDQ_TEMPERATURE_OFFSET = -18.09

PORT_BLE_SCAN = 11  # msg 0xFA, one scan as it happened (research 3.9)
PORT_RF_SCAN = 8  # firmware 4.x to 6.16, removed in 7.1.0 (research 3.23)
PORT_OPEN_SKY = 17  # firmware 6.x, removed in 7.1.0; the message has no id byte
PORT_AIR_QUALITY = 21  # firmware 7.2.0 and later
PORT_LP0_STATISTICS = 23  # msg 0x9D, an offload station's report (firmware 8.1, phase 42)
#: The status observations of the port 23 report, bit 0 first (the firmware's README); the
#: last two came with report version 3 (firmware branch of 2026-10-20): a completed card check
#: that found no card, and a storage fault latched until a verified recovery.
LP0_STATUS_BITS = (
    "card_detected",
    "card_writable",
    "sdfs_unresponsive",
    "sdfs_recovery_required",
    "sdfs_active",
    "lp0_enabled",
    "lp0_listening",
    "session_active",
    "radio_fault",
    "storage_queue_full",
    "flash_available",
    "sd_card_missing",
    "sdfs_error",
)
#: The data bytes of a report per schema version (after the id and length), and how many of
#: the status bits a version may know. Version 2 added the card's capacity and free share,
#: version 3 the two storage bits; a version this driver does not know is refused by name.
LP0_STATISTICS_LENGTHS = {1: 97, 2: 102, 3: 102}
LP0_STATISTICS_KNOWN_BITS = {1: 11, 2: 11, 3: 13}
#: The sentinels of an unknown capacity, written together.
LP0_CAPACITY_UNKNOWN = 0xFFFF_FFFF
LP0_FREE_UNKNOWN = 0xFF
#: The 21 cumulative counters of the report, in wire order.
LP0_COUNTERS = (
    "visits_complete",
    "visits_partial",
    "visits_cancelled",
    "visits_timed_out",
    "visits_failed",
    "data_received",
    "data_saved",
    "data_failed",
    "data_dropped",
    "data_saved_bytes",
    "sd_media_errors",
    "sdfs_errors",
    "cad_rejections",
    "rssi_rejections",
    "rx_rejections",
    "radio_errors",
    "reports_generated",
    "reports_superseded",
    "report_tx_failed",
    "report_rx_dropped",
    "report_sd_failed",
)


@dataclass(frozen=True, slots=True)
class Layout:
    """What one firmware range sends (decision D100): its ports with message id and fixed
    length, whether status feature bit 2 means the RF scanner, and the CMDQ record length.
    Named after the reference decoder of the range (research section 5.1)."""

    key: str
    since: tuple[int, int]
    ports: dict[int, tuple[int | None, int | None]]
    rf_scan_bit: bool
    cmdq_record_length: int | None


def _ports(
    *, legacy: bool, switches: bool, air_quality: bool, cmdq: bool
) -> dict[int, tuple[int | None, int | None]]:
    ports: dict[int, tuple[int | None, int | None]] = {
        k: v
        for k, v in KNOWN_PORTS.items()
        if k not in (PORT_AIR_QUALITY, PORT_LP0_STATISTICS, 15, 18, 19, 20)
    }
    if legacy:
        ports[PORT_RF_SCAN] = (0xFB, None)
        ports[PORT_OPEN_SKY] = (None, None)
    if switches:
        ports[PORT_TIMESTAMP] = KNOWN_PORTS[PORT_TIMESTAMP]
        ports[PORT_SWITCH_CHANGE] = KNOWN_PORTS[PORT_SWITCH_CHANGE]
        ports[PORT_SWITCH_STATUS] = KNOWN_PORTS[PORT_SWITCH_STATUS]
    if air_quality:
        ports[PORT_AIR_QUALITY] = KNOWN_PORTS[PORT_AIR_QUALITY]
        ports[PORT_LP0_STATISTICS] = KNOWN_PORTS[PORT_LP0_STATISTICS]  # 8.1 and later
    if cmdq:
        ports[15] = KNOWN_PORTS[15]
    return ports


# Newest first. The status message carries major.minor only, and a minor of 16 and above
# appears modulo 16 (research section 3.4), so a reported 6.0 is read as 6.16.
LAYOUTS: tuple[Layout, ...] = (
    Layout(
        "fw7.2.0",
        (7, 1),
        _ports(legacy=False, switches=True, air_quality=True, cmdq=True),
        False,
        15,
    ),
    Layout(
        "fw6.15.1",
        (6, 15),
        _ports(legacy=True, switches=True, air_quality=False, cmdq=True),
        True,
        15,
    ),
    Layout(
        "fw6.11.2",
        (6, 9),
        _ports(legacy=True, switches=False, air_quality=False, cmdq=True),
        True,
        15,
    ),
    Layout(
        "fw6.5.0",
        (6, 1),
        _ports(legacy=True, switches=False, air_quality=False, cmdq=True),
        True,
        13,
    ),
    Layout(
        "fw4.4.3",
        (0, 0),
        _ports(legacy=True, switches=False, air_quality=False, cmdq=False),
        True,
        None,
    ),
)
# Where a port a layout lacks comes from, for the trace note.
PORT_HISTORY: dict[int, str] = {
    PORT_RF_SCAN: "the legacy RF scanner message of firmware 4.x to 6.16, removed in 7.1.0",
    PORT_OPEN_SKY: "the legacy open sky detection message of firmware 6.x, removed in 7.1.0",
    PORT_AIR_QUALITY: "the air quality message of firmware 7.2.0 and later",
    PORT_TIMESTAMP: "the timestamp message of firmware 6.15.0 and later",
    PORT_SWITCH_CHANGE: "the external switch message of firmware 6.15.0 and later",
    PORT_SWITCH_STATUS: "the external switch status of firmware 6.15.0 and later",
    15: "the Bluetooth CMDQ message of firmware 6.1.0 and later",
    199: "the legacy Modem-E info message, disabled by default since 6.2.0",
}


def parse_firmware(version: str | None) -> tuple[int, int] | None:
    if not version:
        return None
    match = re.match(r"^v?(\d+)\.(\d+)", str(version).strip())
    if match is None:
        return None
    major, minor = int(match.group(1)), int(match.group(2))
    if major == 6 and minor == 0:
        minor = 16  # 6.16 does not fit the nibble and reports as 6.0
    return major, minor


UPTIME_IN_DAYS_SINCE = (4, 0)
UPTIME_WRAP = 255


def uptime_unit_seconds(version: str | None) -> int:
    """Seconds per unit of the status message's uptime byte: hours before firmware 4.0.1,
    days since (the byte carries major.minor only, so 4.0 is read as days)."""
    parsed = parse_firmware(version)
    return 86400 if parsed is None or parsed >= UPTIME_IN_DAYS_SINCE else 3600


def uptime_wrap_seconds(version: str | None) -> float:
    """Where the uptime byte wraps to zero without a reboot: 255 units."""
    return float(UPTIME_WRAP * uptime_unit_seconds(version))


def layout_for(version: str | None) -> Layout:
    """The layout for a firmware version; unknown means the newest."""
    parsed = parse_firmware(version)
    if parsed is None:
        return LAYOUTS[0]
    for layout in LAYOUTS:
        if parsed >= layout.since:
            return layout
    return LAYOUTS[-1]


HARDWARE_TYPES = {
    1: "rhinoedge",
    2: "elephantedge",
    3: "wisentedge",
    4: "cattracker",
    5: "rangeredge",
    6: "rhinopuck",
    7: "rhinopuck35",
    8: "collaredge",
    9: "freeedge",
}
FIRMWARE_TYPES = {
    0: "default",
    1: "rhinoedge",
    2: "elephantedge",
    3: "wisentedge",
    4: "cattracker",
    5: "rangeredge",
    6: "rhinopuck",
    7: "scanneredge",
    8: "collaredge",
    9: "freeedge",
    10: "fenceedge",
    11: "horseedge",
    12: "collaredgepico",
    13: "collaredgenano",
    14: "baboonedge",
    15: "pangolinedge",
}
FENCE_RESULTS = {
    0: "ok",
    1: "power_up_failed",
    2: "no_pulse_free_interval",
    3: "adc_error",
    4: "other",
}


def _fail(message: str, **context: Any) -> ApplicationError:
    return ApplicationError(
        code=ErrorCode.PAYLOAD_DECODE_FAILED,
        message=message,
        component=COMPONENT,
        user_actionable=True,
        context=context,
    )


def lp0_sd_card_ok(status: Mapping[str, bool | None]) -> bool | None:
    """Whether an offload station's card is usable, read off the status observations of its
    report (decision D345): no when the station says the card is missing or a storage fault is
    latched (the version 3 bits, which it knows even while the card bits are unobserved), else
    in and writable when both card bits are known, else unknown. The decoder's `lp0_sd_card_ok`
    measurement and the Offload page's `card_ok` are both this."""
    if status.get("sd_card_missing") or status.get("sdfs_error"):
        return False
    detected, writable = status.get("card_detected"), status.get("card_writable")
    if detected is None or writable is None:
        return None
    return bool(detected and writable)


def _mapped(byte: int) -> float:
    """The firmware maps -100..100 onto one byte for temperature and acceleration."""
    return byte * 200 / 255 - 100


def _unix(value: int) -> datetime | None:
    if value < MIN_VALID_UNIX:
        return None
    return datetime.fromtimestamp(value, tz=UTC)


# The device's health (decision D104): the port 4 status message every device sends on its
# interval, plus the last fix. The battery thresholds here are the fallback for a device with no
# battery type: they assume a primary lithium cell, which is why the driver declares that type
# (decision D248). A device with a rechargeable cell is given its own type on the device page,
# and then the chemistry's thresholds and its share of charge take over. GNSS accuracy above
# 30 m is a poor fix.
OPENCOLLAR_HEALTH: tuple[HealthField, ...] = (
    HealthField("battery_voltage", "Battery", unit="V", warn_below=3.6, critical_below=3.45),
    HealthField("charging_voltage", "Charging", unit="V"),
    HealthField("device_temperature", "Temperature", unit="°C", warn_above=50, critical_above=60),
    HealthField("uptime", "Uptime", kind="duration"),
    HealthField("errors", "Errors", source="state", kind="flags", flags_are_problems=True),
    HealthField("reset_reason", "Last reset", source="state", kind="flags"),
    HealthField("firmware_version", "Firmware", source="state", kind="text"),
    HealthField("hardware_version", "Hardware", source="state", kind="text"),
    HealthField("gnss_satellites", "Satellites of the last fix"),
    HealthField("gnss_accuracy", "Accuracy of the last fix", unit="m", warn_above=30),
    HealthField("gnss_time_to_fix", "Time to fix", unit="s", warn_above=120),
    HealthField("lr_satellites", "LoRa satellites"),
    HealthField("flash_used_percent", "Flash used", unit="%", warn_above=80, critical_above=95),
    # the fence port (phase 32): the wire a FenceEdge listens on, and the switch a TrapEdge
    # watches; the fence thresholds here are the driver's defaults, a fence line's own
    # thresholds judge the line
    HealthField(
        "fence_voltage",
        "Fence voltage",
        unit="kV",
        scale=0.001,
        decimals=2,
        warn_below=4000,
        critical_below=2000,
    ),
    HealthField("fence_pulse_count", "Fence pulses", warn_below=1),
    HealthField("trap_triggered", "Trap", kind="bool", words=("closed", "open")),
    # an offload station's report of itself (port 23, firmware 8.1; phase 42, decision D323)
    HealthField(
        "lp0_sd_card_ok",
        "SD card",
        kind="bool",
        words=("in and writable", "absent, faulted or not writable"),
        critical_below=1,
    ),
    HealthField("lp0_sd_free_percent", "SD card free", unit="%", warn_below=10, critical_below=2),
    HealthField("lp0_sd_media_errors", "SD card errors", warn_above=0),
    HealthField("lp0_storage_pending", "Frames waiting for the card", warn_above=2),
    HealthField("lp0_visits_complete", "Offload visits completed"),
    HealthField("switch_active", "Switch", kind="bool", words=("active", "inactive")),
)


class OpenCollarDriver:
    key: ClassVar[str] = "opencollar"
    label: ClassVar[str] = "OpenCollar Edge"
    health: ClassVar[tuple[HealthField, ...]] = OPENCOLLAR_HEALTH
    default_battery_type: ClassVar[str] = "primary_lithium"
    capabilities: ClassVar[frozenset[str]] = frozenset(
        {
            "gnss",
            "battery",
            "temperature",
            "accelerometer",
            "flash_logging",
            "remote_settings",
            "settings_files",
            "fence",
            "external_switch",
            "ble_scanner",
            "wifi_scanner",
            "satellite",
            "drop_off",
        }
    )
    timestamp_semantics: ClassVar[dict[str, TimestampSemantics]] = {
        "gnss": TimestampSemantics.DEVICE_TIME,
        "status": TimestampSemantics.NETWORK_TIME,
        "fence": TimestampSemantics.NETWORK_TIME,
        "switch": TimestampSemantics.NETWORK_TIME,
        "flash_status": TimestampSemantics.NETWORK_TIME,
        "clock": TimestampSemantics.NETWORK_TIME,
    }
    decodable_event_types: ClassVar[frozenset[str]] = DEFAULT_DECODABLE_EVENT_TYPES
    control_actions: ClassVar[dict[str, ControlAction]] = CONTROL_ACTIONS

    @staticmethod
    def frame_from_decoded(fields: Mapping[str, Any]) -> tuple[int, bytes] | None:
        """The port and frame behind the public decoder's fields, for history a platform kept
        decoded (decision D484); None for anything that cannot be written again without loss."""
        return frame_from_decoded(fields)

    def decode(self, event: SourceEventData) -> DecodedRecords:
        """One delivery on any acquisition channel (architecture 25.1):

        * LoRaWAN: the application payload on its FPort.
        * WebBLE and raw log files: a notification frame `[port][msg_id][len][data]`; on port
          29 the rest of the frame is the stored record stream.
        * Iridium: the RockBLOCK send buffer, a record stream in the flash storage format
          (`[port][msg_id][len][data][store timestamp]` repeated, wiki satellite page).
        """
        layout = layout_for(event.firmware_version)
        families = uses_families(event.firmware_version)
        records = DecodedRecords(decoder_version=layout.key)
        received = event.network_received_at or event.ingested_at
        channel = event.acquisition_channel or AcquisitionChannel.LORAWAN
        if event.frame is None:
            raise _fail("delivery carries no frame", event_type=event.event_type, channel=channel)
        if channel in (AcquisitionChannel.WEBBLE, AcquisitionChannel.LOG_FILE):
            if len(event.frame) < 2:
                raise _fail("frame shorter than a port byte and a message", channel=channel)
            port, message = event.frame[0], event.frame[1:]
            if port == PORT_FLASH_LOG:
                self._decode_flash_log(message, records, layout, families)
            else:
                self._decode_message(
                    port,
                    message,
                    received,
                    records,
                    via=str(channel),
                    layout=layout,
                    families=families,
                )
            return records
        if channel == AcquisitionChannel.IRIDIUM:
            self._decode_flash_log(event.frame, records, layout, families)
            return records
        if event.f_port is None:
            raise _fail("uplink carries no LoRaWAN port", event_type=event.event_type)
        # an offload station's card holds ordinary LoRaWAN frames (phase 42): port 29 the
        # stored stream, port 23 the station's own statistics, any other a live message
        via = "lp0" if channel == AcquisitionChannel.LP0 else "lorawan"
        if event.f_port == PORT_FLASH_LOG:
            self._decode_flash_log(event.frame, records, layout, families)
        else:
            self._decode_message(
                event.f_port,
                event.frame,
                received,
                records,
                via=via,
                layout=layout,
                families=families,
            )
        return records

    def _decode_air_quality(self, data: bytes, time: datetime, records: DecodedRecords) -> None:
        """Port 21 (firmware 7.2.0, decoder 7.2.0 `decodeAirQualityMessage`): BME690 gas sensor
        values, BMV080 particle values, or both, as little-endian floats; the length says which."""
        length = len(data)
        bme: dict[str, float] = {}
        bmv: dict[str, float | bool] = {}
        if length == 0:
            records.notes.append("air quality message without data")
            return
        if 0 < length < 25:
            bme = self._air_bme690(data, 0)
        elif length == 25:
            bmv = self._air_bmv080(data, 0)
        elif 25 < length < 46:
            bmv = self._air_bmv080(data, 0)
            bme = self._air_bme690(data, 25)
        else:
            raise _fail("air quality message has an invalid length", length=length)
        for key, value in {**bme, **bmv}.items():
            records.measurements.append(
                DecodedMeasurement(
                    time=time,
                    metric_key=key,
                    value=value if isinstance(value, bool) else round(float(value), 3),
                    record_type="air_quality",
                )
            )

    @staticmethod
    def _air_bme690(data: bytes, offset: int) -> dict[str, float]:
        if len(data) < offset + 20:
            raise _fail("BME690 block is truncated", have=len(data) - offset)
        iaq, temperature, pressure, humidity, raw_gas = struct.unpack_from("<5f", data, offset)
        return {
            "air_q_iaq": iaq,
            "air_q_temperature": temperature,
            "air_q_pressure": pressure,
            "air_q_humidity": humidity,
            "air_q_raw_gas": raw_gas,
        }

    @staticmethod
    def _air_bmv080(data: bytes, offset: int) -> dict[str, float | bool]:
        if len(data) < offset + 25:
            raise _fail("BMV080 block is truncated", have=len(data) - offset)
        pm25_mass, pm1_mass, pm10_mass, pm25_num, pm1_num, pm10_num = struct.unpack_from(
            "<6f", data, offset
        )
        return {
            "air_q_pm2_5_mass": pm25_mass,
            "air_q_pm1_mass": pm1_mass,
            "air_q_pm10_mass": pm10_mass,
            "air_q_pm2_5_number": pm25_num,
            "air_q_pm1_number": pm1_num,
            "air_q_pm10_number": pm10_num,
            "air_q_obstructed": bool(data[offset + 24]),
        }

    @staticmethod
    def _address(data: bytes, offset: int) -> str:
        """The three octets of a neighbour's Bluetooth address as the firmware sends them.

        Zephyr stores an address little endian and the firmware copies `bt_addr.val[0..2]`, so
        the three least significant octets arrive in that order and are read back highest first
        (research 3.7). The reference decoder prints them with `toString(16)`, which drops a
        leading zero; ours pads, so `0a:41:0c` never reads as `a:41:c` and two spellings of one
        address can never become two neighbours."""
        return f"{data[offset + 2]:02x}:{data[offset + 1]:02x}:{data[offset]:02x}"

    def _decode_ble_scan(self, data: bytes, time: datetime, records: DecodedRecords) -> None:
        """Port 11 (`decodeLastScanMessage`): one scan, its finish time, then four bytes per
        device seen. The scan's own time is canonical for every sighting in it.

        Only the first message of a scan goes over the air when the results do not fit one
        payload; the rest are in the device's flash, so a log file upload of the same period
        fills in what the air left out (research 3.9)."""
        if len(data) < 5:
            raise _fail("BLE scan message shorter than its header", port=PORT_BLE_SCAN)
        scan_at = _unix(struct.unpack_from("<I", data, 0)[0]) or time
        seen = data[4]
        # what this message decoded, not what the whole delivery holds: a flash log carries many
        # scans into one record set, and counting the set would report each scan's total plus
        # every scan before it
        before = len(records.contacts)
        length = len(data) + 2  # the declared length the reference decoder guards on
        index, offset = 0, 5
        while index < seen and offset < length - 1 and offset + 4 <= len(data):
            records.contacts.append(
                DecodedContact(
                    time=scan_at,
                    address=self._address(data, offset),
                    rssi_dbm=data[offset + 3] - 128,
                    scan_kind="single",
                )
            )
            index += 1
            offset += 4
        self._note_scan(records, scan_at, seen, len(records.contacts) - before, "single")

    def _decode_cmdq(
        self, data: bytes, time: datetime, records: DecodedRecords, layout: Layout
    ) -> None:
        """Port 15 (`decodeBluetoothCMDQMessage`): what the collar heard from the LINQII cardiac
        tag it is configured to follow (decision D282, research 3.13).

        One record per sighting: a four byte timestamp written by the *collar*
        (`get_global_unix_time()`, little-endian) and then the tag's advertisement copied
        verbatim, which is why those fields are big-endian. The record is 13 bytes up to firmware
        6.8 and 15 bytes from 6.9.0, when HRV was added; the length comes from the firmware
        layout and never from the frame, so a device that sends an unexpected number of bytes is
        a note rather than eleven fields read at the wrong offsets.

        A sighting without a cardiac reading is normal and is not a fault: the tag was heard, the
        heart was not, `rr_median` is zero and `cmdq_success` says so. `FC 00` is the empty report
        of `cmdq_report_zero_messages_to_be_sent` and carries no record at all."""
        length = layout.cmdq_record_length
        if length is None:
            records.notes.append(f"the {layout.key} catalogue has no CMDQ record length")
            return
        if not data:
            records.notes.append("no cardiac detection in the reporting interval")
            return
        count, spare = divmod(len(data), length)
        if spare:
            # Whole records are still data; only the tail is unreadable.
            records.notes.append(
                f"cardiac message holds {len(data)} bytes, not a whole number of "
                f"{length} byte records; {spare} trailing bytes left unread"
            )
        for index in range(count):
            self._cmdq_record(data, index * length, length, time, records)

    def _cmdq_record(
        self, data: bytes, offset: int, length: int, time: datetime, records: DecodedRecords
    ) -> None:
        stamp = struct.unpack_from("<I", data, offset)[0]
        at = _unix(stamp) or time
        base = offset + CMDQ_DATA_OFFSET
        rr_median = data[base]
        raw_temperature = struct.unpack_from(">H", data, base + 5)[0]
        values: dict[str, float | bool] = {
            "cmdq_rr_median": float(rr_median),
            "cmdq_rr_median_modesum": float(data[base + 1]),
            "cmdq_activity_average": float(data[base + 2]),
            "cmdq_activity_max": float(data[base + 3]),
            "cmdq_active_min_in_last_hour": float(data[base + 4]),
            "cmdq_raw_temperature": float(raw_temperature),
            "cmdq_impedance": float(struct.unpack_from(">H", data, base + 7)[0]),
            # The reference decoder calls a reading successful when the temperature came through.
            "cmdq_success": raw_temperature > 0,
        }
        if raw_temperature > 0:
            values["cmdq_temperature"] = round(
                raw_temperature * CMDQ_TEMPERATURE_SCALE + CMDQ_TEMPERATURE_OFFSET, 3
            )
        if rr_median > 0:
            values["heart_rate"] = round(CMDQ_BPM_NUMERATOR / rr_median, 1)
        if length >= CMDQ_DATA_OFFSET + 11:
            hrv_raw = struct.unpack_from(">H", data, base + 9)[0]
            values["cmdq_hrv_raw"] = float(hrv_raw)
            if hrv_raw > 0:
                # sqrt of the mean squared successive difference is RMSSD, which is what the
                # reference decoder reports as `cmdq_hrv`. A raw of zero is the tag saying it
                # measured none, not a heart whose beats were perfectly even, so no variability
                # is written for it; the reference decoder reports 0 there and we do not.
                values["heart_rate_variability"] = round(math.sqrt(hrv_raw), 2)
        for key, value in values.items():
            records.measurements.append(
                DecodedMeasurement(
                    time=at,
                    metric_key=key,
                    value=value,
                    record_type="cmdq",
                    device_clock=True,
                )
            )

    def _decode_ble_scan_aggregated(
        self, data: bytes, time: datetime, records: DecodedRecords
    ) -> None:
        """Port 7 (`decodeScanMessage`): the devices the buffer held, nine bytes each, with the
        best signal, how often it was seen and when the strongest sighting was. That last time
        is the canonical one, since it is the moment the record is actually about.

        At most five of the twenty a buffer holds are sent, and the buffer is cleared when the
        message is composed, so these counts are what the device chose to report and not a
        census (research 3.7)."""
        if not data:
            raise _fail("aggregated BLE scan message is empty", port=PORT_BLE_SCAN_AGGREGATED)
        seen = data[0]
        before = len(records.contacts)
        length = len(data) + 2
        index, offset = 0, 1
        while index < seen and offset < length - 1 and offset + 9 <= len(data):
            best_at = _unix(struct.unpack_from("<I", data, offset + 5)[0])
            records.contacts.append(
                DecodedContact(
                    time=best_at or time,
                    address=self._address(data, offset),
                    rssi_dbm=data[offset + 3] - 128,
                    sightings=data[offset + 4],
                    scan_kind="aggregated",
                    attributes={} if best_at else {"time_from": "delivery"},
                )
            )
            index += 1
            offset += 9
        self._note_scan(records, time, seen, len(records.contacts) - before, "aggregated")

    @staticmethod
    def _note_scan(
        records: DecodedRecords, scan_at: datetime, seen: int, kept: int, kind: str
    ) -> None:
        """Every scan leaves a state, so that a device which looked and saw nothing can be told
        from one that never looked: with `ble_scan_report_zero_connections_found` on, an empty
        scan is a real answer and the only record of it.

        `seen` is the device's own count of what it detected and `reported` is how many of them
        fitted in the payload. They are not the same number and the difference matters: a collar
        in a herd detects more than it can send, so counting the sightings that arrived
        understates what was there. `seen` is the honest answer to "how much did it hear"; the
        sightings are the honest answer to "who, by name". Both are kept."""
        records.states.append(
            DecodedState(
                time=scan_at,
                state={"ble_scan": {"seen": seen, "reported": kept, "kind": kind}},
                record_type="ble_scan",
                device_clock=True,
            )
        )
        # and a number, so a scanner's activity draws as a line like any other value. A scan
        # that saw nothing is a zero and not a gap: the gaps are the times it was not looking,
        # which is the other thing a reader of this chart needs to tell apart.
        records.measurements.append(
            DecodedMeasurement(
                time=scan_at,
                metric_key=BLE_CONTACTS_METRIC,
                value=float(seen),
                record_type="ble_scan",
                device_clock=True,
            )
        )
        if seen == 0:
            records.notes.append(f"{kind} BLE scan saw no devices")
        elif kept < seen:
            records.notes.append(
                f"{kind} BLE scan reported {kept} of the {seen} devices it saw; "
                "the rest are in the device's flash"
            )

    @staticmethod
    def _decode_rf_scan(data: bytes, time: datetime, records: DecodedRecords) -> None:
        """Port 8 (decoders up to 6.15.x `decodeRfScannerMessage`): a version and alert byte,
        then per band start and stop in MHz times ten, a peak count and a negated RSSI."""
        if len(data) < 2:
            raise _fail("RF scan message shorter than its header")
        bands = []
        for i in range(2, len(data) - 5, 6):
            start, stop = struct.unpack_from("<HH", data, i)
            bands.append(
                {
                    "start_mhz": start / 10,
                    "stop_mhz": stop / 10,
                    "peak_count": data[i + 4],
                    "max_rssi": -data[i + 5],
                }
            )
        records.states.append(
            DecodedState(
                time=time,
                state={
                    "rf_scan": {"version": data[0], "should_alert": bool(data[1]), "bands": bands}
                },
                record_type="rf_scan",
            )
        )

    @staticmethod
    def _decode_lp0_statistics(data: bytes, time: datetime, records: DecodedRecords) -> None:
        """Port 23 (firmware 8.1, `decodeLP0Statistics` of the branch decoder; phase 42,
        decision D323): an offload station's report of itself. After the two byte header: the
        schema version, the value and known bitmaps of the status observations (a bit that is
        not known is unknown, never false), uptime, the SD jobs pending and the most at once,
        21 cumulative counters, and since version 2 the card's capacity in whole MB and its
        free share in whole percent (both unknown together, as `0xFFFFFFFF` and `0xFF`).
        Version 3 (2026-10-20) added the bits `sd_card_missing` and `sdfs_error` in the same
        104 bytes. The report is kept as the state `lp0_station` and the figures as
        measurements, so the health card, the rules and the trends read them like any other."""
        version = data[0] if data else -1
        expected = LP0_STATISTICS_LENGTHS.get(version)
        if expected is None or len(data) != expected:
            raise _fail(
                "LP0 statistics message has an unknown version or length",
                version=version,
                length=len(data),
                known_versions=sorted(LP0_STATISTICS_LENGTHS),
            )
        flags, known = struct.unpack_from("<HH", data, 1)
        uptime, pending, high_water = struct.unpack_from("<IHH", data, 5)
        valid_bits = (1 << LP0_STATISTICS_KNOWN_BITS[version]) - 1
        if known & ~valid_bits or flags & ~known or pending > high_water:
            raise _fail(
                "LP0 statistics observations are inconsistent",
                version=version,
                flags=flags,
                known=known,
                pending=pending,
                high_water=high_water,
            )
        capacity_mb: int | None = None
        free_percent: int | None = None
        if version >= 2:
            raw_capacity, raw_free = struct.unpack_from("<IB", data, 97)
            if (
                (raw_capacity == LP0_CAPACITY_UNKNOWN) != (raw_free == LP0_FREE_UNKNOWN)
                or raw_capacity == 0
                or (raw_free != LP0_FREE_UNKNOWN and raw_free > 100)
            ):
                raise _fail(
                    "LP0 statistics capacity is invalid",
                    capacity_mb=raw_capacity,
                    free_percent=raw_free,
                )
            if raw_capacity != LP0_CAPACITY_UNKNOWN:
                capacity_mb, free_percent = raw_capacity, raw_free
        status = {
            name: (bool(flags & (1 << bit)) if known & (1 << bit) else None)
            for bit, name in enumerate(LP0_STATUS_BITS)
        }
        counters = dict(
            zip(LP0_COUNTERS, struct.unpack_from(f"<{len(LP0_COUNTERS)}I", data, 13), strict=True)
        )
        records.states.append(
            DecodedState(
                time=time,
                state={
                    "lp0_station": {
                        "version": version,
                        "uptime_seconds": uptime,
                        "storage_pending": pending,
                        "storage_high_water": high_water,
                        "sd_capacity_mb": capacity_mb,
                        "sd_free_percent": free_percent,
                        "status": status,
                        "counters": counters,
                    }
                },
                record_type="lp0_station",
            )
        )
        figures: dict[str, float | bool] = {
            "lp0_uptime": float(uptime),
            "lp0_storage_pending": float(pending),
            "lp0_storage_high_water": float(high_water),
            **{f"lp0_{name}": float(value) for name, value in counters.items()},
        }
        if capacity_mb is not None and free_percent is not None:
            figures["lp0_sd_capacity_mb"] = float(capacity_mb)
            figures["lp0_sd_free_percent"] = float(free_percent)
        card_ok = lp0_sd_card_ok(status)
        if card_ok is not None:
            figures["lp0_sd_card_ok"] = card_ok
        records.measurements += [
            DecodedMeasurement(time=time, metric_key=key, value=value, record_type="lp0_station")
            for key, value in figures.items()
        ]

    @staticmethod
    def _decode_open_sky(payload: bytes, time: datetime, records: DecodedRecords) -> None:
        """Port 17 (decoders up to 6.15.x `decodeOpenSkyDetection`): the length byte then
        pairs of negated average and maximum RSSI."""
        if not payload:
            raise _fail("open sky message without a length byte")
        length = payload[0]
        pairs = payload[1 : 1 + length]
        results = [
            {"average_rssi": -pairs[i], "max_rssi": -pairs[i + 1]}
            for i in range(0, len(pairs) - 1, 2)
        ]
        records.states.append(
            DecodedState(time=time, state={"open_sky": results}, record_type="open_sky")
        )

    #: The settings file of the ble-settings-app, read and written (decision D426).
    settings_file: ClassVar[Any] = settings_file

    @staticmethod
    def catalog(firmware: str | None = None) -> dict[str, Any]:
        """Settings, commands and values of the protocol (research sections 4.2 to 4.4) for the
        firmware a device reports, for the WebBLE settings editor, the device's settings tab and
        the documentation: `catalog.json` (7.3.0, generated from the research document) up to
        7.3, `catalog-v8.json` (8.2.0, `scripts/opencollar_catalog_v8.py`) from 7.4 on, the
        newest for an unknown version (decision D346)."""
        return dict(catalog_for(firmware))

    @staticmethod
    def wire_release(firmware: str | None) -> str | None:
        """The firmware release whose table a downlink for this firmware is encoded from, or
        None when Protect has none and so writes nothing (decision D446)."""
        from shared.device_drivers.opencollar import wire

        try:
            return wire.table_for(firmware).release
        except wire.WireError:
            return None

    # Framing

    def _decode_flash_log(
        self, frame: bytes, records: DecodedRecords, layout: Layout, families: bool
    ) -> None:
        """Concatenated stored records: port, msg_id, len, data, store timestamp (u32). A status
        record inside the stream names the firmware; the records after it use its layout and
        its settings format. The stream is history read out of the device's flash, so the
        records keep the times they were stored at, however long after them the stream arrives
        (`records.stored`)."""
        records.stored = True
        i = 0
        count = 0
        while i + 7 <= len(frame):
            port, length = frame[i], frame[i + 2]
            end = i + 3 + length
            if end + 4 > len(frame):
                raise _fail("flash log record is truncated", offset=i, port=port, length=length)
            message = frame[i + 1 : end]
            stored_at = _unix(struct.unpack_from("<I", frame, end)[0])
            if port == PORT_FLASH_LOG:
                i = end + 4
                continue
            before = len(records.states)
            self._decode_message(
                port,
                message,
                stored_at or datetime.fromtimestamp(0, tz=UTC),
                records,
                via="flash_log",
                layout=layout,
                families=families,
            )
            if port == PORT_STATUS and len(records.states) > before:
                reported = records.states[-1].state.get("firmware_version")
                learned = layout_for(str(reported)) if reported else layout
                if learned.key != layout.key:
                    layout = learned
                    records.decoder_version = layout.key
                if reported:
                    families = uses_families(str(reported))
            count += 1
            i = end + 4
        if count == 0 and len(frame) > 0:
            raise _fail("flash log holds no complete record", frame_length=len(frame))

    def _decode_message(
        self,
        port: int,
        frame: bytes,
        time: datetime,
        records: DecodedRecords,
        *,
        via: str,
        layout: Layout,
        families: bool,
    ) -> None:
        if port in (PORT_SETTINGS, PORT_VALUES):
            records.states.append(
                DecodedState(
                    time=time,
                    state={f"port_{port}_tlv": _parse_tlv(frame, families)},
                    record_type="settings",
                )
            )
            return
        if port == PORT_MESSAGES:
            self._decode_messages_port(frame, time, records, via)
            return
        spec = layout.ports.get(port)
        if spec is None:
            # A port this firmware's catalogue lacks is data, not a fault of the delivery:
            # note it on the trace and keep the source event (research 3.23, decision D100).
            history = PORT_HISTORY.get(port)
            records.notes.append(
                f"port {port} is not in the {layout.key} catalogue: {history}"
                if history
                else f"port {port} is not in the {layout.key} catalogue"
            )
            return
        expected_id, fixed_length = spec
        if len(frame) < 2:
            raise _fail("frame shorter than the two byte header", port=port)
        msg_id, length = frame[0], frame[1]
        if port in SWITCH_PORTS and msg_id in SWITCH_PORTS.values() and msg_id != expected_id:
            # The port decides between the two switch messages, as the reference decoder does:
            # a TrapEdge on 6.15 sent a state change on port 19 with the status message's id
            # (SP052048, 2026-09-21), whose count would have read 691 million transitions and
            # whose duration reads eight days. Both share the header and the length.
            records.notes.append(
                f"message id 0x{msg_id:02X} on port {port}, read as port {port} (0x{expected_id:02X})"
            )
        elif expected_id is not None and msg_id != expected_id:
            raise _fail(
                f"message id 0x{msg_id:02X} does not belong on port {port} (expected 0x{expected_id:02X})",
                port=port,
            )
        if fixed_length is not None and length != fixed_length:
            raise _fail(
                f"port {port} message has length {length}, expected {fixed_length}", port=port
            )
        data = frame[2 : 2 + length]
        if len(data) < length:
            raise _fail(
                "frame is shorter than its declared length",
                port=port,
                declared=length,
                actual=len(data),
            )
        if port == PORT_POSITION:
            self._decode_position(data, time, records, via)
        elif port in (PORT_SHORT_POSITION, PORT_RESEND_POSITION):
            self._decode_short_position(data, port, time, records, via)
        elif port == PORT_STATUS:
            self._decode_status(data, time, records, via, layout)
        elif port == PORT_AIR_QUALITY:
            self._decode_air_quality(data, time, records)
        elif port == PORT_LP0_STATISTICS:
            self._decode_lp0_statistics(data, time, records)
        elif port == PORT_BLE_SCAN:
            self._decode_ble_scan(data, time, records)
        elif port == PORT_BLE_SCAN_AGGREGATED:
            self._decode_ble_scan_aggregated(data, time, records)
        elif port == PORT_RF_SCAN:
            self._decode_rf_scan(data, time, records)
        elif port == PORT_OPEN_SKY:
            self._decode_open_sky(frame[1:], time, records)
        elif port == PORT_FENCE:
            self._decode_fence(data, time, records)
        elif port == PORT_CMDQ:
            self._decode_cmdq(data, time, records, layout)
        elif port == PORT_FLASH_STATUS:
            used, count = struct.unpack_from("<BI", data)
            records.measurements += [
                DecodedMeasurement(
                    time=time,
                    metric_key="flash_used_percent",
                    value=float(used),
                    record_type="flash_status",
                ),
                DecodedMeasurement(
                    time=time,
                    metric_key="flash_messages",
                    value=float(count),
                    record_type="flash_status",
                ),
            ]
        elif port == PORT_TIMESTAMP:
            device_time = struct.unpack_from("<I", data)[0]
            records.states.append(
                DecodedState(time=time, state={"device_time": device_time}, record_type="clock")
            )
            records.measurements.append(
                DecodedMeasurement(
                    time=time,
                    metric_key="clock_offset",
                    value=float(device_time - int(time.timestamp())),
                    record_type="clock",
                )
            )
        elif port == PORT_SWITCH_CHANGE:
            active, duration_ms = struct.unpack_from("<BI", data)
            records.events.append(
                DecodedEvent(
                    time=time,
                    event_type="switch_activated" if active else "switch_deactivated",
                    title="External switch became active"
                    if active
                    else "External switch became inactive",
                    severity=Severity.INFO,
                    context={"previous_period_seconds": duration_ms / 1000},
                )
            )
            records.measurements.append(
                DecodedMeasurement(
                    time=time, metric_key="switch_active", value=bool(active), record_type="switch"
                )
            )
        elif port == PORT_SWITCH_STATUS:
            state, count = struct.unpack_from("<BI", data)
            if state in (0, 1):
                records.measurements.append(
                    DecodedMeasurement(
                        time=time,
                        metric_key="switch_active",
                        value=bool(state),
                        record_type="switch",
                    )
                )
            records.measurements.append(
                DecodedMeasurement(
                    time=time, metric_key="switch_count", value=float(count), record_type="switch"
                )
            )
        # ports in NOT_CANONICAL_PORTS are valid but produce no canonical rows in this phase

    # Messages

    def _decode_position(
        self, data: bytes, received: datetime, records: DecodedRecords, via: str
    ) -> None:
        (
            success,
            hot_retry,
            cold_retry,
            ttf,
            lat,
            lon,
            alt,
            fix_type,
            siv,
            h_acc,
            pdop,
            fix_ts,
            active,
        ) = struct.unpack_from("<BBBHiiiBBHBIB", data)
        fix_time = _unix(fix_ts)
        got_fix = bool(success & 0x01) and fix_time is not None and lat != 0 and lon != 0
        time = fix_time if got_fix and fix_time is not None else received
        records.measurements += [
            DecodedMeasurement(
                time=time, metric_key="gnss_fix", value=got_fix, record_type="gnss_attempt"
            ),
            DecodedMeasurement(
                time=time,
                metric_key="gnss_time_to_fix",
                value=float(ttf),
                record_type="gnss_attempt",
            ),
            DecodedMeasurement(
                time=time,
                metric_key="gnss_satellites",
                value=float(siv),
                record_type="gnss_attempt",
            ),
        ]
        if not got_fix:
            return
        attributes: dict[str, Any] = {
            "fix_type": fix_type,
            "pdop": pdop,
            "hot_retry": hot_retry,
            "cold_retry": cold_retry,
            "via": via,
            "port": PORT_POSITION,
        }
        speed = heading = None
        if active and len(data) >= 30:
            # the firmware writes the course as hundredths of a degree plus 18000, little-endian
            # (the reference decoder reads it big-endian, a bug the research document records),
            # and the speed in whole metres per second
            cog_raw, sog = struct.unpack_from("<HB", data, 27)
            heading = ((cog_raw - 18000) / 100) % 360
            speed = float(sog)
            attributes["active_tracking"] = True
        records.positions.append(
            DecodedPosition(
                time=time,
                latitude=lat / 1e7,
                longitude=lon / 1e7,
                altitude_m=alt / 1000,
                accuracy_m=float(h_acc),
                satellites=siv,
                speed_mps=speed,
                heading_deg=heading,
                attributes=attributes,
            )
        )
        records.measurements += [
            DecodedMeasurement(
                time=time,
                metric_key="gnss_accuracy",
                value=float(h_acc),
                record_type="gnss_attempt",
            ),
            DecodedMeasurement(
                time=time, metric_key="gnss_pdop", value=float(pdop), record_type="gnss_attempt"
            ),
        ]

    def _decode_short_position(
        self, data: bytes, port: int, received: datetime, records: DecodedRecords, via: str
    ) -> None:
        fix_ts, lat, lon, h_acc = struct.unpack_from("<IiiH", data)
        fix_time = _unix(fix_ts)
        if fix_time is None or (lat == 0 and lon == 0):
            records.measurements.append(
                DecodedMeasurement(
                    time=received, metric_key="gnss_fix", value=False, record_type="gnss_attempt"
                )
            )
            return
        records.positions.append(
            DecodedPosition(
                time=fix_time,
                latitude=lat / 1e7,
                longitude=lon / 1e7,
                accuracy_m=float(h_acc),
                attributes={"via": via, "port": port, "resend": port == PORT_RESEND_POSITION},
            )
        )

    def uptime_wrap_seconds(self, firmware_version: str | None) -> float:
        """For the decoder's reboot detection: the uptime byte wraps at 255 hours or days."""
        return uptime_wrap_seconds(firmware_version)

    def _decode_status(
        self, data: bytes, time: datetime, records: DecodedRecords, via: str, layout: Layout
    ) -> None:
        (
            reset,
            err,
            bat,
            operation,
            temp,
            uptime_days,
            acc_x,
            acc_y,
            acc_z,
            hw_ver,
            fw_ver,
            dev_type,
            chg,
            features,
        ) = struct.unpack_from("<14B", data)
        # the uptime byte counts days since firmware 4.0.1 and hours before (firmware
        # CHANGELOG 4.0.1: "display uptime in days instead of hours"); it wraps at 255
        reported = f"{fw_ver >> 4}.{fw_ver & 0x0F}"
        measurements = {
            "battery_voltage": (bat * 10 + 2500) / 1000,
            "device_temperature": round(_mapped(temp), 2),
            "acceleration_x": round(_mapped(acc_x), 2),
            "acceleration_y": round(_mapped(acc_y), 2),
            "acceleration_z": round(_mapped(acc_z), 2),
            "uptime": float(uptime_days * uptime_unit_seconds(reported)),
            "lr_satellites": float(operation >> 4),
        }
        if chg:
            measurements["charging_voltage"] = (chg * 100 + 5000) / 1000
        records.measurements += [
            DecodedMeasurement(time=time, metric_key=k, value=v, record_type="status")
            for k, v in measurements.items()
        ]
        errors = {
            name: bool(err & bit)
            for name, bit in (
                ("lr_module", 1),
                ("ble", 2),
                ("ublox", 4),
                ("accelerometer", 8),
                ("battery", 16),
                ("ublox_fix", 32),
                ("flash", 64),
                ("ublox_busy", 128),
            )
        }
        errors["lr_join"] = bool(operation & 0x04)
        state = {
            "reset_reason": {
                "pin": bool(reset & 1),
                "watchdog": bool(reset & 2),
                "software": bool(reset & 4),
                "lockup": bool(reset & 8),
            },
            "errors": errors,
            "unread_message": bool(operation & 0x01),
            "locked": bool(operation & 0x02),
            "hardware_version": f"{hw_ver >> 4}.{hw_ver & 0x0F}",
            "firmware_version": f"{fw_ver >> 4}.{fw_ver & 0x0F}",
            "hardware_type": HARDWARE_TYPES.get(dev_type & 0x0F, str(dev_type & 0x0F)),
            "firmware_type": FIRMWARE_TYPES.get(dev_type >> 4, str(dev_type >> 4)),
            "satellite_enabled": bool(features & 1),
            "fence_enabled": bool(features & 4),
            "satellite_retries": features >> 4,
            "via": via,
            # Feature bit 2 meant the RF scanner up to firmware 6.16 (decision D100).
            **({"rf_scan_enabled": bool(features & 2)} if layout.rf_scan_bit else {}),
        }
        records.states.append(DecodedState(time=time, state=state, record_type="status"))
        active_errors = [
            name for name, on in errors.items() if on and name not in ROUTINE_ERROR_FLAGS
        ]
        if active_errors:
            records.events.append(
                DecodedEvent(
                    time=time,
                    event_type="device_error",
                    title=f"Device reports errors: {', '.join(active_errors)}",
                    severity=Severity.WARNING,
                    context={"errors": active_errors},
                )
            )

    def _decode_fence(self, data: bytes, time: datetime, records: DecodedRecords) -> None:
        result, pulses, voltage, energy = struct.unpack_from("<BBHH", data)
        records.states.append(
            DecodedState(
                time=time,
                state={"fence_measurement": FENCE_RESULTS.get(result, str(result))},
                record_type="fence",
            )
        )
        if result == 0:
            records.measurements += [
                DecodedMeasurement(
                    time=time, metric_key="fence_voltage", value=float(voltage), record_type="fence"
                ),
                DecodedMeasurement(
                    time=time,
                    metric_key="fence_pulse_count",
                    value=float(pulses),
                    record_type="fence",
                ),
                DecodedMeasurement(
                    time=time, metric_key="fence_energy", value=float(energy), record_type="fence"
                ),
            ]
        else:
            records.events.append(
                DecodedEvent(
                    time=time,
                    event_type="fence_measurement_failed",
                    title=f"Fence measurement failed: {FENCE_RESULTS.get(result, result)}",
                    severity=Severity.WARNING,
                    context={"result": result},
                )
            )

    def _decode_messages_port(
        self, frame: bytes, time: datetime, records: DecodedRecords, via: str
    ) -> None:
        if len(frame) < 2:
            raise _fail("port 31 frame shorter than the header", port=PORT_MESSAGES)
        msg_id, length = frame[0], frame[1]
        data = frame[2 : 2 + length]
        if msg_id == 0xF3 and length == 2:
            records.states.append(
                DecodedState(
                    time=time,
                    state={"last_command": {"id": data[0], "executed": bool(data[1])}},
                    record_type="command",
                )
            )
        elif msg_id == 0xFD and length == 6:
            records.states.append(
                DecodedState(
                    time=time,
                    state={"ble_mac": format_ble_mac(data)},
                    record_type="identity",
                )
            )
        elif msg_id == 0xFE and length == 16:
            # firmware order: longitude, latitude, altitude, fix time (the public decoder swaps the first two)
            lon, lat, alt, fix_ts = struct.unpack_from("<iiiI", data)
            fix_time = _unix(fix_ts)
            if fix_time is not None and (lat or lon):
                records.positions.append(
                    DecodedPosition(
                        time=fix_time,
                        latitude=lat / 1e7,
                        longitude=lon / 1e7,
                        altitude_m=alt / 1000,
                        attributes={"via": via, "port": PORT_MESSAGES, "requested": True},
                    )
                )
        else:
            raise _fail(
                f"unknown port 31 message 0x{msg_id:02X} with length {length}", port=PORT_MESSAGES
            )


def _parse_tlv(frame: bytes, families: bool = False) -> dict[str, str]:
    """The `[id][len][value]` list of ports 3 and 30, keyed by the id as two hex digits; from
    firmware 7.4 the list is `[family][id][len][value]` and the key is the address, family and
    id as four hex digits, which is the catalogue's `id` of that generation (decision D346).
    The key's width tells the two formats apart, so a frame of the one generation looked up
    in the other's catalogue matches nothing rather than the wrong setting."""
    result: dict[str, str] = {}
    header = 3 if families else 2
    i = 0
    while i + header <= len(frame):
        if families:
            address, length = (frame[i] << 8) | frame[i + 1], frame[i + 2]
            key = f"0x{address:04X}"
        else:
            address, length = frame[i], frame[i + 1]
            key = f"0x{address:02X}"
        result[key] = frame[i + header : i + header + length].hex()
        i += header + length
    return result
