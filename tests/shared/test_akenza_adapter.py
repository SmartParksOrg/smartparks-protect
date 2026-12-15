"""akenza: the webhook sample, identity by DevEUI (D483), the REST downlink, the device list."""

import json
import uuid
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest

from shared.connectivity.adapters.akenza import (
    AkenzaAdapter,
    AkenzaCommands,
    AkenzaManagement,
    parse_sample,
)
from shared.connectivity.base import AdapterCapabilities, DataSourceContext
from shared.connectivity.registry import ADAPTERS, describe_adapter
from shared.device_drivers.base import lorawan_frame
from shared.enums import ErrorCode, IngestionMethod
from shared.trace import ApplicationError

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "payloads" / "akenza"


def source(config=None, credentials=None) -> DataSourceContext:
    return DataSourceContext(
        id=uuid.uuid4(),
        name="akenza",
        adapter_key="akenza",
        config=config if config is not None else {"workspace_id": "ws1"},
        credentials=credentials if credentials is not None else {"api_key": "k3y"},
        capabilities=AdapterCapabilities(uplink=True, downlink=True),
    )


@pytest.mark.parametrize("name", ["uplink.json", "uplink_decoder_input.json"])
def test_webhook_sample(name):
    body = json.loads((FIXTURES / name).read_text())
    messages = AkenzaAdapter().parse_webhook(source(), body, {})
    assert len(messages) == 1
    m = messages[0]
    assert m.external_id == "70B3D57ED0001234" and m.identity_type == "dev_eui"
    assert (
        m.identity_attributes["akenza_device_id"] == "0000000000000fff"
        and m.identity_attributes["name"] == "Rhino 14 collar"
    )
    assert m.event_type == "uplink" and m.ingestion_method == IngestionMethod.WEBHOOK
    assert m.network_received_at == datetime(2026, 9, 4, 12, 43, 46, 83000, tzinfo=UTC)
    meta = m.provider_metadata
    assert (
        meta["f_port"] == 2
        and meta["f_cnt"] == 4325
        and meta["spreading_factor"] == 7
        and meta["best_rssi"] == -114.0
    )
    frame, port = lorawan_frame(m.payload, meta)
    assert port == 2 and frame is not None and frame[0] == 0xF2 and len(frame) == 32


def test_recorded_sample():
    """The first sample of a real workspace (2026-12-15): a port 4 status message."""
    body = json.loads((FIXTURES / "uplink_recorded.json").read_text())
    m = parse_sample(source(), body)
    assert m.external_id == "70B3D57ED0001234" and m.identity_type == "dev_eui"
    assert m.identity_attributes["akenza_device_id"] == "0000000000000fff"
    assert m.identity_attributes["custom_fields"]["payloadType"] == "opencollar_edge_6"
    meta = m.provider_metadata
    assert meta["f_port"] == 4 and meta["f_cnt"] == 15893 and meta["best_snr"] == -18.0
    frame, port = lorawan_frame(m.payload, meta)
    assert port == 4 and frame == bytes.fromhex("f40e0400710083e47d88761872550000")


def test_workspace_from_the_sample_before_the_config():
    body = json.loads((FIXTURES / "uplink.json").read_text())
    assert parse_sample(source(), body).identity_attributes["workspace_id"] == "0000000000000bbb"
    del body["device"]["workspaceId"]
    assert parse_sample(source(), body).identity_attributes["workspace_id"] == "ws1"


def test_sample_with_the_top_level_ids_alone():
    """A custom payload without `device`: the DevEUI and the akenza id stand at the top."""
    body = json.loads((FIXTURES / "uplink.json").read_text())
    body["device"] = None
    body["deviceId"] = "70b3d57ed0001234"
    m = parse_sample(source(), body)
    assert m.external_id == "70B3D57ED0001234"
    assert m.identity_attributes["akenza_device_id"] == "0000000000000fff"


def test_sample_without_a_frame_or_a_device_is_refused():
    body = json.loads((FIXTURES / "uplink.json").read_text())
    for broken in ({**body, "rawData": None}, {**body, "device": None, "deviceId": None}):
        with pytest.raises(ApplicationError) as excinfo:
            parse_sample(source(), broken)
        assert excinfo.value.code == ErrorCode.PAYLOAD_DECODE_FAILED


def test_decoded_sample_is_refused():
    with pytest.raises(ApplicationError) as excinfo:
        parse_sample(
            source(), {"data": {"temperature": 21.5}, "device": {"id": "x"}, "topic": "climate"}
        )
    assert excinfo.value.code == ErrorCode.PAYLOAD_DECODE_FAILED and excinfo.value.user_actionable


