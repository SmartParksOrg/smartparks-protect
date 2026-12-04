import json
import uuid
from datetime import UTC, datetime
from pathlib import Path

import pytest

from shared.connectivity.adapters.chirpstack import (
    ChirpStackAdapter,
    parse_chirpstack_time,
    parse_event,
)
from shared.connectivity.base import AdapterCapabilities, DataSourceContext
from shared.enums import AcquisitionChannel, IngestionMethod
from shared.trace import ApplicationError

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "payloads" / "chirpstack"
APP = "17c82e96-be03-4f38-aef3-f83d48582d97"


def source(config: dict | None = None) -> DataSourceContext:
    return DataSourceContext(
        id=uuid.uuid4(),
        name="cs",
        adapter_key="chirpstack",
        config=config or {"mqtt_host": "x"},
        credentials={},
        capabilities=AdapterCapabilities(),
    )


def topic(event: str, eui: str = "0101010101010101") -> str:
    return f"application/{APP}/device/{eui}/event/{event}"


def test_nanosecond_time_is_parsed():
    assert parse_chirpstack_time("2022-07-18T09:34:15.775023242+00:00") == datetime(
        2022, 7, 18, 9, 34, 15, 775023, tzinfo=UTC
    )
    assert parse_chirpstack_time("2022-07-18T09:34:15Z") == datetime(
        2022, 7, 18, 9, 34, 15, tzinfo=UTC
    )
    assert parse_chirpstack_time(None) is None


def test_uplink_event():
    message = parse_event(source(), topic("up"), (FIXTURES / "up.json").read_bytes())
    assert message.external_id == "0101010101010101"
    assert message.event_type == "uplink"
    assert message.acquisition_channel == AcquisitionChannel.LORAWAN
    assert message.ingestion_method == IngestionMethod.MQTT
    assert message.network_received_at == datetime(2022, 7, 18, 9, 34, 15, 775023, tzinfo=UTC)
    assert message.provider_metadata["f_port"] == 1 and message.provider_metadata["f_cnt"] == 10
    assert (
        message.provider_metadata["gateway_count"] == 2
        and message.provider_metadata["best_rssi"] == -36
    )
    assert message.provider_metadata["spreading_factor"] == 11
    assert [r.gateway_id for r in message.gateway_receptions] == [
        "0016c001f153a14c",
        "0016c001f153a14d",
    ]
    assert message.gateway_receptions[0].frequency_hz == 867100000
    assert message.identity_attributes["application_id"] == APP
    assert message.identity_attributes["device_name"] == "Test device"
    assert message.payload["data"] == "qg=="


def test_a_mesh_relays_uplink_belongs_to_the_relay():
    """Decision D398: ChirpStack names the border as the gateway of a relayed uplink and the
    relay in the metadata; the reception is the relay's, once, whatever borders forwarded it."""
    raw = (FIXTURES / "up_mesh_relayed_live.json").read_bytes()
    message = parse_event(source(), topic("up"), raw)
    assert message.provider_metadata["gateway_count"] == 1
    assert message.provider_metadata["best_rssi"] == -141
    (reception,) = message.gateway_receptions
    assert reception.gateway_id == "f136fd99"
    assert reception.rssi == -141 and reception.snr == -23.0
    assert reception.attributes["mesh"] == {
        "border_gateway_ids": ["0016c001f1369271", "0016c001f1366ff3"],
        "hop_count": 1,
    }
    # the coordinates on a relayed entry are the border's, never the relay's
    assert "location" not in reception.attributes
    assert reception.attributes["metadata"]["relay_id"] == "f136fd99"

    # a border that also heard the device itself keeps its own reception beside the relay's,
    # and of two paths the shorter one is the hop count
    data = json.loads(raw)
    direct = {k: v for k, v in data["rxInfo"][0].items() if k != "metadata"}
    direct.update(rssi=-97, snr=6.5)
    data["rxInfo"][1]["metadata"]["hop_count"] = "2"
    data["rxInfo"] = [data["rxInfo"][1], data["rxInfo"][0], direct]
    message = parse_event(source(), topic("up"), json.dumps(data).encode())
    assert [(r.gateway_id, r.rssi) for r in message.gateway_receptions] == [
        ("f136fd99", -141),
        ("0016c001f1369271", -97),
    ]
    assert message.gateway_receptions[0].attributes["mesh"]["hop_count"] == 1
    assert message.gateway_receptions[1].attributes["location"]["latitude"] == 52.1
    assert "mesh" not in message.gateway_receptions[1].attributes
    assert message.provider_metadata["gateway_count"] == 2
    assert message.provider_metadata["best_rssi"] == -97


