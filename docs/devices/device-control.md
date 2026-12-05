# Device control

Smart Parks Protect sends commands to devices through one path whether a person clicks Actions on a device, an automation reacts to an event, or later an AI client asks (architecture 17). The driver owns what a command means and how it is encoded; the connectivity adapter of the chosen data source owns how it is delivered. No screen or rule contains provider logic.

## Actions

A device offers the actions its driver declares (`control_actions` on the driver, `shared/control/actions.py`). Each action has a stable key, a label, typed parameters (a Pydantic model whose JSON schema builds the form), the permission it needs, a confirmation policy, the connectivity capability the route must have, an encoder, and optionally an interpreter that recognises the device's answer in later uplinks.

| Policy | Meaning |
| --- | --- |
| none | Runs at once (request status, request position) |
| confirm | The UI asks the user to confirm |
| privileged | Needs `devices:control_high_impact` and confirmation (reset, configuration changes) |

`GET /devices/{id}/actions` lists every action with `available` and a reason when it is not: no identity on an enabled data source, no downlink capability, an adapter that cannot send commands. The UI shows disabled entries with that reason instead of hiding them.

## Route

A command travels through the enabled data source that holds an identity of the device, whose adapter has a command connector, and whose capabilities include what the action needs (`downlink`). When several qualify, the identity seen most recently wins, and the control dialog lets the person pick another one (decision D79): `GET /devices/{id}/routes` lists every route with why one is unusable, `route_data_source_id` on the command pins it. The command records the data source, the external id and the channel (`lorawan`, `iridium`, `webble`, `cellular`).

Routes that need a connected client are never chosen automatically. The WebBLE route exists while the collar is connected in the person's browser (`POST /devices/{id}/routes/webble` registers it): the backend creates and encodes the command as usual, the browser writes `[port][payload]` over Bluetooth and reports `transmitted` or `failed` (`POST /commands/{id}/browser-result`), and the collar's answer reaches the backend as a synced frame, which confirms the command through the action's interpreter. See [OpenCollar over Web Bluetooth](opencollar-webble.md).

Iridium (Cloudloop): the frame `[port][msg_id][len][data]` becomes a mobile-terminated SBD message for the collar's thing; it reaches `queued` and is delivered at the collar's next satellite session. See [Cloudloop](../integrations/cloudloop/index.md).

ChirpStack (decision D50): the command becomes a device queue item through the REST API. The `txack` event reports it transmitted by a gateway, the `ack` event acknowledged by the device for confirmed downlinks, and a `log` error fails it. The device's queue can be read and flushed from the device page (flushing is high impact).

## Settings and commands over the air

Since phase 52 (decisions D441 to D449, design in [the downlinks plan](../DOWNLINK_PLAN.md)) a person can send one setting or one command to an OpenCollar device over LoRaWAN or Iridium. A wrong one can make a device in the field unreachable, so four things stand in front of it.

**The table of the device's own firmware.** A setting is encoded from the table of the release the device reported, and from nothing else. An id has meant different settings over time (0x38 is `rf_scan_enabled` up to 6.15 and another setting later), so a device that has not reported its firmware, or reports one Protect has no table for, gets no write. The tables are the firmware's own settings files as the Smart Parks settings app bundles them, and a test holds Protect's bytes against the app's encoder for every release.

**Names from a list.** Where an action wants the name of a setting, a value or a command, the form offers the list of the device's own firmware release: search by name or by description, grouped by topic, each with its type and range. Nobody types a name, so nobody asks for one the device does not have. A change of a setting offers the settings of the release's table alone, and nothing for a device without a table. "Request one setting" falls back on the catalogue of the firmware's generation when the device has not reported its release.

**Several at once.** From the topics of the Settings tab a person sends several changes and questions in one go (phase 53). Protect checks every one first, as it would a single command, and sends nothing when one is refused. Then it holds the batch and releases the items in order as ordinary commands while the device's queue has room: three per receive window, a change with its read-back counted as two. A change that fails, or that the device answers with another value, stops the batch until a person sends the rest on or withdraws it. One batch per device is fed at a time; a second send joins it.