@pytest.mark.asyncio
async def test_downlink_body_and_headers(monkeypatch):
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(200, json={"id": "dl-1"})

    real = httpx.AsyncClient
    monkeypatch.setattr(
        httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(handler), **kw)
    )
    result = await AkenzaCommands(source()).submit(
        "70B3D57ED0001234",
        b"\xa4\x00",
        {
            "f_port": 32,
            "confirmed": True,
            "identity_attributes": {"akenza_device_id": "0000000000000fff"},
        },
    )
    assert result["provider_ref"] == "dl-1" and result["statuses"] == ["accepted_by_network"]
    request = calls[0]
    assert (
        request.url.path == "/v3/devices/0000000000000fff/downlink"
        and request.headers["x-api-key"] == "k3y"
    )
    assert json.loads(request.content) == {
        "raw": True,
        "loraDownlink": {"port": 32, "payloadHex": "a400", "confirmed": True},
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status_code", "code"),
    [
        (401, ErrorCode.CONNECTIVITY_AUTH_FAILED),
        (404, ErrorCode.DEVICE_NOT_FOUND),
        (400, ErrorCode.COMMAND_REJECTED),
        (503, ErrorCode.CONNECTIVITY_UNAVAILABLE),
    ],
)
async def test_downlink_errors(monkeypatch, status_code, code):
    real = httpx.AsyncClient
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kw: real(
            transport=httpx.MockTransport(lambda r: httpx.Response(status_code, text="no")), **kw
        ),
    )
    with pytest.raises(ApplicationError) as excinfo:
        await AkenzaCommands(source()).submit("x", b"\x00", {"f_port": 1})
    assert excinfo.value.code == code


@pytest.mark.asyncio
async def test_missing_api_key():
    with pytest.raises(ApplicationError):
        await AkenzaCommands(source(credentials={})).submit("x", b"\x00", {"f_port": 1})


@pytest.mark.asyncio
async def test_downlink_looks_the_akenza_id_up(monkeypatch):
    """An identity without the attribute (made by hand): the DevEUI gives the akenza id."""
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        if request.method == "GET":
            return httpx.Response(200, json={"id": "0000000000000fff", "deviceId": "70B3"})
        return httpx.Response(200)

    real = httpx.AsyncClient
    monkeypatch.setattr(
        httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(handler), **kw)
    )
    await AkenzaCommands(source()).submit("70B3D57ED0001234", b"\x00", {"f_port": 1})
    assert calls[0].url.path == "/v3/devices/by-device-id"
    assert calls[0].url.params["deviceId"] == "70B3D57ED0001234"
    assert calls[1].url.path == "/v3/devices/0000000000000fff/downlink"


@pytest.mark.asyncio
async def test_device_list(monkeypatch):
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(200, json=json.loads((FIXTURES / "assets_list.json").read_text()))

    real = httpx.AsyncClient
    monkeypatch.setattr(
        httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(handler), **kw)
    )
    listed = await AkenzaManagement(source()).list_devices()
    assert len(calls) == 1 and calls[0].url.path == "/v3/assets/list"
    assert calls[0].headers["x-api-key"] == "k3y"
    assert json.loads(calls[0].content)["workspaceIds"] == ["ws1"]
    # the LoRaWAN device alone, by its DevEUI, and never its keys
    assert [d["external_id"] for d in listed] == ["70B3D57ED0001234"]
    device = listed[0]
    assert device["identity_type"] == "dev_eui" and device["name"] == "Rhino 14 collar"
    assert device["attributes"]["akenza_device_id"] == "0000000000000fff"
    assert device["attributes"]["data_flow"] == "OpenCollar to Protect"
    assert "applicationKey" not in json.dumps(listed)


@pytest.mark.asyncio
async def test_device_list_needs_a_workspace():
    with pytest.raises(ApplicationError) as excinfo:
        await AkenzaManagement(source(config={})).list_devices()
    assert excinfo.value.user_actionable


@pytest.mark.asyncio
async def test_history_oldest_first(monkeypatch):
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(200, json=json.loads((FIXTURES / "history.json").read_text()))

    real = httpx.AsyncClient
    monkeypatch.setattr(
        httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(handler), **kw)
    )
    samples = await AkenzaManagement(source()).list_history(
        "70B3D57ED0001234", {"akenza_device_id": "0000000000000fff"}
    )
    assert len(calls) == 1 and calls[0].url.path == "/v3/devices/0000000000000fff/query"
    assert json.loads(calls[0].content) == {"topic": "default", "limit": 2000, "skip": 0}
    assert [s.time.month for s in samples] == [9, 10, 12]
    assert samples[0].fields == {} and samples[2].fields["h_acc_est"] == 20
    assert samples[2].time == datetime(2026, 12, 15, 14, 0, 31, 43000, tzinfo=UTC)
    assert samples[2].raw["dateStored"] == "2026-12-15T14:00:33.183Z"


def test_registered():
    described = describe_adapter(ADAPTERS["akenza"])
    assert described["push"] is True and described["can_send_commands"] is True
    assert described["can_manage"] is True and described["reads_history"] is True
    assert described["default_capabilities"]["gateway_metadata"] is False
