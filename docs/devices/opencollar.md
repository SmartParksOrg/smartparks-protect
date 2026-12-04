# OpenCollar Edge

The first comprehensive device driver (`shared/device_drivers/opencollar/`). It decodes the LoRaWAN uplinks of every OpenCollar Edge device (RangerEdge, RhinoEdge, CollarEdge, ElephantEdge, WisentEdge, FreeEdge, Fence Monitor) built from the public firmware. The complete protocol study, with byte layouts, the settings and command tables and the public decoder copied verbatim, is in [the protocol research](opencollar-protocol-research.md). This page is the reference example for driver documentation (architecture 28.12).

## Frame

Every uplink is `[msg_id][len][data]` on an FPort that selects the message type; integers are little-endian. FPort 29 has no header: it is a concatenation of stored records `[port][msg_id][len][data][store timestamp u32]`. FPorts 3 and 30 are `id, len, value` lists.

The same messages arrive over other paths (architecture 25, phase 11) and the driver reads them by the delivery's acquisition channel: over Web Bluetooth and in raw log files a frame carries the port in front, `[port][msg_id][len][data]`, and on port 29 the rest of the frame is the stored record stream; over Iridium the payload is the satellite buffer, a stored record stream in the flash storage format. A record's own timestamp stays canonical whichever path delivered it, which is what makes the same fix over LoRaWAN, from a file and over Bluetooth one position with three deliveries. See [OpenCollar over Web Bluetooth](opencollar-webble.md), [raw log files](raw-log-files.md) and [Cloudloop](../integrations/cloudloop/index.md).

The protocol catalogue (settings, commands and readable values, research sections 4.2 to 4.4) ships with the driver in two generations (decision D346): `catalog.json` describes firmware 7.3.0, generated from the research document, and `catalog-v8.json` firmware 8.2.0 (its pre-release, decision D433), built by `scripts/opencollar_catalog_v8.py` from the firmware's own settings table. Firmware 7.4 and later address every setting by a family byte and an id inside it, and a settings record on the wire is `[family][id][len][value]` instead of `[id][len][value]`; the firmware a device reports in its status picks the generation, in the decoder, in the command encoders and in the browser, and an unknown firmware is read as the newest. `GET /devices/{id}/driver-catalog` and `GET /device-types/{id}/driver-catalog` serve it, with `?firmware=` for a version read over Bluetooth just now.

## What the driver produces

