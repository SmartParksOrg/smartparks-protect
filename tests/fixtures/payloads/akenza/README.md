# akenza fixtures

- `uplink_recorded.json`: recorded on dev-protect.smartparks.org on 2026-12-15 11:41 UTC, the first sample of the Smart Parks workspace "Studio Alpino" (an OpenCollar device on Swisscom LPN roaming, device type `opencollar_edge_v6`, the webhook with the runbook's custom payload). The body is as akenza sent it; the DevEUI, the device name and akenza's ids are replaced by made-up ones. It shows what the documentation leaves out: `rawData` carries the frame twice (`payloadHex` and `payload_hex`), `uplinkMetrics.deviceId` is akenza's id, `device` has `tags`, and `uplinkMetrics` has three flags of akenza's own.
- `history.json`: three rows of `POST /v3/devices/{id}/query` (topic `default`) as akenza's database gave them for that workspace on 2026-12-15, newest first: a short position, a status message and a sample with empty data, the three shapes among 8,656 rows. akenza's device id and the correlation ids are replaced; the values are as stored.

The others are built from the documentation:

- `uplink.json`: the body the runbook's custom payload produces (`rawData`, `uplinkMetrics`, `device`, `deviceId`, `akenzaDeviceId`, `topic`, `timestamp`), put together on 2026-12-15 from the template properties docs.akenza.io lists under "Message templating", with the values of the documentation's "LoRaWAN Device uplink event", the local simulator's DevEUI as `device.deviceId` and an OpenCollar port 2 frame as `payloadHex`. `batteryLevel` is `null` the way akenza v2.63.0 sends a property the sample lacks.
- `uplink_decoder_input.json`: the "LoRaWAN Device uplink event" of docs.akenza.io (the input of a device type's uplink script) with the same DevEUI and frame; what a passthrough device type would hand on.
- `assets_list.json`: one page of `POST /v3/assets/list` after the example in the published API collection (docs.api.akenza.io), cut to the fields the adapter reads plus the `loraProperties` keys it must leave alone, with made-up values.
