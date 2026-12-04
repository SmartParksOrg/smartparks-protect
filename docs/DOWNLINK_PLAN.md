# Settings and commands as downlinks

Design for phase 52, asked for by Tim on 2026-12-01: send one setting or one command to an
OpenCollar device over LoRaWAN or Iridium, safely. A wrong downlink can cut a device off in the
field, so the phase is mostly about proof and guard rails. Decisions D441 to D449.

## 1. What Protect does today

Read in the code on 2026-12-01 (`docs/devices/device-control.md` describes the path).

- One command path for every channel: the driver encodes, the adapter of the chosen data source
  delivers, a lifecycle records every stage (`queued`, `transmitted`, `acknowledged`,
  `confirmed_by_device`, `failed`, `expired`), with an audit trace.
- `SET_SETTING` and `REQUEST_SETTING` take any catalogue setting by name. The encoder picks
  `[id][len][value]` or, from firmware 7.4, `[family][id][len][value]` by the firmware the device
  reported (D346). The "All settings" list on a device page has a dialog that sends them, for
  whoever holds `devices:control_high_impact`.
- Six fixed commands: request status, request position, set the GNSS interval, request all
  settings, request the Bluetooth address, reset. The firmware 8.2.0 catalogue has 50.
- Adapters with a command connector: ChirpStack, KPN ThingPark, The Things Stack, Loriot, Netmore,
  Akenza, CRA IoT, Cloudloop and Rock7.
- A setting that was sent shows as "sent" on the Settings tab until the device reports it.

What the ble-settings-app's composer does (read at 7bbc1a7, `composer.html`
`updateEncodedMessage`, `functions.js` `settingToBytes`, `encodeProtocolRecord`,
`encodeReadRequest`): the same records, settings on port 3 and commands on port 32. LoRaWAN gets
the bytes with the port beside them; RockBLOCK and Bluetooth get the port as the first byte.
Protect's Cloudloop and Rock7 adapters build the same frame, so the two agree in design. That
they agree byte for byte, for every setting type and firmware, is not proven yet.

## 2. What is missing

1. **Commands.** 44 catalogue commands cannot be sent.
2. **Confirmation.** A setting write has no interpreter: it ends at what the network says, never
   at "the device has it".
3. **Danger.** Nothing knows that `lr_region`, `lr_enabled`, the keys, `ble_adv` or a send
   interval can make a device unreachable.
4. **Proof of the bytes.** No test holds Protect's encoder against the composer's.
5. **Size.** Iridium is checked against 270 bytes. LoRaWAN is not checked against the data rate
   (51 bytes at EU868 DR0).
6. **The networks differ and the screen does not say so** (section 3).
7. **A gate.** There is no way to offer this to a few test devices first.
8. **Live proof.** Only "request status" is recorded as proven on a real device (KPN and
   ChirpStack). No setting write over the air, nothing over Iridium.

## 3. How the networks differ

From each adapter's code. "Reports" is what Protect hears back without the device's help.

| Network | How it is sent | Queue seen | Flush | Reports |
| --- | --- | --- | --- | --- |
| ChirpStack | queue item over gRPC | yes | yes | sent by a gateway (`txack`), acknowledged (`ack`), errors (`log`) |
| KPN ThingPark | signed HTTP POST per downlink | no | only together with a new downlink | sent (the downlink sent report, matched by CorrelationID) |
| The Things Stack | `down/push` | no | not built | queued, sent, acknowledged, failed by correlation id |
| Netmore | API | yes | yes | sent |
| Loriot | API | no | no | as far as its events go |
| Akenza, CRA IoT | API | no | CRA only | nothing after "accepted" |
| Cloudloop (Iridium) | MT SBD message for the thing | no | no | accepted and queued; delivered at the device's next session |
| Rock7 (Iridium) | MT message by IMEI | no | with a new message | accepted and queued |

What follows from it:

- **Class A timing.** A LoRaWAN device hears a downlink only after its own uplink. With a status
  message every hour a setting can wait an hour; with a device on a long interval, a day.
- **Iridium timing and cost.** An MT message waits at the gateway until the device opens a
  session, and every message costs credits. A read-back costs a second message in each direction.
- **Stale queues.** A queued downlink that is no longer wanted can be seen and removed on
  ChirpStack and Netmore, replaced on KPN and Rock7, and not touched on the others.
- **Three per window.** The firmware handles at most three queued downlinks per receive window
  (since 6.9.0). Protect should never stack more for one device.

So a route gets a small profile (D444): whether the queue can be seen, flushed, what it reports,
how long delivery usually takes, whether a message costs money. The dialog shows it before a
person sends, and the lifecycle stops promising stages a network cannot report.

## 4. Decisions

