"""Several setting changes and questions in one send (phase 53, decision D457): the preview,
the feed within the firmware's three downlinks per window, a failed change that stops the
rest, sending on, withdrawing, a second send that joins, and who may."""

import uuid
from types import SimpleNamespace

import pytest
from sqlalchemy import select

from shared.control.batches import feed, windows_for
from shared.enums import CommandStatus, Role
from shared.models import Command, SettingBatch
from tests.api.conftest import project_actor
from tests.api.test_downlink_settings import _mark, _world

pytestmark = pytest.mark.asyncio

ITEMS = [
    {"kind": "write", "setting": "status_send_interval", "value": 1800},
    {"kind": "read", "setting": "ublox_send_interval"},
    {"kind": "write", "setting": "ublox_send_interval", "value": 3600},
]


def _url(device, tail=""):
    return f"/api/v1/devices/{device['id']}/setting-batches{tail}"


async def _commands(db, device):
    await db.rollback()
    return (
        await db.scalars(
            select(Command).where(Command.device_id == device["id"]).order_by(Command.created_at)
        )
    ).all()


async def _move(db, device, status, only_waiting=True):
    """The network or the device moved every command that was still under way."""
    for command in await _commands(db, device):
        if command.status in (CommandStatus.QUEUED, CommandStatus.TRANSMITTED) or not only_waiting:
            command.status = status
    await db.commit()


async def _fed(db, device):
    messages = await feed(db, device["id"])
    await db.commit()
    return messages


def test_windows_count_items_that_fit_whole():
    assert windows_for([], True) == 0
    assert windows_for(["read", "read", "read"], True) == 1
    assert windows_for(["read"] * 4, True) == 2
    # a change with its read-back takes two places, and waits rather than split
    assert windows_for(["write", "write"], True) == 2
    assert windows_for(["write", "read", "write"], True) == 2
    assert windows_for(["write", "write", "write"], False) == 1


async def test_a_send_is_previewed_then_fed_within_three_per_window(client, db, monkeypatch):
    admin, _padmin, device, calls = await _world(client, db, monkeypatch)
    await _mark(client, device, admin.headers)
    preview = await client.post(
        _url(device, "/preview"), json={"items": ITEMS}, headers=admin.headers
    )
    assert preview.status_code == 200, preview.text
    body = preview.json()
    assert body["allowed"] is True and body["route"] == "lorawan" and body["read_back"] is True
    assert (body["downlinks"], body["windows"]) == (5, 2)
    assert body["items"][0]["payload_hex"] == "02010408070000" and body["items"][0]["f_port"] == 3
    assert body["items"][0]["risk"] == "caution" and body["table_release"] == "8.0.4"
    assert calls == []

    sent = await client.post(_url(device), json={"items": ITEMS}, headers=admin.headers)
    assert sent.status_code == 201, sent.text
    batch = sent.json()
    # changes go before questions, each in the order given
    assert [(i["kind"], i["setting"]) for i in batch["items"]] == [
        ("write", "status_send_interval"),
        ("write", "ublox_send_interval"),
        ("read", "ublox_send_interval"),
    ]
    # the first change and its read-back fill two of the three places; the second waits whole
    assert [i["state"] for i in batch["items"]] == ["queued", "waiting", "waiting"]
    assert len(calls) == 2 and batch["status"] == "active"

    # nothing moved: a feed releases nothing more
    assert await _fed(db, device) == [] and len(calls) == 2

    # the device heard the two: the next change goes with its read-back, and the question
    # takes the third place
    await _move(db, device, CommandStatus.TRANSMITTED)
    assert len(await _fed(db, device)) == 2
    assert len(calls) == 5
    current = (await client.get(_url(device, "/current"), headers=admin.headers)).json()
    assert [i["state"] for i in current["items"]] == ["sent", "queued", "queued"]
    assert current["status"] == "active"

    # the device answers everything: the batch is done and stays in view
    await _move(db, device, CommandStatus.CONFIRMED_BY_DEVICE)
    await _fed(db, device)
    current = (await client.get(_url(device, "/current"), headers=admin.headers)).json()
    assert current["status"] == "done"
    assert [i["state"] for i in current["items"]] == ["confirmed"] * 3