@pytest.mark.parametrize(
    ("fixture", "event_type"),
    [
        ("status", "status"),
        ("join", "join"),
        ("ack", "downlink_ack"),
        ("txack", "downlink_transmitted"),
        ("log", "log"),
    ],
)
def test_other_events_are_normalized(fixture, event_type):
    message = parse_event(source(), topic(fixture), (FIXTURES / f"{fixture}.json").read_bytes())
    assert message.event_type == event_type
    assert message.external_id == "0101010101010101"
    assert message.gateway_receptions == []


def test_bad_payloads():
    with pytest.raises(ApplicationError):
        parse_event(source(), topic("up"), b"nope")
    with pytest.raises(ApplicationError):
        parse_event(source(), topic("up"), b"[1]")


def test_webhook_uses_event_header():
    adapter = ChirpStackAdapter()
    body = json.loads((FIXTURES / "join.json").read_text())
    messages = adapter.parse_webhook(source(), body, {"x-event": "join"})
    assert messages[0].ingestion_method == IngestionMethod.WEBHOOK
    assert messages[0].event_type == "join"
    assert adapter.default_capabilities.downlink is True
    assert "OPEN_DEVICE" in adapter.default_link_templates


def test_gateway_events_and_listing():
    from shared.connectivity.adapters.chirpstack import (
        gateway_updates_from_listing,
        parse_gateway_event,
    )
    from shared.connectivity.base import AdapterCapabilities, DataSourceContext

    source = DataSourceContext(
        id=uuid.uuid4(),
        name="CS",
        adapter_key="chirpstack",
        config={"mqtt_host": "x"},
        credentials={},
        capabilities=AdapterCapabilities(),
    )
    stats = parse_gateway_event(
        source,
        "gateway/aa555a0000000101/event/stats",
        json.dumps(
            {
                "gatewayId": "AA555A0000000101",
                "time": "2026-09-04T09:00:00Z",
                "location": {"latitude": -24.95, "longitude": 31.55, "altitude": 300},
                "rxPacketsReceived": 40,
                "rxPacketsReceivedOk": 39,
                "txPacketsReceived": 2,
                "txPacketsEmitted": 2,
                "metadata": {"region_common_name": "EU868"},
            }
        ).encode(),
    )
    assert stats.external_id is None and stats.event_type == "gateway_stats"
    assert stats.gateway is not None
    assert stats.gateway.gateway_id == "aa555a0000000101"
    assert stats.gateway.stats == {
        "rx_packets": 40,
        "rx_packets_ok": 39,
        "tx_packets": 2,
        "tx_packets_emitted": 2,
    }
    assert stats.gateway.latitude == -24.95 and stats.gateway.altitude_m == 300
    assert stats.gateway.attributes["metadata"] == {"region_common_name": "EU868"}
    conn = parse_gateway_event(
        source,
        "gateway/aa555a0000000101/state/conn",
        b'{"gatewayId": "aa555a0000000101", "state": "OFFLINE"}',
    )
    assert conn.event_type == "gateway_conn" and conn.gateway.status == "offline"
    with pytest.raises(ApplicationError):
        parse_gateway_event(source, "gateway/x/event/stats", b"nope")
    with pytest.raises(ApplicationError):
        parse_gateway_event(source, "gateway//event/stats", b"{}")
    updates = gateway_updates_from_listing(
        [
            {
                "tenantId": "t",
                "gatewayId": "aa555a0000000102",
                "name": "North ridge",
                "description": "mast",
                "location": {"latitude": -24.8, "longitude": 31.4},
                "state": "ONLINE",
                "lastSeenAt": "2026-09-04T09:00:00Z",
            },
            {"name": "no id"},
        ]
    )
    assert len(updates) == 1 and updates[0].name == "North ridge" and updates[0].status == "online"
    assert updates[0].attributes["description"] == "mast" and updates[0].seen_at is not None
    from shared.connectivity.adapters.chirpstack import gateway_updates_from_relays

    relays = gateway_updates_from_relays(
        [
            {
                "tenantId": "t",
                "relayId": "F1366FF3",
                "name": "f1366ff3",
                "state": "ONLINE",
                "lastSeenAt": "2026-09-16T17:27:17Z",
                "regionConfigId": "eu868",
            },
            {
                "relayId": "f1369a27",
                "name": "Hill relay",
                "description": "solar",
                "state": "OFFLINE",
            },
            {"name": "no id"},
        ]
    )
    assert [r.gateway_id for r in relays] == ["f1366ff3", "f1369a27"]
    assert relays[0].name is None and relays[0].attributes["kind"] == "relay"
    assert relays[0].seen_at is not None and relays[0].status == "online"
    assert relays[1].name == "Hill relay" and relays[1].attributes["description"] == "solar"
    assert relays[1].status == "offline" and relays[1].latitude is None


