"""akenza.io (decisions D59 and D483), from docs.akenza.io (webhook output connector, message
templating, uplink event structure, REST API) and the published akenza API collection, read
again on 2026-12-15.

Events: a Webhook output connector on the data flow posts one sample per request to the
source's webhook URL, with the bearer token as a header. akenza documents no default body, so
the connector uses a custom payload built from akenza's template properties:
`{"rawData": {{rawData}}, "uplinkMetrics": {{uplinkMetrics}}, "device": {{device}},
"deviceId": {{deviceId}}, "akenzaDeviceId": {{akenzaDeviceId}}, "topic": {{topic}},
"timestamp": {{timestamp}}}`. `rawData` (`port`, `payloadHex`) is the LoRaWAN frame as akenza
received it, whatever the device type's decoder does with it. The decoder input shape
(`data.port`, `data.payloadHex`) is read as well, for a passthrough device type. Since akenza
v2.63.0 a template property the sample lacks arrives as `null`; a sample without a frame (a
rule's message, a decoded sample alone) is refused with an explanation.

Identity: the DevEUI (`device.deviceId`, or the top-level `deviceId`), as on every other
LoRaWAN source (D483). akenza's own device id (`device.id`, `akenzaDeviceId`) is kept as the
identity attribute `akenza_device_id`, because akenza's API addresses a device by it.

Downlinks: `POST {api_url}/v3/devices/{akenzaDeviceId}/downlink` with the `x-api-key` header
and `{"raw": true, "loraDownlink": {"port", "payloadHex", "confirmed"}}` (the collection's "send
raw LoRa downlink"). The akenza id comes from the identity's attributes, else from
`GET /v3/devices/by-device-id?deviceId=<DevEUI>`. akenza adds the frame to the queue of the
network behind it (LORIOT, TTN, Swisscom, ChirpStack) and reports nothing further.

Devices: `POST {api_url}/v3/assets/list` with the workspace, page by page, gives the LoRaWAN
devices with their DevEUI, akenza id and name. The list also carries the devices' LoRaWAN keys;
they are never copied.

History: `POST {api_url}/v3/devices/{akenzaDeviceId}/query` gives what akenza's database kept
of a device (about three months on the workspace seen on 2026-12-15), newest first, as
`{"timestamp", "data", "topic"}`: the fields the device type's decoder made, without the frame.
The topic `default` is read; `system.network` (joins) is left out (D484).

Config: `api_url` (default `https://api.akenza.io`), `web_url` (default
`https://app.akenza.io`), `workspace_id` (the device list and deep links). Credentials:
`api_key`.
"""

from datetime import datetime
from typing import Any, ClassVar

import httpx

from shared.connectivity.base import (
    AdapterCapabilities,
    DataSourceContext,
    DeliveryProfile,
    EventConnector,
    InboundMessage,
    StoredSample,
)
from shared.connectivity.transports.http import require_object
from shared.enums import AcquisitionChannel, ErrorCode, IngestionMethod
from shared.logger import get_logger
from shared.timeutil import require_aware
from shared.trace import ApplicationError

log = get_logger("adapter.akenza")

DEFAULT_API_URL = "https://api.akenza.io"
DEFAULT_WEB_URL = "https://app.akenza.io"
IDENTITY_TYPE = "dev_eui"
#: Devices per page of the asset list, and the pages read at most (a bound, not a target).
LIST_PAGE_SIZE = 100
LIST_MAX_PAGES = 100
#: Stored samples per page of a device's history, and the pages read at most.
HISTORY_PAGE_SIZE = 2000
HISTORY_MAX_PAGES = 50


def parse_time(value: Any) -> datetime | None:
    if not value:
        return None
    try:
        return require_aware(datetime.fromisoformat(str(value).replace("Z", "+00:00")))
    except ValueError as exc:
        raise ApplicationError(
            code=ErrorCode.TIMESTAMP_INVALID,
            message=f"akenza timestamp {value!r} is not ISO 8601: {exc}",
            component="adapter.akenza",
        ) from exc


def _number(value: Any) -> float | None:
    try:
        return float(value) if value not in (None, "") else None
    except (TypeError, ValueError):
        return None


def _int(value: Any) -> int | None:
    number = _number(value)
    return int(number) if number is not None else None


def _object(sample: dict[str, Any], key: str) -> dict[str, Any]:
    value = sample.get(key)
    return value if isinstance(value, dict) else {}


def _text(value: Any) -> str | None:
    return str(value).strip() or None if isinstance(value, str | int) else None


