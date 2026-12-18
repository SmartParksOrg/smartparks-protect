"""Public data through the API (phase 56, decision D493), the sources answered from kept
payloads: a project switches sources on in its settings and unknown ones are refused, every
read is for the ground around its named areas, a second question comes from the cache, a tile
elsewhere asks nothing, a source that is off or has no key says so, and a source that is down
is a 424 or a clear tile."""

import uuid

import httpx
import pytest

from protect_api.routers.public_data import CLEAR_TILE
from shared.biodiversity import AREAS_KEY, gbif
from shared.biodiversity import cache as gbif_cache
from shared.config import get_settings
from shared.enums import Role
from shared.public_data import FIRES, FOREST, PROTECTED, SOURCES_KEY, http
from tests.api.conftest import create_project, project_actor
from tests.shared.test_public_data import Sources, load

pytestmark = pytest.mark.asyncio

#: A tile over Sumatra, where forest alerts are made, and a zone in the middle of it.
TILE = (12, 3208, 2051)
WEST, SOUTH, EAST, NORTH = gbif.tile_bounds(*TILE)
MID = ((WEST + EAST) / 2, (SOUTH + NORTH) / 2)
ZONE = {
    "type": "Polygon",
    "coordinates": [
        [
            [MID[0] - 0.01, MID[1] - 0.01],
            [MID[0] + 0.01, MID[1] - 0.01],
            [MID[0] + 0.01, MID[1] + 0.01],
            [MID[0] - 0.01, MID[1] + 0.01],
            [MID[0] - 0.01, MID[1] - 0.01],
        ]
    ],
}


def answering(monkeypatch: pytest.MonkeyPatch, sources: Sources) -> Sources:
    monkeypatch.setattr(http, "transport", httpx.MockTransport(sources))
    monkeypatch.setattr(http, "RETRY_PAUSE_S", 0.0)
    monkeypatch.setattr(get_settings(), "firms_map_key", "0" * 32)
    monkeypatch.setattr(gbif_cache, "PREFIX", f"protect:gbif:test:{uuid.uuid4().hex}")
    return sources


async def project_with_zone(client, db):
    project = await create_project(db)
    admin = await project_actor(client, db, project, Role.PROJECT_ADMIN)
    viewer = await project_actor(client, db, project, Role.PROJECT_VIEWER)
    base = f"/api/v1/projects/{project.id}"
    zone = await client.post(
        f"{base}/features",
        json={"name": "Hutan", "feature_type": "zone", "geometry": ZONE},
        headers=admin.headers,
    )
    return base, admin, viewer, zone.json()["id"]