| # | Decision |
| --- | --- |
| D441 | One setting or one command per downlink in this phase. The firmware accepts stacked records, but one record keeps the cause of a problem clear. Applying a whole file stays a Bluetooth job (phase 50, S9) |
| D442 | Commands come in two lists (Tim, 2026-12-01). A curated list of everyday commands, each a control action with a plain description and, where the device answers, an interpreter. Every other catalogue command sits behind an expert action for server admins: the command by name, its argument as hex, checked against the catalogue's argument length |
| D443 | Every setting and command gets a risk class in one reviewed table beside the catalogue: `safe`, `caution` (costs battery, data or credits), `cut_off` (can make the device unreachable over the channel in use or over Bluetooth), `destructive` (erases data or settings). A setting or command missing from the table is `cut_off` until someone classifies it |
| D444 | A route has a delivery profile: queue visible, flushable, what it reports, usual delay, cost per message. The control dialog shows it, and the default route for a write is the one that reports most |
| D445 | A setting write is confirmed by the device, not by the network. After the write Protect asks for the same setting (`cmd_send_single_setting`) and compares the answer: `confirmed_by_device` when equal, `failed` with both values when not. Over Iridium the read-back is a tick in the dialog, off by default, since it costs a second message; without it the write ends at "queued" and the value stays "sent" |
| D446 | Protect's bytes are proven against the composer's. A script runs the app's own encoder in Node for every bundled schema (4.4.2 to 8.2.0), every setting at its default, lowest and highest value, every command, per channel, and writes a fixture. A test asserts Protect's encoder gives the same bytes. The fixture names the app's commit. A write is encoded from the table of the device's own firmware release and from nothing else; no table, no write |
| D447 | Test devices first (Tim, 2026-12-01). A server admin marks a device as a downlink test device. Until the server's downlink mode is `everyone`, setting writes and the new commands work only on marked devices and only for server admins. The mode (`off`, `test`, `everyone`) is a server setting in the database, changed by a server admin on a device's Control card, default `test`. The actions that existed before stay as they are |
| D448 | `cut_off` and `destructive` are refused over LoRaWAN and Iridium while the switch is `test` (Tim, 2026-12-01). When it is `everyone` a server admin can send them after typing the device's name under a warning that says what can go wrong. Over Bluetooth they follow phase 50's rules |
| D449 | Before sending, Protect checks the size against the channel (270 bytes for SBD, 51 bytes for LoRaWAN, the lowest EU868 data rate) and refuses a fourth waiting downlink for one device. A second change of a setting that still waits is refused; the person clears the queue where the network allows it |

## 5. What gets built

### 5.1 Risk table (D443)

`shared/device_drivers/opencollar/risk.json`: per setting and command name a class and one
sentence that says what can go wrong. A test fails when a catalogue name has no row, so a new
firmware schema cannot slip in unclassified. First proposal for `cut_off`: `lr_region`,
`lr_enabled`, `lr_adr`, `lr_adr_profile`, `app_key`, `app_eui`, `device_eui`, the LP0 and S-Band
keys, `device_pin`, `ble_adv`, `cmdq_enabled`, `rejoin_interval`, every `*_send_interval` set to
0, the send flags per port, `cmd_set_hibernation_mode`, `cmd_decouple_collar`,
`cmd_disable_bt_th`. `destructive`: `cmd_clear_nvs`, `cmd_reset_to_def_settings`,
`cmd_flash_clear`, `cmd_flash_clear_confirmed`. Tim reviews the table before anything is sent.

### 5.2 Commands (D442)

Curated, each with a golden test: `cmd_join`, `cmd_send_status`, `cmd_get_ublox_fix`,
`cmd_send_position` (the last known fix), `cmd_send_sat_buffer`, `cmd_send_single_setting`,
`cmd_send_single_val`, `cmd_send_all_val`, `cmd_get_flash_status`, `cmd_send_timestamp`,
`cmd_get_mac`, `cmd_reset`. The expert action `SEND_COMMAND` covers the rest by name.
Interpreters read the answers the driver already decodes: the command confirmation on port 31
(`F3 02 <cmd_id> <status>`), a status, a fix, a settings record on port 3.

### 5.3 Confirmation of a write (D445)

An interpreter for `SET_SETTING` that matches a port 3 record of the same setting, and a
follow-up `REQUEST_SETTING` the command service queues itself once the network reports the write
as sent (or at once where it reports nothing). Both commands are linked in the timeline. The
Settings tab shows: sent, asked back, confirmed, or "the device has another value".

### 5.4 The gate and the checks (D447 to D449)

A flag on the device (`downlink_test`, migration), the server switch (`off`, `test`,
`everyone`; default `test`), one function `may_send(action, device, user, route)` that the API,
the automations and the MCP tools all pass through, with the reason for a refusal in plain words.
Automations cannot send a setting write or an expert command in this phase.