| FPort | Message | Canonical records | Canonical time |
| --- | --- | --- | --- |
| 2 | GNSS position (u-blox) | Position with altitude, accuracy, satellites, fix type and PDOP; measurements `gnss_fix`, `gnss_time_to_fix`, `gnss_satellites`, `gnss_accuracy`, `gnss_pdop`; speed and course when active tracking is on (`ublox_active_tracking`): on the position row and, as every driver's speed is, as the measurements `speed` (m/s, shown as km/h) and `heading` (degrees from north, written only while moving); the course is read little-endian as the firmware writes it, where the public decoder reads it big-endian | Fix timestamp from the receiver |
| 13, 16 | Short position, and its periodic resend | Position with accuracy. A port 16 resend of the same fix has the same canonical key and becomes a second delivery, not a second position | Fix timestamp |
| 4 | Status | Measurements `battery_voltage` (V), `charging_voltage` (V, when charging), `device_temperature` (°C), `acceleration_x/y/z` (m/s², one sample of gravity plus motion at the moment of the message) and, derived by the decoder, `activity` (the change of that vector against the status message before it, m/s²; `last_movement_at` on the device's current state moves on one change of 2.0 m/s² or on two of 1.4 m/s² running, each sample judged against the one before it in time whatever the order the records arrive in (decision D364); a still device's accelerometer drifts by up to 1.36 m/s² of its own accord, which is the sensor's 8-bit resolution and not movement), `uptime` (s, shown as days; the byte counts days since firmware 4.0.1 and hours before, read from the firmware version inside the message, and wraps at 255 either way, which is not a reboot; an uptime lower than the one before it is a reboot: a `device_reset` event with the reset reason and `last_reset_at` on the device's current state), `lr_satellites`; a device state with reset reason, error flags, firmware and hardware version and type; a `device_error` event when an error flag other than `ublox_fix` is set (a GPS attempt that got no fix is routine and raises no event, Tim 2026-09-19; the flag stays in the state, on the health card and in the device performance figures) | Network receive time (the message has no clock); the store timestamp when it comes from a flash log |
| 12 | Electric fence measurement | `fence_voltage` (V, shown as kV), `fence_pulse_count`, `fence_energy`; a `fence_measurement_failed` event when the measurement did not succeed; on a device whose entity stands on a fence line, the line's sections are recomputed and a `FENCE_STATUS` event raised when one changed (phase 32, [Fences and traps](fences-and-traps.md)) | Network receive time |
| 14 | Flash status | `flash_used_percent`, `flash_messages` | Network receive time |
| 18 | Device timestamp | State `device_time`; `clock_offset` (device clock minus network time, s) | Network receive time |
| 19, 20 | External switch change and status | `switch_active`, `switch_count`; `switch_activated` and `switch_deactivated` events; on a device whose entity is a Trap, a `trap_triggered` reading and a `TRAP_CLOSED` or `TRAP_OPENED` event on a change (phase 32, [Fences and traps](fences-and-traps.md)) | Network receive time |
| 29 | Flash log | Each stored record is decoded as if it had arrived on its own port; positions keep their fix time, clockless messages take the store timestamp | Per record |
| 31 | Command confirmation, BLE MAC, requested last position | State `last_command`, state `ble_mac`, Position (firmware byte order: longitude first) | Fix timestamp for the position |
| 3, 30 | Settings and values readback | State with the raw `id: hex` list | Network receive time |
| 7, 11 | BLE scan, aggregated over a window and one at a time | One contact per sighting, with the three octets the scan carries, the signal strength and how the address resolved; under the phone filter also a `human_presence` event and measurement, and from a device with a place set, a `proximity` position for what it heard. See [Bluetooth contacts](bluetooth-contacts.md) | The scan's own timestamp, unless it is implausibly far behind its delivery (decision D259) |
| 15 | Cardiac monitor (CMDQ) | One reading per sighting of the LINQII tag the device follows: `heart_rate` (bpm), `heart_rate_variability` (ms), `cmdq_temperature` (°C), `cmdq_success` and the raw fields. See [Cardiac monitoring](cardiac-monitoring.md) | The sighting's own timestamp, from the device's clock |
| 23 | Offload station report | An offload station's report of itself (firmware 8.1): the state `lp0_station` (the card in and writable, listening, in a visit, the SD queue) and the measurements `lp0_*` in the `offload` category (uptime, frames waiting, 21 counters since it started). See [Offload stations](offload-stations.md) | The delivery's time |
| 1, 5, 6, 9, 10, 21, 27, 28 | LR11xx NAV, satellite lists, Wi-Fi scans, air quality, Memfault, messaging | Accepted, no canonical rows yet (the LR11xx NAV needs an external solver) | |

Unknown ports, wrong message ids and length mismatches raise `PAYLOAD_DECODE_FAILED` and land in Needs Attention.

## Deduplication

The canonical key of a position is device, fix time and record type. The same fix arrives up to three times (port 2 or 13 on the air, port 16 resend, port 29 flash log, and later WebBLE and raw log files) and is stored once with every delivery linked (ADR 0008). Positions without a valid fix (success bit clear, zero coordinates or a fix time before 2001) produce a `gnss_fix = false` measurement and nothing else.

## Metrics

All metric keys used by the driver are in the registry seeds (`shared/metrics/seeds.py`), with canonical units. Battery is reported in volts, temperature in degrees Celsius, acceleration in m/s², uptime in seconds, fence voltage in volts as the device reports it.

## Versions