def parse_sample(source: DataSourceContext, body: Any) -> InboundMessage:
    sample = require_object(body, "akenza")
    raw = _object(sample, "rawData")
    data = _object(sample, "data")
    device = _object(sample, "device")
    metrics = _object(sample, "uplinkMetrics")
    frame = raw if isinstance(raw.get("payloadHex"), str) and raw["payloadHex"] else data
    payload_hex = frame.get("payloadHex")
    if not isinstance(payload_hex, str) or not payload_hex:
        raise ApplicationError(
            code=ErrorCode.PAYLOAD_DECODE_FAILED,
            message=(
                "akenza sample carries no rawData.payloadHex; give the webhook output "
                "connector the custom payload of the runbook, which adds the raw frame"
            ),
            component="adapter.akenza",
            user_actionable=True,
        )
    dev_eui = _text(device.get("deviceId")) or _text(sample.get("deviceId"))
    if dev_eui is None:
        raise ApplicationError(
            code=ErrorCode.PAYLOAD_DECODE_FAILED,
            message=(
                "akenza sample names no device (device.deviceId or deviceId); give the "
                "webhook output connector the custom payload of the runbook"
            ),
            component="adapter.akenza",
            user_actionable=True,
        )
    akenza_id = (
        _text(device.get("id"))
        or _text(sample.get("akenzaDeviceId"))
        or _text(metrics.get("deviceId"))
    )
    port = next(
        (v for v in (frame.get("port"), raw.get("port"), metrics.get("port")) if v is not None),
        None,
    )
    metadata: dict[str, Any] = {
        "akenza_topic": sample.get("topic"),
        "frame_hex": payload_hex,
        "f_port": _int(port),
        "f_cnt": metrics.get("frameCountUp"),
        "f_cnt_down": metrics.get("frameCountDown"),
        "spreading_factor": metrics.get("sf"),
        "best_rssi": _number(metrics.get("rssi")),
        "best_snr": _number(metrics.get("snr")),
        "tx_power": metrics.get("txPower"),
        "gateway_count": metrics.get("numberOfGateways"),
        "esp": metrics.get("esp"),
        "sqi": metrics.get("sqi"),
        "signal_quality": metrics.get("signalQuality"),
        "uplink_id": metrics.get("uplinkId"),
        "latitude": metrics.get("latitude"),
        "longitude": metrics.get("longitude"),
    }
    identity = {
        k: v
        for k, v in {
            "akenza_device_id": akenza_id,
            "name": device.get("name"),
            "description": device.get("description"),
            "custom_fields": device.get("customFields"),
            "workspace_id": device.get("workspaceId") or source.config.get("workspace_id"),
            "data_flow_id": device.get("dataFlowId"),
            "integration_id": device.get("integrationId"),
        }.items()
        if v not in (None, "", {})
    }
    return InboundMessage(
        external_id=dev_eui.upper(),
        event_type="uplink",
        payload=sample,
        acquisition_channel=AcquisitionChannel.LORAWAN,
        ingestion_method=IngestionMethod.WEBHOOK,
        provider_metadata={k: v for k, v in metadata.items() if v is not None},
        network_received_at=parse_time(metrics.get("timestamp") or sample.get("timestamp")),
        identity_type=IDENTITY_TYPE,
        identity_attributes=identity,
    )


def _raise_for(response: httpx.Response, what: str, external_id: str) -> None:
    """akenza's answers as errors a person can act on; nothing below 400 raises."""
    code = response.status_code
    if code in (401, 403):
        raise ApplicationError(
            code=ErrorCode.CONNECTIVITY_AUTH_FAILED,
            message=f"akenza refused the API key for {what} ({code}): {response.text[:200]}",
            component="adapter.akenza",
            user_actionable=True,
        )
    if code == 404:
        raise ApplicationError(
            code=ErrorCode.DEVICE_NOT_FOUND,
            message=f"akenza does not know device {external_id}",
            component="adapter.akenza",
            user_actionable=True,
        )
    if code == 429 or code >= 500:
        raise ApplicationError(
            code=ErrorCode.CONNECTIVITY_UNAVAILABLE,
            message=f"akenza answered {code} on {what}: {response.text[:200]}",
            component="adapter.akenza",
            retryable=True,
        )
    if code >= 400:
        raise ApplicationError(
            code=ErrorCode.COMMAND_REJECTED,
            message=f"akenza rejected {what} ({code}): {response.text[:200]}",
            component="adapter.akenza",
            user_actionable=True,
        )


