"""Public observations through the API (phase 55, decision D491), GBIF answered from the
recorded payloads: the project's list of followed species kept in its settings by whoever may
change the project and refused when malformed, the tile, the records at a click and the species
of an area with their datasets and licences, a second question answered from the cache, an
outage as an empty tile and a 424, and a viewer reading what an admin set."""

import uuid

import httpx
import pytest

from shared.biodiversity import AREAS_KEY, OFF_KEY, TAXA_KEY, gbif
from shared.biodiversity import cache as gbif_cache
from shared.enums import Role
from tests.api.conftest import create_project, project_actor
from tests.shared.test_gbif import Gbif, load

pytestmark = pytest.mark.asyncio

ZONE = {
    "type": "Polygon",
    "coordinates": [
        [[5.60, 51.205], [5.62, 51.205], [5.62, 51.215], [5.60, 51.215], [5.60, 51.205]]
    ],
}
WOLF = {"key": 5219173, "name": "Wolf", "scientific_name": "Canis lupus", "rank": "SPECIES"}


@pytest.fixture
def server(monkeypatch: pytest.MonkeyPatch) -> Gbif:
    answering = Gbif()
    monkeypatch.setattr(gbif, "transport", httpx.MockTransport(answering))
    monkeypatch.setattr(gbif, "RETRY_PAUSE_S", 0.0)
    # a cache of its own per test, so one test's answers are not another's
    monkeypatch.setattr(gbif_cache, "PREFIX", f"protect:gbif:test:{uuid.uuid4().hex}")
    return answering


async def test_the_followed_species_a_tile_a_click_and_an_area(client, db, server):
    project = await create_project(db)
    admin = await project_actor(client, db, project, Role.PROJECT_ADMIN)
    viewer = await project_actor(client, db, project, Role.PROJECT_VIEWER)
    base = f"/api/v1/projects/{project.id}"

    # nothing followed: an empty tile, no question to GBIF
    empty = await client.get(f"{base}/biodiversity/tiles/12/2111/1367.mvt", headers=viewer.headers)
    assert empty.status_code == 200 and empty.content == b"" and server.asked == []

    malformed = await client.patch(
        base, json={"settings": {TAXA_KEY: [{"key": "wolf"}]}}, headers=admin.headers
    )
    assert malformed.status_code == 422
    forbidden = await client.patch(
        base, json={"settings": {TAXA_KEY: [WOLF]}}, headers=viewer.headers
    )
    assert forbidden.status_code == 403
    saved = await client.patch(base, json={"settings": {TAXA_KEY: [WOLF]}}, headers=admin.headers)
    assert saved.status_code == 200, saved.text
    assert saved.json()["settings"][TAXA_KEY] == [WOLF]

    # followed, but no area named: still nothing, and still no question
    empty = await client.get(f"{base}/biodiversity/tiles/12/2111/1367.mvt", headers=viewer.headers)
    assert empty.content == b"" and server.asked == []
    zone = await client.post(
        f"{base}/features",
        json={"name": "Kettingdijk", "feature_type": "zone", "geometry": ZONE},
        headers=admin.headers,
    )
    site = await client.post(
        f"{base}/features",
        json={
            "name": "Poel",
            "feature_type": "site",
            "geometry": {"type": "Point", "coordinates": [5.61, 51.21]},
        },
        headers=admin.headers,
    )
    for not_an_area in (site.json()["id"], str(uuid.uuid4())):
        refused = await client.patch(
            base,
            json={"settings": {TAXA_KEY: [WOLF], AREAS_KEY: [not_an_area]}},
            headers=admin.headers,
        )
        assert refused.status_code == 422, refused.text
    named = await client.patch(
        base,
        json={"settings": {TAXA_KEY: [WOLF], AREAS_KEY: [zone.json()["id"]]}},
        headers=admin.headers,
    )
    assert named.status_code == 200, named.text

    tile = await client.get(f"{base}/biodiversity/tiles/12/2111/1367.mvt", headers=viewer.headers)
    assert tile.content == load("adhoc_tile.mvt")
    assert server.asked[-1].params["geometry"].startswith("POLYGON")
    assert tile.headers["content-type"] == "application/vnd.mapbox-vector-tile"
    asked = len(server.asked)
    again = await client.get(f"{base}/biodiversity/tiles/12/2111/1367.mvt", headers=viewer.headers)
    assert again.content == tile.content and len(server.asked) == asked  # from the cache
    assert (
        await client.get(f"{base}/biodiversity/tiles/12/9999/1367.mvt", headers=viewer.headers)
    ).status_code == 404
    # the rows of the layer panel: the followed taxa, each under its group
    rows = await client.get(f"{base}/biodiversity/taxa", headers=viewer.headers)
    assert rows.status_code == 200, rows.text
    assert [(r["key"], r["sort"]) for r in rows.json()] == [(WOLF["key"], "mammals")]
    # the map's rows per species: a tile of some of the followed ones, none of others
    some = await client.get(
        f"{base}/biodiversity/tiles/12/2111/1367.mvt",
        params={"taxa": [WOLF["key"], 212]},
        headers=viewer.headers,
    )
    assert some.content == tile.content
    asked = len(server.asked)
    other = await client.get(
        f"{base}/biodiversity/tiles/12/2111/1367.mvt",
        params={"taxa": [212]},
        headers=viewer.headers,
    )
    assert other.content == b"" and len(server.asked) == asked
    # the project switches GBIF off: the list stays, nothing is shown and nothing is asked
    on = {TAXA_KEY: [WOLF], AREAS_KEY: [zone.json()["id"]]}
    wrong = await client.patch(base, json={"settings": on | {OFF_KEY: "no"}}, headers=admin.headers)
    assert wrong.status_code == 422
    off = await client.patch(base, json={"settings": on | {OFF_KEY: True}}, headers=admin.headers)
    assert off.status_code == 200 and off.json()["settings"][TAXA_KEY] == [WOLF]
    asked = len(server.asked)
    dark = await client.get(
        f"{base}/biodiversity/tiles/12/2111/1367.mvt",
        params={"from": "2020-01-01", "to": "2020-06-01"},
        headers=viewer.headers,
    )
    none = await client.get(f"{base}/biodiversity/taxa", headers=viewer.headers)
    assert dark.content == b"" and none.json() == [] and len(server.asked) == asked
    await client.patch(base, json={"settings": on}, headers=admin.headers)
    # a tile beside the area, and a click outside it: nothing, and GBIF is not asked
    asked = len(server.asked)
    beside = await client.get(f"{base}/biodiversity/tiles/12/2000/1367.mvt", headers=viewer.headers)
    outside = await client.get(
        f"{base}/biodiversity/near", params={"lon": 5.9, "lat": 51.21}, headers=viewer.headers
    )
    assert beside.content == b"" and outside.json() == [] and len(server.asked) == asked

    near = await client.get(
        f"{base}/biodiversity/near", params={"lon": 5.615, "lat": 51.21}, headers=viewer.headers
    )
    assert near.status_code == 200, near.text
    record = near.json()[0]
    assert record["url"].startswith("https://www.gbif.org/occurrence/")
    assert "recordedBy" not in record and "recorded_by" not in record
    far = await client.get(
        f"{base}/biodiversity/near",
        params={"lon": 5.615, "lat": 51.21, "radius_m": 50_000},
        headers=viewer.headers,
    )
    assert far.status_code == 422

    species = await client.get(
        f"{base}/features/{zone.json()['id']}/species",
        params={"from": "2025-12-01", "to": "2026-12-01"},
        headers=viewer.headers,
    )
    assert species.status_code == 200, species.text
    body = species.json()
    assert body["total"] == 75 and len(body["species"]) == 31
    assert body["species"][0]["count"] >= body["species"][-1]["count"]
    assert body["datasets"][0]["licence"] == "CC BY-NC 4.0"
    assert body["datasets"][0]["title"].startswith("Observation.org")
    assert body["attribution"] == "GBIF.org" and "taxon_key=5219173" in body["gbif_url"]
    long = await client.get(
        f"{base}/features/{zone.json()['id']}/species",
        params={"from": "2000-01-01", "to": "2026-12-01"},
        headers=viewer.headers,
    )
    assert long.status_code == 422

    not_an_area = await client.get(
        f"{base}/features/{site.json()['id']}/species", headers=viewer.headers
    )
    assert not_an_area.status_code == 422


