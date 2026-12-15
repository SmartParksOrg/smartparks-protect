# akenza.io

akenza is an IoT platform that sits between LoRaWAN networks (LORIOT, TTN, Swisscom, ChirpStack and others) and applications. Smart Parks Protect receives akenza samples through a Webhook output connector, sends downlinks through the akenza REST API and reads a workspace's device list from it (decisions D59 and D483). The adapter follows the published documentation ([webhook connector](https://docs.akenza.io/device-management/your-data-flow/connectors/streaming/webhook), [message templating](https://docs.akenza.io/reference/message-templating), [uplink event structure](https://docs.akenza.io/device-management/your-data-flow/device-type/device-type/uplink), [API keys](https://docs.akenza.io/device-management/managing-an-organization/api-keys) and the API collection at docs.api.akenza.io), read again on 2026-12-15. Live verification against a workspace is pending and the fixtures are built from the documentation, see `tests/fixtures/payloads/akenza/README.md`.

## Setup

1. Server admin, Data sources, New data source, adapter akenza.io. The response shows the webhook URL and a bearer token once. Put the workspace id in `workspace_id`: the device list needs it.
2. In akenza, Output connectors, add a Webhook: the webhook URL, method POST, content type JSON, a header `Authorization` with value `Bearer <token>`, and "custom payload" on with this body:

    ```
    {
      "rawData": {{rawData}},
      "uplinkMetrics": {{uplinkMetrics}},
      "device": {{device}},
      "deviceId": {{deviceId}},
      "akenzaDeviceId": {{akenzaDeviceId}},
      "topic": {{topic}},
      "timestamp": {{timestamp}}
    }
    ```

    akenza documents no default body, and `rawData` (the port and the frame as received) exists only as a template property, so the custom payload is needed. The device type may be any: `rawData` is the frame before the type's decoder.
3. Attach the connector to every data flow that carries the devices. An output fires once per sample the device type emits; a type that emits several samples per uplink (one per topic) sends the same frame several times, which Protect stores once as data but keeps as several raw messages. Pick one topic on the attachment to avoid that.
4. In akenza, organization Settings, API keys, create a key for the workspace with `asset: read` (the device list). Downlinks need more; akenza documents no table of permissions per call, its own tutorial names the data flow permissions. A key cannot be changed afterwards, only replaced. Store it as the `api_key` credential.
5. On the data source, "Sync devices" reads the workspace's LoRaWAN devices into Needs attention, from where they become devices in one go. Without a key each device appears there with its first uplink.

## Identity

A device is identified by its DevEUI (`device.deviceId` in the sample), as on every other LoRaWAN network, so an OpenCollar device gets its serial from it and is the same device on another network. akenza's own id (`device.id`, 16 hexadecimal characters) is kept as the identity attribute `akenza_device_id`.

## Uplink flow

`rawData.port` and `rawData.payloadHex` form the LoRaWAN frame for the driver. `uplinkMetrics` gives frame counters, RSSI, SNR, spreading factor, transmit power, gateway count, ESP and SQI; akenza passes no list of gateways, so the receptions of an akenza source name no gateway. `uplinkMetrics.timestamp` (the gateway time) is the network receive time. The device name, description and custom fields are merged into the external identity. A property the sample lacks arrives as `null` (akenza v2.63.0) and is read as absent.

## Downlink flow

A command becomes `POST /v3/devices/{akenzaDeviceId}/downlink` with the `x-api-key` header and `{"raw": true, "loraDownlink": {"port", "payloadHex", "confirmed"}}`, the collection's raw LoRa downlink. The akenza id comes from the identity's attributes; an identity that lacks it is looked up first with `GET /v3/devices/by-device-id?deviceId=<DevEUI>`. The command is `accepted_by_network`; akenza exposes no queue or transmission event, so the device's answer confirms a status or position request and other actions end there. akenza allows 10 calls a second.

## Device list

`POST /v3/assets/list` with the workspace, 100 devices a page. Devices of another connectivity (MQTT, HTTP, CoAP) are left out. akenza's list carries each device's LoRaWAN keys; Protect reads the DevEUI, the akenza id, the name, the description, the data flow, the integration and the custom fields, and nothing else.

## History

akenza's database keeps what the devices sent (about three months on the workspace seen on 2026-12-15, a day dropping off every day), as the values the device type's decoder made and without the frame. "Import history" on the data source brings it in for every linked device (decision D484). The decoder runs it: the ring around the health dot turns on every page while it does, with the count on a click, and the page says the result when it ends:

- `POST /v3/devices/{akenzaDeviceId}/query` with the topic `default` gives the stored samples. Joins (topic `system.network`) are left out.
- The OpenCollar driver writes the frame again from the decoded values where that loses nothing: the short position (`fix_timestamp`, `latitude`, `longitude`, `h_acc_est`) and the status message. The frame then goes through the decoder like a live uplink, so the history gives the same positions and measurements a live uplink gives. A sample of another shape is counted as not readable and left in akenza.
- Each imported source event keeps akenza's record as its payload and says `rebuilt_from: decoded_history` in its metadata. It carries no signal values: akenza stores none with the sample.
- A sample whose time Protect already has is left out, so pressing twice and the overlap with the webhook are harmless.
- A device that has had one project gets that assignment moved back to the oldest record the samples give (a fix is a few seconds older than the uplink that carried it), as an uploaded log file does; the same for its only entity.
- Link the devices first: history is read for linked devices only.

## Troubleshooting

- 401 on the webhook: the `Authorization` header on the output connector does not carry the current bearer token.
- `PAYLOAD_DECODE_FAILED` "no rawData.payloadHex": the connector has no custom payload, or the sample is not an uplink (a rule's message).
- `CONNECTIVITY_AUTH_FAILED` on a command or the device list: the API key is wrong, lacks the permission or does not cover the workspace.
- `DEVICE_NOT_FOUND` on a command: akenza does not know the DevEUI in the key's workspaces.
- "Open device in akenza.io" leads nowhere: the path in the web app is not documented; correct the `OPEN_DEVICE` link template on the data source after a look at a device's address in the browser.