def _client(source: DataSourceContext) -> httpx.AsyncClient:
    api_key = str(source.credentials.get("api_key") or "")
    if not api_key:
        raise ApplicationError(
            code=ErrorCode.CONNECTIVITY_AUTH_FAILED,
            message="the akenza source has no api_key credential",
            component="adapter.akenza",
            user_actionable=True,
        )
    return httpx.AsyncClient(
        base_url=str(source.config.get("api_url") or DEFAULT_API_URL).rstrip("/"),
        headers={"x-api-key": api_key, "Content-Type": "application/json"},
        timeout=15,
    )


async def _akenza_id(
    client: httpx.AsyncClient, external_id: str, attributes: dict[str, Any]
) -> str:
    """akenza's own id of a device: the identity's attribute, else the lookup by DevEUI."""
    akenza_id = _text(attributes.get("akenza_device_id"))
    if akenza_id is not None:
        return akenza_id
    found = await client.get("/v3/devices/by-device-id", params={"deviceId": external_id})
    _raise_for(found, "the device lookup", external_id)
    parsed: Any = found.json()
    akenza_id = _text(parsed.get("id")) if isinstance(parsed, dict) else None
    if akenza_id is None:
        raise ApplicationError(
            code=ErrorCode.DEVICE_NOT_FOUND,
            message=f"akenza gave no id for device {external_id}",
            component="adapter.akenza",
            user_actionable=True,
        )
    return akenza_id


class AkenzaCommands:
    """Command connector: the akenza REST downlink for a LoRaWAN device."""

    def __init__(self, source: DataSourceContext) -> None:
        self.source = source

    async def submit(
        self, external_id: str, payload: bytes, options: dict[str, Any]
    ) -> dict[str, Any]:
        body = {
            "raw": True,
            "loraDownlink": {
                "port": int(options["f_port"]),
                "payloadHex": payload.hex(),
                "confirmed": bool(options.get("confirmed", False)),
            },
        }
        async with _client(self.source) as client:
            akenza_id = await _akenza_id(
                client, external_id, dict(options.get("identity_attributes") or {})
            )
            response = await client.post(f"/v3/devices/{akenza_id}/downlink", json=body)
        _raise_for(response, "the downlink", external_id)
        try:
            parsed: Any = response.json() if response.content else {}
        except ValueError:
            parsed = response.text[:200]
        reference = None
        if isinstance(parsed, dict):
            reference = parsed.get("id") or parsed.get("downlinkId") or parsed.get("messageId")
        return {
            "provider_ref": str(reference) if reference else None,
            "statuses": ["accepted_by_network"],
            "response": parsed,
        }


class AkenzaManagement:
    """Management connector: the workspace's LoRaWAN devices from the asset list."""

    def __init__(self, source: DataSourceContext) -> None:
        self.source = source
        self.workspace_id = str(source.config.get("workspace_id") or "").strip()

    async def _page(self, client: httpx.AsyncClient, page: int, size: int) -> dict[str, Any]:
        if not self.workspace_id:
            raise ApplicationError(
                code=ErrorCode.CONNECTIVITY_AUTH_FAILED,
                message="the akenza source has no workspace_id; the device list needs it",
                component="adapter.akenza",
                user_actionable=True,
            )
        response = await client.post(
            "/v3/assets/list",
            params={"page": page, "size": size},
            json={
                "workspaceIds": [self.workspace_id],
                "expression": {
                    "operator": "AND",
                    "expressions": [{"field": "type", "predicate": "EQUALS", "values": ["DEVICE"]}],
                },
            },
        )
        _raise_for(response, "the device list", self.workspace_id)
        return require_object(response.json(), "akenza")

    async def list_devices(self) -> list[dict[str, Any]]:
        listed: list[dict[str, Any]] = []
        async with _client(self.source) as client:
            for page in range(LIST_MAX_PAGES):
                body = await self._page(client, page, LIST_PAGE_SIZE)
                content = body.get("content")
                items = (
                    [i for i in content if isinstance(i, dict)] if isinstance(content, list) else []
                )
                for item in items:
                    dev_eui = _text(item.get("deviceId"))
                    # other connectivities (MQTT, HTTP, CoAP) have no DevEUI and no frame
                    if dev_eui is None or item.get("connectivity") not in (None, "LORA"):
                        continue
                    flow = _object(item, "dataFlow")
                    integration = _object(item, "integration")
                    attributes = {
                        k: v
                        for k, v in {
                            "akenza_device_id": _text(item.get("id")),
                            "description": item.get("description"),
                            "workspace_id": item.get("workspaceId") or self.workspace_id,
                            "data_flow_id": item.get("dataFlowId") or flow.get("id"),
                            "data_flow": flow.get("name"),
                            "integration": integration.get("name"),
                            "custom_fields": item.get("customFields"),
                        }.items()
                        if v not in (None, "", {}, [])
                    }
                    listed.append(
                        {
                            "external_id": dev_eui.upper(),
                            "identity_type": IDENTITY_TYPE,
                            "name": item.get("name") or None,
                            "attributes": attributes,
                        }
                    )
                if not items or body.get("last") is not False:
                    break
        return listed

    async def list_history(
        self, external_id: str, attributes: dict[str, Any]
    ) -> list[StoredSample]:
        """What akenza's database kept of one device, oldest first."""
        samples: list[StoredSample] = []
        async with _client(self.source) as client:
            akenza_id = await _akenza_id(client, external_id, attributes)
            for page in range(HISTORY_MAX_PAGES):
                response = await client.post(
                    f"/v3/devices/{akenza_id}/query",
                    json={
                        "topic": "default",
                        "limit": HISTORY_PAGE_SIZE,
                        "skip": page * HISTORY_PAGE_SIZE,
                    },
                )
                _raise_for(response, "the device history", external_id)
                rows: Any = response.json()
                if not isinstance(rows, list):
                    break
                for row in rows:
                    if not isinstance(row, dict):
                        continue
                    time = parse_time(row.get("timestamp"))
                    if time is not None:
                        samples.append(StoredSample(time, _object(row, "data"), row))
                if len(rows) < HISTORY_PAGE_SIZE:
                    break
        return sorted(samples, key=lambda sample: sample.time)

    async def test_connection(self) -> dict[str, Any]:
        async with _client(self.source) as client:
            body = await self._page(client, 0, 1)
        return {"ok": True, "devices": body.get("totalElements")}