async def test_a_failed_change_stops_the_rest_until_a_person_decides(client, db, monkeypatch):
    admin, _padmin, device, calls = await _world(client, db, monkeypatch)
    await _mark(client, device, admin.headers)
    writes = [ITEMS[0], ITEMS[2]]
    batch = (await client.post(_url(device), json={"items": writes}, headers=admin.headers)).json()
    first = (await _commands(db, device))[0]
    first.status, first.error_message = CommandStatus.FAILED, "the device reports another value"
    first.result = {"sent_hex": "08070000", "reported_hex": "100e0000"}
    await db.commit()
    assert await _fed(db, device) == []
    current = (await client.get(_url(device, "/current"), headers=admin.headers)).json()
    assert current["status"] == "stopped"
    assert [i["state"] for i in current["items"]] == ["differs", "waiting"]
    assert "another value" in current["items"][0]["detail"]
    assert len(calls) == 2

    # send the rest on: the read-back of the first holds one place, the change takes the
    # other two
    resumed = await client.post(_url(device, f"/{batch['id']}/resume"), headers=admin.headers)
    assert resumed.status_code == 200 and resumed.json()["status"] == "active"
    assert [i["state"] for i in resumed.json()["items"]] == ["differs", "queued"]
    assert len(calls) == 4


async def test_the_rest_is_withdrawn_and_a_second_send_joins(client, db, monkeypatch):
    admin, _padmin, device, calls = await _world(client, db, monkeypatch)
    await _mark(client, device, admin.headers)
    batch = (await client.post(_url(device), json={"items": ITEMS}, headers=admin.headers)).json()
    # a second send while the first is fed joins it; a question that waits is not asked twice
    more = [
        {"kind": "read", "setting": "ublox_send_interval"},
        {"kind": "read", "setting": "ble_adv"},
    ]
    joined = await client.post(_url(device), json={"items": more}, headers=admin.headers)
    assert joined.status_code == 201 and joined.json()["id"] == batch["id"]
    assert [(i["kind"], i["setting"]) for i in joined.json()["items"]][3:] == [("read", "ble_adv")]
    # a change that still waits its turn is not changed again in passing
    twice = await client.post(_url(device), json={"items": [ITEMS[2]]}, headers=admin.headers)
    assert twice.status_code == 422 and "withdraw it first" in twice.text
    assert (await db.scalars(select(SettingBatch).where(SettingBatch.status == "active"))).all()

    withdrawn = await client.post(_url(device, f"/{batch['id']}/withdraw"), headers=admin.headers)
    assert withdrawn.status_code == 200 and withdrawn.json()["status"] == "withdrawn"
    assert [i["state"] for i in withdrawn.json()["items"]] == ["queued"] + ["withdrawn"] * 3
    await _move(db, device, CommandStatus.TRANSMITTED)
    assert await _fed(db, device) == [] and len(calls) == 2


async def test_who_may_send_and_what(client, db, monkeypatch):
    admin, padmin, device, calls = await _world(client, db, monkeypatch)
    one = {"items": [ITEMS[0]]}
    # an unmarked device takes no change during the test phase, and the preview says so
    preview = (await client.post(_url(device, "/preview"), json=one, headers=admin.headers)).json()
    assert preview["allowed"] is False
    assert "downlink test device" in preview["items"][0]["reason"]
    refused = await client.post(_url(device), json=one, headers=admin.headers)
    assert refused.status_code == 422 and "downlink test device" in refused.text
    await _mark(client, device, admin.headers)
    # the project admin waits for the server's switch
    theirs = await client.post(_url(device), json=one, headers=padmin.headers)
    assert theirs.status_code == 422 and "only a server admin" in theirs.text
    # what can cut the device off is refused whole, with the change that does it named
    cut = {"items": [ITEMS[0], {"kind": "write", "setting": "lr_region", "value": 2}]}
    refused = await client.post(_url(device), json=cut, headers=admin.headers)
    assert refused.status_code == 422 and "lr_region" in refused.text
    # a setting the firmware does not have, and one changed twice
    unknown = {"items": [{"kind": "read", "setting": "no_such_setting"}]}
    assert (await client.post(_url(device), json=unknown, headers=admin.headers)).status_code == 422
    double = {"items": [ITEMS[0], ITEMS[0]]}
    assert "twice" in (await client.post(_url(device), json=double, headers=admin.headers)).text
    assert calls == []
    assert (await client.get(_url(device, "/current"), headers=admin.headers)).json() is None

    # a viewer sends nothing and withdraws nothing
    seen = (await client.get(f"/api/v1/devices/{device['id']}", headers=admin.headers)).json()
    project = SimpleNamespace(id=uuid.UUID(seen["project_assignments"][-1]["project_id"]))
    viewer = await project_actor(client, db, project, Role.PROJECT_VIEWER)
    assert (await client.post(_url(device), json=one, headers=viewer.headers)).status_code == 403
    preview = await client.post(_url(device, "/preview"), json=one, headers=viewer.headers)
    assert preview.status_code == 403
    sent = (await client.post(_url(device), json=one, headers=admin.headers)).json()
    withdraw = await client.post(_url(device, f"/{sent['id']}/withdraw"), headers=viewer.headers)
    assert withdraw.status_code == 403
