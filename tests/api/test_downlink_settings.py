"""A setting and a command as downlinks through the API (phase 52): the test device mark, the
preview with its bytes, the write with its read-back, the gate's refusals and the server's
switch."""

import pytest
from sqlalchemy import select

from shared.connectivity.adapters.chirpstack import ChirpStackCommands
from shared.enums import Role
from shared.models import Command, DeviceSetting
from tests.api.conftest import project_actor
from tests.api.test_control_api import _opencollar
from tests.api.test_network_and_map import _setup

pytestmark = pytest.mark.asyncio

WRITE = {"setting": "status_send_interval", "value": 1800}


async def _world(client, db, monkeypatch, firmware="8.0.3"):
    admin, project, _entity, _source, device, _ = await _setup(client, db)
    device_type, _ = await _opencollar(client, db, device)
    patched = await client.patch(
        f"/api/v1/devices/{device['id']}",
        json={"device_type_id": str(device_type.id), "firmware_version": firmware},
        headers=admin.headers,
    )
    assert patched.status_code == 200, patched.text
    calls: list[tuple[str, bytes, dict]] = []

    async def submit(self, external_id, payload, options):
        calls.append((external_id, payload, options))
        return {"provider_ref": f"q-{len(calls)}", "statuses": ["accepted_by_network", "queued"]}

    monkeypatch.setattr(ChirpStackCommands, "submit", submit)
    padmin = await project_actor(client, db, project, Role.PROJECT_ADMIN)
    return admin, padmin, device, calls


async def _send(client, device, headers, action="SET_SETTING", parameters=None, **extra):
    return await client.post(
        f"/api/v1/devices/{device['id']}/commands",
        json={"action_key": action, "parameters": parameters or {}, "confirmed": True, **extra},
        headers=headers,
    )


async def _mark(client, device, headers, on=True):
    return await client.patch(
        f"/api/v1/devices/{device['id']}", json={"downlink_test": on}, headers=headers
    )


async def test_an_unmarked_device_takes_no_write(client, db, monkeypatch):
    admin, padmin, device, calls = await _world(client, db, monkeypatch)
    gate = (await client.get("/api/v1/admin/downlink-gate", headers=admin.headers)).json()
    assert gate["mode"] == "test"
    actions = {
        a["key"]: a
        for a in (
            await client.get(f"/api/v1/devices/{device['id']}/actions", headers=admin.headers)
        ).json()
    }
    assert actions["SET_SETTING"]["available"] is False
    assert "downlink test device" in actions["SET_SETTING"]["reason"]
    assert actions["REQUEST_STATUS"]["available"] is True
    assert actions["JOIN"]["gated"] and actions["JOIN"]["curated"] and actions["JOIN"]["risk"]
    refused = await _send(client, device, admin.headers, parameters=WRITE)
    assert refused.status_code == 201 and refused.json()["status"] == "failed"
    assert "downlink test device" in refused.json()["error_message"]
    assert calls == []
    # nothing was sent, so nothing is known as sent
    assert (
        await db.scalar(select(DeviceSetting).where(DeviceSetting.device_id == device["id"]))
    ) is None
    assert (await _mark(client, device, padmin.headers)).status_code == 403
    assert (
        await client.get("/api/v1/admin/downlink-gate", headers=padmin.headers)
    ).status_code == 403


