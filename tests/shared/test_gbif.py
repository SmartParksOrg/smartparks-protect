"""GBIF's public API read for the public observations (phase 55, decision D491), against the
answers recorded on 2026-12-18 (`tests/fixtures/payloads/gbif/`): the requests GBIF is sent, the
parsing, an area as GBIF takes it, a busy answer tried again and an outage said plainly, and
the project's list of taxa."""

import json
from datetime import date
from pathlib import Path

import httpx
import pytest
from shapely.geometry import LineString, Polygon

from shared.biodiversity import TAXA_KEY, check_taxa, gbif, project_taxa
from shared.trace import ApplicationError

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "payloads" / "gbif"
FROM, TO = date(2025, 12, 1), date(2026, 12, 1)


def load(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


class Gbif:
    """GBIF answering from the recorded payloads, remembering what it was asked."""

    def __init__(self, failures: int = 0, status: int = 429) -> None:
        self.asked: list[httpx.URL] = []
        self.failures = failures
        self.status = status

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.asked.append(request.url)
        if self.failures > 0:
            self.failures -= 1
            return httpx.Response(self.status, text="busy")
        path = request.url.path
        if path == "/v1/occurrence/search":
            name = (
                "species_counts.json"
                if request.url.params.get("limit") == "0"
                else "occurrences_near.json"
            )
            return httpx.Response(200, content=load(name))
        if path == "/v1/species/suggest":
            return httpx.Response(200, content=load("species_suggest.json"))
        if path == "/v1/species/search":
            return httpx.Response(200, content=load("species_search_vernacular.json"))
        if path == "/v1/species/5219173/vernacularNames":
            return httpx.Response(200, content=load("species_5219173_vernacular.json"))
        if path == "/v1/species/5219173/iucnRedListCategory":
            return httpx.Response(200, content=load("species_5219173_iucn.json"))
        if path == "/v1/species/5219173":
            return httpx.Response(200, content=load("species_5219173.json"))
        if path.startswith("/v1/dataset/"):
            return httpx.Response(200, content=load("dataset_observation_org.json"))
        if path.startswith("/v2/map/occurrence/adhoc/"):
            return httpx.Response(200, content=load("adhoc_tile.mvt"))
        return httpx.Response(404, json={})


@pytest.fixture
def server(monkeypatch: pytest.MonkeyPatch) -> Gbif:
    answering = Gbif()
    monkeypatch.setattr(gbif, "transport", httpx.MockTransport(answering))
    monkeypatch.setattr(gbif, "RETRY_PAUSE_S", 0.0)
    return answering


@pytest.mark.asyncio
async def test_counts_per_species_and_dataset_in_one_facet_query(server: Gbif) -> None:
    counts = await gbif.species_counts("POLYGON((0 0,1 0,1 1,0 0))", [212, 359], FROM, TO)
    expected = json.loads(load("species_counts.json"))
    assert counts.total == expected["count"] == 75
    assert len(counts.species) == 31 and counts.species[0][1] >= counts.species[-1][1]
    assert counts.datasets[0][0] == "8a863029-f435-446a-821e-275f4f641165"
    asked = server.asked[0]
    assert asked.params.get_list("taxonKey") == ["212", "359"]
    assert asked.params["eventDate"] == "2025-12-01,2026-12-01"
    assert asked.params["limit"] == "0"
    assert asked.params.get_list("facet") == ["speciesKey", "datasetKey"]


@pytest.mark.asyncio
async def test_records_near_a_point_say_what_was_seen_never_who(server: Gbif) -> None:
    records = await gbif.occurrences_near(5.615, 51.21, 1000, [359], FROM, TO, limit=5)
    assert 0 < len(records) <= 5
    first = records[0]
    assert first.url == f"https://www.gbif.org/occurrence/{first.key}"
    assert first.licence in ("CC BY-NC 4.0", "CC BY 4.0", "CC0 1.0")
    assert 5.5 < first.lon < 5.8 and 51.1 < first.lat < 51.3
    assert not hasattr(first, "recorded_by")
    box = server.asked[0].params
    south, north = (float(v) for v in box["decimalLatitude"].split(","))
    assert north - south == pytest.approx(2 * 1000 / 110_574, rel=0.01)


@pytest.mark.asyncio
async def test_a_tile_is_asked_for_every_taxon_and_the_period(server: Gbif) -> None:
    tile = await gbif.adhoc_tile(12, 2111, 1369, [4409131, 5219858], FROM, TO)
    assert tile == load("adhoc_tile.mvt")
    asked = server.asked[0]
    assert asked.path == "/v2/map/occurrence/adhoc/12/2111/1369.mvt"
    assert asked.params.get_list("taxonKey") == ["4409131", "5219858"]
    assert asked.params["srs"] == "EPSG:3857"


@pytest.mark.asyncio
async def test_a_tile_with_nothing_in_it_is_empty_not_a_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """GBIF answers 204 for a map tile without records (seen live on 2026-12-18)."""
    monkeypatch.setattr(gbif, "transport", httpx.MockTransport(lambda request: httpx.Response(204)))
    assert await gbif.adhoc_tile(12, 100, 100, [5219173], FROM, TO) == b""


@pytest.mark.asyncio
async def test_species_by_a_name_and_their_names_and_red_list(server: Gbif) -> None:
    hits = await gbif.species_search("everzwijn", "nl")
    assert hits and all(h.rank in gbif.RANKS for h in hits)
    # the name is searched over everything and within mammals and birds
    searched = [u for u in server.asked if u.path == "/v1/species/search"]
    assert sorted(u.params.get("highertaxonKey", "") for u in searched) == ["", "212", "359"]
    assert any(h.scientific_name == "Sus scrofa" for h in hits)
    assert len({h.key for h in hits}) == len(hits)
    assert await gbif.red_list(5219173) == "LC"
    assert await gbif.species_name(5219173, "en") is not None
    assert (await gbif.species(5219173) or {})["canonicalName"] == "Canis lupus"
    found = await gbif.dataset("8a863029-f435-446a-821e-275f4f641165")
    assert found is not None and found.licence == "CC BY-NC 4.0"
    assert found.title.startswith("Observation.org")


@pytest.mark.asyncio
async def test_a_busy_answer_is_asked_again_and_an_outage_is_said(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(gbif, "RETRY_PAUSE_S", 0.0)
    busy = Gbif(failures=2)
    monkeypatch.setattr(gbif, "transport", httpx.MockTransport(busy))
    assert await gbif.red_list(5219173) == "LC"
    assert len(busy.asked) == 3

    down = Gbif(failures=10, status=503)
    monkeypatch.setattr(gbif, "transport", httpx.MockTransport(down))
    with pytest.raises(ApplicationError, match="GBIF answered 503"):
        await gbif.red_list(5219173)
    assert len(down.asked) == gbif.ATTEMPTS

    refused = Gbif(failures=10, status=400)
    monkeypatch.setattr(gbif, "transport", httpx.MockTransport(refused))
    with pytest.raises(ApplicationError, match="GBIF answered 400"):
        await gbif.red_list(5219173)
    assert len(refused.asked) == 1  # a final word is not asked again


def test_an_area_as_gbif_takes_it() -> None:
    clockwise = Polygon([(0, 0), (0, 1), (1, 1), (1, 0)])
    wkt = gbif.area_wkt(clockwise)
    assert wkt.startswith("POLYGON") and Polygon.from_bounds(0, 0, 1, 1).equals(clockwise)
    from shapely import wkt as reader

    assert reader.loads(wkt).exterior.is_ccw
    # a line is asked as its box, and a shape of thousands of vertices is thinned
    assert gbif.area_wkt(LineString([(0, 0), (2, 1)])).startswith("POLYGON")
    many = Polygon.from_bounds(0, 0, 1, 1).buffer(0.5, quad_segs=400)
    assert len(reader.loads(gbif.area_wkt(many)).exterior.coords) <= gbif.MAX_VERTICES


def test_licences_in_words_and_the_projects_list() -> None:
    assert gbif.licence("http://creativecommons.org/licenses/by-nc/4.0/legalcode") == "CC BY-NC 4.0"
    assert gbif.licence("CC_BY_4_0") == "CC BY 4.0"
    assert gbif.licence("http://creativecommons.org/publicdomain/zero/1.0/legalcode") == "CC0 1.0"
    wolf = {"key": 5219173, "name": "Wolf", "scientific_name": "Canis lupus", "rank": "SPECIES"}
    assert [t.key for t in project_taxa({TAXA_KEY: [wolf]})] == [5219173]
    assert project_taxa({}) == [] and check_taxa(None) is None
    assert check_taxa({TAXA_KEY: [{"key": "wolf"}]}) is not None
    assert check_taxa({TAXA_KEY: [dict(wolf, key=i + 1) for i in range(51)]}) is not None


def test_the_name_most_sources_use_is_the_name() -> None:
    names = [
        {"vernacularName": "C F", "language": "eng"},
        {"vernacularName": "Common Chaffinch", "language": "eng"},
        {"vernacularName": "common chaffinch", "language": "eng"},
        {"vernacularName": "Chaffinch", "language": "eng"},
        {"vernacularName": "vink", "language": "nld"},
        {"vernacularName": "Vink", "language": "nld"},
    ]
    assert gbif._name_in(names, "en") == "Common Chaffinch"
    assert gbif._name_in(names, "nl") == "Vink"
    assert (
        gbif._name_in(names, "de") == "Common Chaffinch"
    )  # English where the language is not kept
    assert gbif._name_in([], "nl") is None


@pytest.mark.asyncio
async def test_a_tile_and_a_click_inside_an_area_alone(server: Gbif) -> None:
    from shapely.geometry import box

    zone = box(5.60, 51.205, 5.62, 51.215)
    west, south, east, north = gbif.tile_bounds(12, 2111, 1367)
    assert west < 5.61 < east and south < 51.21 < north
    await gbif.adhoc_tile(12, 2111, 1367, [359], FROM, TO, gbif.area_wkt(zone))
    assert server.asked[-1].params["geometry"].startswith("POLYGON")
    # a click at the zone's edge asks for the part of its circle that lies inside
    await gbif.occurrences_near(5.62, 51.21, 500, [359], FROM, TO, within=zone)
    asked = server.asked[-1].params
    assert "decimalLatitude" not in asked
    from shapely import wkt

    assert wkt.loads(asked["geometry"]).bounds[2] == pytest.approx(5.62)
    # a click outside it asks nothing
    before = len(server.asked)
    assert await gbif.occurrences_near(5.9, 51.21, 500, [359], FROM, TO, within=zone) == []
    assert len(server.asked) == before


def test_a_species_falls_in_the_group_people_know() -> None:
    assert gbif.group_of(json.loads(load("species_5219173.json"))) == "mammals"
    assert gbif.group_of({"kingdom": "Animalia", "class": "Aves"}) == "birds"
    assert gbif.group_of({"kingdom": "Animalia", "class": "Squamata"}) == "reptiles"
    assert gbif.group_of({"kingdom": "Plantae", "class": "Magnoliopsida"}) == "plants"
    trout = {"kingdom": "Animalia", "phylum": "Chordata", "order": "Salmoniformes"}
    assert gbif.group_of(trout) == "fish"
    assert gbif.group_of({"kingdom": "Animalia", "phylum": "Chordata"}) == "other"
    assert gbif.group_of(None) == "other"