def test_merge_endpoints_keeps_other_urls_and_replaces_our_old_token():
    from shared.connectivity.adapters.chirpstack import endpoint_state, merge_endpoints

    ours = "https://p.example/api/v1/ingest/http/S?token=new"
    assert merge_endpoints(None, ours) == (ours, "connected")
    assert merge_endpoints("", ours) == (ours, "connected")
    assert merge_endpoints("https://a.example/x", ours) == (
        f"https://a.example/x,{ours}",
        "connected",
    )
    assert merge_endpoints(f"https://a.example/x, {ours}", ours) == (
        f"https://a.example/x,{ours}",
        "already",
    )
    assert merge_endpoints(
        "https://p.example/api/v1/ingest/http/S?token=old,https://a.example/x", ours
    ) == (f"{ours},https://a.example/x", "updated")
    base = "https://p.example/api/v1/ingest/http/S"
    assert endpoint_state(None, base) == "none"
    assert endpoint_state("https://a.example/x", base) == "other"
    assert endpoint_state(f"https://a.example/x,{ours}", base) == "connected"
    assert endpoint_state(base, base) == "connected"  # a hand-made one with the header
    # with the token that counts: the same token is connected, another one is stale, since
    # the platform then posts and every message is refused (Tim, 2026-12-04)
    assert endpoint_state(f"https://a.example/x,{ours}", base, ours) == "connected"
    assert endpoint_state(f"{base}?token=old,https://a.example/x", base, ours) == "stale"
    assert endpoint_state(base, base, ours) == "connected"  # the header cannot be read back
    assert endpoint_state("https://a.example/x", base, ours) == "other"


def test_webhook_token_in_query_passes_even_next_to_a_stale_header():
    from shared.connectivity.transports.http import hash_token, webhook_authenticated

    stored = hash_token("new")
    good_header = {"authorization": "Bearer new"}
    stale_header = {"authorization": "Bearer old"}
    assert webhook_authenticated(good_header, {}, stored, token_in_query=False)
    assert not webhook_authenticated(stale_header, {"token": "new"}, stored, token_in_query=False)
    assert webhook_authenticated(stale_header, {"token": "new"}, stored, token_in_query=True)
    assert webhook_authenticated({}, {"token": "new"}, stored, token_in_query=True)
    assert not webhook_authenticated({}, {"token": "old"}, stored, token_in_query=True)
    assert not webhook_authenticated({}, {}, stored, token_in_query=True)


def test_uplink_names_the_identity_after_the_platform():
    """The device name from the uplink is the identity's `name`, so Needs attention shows it
    and a bulk create names the device after it (decision D96)."""
    import json
    from pathlib import Path

    from shared.connectivity.adapters.chirpstack import parse_event
    from shared.connectivity.base import AdapterCapabilities, DataSourceContext

    payload = Path("tests/fixtures/payloads/chirpstack/up.json").read_bytes()
    source = DataSourceContext(
        id=uuid.uuid4(),
        name="cs",
        adapter_key="chirpstack",
        config={},
        credentials={},
        capabilities=AdapterCapabilities(uplink=True),
    )
    message = parse_event(source, "application/a/device/0016c001f01a124a/event/up", payload)
    expected = json.loads(payload)["deviceInfo"]["deviceName"]
    assert message.identity_attributes["name"] == expected
    assert message.identity_attributes["device_name"] == expected