The status message carries firmware and hardware version as major.minor nibbles; the patch version never reaches the air and minor versions of 16 and above wrap. The driver's `decoder_version` is `fw7.3.0`, the firmware whose protocol definition it follows. Firmware 6.x and 4.x devices speak the same layouts for the ports above; ports 8 and 17 (RF scan, open sky) of firmware up to 6.16 are not decoded.

## Known discrepancies

Documented in section 8 of the research: the course over ground byte order in port 2 (the driver follows the firmware, little-endian), the longitude and latitude order in port 31 message 0xFE (the driver follows the firmware), and the wiki's big-endian count in flash read examples.

## Control

Downlinks are settings on FPort 3 (`id len value`; `family id len value` from firmware 7.4, with the setting looked up in that firmware's catalogue, decision D346) and commands on FPort 32; `cmd_reset` is 0xA1, `cmd_send_status` 0xA4, `cmd_send_position` 0xA5. The complete command and settings tables are in the research document; the encoders and the command lifecycle are described under [device control](device-control.md).

## Testing

`tests/shared/test_opencollar_driver.py` runs golden tests over `tests/fixtures/payloads/opencollar/uplinks.jsonl`, the wiki examples with the values the public decoder produces. Recorded uplinks from live collars are added to the same file with their origin noted in the README next to it. The ChirpStack device profile codec for the local setup is the public decoder, `shared/device_drivers/opencollar/codec.js`, passed to `scripts/dev.sh chirpstack-bootstrap --codec`.

## Health

The status message on port 4 is the collar's heartbeat: every status interval it reports the battery, charging, temperature, uptime, reset reason, error flags, firmware and hardware version and the LoRa satellite count. Protect keeps the newest of each on the device's current state and shows them as the Health card on the device page, as a compact line in the devices list and as a level on the map (decision D104): battery under 3.6 V warns and under 3.45 V is critical, temperature above 50 °C warns, any error flag warns, a fix with an accuracy above 30 m or more than two minutes to fix warns, flash use above 80 percent warns. The firmware version from the status is written on the device.

The Movement line reads two sources (decision D363): the accelerometer, one sample per status message, whose change says whether the device changed its posture, and the fixes, where a valid fix more than 50 m (or more than its own accuracy) from the valid fix before it is movement. The line shows the newer of the two in a few words, "moved 31 min ago" or "still 20 h", and says in its hint which of the two it read; the source matters because a device lying flat in a car keeps its posture for a whole drive: an hourly sample at a steady speed looks like a parked one, while the fixes show the road.

## Firmware versions

The driver keeps one layout per firmware range, named after the firmware's own reference decoder: `fw7.2.0` (7.1 to 7.3), `fw6.15.1` (6.15 and 6.16), `fw6.11.2` (6.9 to 6.14), `fw6.5.0` (6.1 to 6.8) and `fw4.4.3` (older). It picks the layout from the version the collar last reported in its status message (a status writes the firmware version on the device; 6.16 reports as 6.0 and is read as 6.16), and inside a raw log or Bluetooth download from the status records in the stream. The layout is the `decoder_version` of every record and of a log file. Ports 8 and 17 (RF scanner, open sky detection) decode into state records on firmware up to 6.16, port 21 (air quality, BME690 and BMV080) into measurements from 7.2, and the status message's feature bit 2 is the RF scanner only before 7.1. A message from a port the layout lacks is a note on the trace that says which firmware sends it. `tests/fixtures/payloads/opencollar/golden.json` holds the output of the three reference decoders for every recorded frame; `scripts/opencollar_golden.py` regenerates it (decision D100, ADR 0021).

## Control actions

Downlinks follow protocol research section 4: commands on FPort 32 as `cmd_id length argument`, settings on FPort 3 as `id length value`. See [device control](device-control.md) for the path and the lifecycle.

| Action | Payload | Permission | Confirmed by |
| --- | --- | --- | --- |
| `REQUEST_STATUS` | port 32, `A4 00` (`cmd_send_status`) | `devices:control` | the next status uplink on port 4 |
| `REQUEST_POSITION` | port 32, `B8 00` (`cmd_get_ublox_fix`) | `devices:control` | the next port 2 position |
| `SET_GNSS_INTERVAL` | port 3, `02 04 <u32 LE seconds>` (`ublox_send_interval`, 0 to 172800) | `devices:control_high_impact` | no answer; ends at the network stage |
| `RESET` | port 32, `A1 00` (`cmd_reset`) | `devices:control_high_impact` | a rejoin, or a status uplink with the software reset reason |
| `SET_SETTING` | port 3, one record from the table of the device's firmware release | `devices:control_high_impact`, gated | the device's own value, asked back with `cmd_send_single_setting` |
| `REQUEST_SETTING` | port 32, `A8 <len> <address>` | `devices:control` | the settings uplink on port 3 that holds the setting |
| `REQUEST_VALUE`, `REQUEST_VALUES` | port 32, `A3 <len> <address>` and `A2 00` | `devices:control`, gated | a values uplink on port 30 |
| `JOIN` | port 32, `A0 00` (`cmd_join`) | `devices:control_high_impact`, gated | the join |
| `REQUEST_LAST_POSITION` | port 32, `A5 00` (`cmd_send_position`) | `devices:control`, gated | the last position on port 31 |
| `SEND_SATELLITE_BUFFER` | port 32, `cmd_send_sat_buffer` | `devices:control`, gated | the command confirmation on port 31 |
| `REQUEST_FLASH_STATUS` | port 32, `cmd_get_flash_status` | `devices:control`, gated | the flash status on port 14 |
| `REQUEST_TIMESTAMP` | port 32, `cmd_send_timestamp` | `devices:control`, gated | the timestamp on port 18 |
| `SEND_COMMAND` | port 32, any command of the release's table by name, the argument as hex | server admins, gated | the command confirmation on port 31 |

"Gated" means behind the downlink gate of [device control](device-control.md): test devices only until a server admin opens it. A setting write takes its bytes from `wire-tables.json`, one table per firmware release (4.4.2 to 8.2.0, made by `scripts/opencollar_wire_tables.py` from the settings app's schemas; 7.3.0 from Protect's own catalogue, since the app bundles none; an 8.1 build takes the 8.2.0 table, its release name). `risk.json` beside it classes every setting and command. `tests/fixtures/opencollar_downlinks/vectors.json` holds about 8,000 downlinks as the settings app encodes them (`scripts/opencollar_downlink_vectors.cjs`), and Protect's encoder must give the same bytes.

Commands and settings must not be mixed in one downlink; each action produces one.

## Settings files

The Smart Parks settings app (github.com/SmartParksOrg/ble-settings-app) exports and imports a device's settings as one JSON file. Protect reads and writes that file as it is (decisions D426 to D429), so a device's Settings tab is the place where its files are kept.

The file is a flat object of setting name to value: `true` or `false` for an on/off setting, a number for a number, upper-case hex without separators for a byte array, and four digits for `device_pin` where its bytes are digits. It holds every setting the device reported; a file exported before 27 November 2026 lacks `tracker_type` and `ble_adv`, which the app left out until then. It names no firmware, no device and no date; it is keyed by name, so a file of firmware 7 reads on a device with firmware 8 and the other way round.

On the Settings tab, the card "Settings files":

- **Upload** keeps a file you exported in the app. A file with credentials names its device by `device_eui`; a file of another device is refused. A name the catalogue of the device's firmware lacks is skipped and named. What the file says becomes known in Protect where it is newer than what Protect has; the time is read from the app's file name (`SP051463_20261127_101500.json`). A file with another name only fills in the settings Protect does not know yet.
- **Export current** downloads what Protect knows of the device now, in the same format, for the app's Import.
- **Download** gives a stored file back as it was.
- **Compare** shows a file beside what Protect knows now: only the settings that differ.
- Protect adds a file by itself when it reads all settings over Bluetooth and something differs from the newest file, so the list is the history of the device's settings.

The credentials (`app_key`, `device_eui`, `app_eui`, `device_name`, `device_pin`, the LP0 keys and the S-Band keys, the app's own list) are kept in the stored file. A download holds them only for a person who may control the device and leaves the switch "Downloads with device credentials" on; every such download is in the audit log. Anyone else who may read the device gets the file without them.

The API: `GET` and `POST /devices/{id}/settings-files`, `POST .../settings-files/snapshot` (the browser's Bluetooth read), `GET .../settings-files/current/download`, `GET .../settings-files/{file_id}/download` (both with `?credentials=true`), `DELETE .../settings-files/{file_id}`. At most 200 files are listed and a file is at most 64 kB.

## Settings by topic

The Settings tab opens with the device's settings by topic (decisions D431 and D432): the guided panels of the Smart Parks settings app, read against what Protect knows. A topic is one line with a sentence that says what the device does; a click opens its settings with readable names, durations in words, and where a setting has no meaning in the current choice, the reason. A topic says its sentence only when Protect knows every setting of it; until then it says how many it knows. Connect the device over Bluetooth once and everything is known.

**Asking and changing in the topics** (phase 53). For who may control the device, an open topic is a form:

- Every row is changed where it stands. A switch is flipped in its row. Any other row opens on a click with the input that fits it: a list of choices with what each means, a duration as an amount and a unit, a UTC hour with the time here beside it, a number with its range, a text, a hex value of the right length, four digits for the PIN, or a tick per message type. A main switch such as "Scheduled fixes" and a choice such as "Schedule type" set the settings behind them, by the settings app's own rules. A key or a code is never shown; its row says whether one is set and takes a new value.
- "Add to the changes" puts a change in a draft. The row then shows the new value, what it was, and an arrow to undo it. Rows that depend on it follow at once.
- Rows that have no meaning in the device's present choices are folded under one line, "4 settings not in use now", with the reason. A part of a topic with a title of its own ("Motion-triggered fixes", the advanced ones) is folded too and says how it stands.
- Under a value stands where it came from and how old it is. At the foot of the topic stands how many of its settings Protect knows, with one button: "Ask the device for the rest". The open row of a setting has "Ask the device for its value" for that one alone.
- A bar at the foot of the tab counts the changes. "Review and send" shows each change in words, what the device's firmware and the server's rules say about it, the network it goes over and how long that takes for this device, and "Check each change with the device afterwards". Firmware names, port and bytes are under "Technical details". The changes go in the order the settings app's rules give: what a switch enables is set before the switch.
- After "Send" the card "On their way to the device" lists every change and question with how it stands: waits its turn, waits for the device's next message, sent, confirmed by the device, the device has another value, failed. Protect sends them a few at a time, since a device takes three downlinks per message it sends and a change with its check takes two. When a change fails, the rest is not sent until you choose "Send the rest" or "Withdraw the rest".

What can cut a device off (keys, the region, Bluetooth advertising) is refused at the review during the test phase and asks for the device's name afterwards, as for a single command. The draft is kept in the browser tab until it is sent.

**What asking costs.** One setting is one short message to the device and one answer. A whole topic is that many messages, so Protect says the count and asks for a yes first. "Request all settings" is the heavy one over LoRaWAN or satellite: the device answers with several long messages, which costs airtime and battery (and credits over a satellite), and often only the first part arrives. Protect warns before it sends it. Over Bluetooth the whole table comes at no cost.

Below the topics are the settings files and "All settings": every setting by its firmware name with where its value came from, and the pencil to change one.

The names, panels and rules are three files of the app (`settings-meta.json`, `panels/panel-definitions.js`, `panels/panel-engine.js`), copied into `services/frontend/src/vendor/ble-settings-app/` at the commit in `pin.json`. The app releases them under MIT as well. They are never edited in Protect: change them in the app, then run `uv run scripts/sync_settings_panels.py`. Their texts are English in every interface language.