async def test_a_name_searched_and_what_was_seen_around_the_project(client, db, server):
    project = await create_project(db)
    admin = await project_actor(client, db, project, Role.PROJECT_ADMIN)
    viewer = await project_actor(client, db, project, Role.PROJECT_VIEWER)
    base = f"/api/v1/projects/{project.id}"
    found = await client.get(
        f"{base}/biodiversity/species-search", params={"q": "everzwijn"}, headers=admin.headers
    )
    assert found.status_code == 200, found.text
    assert any(hit["scientific_name"] == "Sus scrofa" for hit in found.json())
    refused = await client.get(
        f"{base}/biodiversity/species-search", params={"q": "everzwijn"}, headers=viewer.headers
    )
    assert refused.status_code == 403
    # no features yet: nothing to suggest, and GBIF is not asked
    asked = len(server.asked)
    none = await client.get(f"{base}/biodiversity/suggestions", headers=admin.headers)
    assert none.json() == [] and len(server.asked) == asked
    await client.post(
        f"{base}/features",
        json={"name": "Kettingdijk", "feature_type": "zone", "geometry": ZONE},
        headers=admin.headers,
    )
    seen = await client.get(f"{base}/biodiversity/suggestions", headers=admin.headers)
    assert seen.status_code == 200, seen.text
    assert len(seen.json()) == 31 and seen.json()[0]["count"] >= seen.json()[-1]["count"]


async def test_gbif_down_is_an_empty_tile_and_a_plain_reason(client, db, monkeypatch):
    project = await create_project(db)
    admin = await project_actor(client, db, project, Role.PROJECT_ADMIN)
    base = f"/api/v1/projects/{project.id}"
    zone = await client.post(
        f"{base}/features",
        json={"name": "Kettingdijk", "feature_type": "zone", "geometry": ZONE},
        headers=admin.headers,
    )
    await client.patch(
        base,
        json={"settings": {TAXA_KEY: [WOLF], AREAS_KEY: [zone.json()["id"]]}},
        headers=admin.headers,
    )
    monkeypatch.setattr(gbif, "transport", httpx.MockTransport(Gbif(failures=99, status=503)))
    monkeypatch.setattr(gbif, "RETRY_PAUSE_S", 0.0)
    monkeypatch.setattr(gbif_cache, "PREFIX", f"protect:gbif:test:{uuid.uuid4().hex}")
    tile = await client.get(f"{base}/biodiversity/tiles/12/2111/1367.mvt", headers=admin.headers)
    assert tile.status_code == 200 and tile.content == b""
    rows = await client.get(f"{base}/biodiversity/taxa", headers=admin.headers)
    assert [(r["name"], r["sort"]) for r in rows.json()] == [("Wolf", "other")]
    near = await client.get(
        f"{base}/biodiversity/near", params={"lon": 5.615, "lat": 51.21}, headers=admin.headers
    )
    assert near.status_code == 424 and "GBIF answered 503" in near.json()["detail"]