async def test_sources_switched_on_and_read_for_the_ground_around_the_areas(
    client, db, monkeypatch
):
    sources = answering(monkeypatch, Sources())
    base, admin, viewer, zone = await project_with_zone(client, db)
    tile = f"{base}/public/forest/tiles/{TILE[0]}/{TILE[1]}/{TILE[2]}.png"

    state = (await client.get(f"{base}/public/sources", headers=viewer.headers)).json()
    assert state["bounds"] is None
    assert [(s["id"], s["available"], s["on"]) for s in state["sources"]] == [
        (FIRES, True, False),
        (FOREST, True, False),
        (PROTECTED, True, False),
    ]
    # off: a clear tile and a plain no, and no source is asked
    assert (await client.get(tile, headers=viewer.headers)).content == CLEAR_TILE
    assert (await client.get(f"{base}/public/fires", headers=viewer.headers)).status_code == 404
    assert sources.asked == []

    unknown = await client.patch(
        base, json={"settings": {SOURCES_KEY: ["weather"]}}, headers=admin.headers
    )
    assert unknown.status_code == 422 and "Unknown public source" in unknown.json()["detail"]
    on = {SOURCES_KEY: [FIRES, FOREST, PROTECTED]}
    # on, but no area named: still nothing to read
    await client.patch(base, json={"settings": on}, headers=admin.headers)
    assert (await client.get(f"{base}/public/fires", headers=viewer.headers)).status_code == 404
    saved = await client.patch(
        base, json={"settings": on | {AREAS_KEY: [zone]}}, headers=admin.headers
    )
    assert saved.status_code == 200, saved.text

    state = (await client.get(f"{base}/public/sources", headers=viewer.headers)).json()
    west, _, east, _ = state["bounds"]
    assert west < MID[0] - 0.09 and east > MID[0] + 0.09  # ten kilometres around the zone
    assert all(s["on"] for s in state["sources"])

    fires = await client.get(f"{base}/public/fires", params={"days": 2}, headers=viewer.headers)
    assert fires.status_code == 200, fires.text
    body = fires.json()
    assert len(body["features"]) == 10 and body["attribution"] == "NASA FIRMS"
    newest = body["features"][0]["properties"]
    assert newest["time"] == "2025-06-06T00:01:00+00:00" and newest["satellite"] == "NOAA-20"
    asked = len(sources.asked)
    await client.get(f"{base}/public/fires", params={"days": 2}, headers=viewer.headers)
    assert len(sources.asked) == asked  # from the cache
    assert (
        await client.get(f"{base}/public/fires", params={"days": 9}, headers=viewer.headers)
    ).status_code == 422

    alerts = await client.get(
        tile, params={"from": "2026-10-01", "to": "2026-12-18"}, headers=viewer.headers
    )
    assert alerts.content == load("forest_tile.png")
    assert alerts.headers["content-type"] == "image/png"
    asked = len(sources.asked)
    far = await client.get(f"{base}/public/forest/tiles/12/100/2051.png", headers=viewer.headers)
    north_of_the_alerts = await client.get(
        f"{base}/public/forest/tiles/12/3208/900.png", headers=viewer.headers
    )
    assert far.content == CLEAR_TILE and north_of_the_alerts.content == CLEAR_TILE
    assert len(sources.asked) == asked
    long = await client.get(
        tile, params={"from": "2010-01-01", "to": "2026-12-18"}, headers=viewer.headers
    )
    assert long.status_code == 422

    areas = await client.get(f"{base}/public/protected", headers=viewer.headers)
    assert areas.status_code == 200, areas.text
    assert areas.json()["features"][0]["properties"]["site_id"] == 333250
    assert "UNEP-WCMC and IUCN" in areas.json()["citation"]

    # one source switched off again: the others stay
    await client.patch(
        base, json={"settings": {SOURCES_KEY: [FIRES], AREAS_KEY: [zone]}}, headers=admin.headers
    )
    assert (await client.get(f"{base}/public/protected", headers=viewer.headers)).status_code == 404
    assert (await client.get(f"{base}/public/fires", headers=viewer.headers)).status_code == 200


async def test_no_key_and_a_source_that_is_down(client, db, monkeypatch):
    sources = answering(monkeypatch, Sources(status=503))
    base, admin, _, zone = await project_with_zone(client, db)
    await client.patch(
        base,
        json={"settings": {SOURCES_KEY: [FIRES, FOREST, PROTECTED], AREAS_KEY: [zone]}},
        headers=admin.headers,
    )
    down = await client.get(f"{base}/public/fires", headers=admin.headers)
    assert down.status_code == 424 and down.json()["detail"] == "NASA FIRMS answered 503"
    tile = await client.get(
        f"{base}/public/forest/tiles/{TILE[0]}/{TILE[1]}/{TILE[2]}.png", headers=admin.headers
    )
    assert tile.status_code == 200 and tile.content == CLEAR_TILE
    areas = await client.get(f"{base}/public/protected", headers=admin.headers)
    assert areas.status_code == 424 and "Protected Planet" in areas.json()["detail"]

    # without a key the fires are not this server's to offer, whatever the project says
    monkeypatch.setattr(get_settings(), "firms_map_key", "")
    asked = len(sources.asked)
    state = (await client.get(f"{base}/public/sources", headers=admin.headers)).json()
    assert (state["sources"][0]["id"], state["sources"][0]["available"]) == (FIRES, False)
    assert (await client.get(f"{base}/public/fires", headers=admin.headers)).status_code == 404
    assert len(sources.asked) == asked