class AkenzaAdapter:
    key: ClassVar[str] = "akenza"
    label: ClassVar[str] = "akenza.io"
    push: ClassVar[bool] = True
    reads_history: ClassVar[bool] = True
    acquisition_channel: ClassVar[AcquisitionChannel] = AcquisitionChannel.LORAWAN
    #: What this network tells about a downlink and can do with a waiting one (D444).
    delivery: ClassVar[DeliveryProfile] = DeliveryProfile("next_uplink", False, "no", ())
    default_capabilities: ClassVar[AdapterCapabilities] = AdapterCapabilities(
        uplink=True,
        downlink=True,
        join_events=False,
        downlink_status=False,
        mac_events=False,
        device_management=True,
        gateway_metadata=False,
        gateway_management=False,
        gateway_status=False,
        statistics=False,
    )
    channels: ClassVar[list[dict[str, Any]]] = [
        {
            "key": "http",
            "label": "Webhook output connector",
            "direction": "in",
            "purpose": "The data flow's webhook output posts to the webhook URL",
            "config_keys": [],
            "credential_keys": [],
        },
        {
            "key": "api",
            "label": "akenza API",
            "direction": "out",
            "purpose": "Downlinks and the device list with an organization API key",
            "config_keys": [],
            "optional_keys": ["api_url", "workspace_id"],
            "credential_keys": ["api_key"],
            "capabilities": ["downlink", "device_management"],
        },
    ]
    default_link_templates: ClassVar[dict[str, str]] = {
        "OPEN_DEVICE": "{web_url}/#/{workspace_id}/devices/{akenza_device_id}",
    }
    config_schema: ClassVar[dict[str, Any]] = {
        "type": "object",
        "properties": {
            "api_url": {"type": "string", "default": DEFAULT_API_URL},
            "web_url": {"type": "string", "default": DEFAULT_WEB_URL},
            "workspace_id": {"type": "string", "description": "The device list and deep links"},
        },
    }
    config_example: ClassVar[dict[str, Any]] = {
        "api_url": DEFAULT_API_URL,
        "web_url": DEFAULT_WEB_URL,
        "workspace_id": "",
    }
    credentials_schema: ClassVar[dict[str, str]] = {
        "api_key": "Organization API key (downlinks and the device list)"
    }
    setup_hint: ClassVar[str] = (
        "Add a Webhook output connector on the data flow with the webhook URL, an "
        "Authorization header holding the bearer token and the custom payload of the runbook "
        "(it adds rawData, the frame as received). Devices are identified by their DevEUI."
    )

    def event_connector(self, source: DataSourceContext) -> EventConnector | None:
        return None

    def parse_webhook(
        self, source: DataSourceContext, body: Any, headers: dict[str, str]
    ) -> list[InboundMessage]:
        items = body if isinstance(body, list) else [body]
        return [parse_sample(source, item) for item in items]

    def command_connector(self, source: DataSourceContext) -> AkenzaCommands:
        return AkenzaCommands(source)

    def management_connector(self, source: DataSourceContext) -> AkenzaManagement:
        return AkenzaManagement(source)