async def test_a_marked_device_is_written_and_asked_back(client, db, monkeypatch):
    admin, padmin, device, calls = await _world(client, db, monkeypatch)
    marked = await _mark(client, device, admin.headers)
    assert marked.status_code == 200 and marked.json()["downlink_test"] is True
    gate = (await client.get("/api/v1/admin/downlink-gate", headers=admin.headers)).json()
    assert gate["test_devices"] >= 1

    preview = (
        await client.post(
            f"/api/v1/devices/{device['id']}/commands/preview",
            json={"action_key": "SET_SETTING", "parameters": WRITE},
            headers=admin.headers,
        )
    ).json()
    assert preview["allowed"] is True and preview["reason"] is None
    assert (preview["f_port"], preview["payload_hex"]) == (3, "02010408070000")
    assert preview["frame_hex"] == "0302010408070000"
    assert preview["table_release"] == "8.0.4" and preview["risk"] == "caution"
    assert preview["route"] == "lorawan" and preview["waiting"] == 0
    assert calls == []

    sent = await _send(client, device, admin.headers, parameters=WRITE)
    assert sent.status_code == 201 and sent.json()["status"] == "queued", sent.text
    assert [c[1].hex() for c in calls] == ["02010408070000", "a8020201"]
    assert [c[2]["f_port"] for c in calls] == [3, 32]
    commands = (
        await db.scalars(
            select(Command).where(Command.device_id == device["id"]).order_by(Command.created_at)
        )
    ).all()
    assert [c.action_key for c in commands] == ["SET_SETTING", "REQUEST_SETTING"]
    assert commands[1].follows_command_id == commands[0].id
    row = await db.scalar(select(DeviceSetting).where(DeviceSetting.device_id == device["id"]))
    assert row is not None and row.status == "sent" and row.raw_hex == "08070000"

    # the project admin waits for the server's switch
    theirs = await _send(client, device, padmin.headers, parameters=WRITE)
    assert theirs.json()["status"] == "failed"
    assert "only a server admin" in theirs.json()["error_message"]
    # a second change of the same setting waits for the first
    again = await _send(client, device, admin.headers, parameters=WRITE)
    assert "still waiting" in again.json()["error_message"]
    # what can cut the device off stays on the desk during the test phase
    cut = await _send(
        client,
        device,
        admin.headers,
        parameters={"setting": "lr_region", "value": 2},
        typed_name=device["name"],
    )
    assert cut.json()["status"] == "failed" and "test phase" in cut.json()["error_message"]
    # the whole table is not asked for without a yes
    unconfirmed = await client.post(
        f"/api/v1/devices/{device['id']}/commands",
        json={"action_key": "REQUEST_SETTINGS", "parameters": {}},
        headers=admin.headers,
    )
    assert unconfirmed.status_code == 409 and "confirmation" in unconfirmed.text
    # the firmware handles three at a time: the write, its read-back and one more
    third = await _send(client, device, admin.headers, action="REQUEST_VALUES")
    assert third.json()["status"] == "queued"
    fourth = await _send(client, device, admin.headers, action="REQUEST_FLASH_STATUS")
    assert "handles 3 at a time" in fourth.json()["error_message"]
    assert len(calls) == 3


async def test_without_a_read_back_one_downlink_leaves(client, db, monkeypatch):
    admin, _padmin, device, calls = await _world(client, db, monkeypatch)
    await _mark(client, device, admin.headers)
    sent = await _send(client, device, admin.headers, parameters={**WRITE, "read_back": False})
    assert sent.json()["status"] == "queued" and len(calls) == 1


async def test_a_firmware_without_a_table_gets_no_write(client, db, monkeypatch):
    admin, _padmin, device, calls = await _world(client, db, monkeypatch, firmware="9.1.0")
    await _mark(client, device, admin.headers)
    preview = (
        await client.post(
            f"/api/v1/devices/{device['id']}/commands/preview",
            json={"action_key": "SET_SETTING", "parameters": WRITE},
            headers=admin.headers,
        )
    ).json()
    assert preview["allowed"] is False and "no settings table for firmware 9.1" in preview["reason"]
    refused = await _send(client, device, admin.headers, parameters=WRITE)
    assert refused.json()["status"] == "failed" and calls == []
    out_of_range = await _send(
        client, device, admin.headers, parameters={"setting": "no_such_setting", "value": 1}
    )
    assert out_of_range.json()["status"] == "failed"


