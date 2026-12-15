# akenza fixtures

None of these is a recorded sample yet. Recorded samples from an akenza workspace replace them; keep the origin here.

- `uplink.json`: the body the runbook's custom payload produces (`rawData`, `uplinkMetrics`, `device`, `deviceId`, `akenzaDeviceId`, `topic`, `timestamp`), put together on 2026-12-15 from the template properties docs.akenza.io lists under "Message templating", with the values of the documentation's "LoRaWAN Device uplink event", the local simulator's DevEUI as `device.deviceId` and an OpenCollar port 2 frame as `payloadHex`. `batteryLevel` is `null` the way akenza v2.63.0 sends a property the sample lacks.
- `uplink_decoder_input.json`: the "LoRaWAN Device uplink event" of docs.akenza.io (the input of a device type's uplink script) with the same DevEUI and frame; what a passthrough device type would hand on.
- `assets_list.json`: one page of `POST /v3/assets/list` after the example in the published API collection (docs.api.akenza.io), cut to the fields the adapter reads plus the `loraProperties` keys it must leave alone, with made-up values.