### 5.5 Route profiles (D444)

`delivery_profile()` on each adapter with a command connector, shown in the route picker:
"ChirpStack: sent at the device's next uplink, you can see and clear the queue" or "Iridium
(Cloudloop): delivered at the next satellite session, costs one message".

### 5.6 The screen

The setting dialog on the Settings tab (both the topics and "All settings"): the known value, the
new value with the catalogue's range, the risk sentence, the route with its profile, a "Show the
bytes" fold with the port and hex (so a person can hold it against the composer), the read-back
tick, and what happens next in one line. A Commands card on the device page with the curated
list, and the expert form for server admins. A pending write can be withdrawn where the network
allows it. English and Dutch, phone and desktop.

## 6. Tests before real users

Nothing is offered outside the marked test devices until every step below is ticked.

1. **Bytes.** The golden fixture of D446 passes for every bundled schema and channel.
2. **Simulated networks.** Each adapter's submit and its status events run against recorded
   answers: accepted, refused, sent, acknowledged, expired.
3. **Desk matrix.** Tim's devices on dev: ChirpStack, KPN, Iridium over Cloudloop, Iridium over
   Rock7. On each, with firmware 8.x and one device on a 6.x or 7.x firmware if one is at hand:
   - a safe setting written and read back (`status_send_interval` to another value and back);
   - a bool, a uint8, a uint32 and a byte array setting, each once;
   - every curated command, with the answer seen in Protect;
   - a refused case: a value out of range, a `cut_off` setting, a fourth pending downlink;
   - a write withdrawn before delivery where the network allows it;
   - a write to a device that is switched off: it ends `expired`, and nothing arrives late when
     the device comes back (or it does, and the plan says how we handle it per network).
   Every result goes in `docs/operations/live-verification.md` with the command timeline.
4. **Soak.** Two weeks on the test devices with normal use, no unexplained failure.
5. **A cut-off drill.** On a device on the desk, with Bluetooth in reach: one `cut_off` setting
   sent on purpose over ChirpStack, to see the warning, the outcome and the way back.
6. **Then** Tim sets the switch to `everyone` on dev, later per server in production.

## 7. Not in this phase

Several settings in one downlink (phase 53 sends several changes in one go, but each still as a downlink of its own, fed by Protect), a settings file applied over the air, a schedule ("send at
night"), bulk writes to many devices, downlinks to other device families, LR messaging text,
the LP0 commands on port 33, firmware updates.

## 8. Exit criteria

On dev, on a marked test device of each of the four networks: a person changes
`status_send_interval` from the Settings tab, sees the route's profile and the bytes, and the
tab ends on "confirmed" with the device's own value. A `cut_off` setting is refused with its
reason. A device that is not marked refuses the write for everyone. The fixture test proves the
bytes equal the composer's for every bundled firmware. The matrix of section 6 is in the live
verification document, every row with its outcome.

## 9. What the build found and changed (2026-12-01)

- **The hazard behind D446.** Holding Protect's encoder against the app's showed that Protect
  wrote every firmware before 7.4 from one table, that of 7.3.0, while an id has meant different
  settings over time: `ublox_min_satellites_timer` (0x38, a number) is `rf_scan_enabled` (a
  switch) up to 6.15, and `external_switch_detection_gpio_pin_power_enabled` is
  `satellite_min_signal_strength` on 6.8 and 6.9. Seven names moved, three changed their shape.
  So the encoder now reads `wire-tables.json`, one table per release, made from the app's
  schemas by `scripts/opencollar_wire_tables.py`. With that every one of about 8,000 vectors
  matches.
- **Releases without a schema in the app.** 7.3.0 takes its table from Protect's own
  catalogue, which was generated from that release (it equals 7.2.0 plus one setting). An 8.1
  build takes the 8.2.0 table, since 8.1 was the working name of 8.2.0. A device on 6.16, 7.4
  to 7.9 or 9.x gets no write. Tim's word is asked on the 8.1 choice.
- **A text setting** goes at its own length, as the app sends it; Protect padded it with zeros.
- **The mode is a server setting**, not an environment variable, so it is changed from the
  screen and needs no deploy.
- **The profiles live on the adapters** (`delivery` on each adapter class), since no code
  outside an adapter may name a provider.
- **A second change of a waiting setting is refused** rather than replaced: clearing a queue
  clears every downlink in it, the read-backs of other changes too.
- **Editing in the topics** is not built here. The topic panels are read-only until phase 50's
  S9; the dialog is the one under "All settings" and the Actions menu.
- **Not built:** withdrawing one waiting downlink (only the whole queue can be cleared, as
  before), and the adapters' status events against recorded answers beyond the tests that
  existed (ChirpStack, KPN, The Things Stack, Loriot, Netmore and Cloudloop have them).