async def test_the_switch_opens_and_closes_it(client, db, monkeypatch):
    admin, padmin, device, calls = await _world(client, db, monkeypatch)
    put = await client.put(
        "/api/v1/admin/downlink-gate", json={"mode": "everyone"}, headers=admin.headers
    )
    assert put.status_code == 200 and put.json()["mode"] == "everyone"
    try:
        # an unmarked device, a project admin: the action's own permission decides now
        sent = await _send(client, device, padmin.headers, parameters={**WRITE, "read_back": False})
        assert sent.json()["status"] == "queued", sent.text
        expert = await _send(
            client,
            device,
            padmin.headers,
            action="SEND_COMMAND",
            parameters={"command": "cmd_reset_gps"},
        )
        assert "only a server admin" in expert.json()["error_message"]
        risky = {"setting": "lr_region", "value": 2, "read_back": False}
        assert (
            "only a server admin"
            in (await _send(client, device, padmin.headers, parameters=risky)).json()[
                "error_message"
            ]
        )
        untyped = await _send(client, device, admin.headers, parameters=risky)
        assert "type the device's name" in untyped.json()["error_message"]
        typed = await _send(
            client, device, admin.headers, parameters=risky, typed_name=device["name"]
        )
        assert typed.json()["status"] == "queued"
        assert calls[-1][1].hex() == "05030102"

        await client.put("/api/v1/admin/downlink-gate", json={"mode": "off"}, headers=admin.headers)
        closed = await _send(
            client,
            device,
            admin.headers,
            parameters={"setting": "ublox_send_interval", "value": 600},
        )
        assert "switched off" in closed.json()["error_message"]
        # the actions of before the gate still go
        status = await _send(client, device, admin.headers, action="REQUEST_STATUS")
        assert status.json()["status"] == "queued"
    finally:
        await client.put(
            "/api/v1/admin/downlink-gate", json={"mode": "test"}, headers=admin.headers
        )
    bad = await client.put(
        "/api/v1/admin/downlink-gate", json={"mode": "maybe"}, headers=admin.headers
    )
    assert bad.status_code == 422


async def test_routes_say_what_the_network_reports(client, db, monkeypatch):
    admin, _padmin, device, _calls = await _world(client, db, monkeypatch)
    routes = (
        await client.get(f"/api/v1/devices/{device['id']}/routes", headers=admin.headers)
    ).json()
    profile = routes[0]["profile"]
    assert profile["delivered"] == "next_uplink" and profile["queue_visible"] is True
    assert profile["flush"] == "yes" and "acknowledged" in profile["reports"]
    assert profile["paid"] is False


async def test_the_maps_commands_follow_the_firmware_and_the_hold(client, db, monkeypatch):
    """The quick commands of the live map (decision D463): offered by firmware, sent at a
    tap, and what cannot be undone only with the yes a hold gives."""
    admin, padmin, device, calls = await _world(client, db, monkeypatch, firmware="7.2.0")
    await _mark(client, device, admin.headers)

    async def offered(headers):
        actions = (
            await client.get(f"/api/v1/devices/{device['id']}/actions", headers=headers)
        ).json()
        return {a["key"]: a for a in actions if a["quick"]}

    quick = await offered(admin.headers)
    assert [
        a["quick"]["label"] for a in sorted(quick.values(), key=lambda a: a["quick"]["order"])
    ] == [
        "New fix",
        "Last position",
        "New logs",
        "All logs",
        "Reset GPS",
        "Clear flash",
        "Reset device",
    ]
    # firmware 7.2 has no way to ask for the unconfirmed records alone
    assert quick["REQUEST_NEW_LOGS"]["available"] is False
    assert "7.2.0 does not have" in quick["REQUEST_NEW_LOGS"]["reason"]
    assert quick["REQUEST_ALL_LOGS"]["available"] is True
    assert quick["CLEAR_FLASH"]["quick"]["tone"] == "danger"

    sent = await _send(client, device, admin.headers, action="RESET_GPS")
    assert sent.json()["status"] == "queued" and calls[-1][1].hex() == "a600"
    # what cannot be undone is refused without the yes, and goes with it, name untyped
    bare = await client.post(
        f"/api/v1/devices/{device['id']}/commands",
        json={"action_key": "CLEAR_FLASH", "parameters": {}},
        headers=admin.headers,
    )
    assert bare.status_code == 409
    cleared = await _send(client, device, admin.headers, action="CLEAR_FLASH")
    assert cleared.json()["status"] == "queued", cleared.text
    assert calls[-1][1].hex() == "ba00"
    # the project admin sees the tiles, and the test phase still keeps them from sending
    theirs = await offered(padmin.headers)
    assert theirs["CLEAR_FLASH"]["available"] is False
    refused = await _send(client, device, padmin.headers, action="RESET_GPS")
    assert refused.json()["status"] == "failed"