**A command's page in words.** A click on a command, on the Commands page, in a device's history or from the map's button, opens on what it came to (decision D475): the action's name, one word for where it stands (waiting, sent, confirmed, failed, no answer), the four steps, and a box with the outcome. For a setting that is its name and value as the Settings tab says them, for example "Fix interval, 15 minutes", with a sentence such as "The device answered". The payload, the platform's reference, the processing trace, the parameters, the device's raw answer and every stage with its time are under "Technical details".

**A setting from the live map.** The same button asks a device for one setting or changes one (decision D471). The "Setting" tile opens steps inside the sheet: pick a topic, pick a setting (its value stands beside it), then "Ask the device" or "Change". A change shows the topic's own control, a switch, a list, a duration or a number, and one line with the old and the new value; pressing and holding "Hold to send" sends it over the network Protect would choose, with the check afterwards as the server decides. The button then shows the progress as for a command. A change whose risk asks for the device's name typed out is not sent from the map: the step says so, and the arrow in its corner opens the Settings tab, where several changes, the choice of network and the bytes are.

**Commands from the live map.** The panel of a device, and of an entity with a device, has one button with a paper plane. It opens a few commands as icons: a new GPS fix, the last known position, the new logs (the stored records never confirmed as delivered, firmware 8.1 and later), all logs, a reset of the GPS, and apart from them, in red, clearing the flash log and resetting the device. A tap sends. "All logs", "Clear flash" and "Reset device" are sent by pressing and holding until the ring around the icon is full; letting go earlier sends nothing. A command the device's firmware does not have is greyed, with the reason on hover, and a person sees only the commands their role may send. After sending, the button is the progress: amber and pulsing while the command waits for the device to listen, blue when it went out, green with a tick when the device confirmed, red when it failed. A tap on it shows the command with a link to its page under Control, Commands, where every stage and the device's answer stand. "Clear flash" needs the high-impact permission and the hold, and no typed name; during the test phase it works for server admins on marked test devices, as every new command does.

**The risk.** Every setting and command has a class: `safe`, `caution` (costs battery, data or credits), `cut_off` (can make the device unreachable) or `destructive` (erases data or settings). A name nobody classified counts as `cut_off`.

**The gate.** A server is in one of three modes, changed by a server admin on a device's Control card:

| Mode | Who sends what |
| --- | --- |
| Switched off | No setting and none of the new commands leave Protect |
| Test devices only (the default) | Only to devices a server admin marked as downlink test devices, only from server admins, and nothing of class `cut_off` or `destructive` |
| Open to everyone | The action's own permission decides. `cut_off` and `destructive` need a server admin who typed the device's name |

Request status, request position, the GNSS interval, request settings, the Bluetooth address and reset were there before the gate and stay as they were. An automation cannot change a setting or send an expert command. A write over Bluetooth, by a person next to the device, is not judged by the gate.

**The limits.** A device's firmware handles three queued downlinks per receive window, so a fourth is refused. A second change of a setting waits until the first arrived or the queue was cleared. A LoRaWAN record longer than 51 bytes (the lowest EU868 data rate) and a satellite frame longer than 270 bytes are refused.

`POST /devices/{id}/commands/preview` answers what a command would be without sending it: the port and the bytes, the frame as Iridium and Bluetooth carry it, the firmware release whose table was used, the risk and the gate's answer. The dialogs show it under "Show the bytes", so the bytes can be held against the settings app's HEX composer.

### Confirmed by the device

After a setting is written Protect asks the device for the same setting (`cmd_send_single_setting`), on the same route, right behind the write. The answer decides: the same value ends the write as `confirmed_by_device`, another value fails it with both values. The read-back is a second downlink and a second uplink; over Iridium the dialog leaves it off unless a person ticks it, since both cost credits. A command without data is confirmed by the firmware's own answer on port 31 (`F3 02 <cmd_id> <status>`).

One limit to know: an answer to an older request that arrives after the write is read as the answer to the write. Do not ask for a setting and change it in the same minutes.

### What a network tells

Each data source's adapter states what it does with a downlink, and the dialog says it before sending.

| Network | Delivered | A waiting downlink | Protect hears |
| --- | --- | --- | --- |
| ChirpStack | after the device's next uplink | can be seen and cleared | sent, acknowledged, failed |
| KPN ThingPark | after the next uplink | replaced by the next one when the source's `flush_downlinks` is on | sent |
| The Things Stack | after the next uplink | stays | queued, sent, acknowledged, failed |
| Netmore | after the next uplink | can be seen and cleared | queued, sent |
| Loriot | after the next uplink | stays | sent, acknowledged |
| Akenza, CRA IoT | after the next uplink | stays | nothing after accepted |
| Cloudloop (Iridium) | at the device's next satellite session, paid per message | stays | reached the modem |
| Rock7 (Iridium) | at the next satellite session, paid per message | stays | nothing after accepted |

A LoRaWAN device hears a downlink only after its own uplink, so a change can wait as long as the device's send interval.

## Lifecycle

`created`, `encoded`, `submitted`, `accepted_by_network`, `queued`, `scheduled`, `transmitted`, `acknowledged`, `confirmed_by_device`, `failed`, `expired`. A stage the platform cannot observe stays unreached; nothing is invented (architecture 17.4). Every change is a `command_executions` row with its source (user, automation, adapter, device, expiry), and the command has an audit-class processing trace.

`confirmed_by_device` needs an interpreter (decision D51): OpenCollar confirms a status request with the next status uplink, a position request with the next port 2 fix, a reset with a rejoin or a status uplink whose reset reason is a software request, and a request for the stored records with the first flash log message that follows it (port 29). Actions without an interpreter end at the last stage the network reports. Commands with no final state after the action's expiry (24 hours by default) become `expired`: Protect stops waiting, and the command's dialog says until when it waits. The dialog shows the way as four connected steps (made, network, sent, confirmed); a step a network did not report counts as passed when a later one was reached. An expired command is not taken out of the network's queue.

A platform refusal (unknown device, rejected payload) is stored as a failed command with the reason, so the attempt stays in the history.

## Permissions

`devices:control` for operational actions and `devices:control_high_impact` for reset and configuration, both project admin only, judged in the device's current project. A device without a project (inventory, repair) can be controlled by server admins only.

## Automations

An automation action of type `command` sends `action_key` with `parameters` to the event's device, with the automation as actor. It uses the same function as the API, so encoding, routing, lifecycle and trace are identical; a platform outage makes the delivery retry, a refusal fails it.

## API

| Endpoint | Purpose |
| --- | --- |
| `GET /devices/{id}/actions` | Actions with availability and reasons |
| `POST /devices/{id}/commands` | Issue a command (`action_key`, `parameters`, `confirmed`, `typed_name` for a high-risk one) |
| `POST /devices/{id}/commands/preview` | The bytes, the risk and the gate's answer, nothing sent |
| `GET`, `PUT /admin/downlink-gate` | The server's mode and the count of test devices (server admin) |
| `PATCH /devices/{id}` with `downlink_test` | Mark a downlink test device (server admin) |
| `POST /devices/{id}/setting-batches/preview` | What a send of several changes and questions would be: each item with the gate's answer and its bytes, the route, the downlinks and receive windows it takes |
| `POST /devices/{id}/setting-batches` | Send them; Protect feeds them to the device |
| `GET /devices/{id}/setting-batches/current` | The send on its way, or the last one of the past day |
| `POST /devices/{id}/setting-batches/{batch}/withdraw`, `.../resume` | Drop what has not left, or send the rest on after a failed change |
| `GET /devices/{id}/commands` | The device's history |
| `GET /commands/{id}` | Lifecycle timeline |
| `GET /projects/{id}/commands` | Every command of the project, newest first |
| `GET`, `DELETE /devices/{id}/downlink-queue` | The platform's queue, and flush |

Realtime: `command.updated` messages reach the project's WebSocket clients.

## Adding an action to a driver

Declare a `ControlAction` in the driver's `control_actions`: a parameter model, an encoder returning `EncodedCommand(payload, f_port, confirmed)`, and an interpreter when the device answers. An action that changes the device or costs it something is `gated` and names its `risk` (or `risk_of` when it depends on the parameters); `follow_up` names a command Protect sends by itself afterwards; `automation=False` keeps it from automations. Write a golden test for the encoding and one for the interpreter. Document the action in the driver's page.
