"""Public data sources (phase 56, decision D493) against kept answers: the fires table read
and a refusal in words told apart from it, the ground around a project's areas, the sources a
project may name, the forest alerts' version and tile, and the protected areas with their page
and citation."""

from __future__ import annotations

from datetime import UTC, date, datetime
from pathlib import Path

import httpx
import pytest
from shapely.geometry import box

from shared.config import get_settings
from shared.public_data import (
    FIRES,
    FOREST,
    SOURCES_KEY,
    check_sources,
    fires,
    forest,
    ground,
    http,
    project_sources,
    protected,
    touches,
)
from shared.trace import ApplicationError

PAYLOADS = Path(__file__).resolve().parents[1] / "fixtures" / "payloads" / "public_data"


def load(name: str) -> bytes:
    return (PAYLOADS / name).read_bytes()


class Sources:
    """The three sources answering from the kept payloads, remembering what they were asked."""

    def __init__(self, fires_body: bytes | None = None, status: int = 200) -> None:
        self.asked: list[httpx.URL] = []
        self.fires_body = fires_body if fires_body is not None else load("firms_area.csv")
        self.status = status

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.asked.append(request.url)
        if self.status != 200:
            return httpx.Response(self.status, text="busy")
        path = request.url.path
        if path.startswith("/api/area/csv/"):
            return httpx.Response(200, content=self.fires_body)
        if path.endswith("/gfw_integrated_alerts/latest"):
            return httpx.Response(
                307, headers={"location": "/dataset/gfw_integrated_alerts/v20261218"}
            )
        if path.endswith(".png"):
            return httpx.Response(200, content=load("forest_tile.png"))
        if path.endswith("/FeatureServer/1/query"):
            return httpx.Response(200, content=load("protected_areas.geojson"))
        if path.endswith("/FeatureServer"):
            return httpx.Response(200, content=load("protected_service.json"))
        return httpx.Response(404, json={})


@pytest.fixture
def sources(monkeypatch: pytest.MonkeyPatch) -> Sources:
    answering = Sources()
    monkeypatch.setattr(http, "transport", httpx.MockTransport(answering))
    monkeypatch.setattr(http, "RETRY_PAUSE_S", 0.0)
    monkeypatch.setattr(get_settings(), "firms_map_key", "0" * 32)
    return answering


def test_a_project_names_known_sources_alone() -> None:
    assert project_sources({SOURCES_KEY: [FOREST, FIRES]}) == [FIRES, FOREST]  # the listed order
    assert project_sources({}) == [] and project_sources(None) == []
    assert check_sources({SOURCES_KEY: ["weather"]}) == "Unknown public source: weather"
    assert check_sources({SOURCES_KEY: "fires"}) is not None
    assert check_sources({SOURCES_KEY: [FIRES]}) is None


def test_the_ground_is_the_areas_with_ten_kilometres_around() -> None:
    west, south, east, north = ground(box(5.60, 51.205, 5.62, 51.215))
    assert south == pytest.approx(51.205 - 10_000 / 110_574, abs=1e-6)
    assert north - south == pytest.approx(0.01 + 2 * 10_000 / 110_574, abs=1e-6)
    # a degree of longitude is shorter this far north, so the margin is more degrees wide
    assert 5.60 - west == pytest.approx(0.1434, abs=0.001) and east - 5.62 == pytest.approx(
        5.60 - west
    )
    assert touches((west, south, east, north), (5.7, 51.2, 5.8, 51.3))
    assert not touches((west, south, east, north), (6.5, 51.2, 6.6, 51.3))
    assert ground(box(179.99, 89.99, 180, 90))[2:] == (180.0, 90.0)


def test_the_fires_table_is_read_with_its_moments_in_utc() -> None:
    found = fires.parse(load("firms_area.csv").decode())
    assert len(found) == 5
    first = found[0]
    assert (first.lon, first.lat) == (29.40531, -16.28359)
    assert first.time == datetime(2025, 6, 6, 0, 1, tzinfo=UTC)  # acq_time "1" is 00:01
    assert first.satellite == "NOAA-20" and first.confidence == "nominal" and first.day is False
    assert first.frp == 1.17
    assert found[3].time == datetime(2025, 6, 4, 6, 31, tzinfo=UTC) and found[3].day is True
    assert found[4].confidence == "low"
    assert fires.parse("latitude,longitude,acq_date,acq_time\n") == []


def test_a_refusal_in_words_is_not_an_empty_table() -> None:
    with pytest.raises(ApplicationError) as refused:
        fires.parse(load("firms_invalid_key.txt").decode())
    assert refused.value.message == "NASA FIRMS refused: Invalid MAP_KEY."
    with pytest.raises(ApplicationError):
        fires.parse("")


@pytest.mark.asyncio
async def test_fires_are_asked_of_both_instruments_for_the_box(sources: Sources) -> None:
    found = await fires.fires_in((5.4567, 51.1, 5.8, 51.3), 9)
    assert len(found) == 10 and found[0].time >= found[-1].time
    paths = sorted(url.path for url in sources.asked)
    key = "0" * 32
    assert paths == [
        f"/api/area/csv/{key}/VIIRS_NOAA20_NRT/5.4567,51.1000,5.8000,51.3000/5",
        f"/api/area/csv/{key}/VIIRS_NOAA21_NRT/5.4567,51.1000,5.8000,51.3000/5",
    ]


@pytest.mark.asyncio
async def test_a_failure_never_names_the_address_with_the_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(http, "transport", httpx.MockTransport(Sources(status=503)))
    monkeypatch.setattr(http, "RETRY_PAUSE_S", 0.0)
    monkeypatch.setattr(get_settings(), "firms_map_key", "secretkey")
    with pytest.raises(ApplicationError) as failed:
        await fires.fires_in((5.4, 51.1, 5.8, 51.3), 1)
    assert failed.value.message == "NASA FIRMS answered 503"
    assert "secretkey" not in str(failed.value) + repr(failed.value.context)


def test_fires_need_a_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "firms_map_key", "")
    assert fires.available() is False
    monkeypatch.setattr(get_settings(), "firms_map_key", "0" * 32)
    assert fires.available() is True


@pytest.mark.asyncio
async def test_forest_alerts_by_the_days_version_and_the_period(sources: Sources) -> None:
    version = await forest.latest_version()
    assert version == "v20261218"
    tile = await forest.tile(version, 12, 3208, 2051, date(2026, 10, 1), date(2026, 12, 18))
    assert tile == load("forest_tile.png") and tile.startswith(b"\x89PNG")
    asked = sources.asked[-1]
    assert asked.path == "/gfw_integrated_alerts/v20261218/dynamic/12/3208/2051.png"
    assert asked.params["render_type"] == "true_color"  # the period filters in this mode alone
    assert (asked.params["start_date"], asked.params["end_date"]) == ("2026-10-01", "2026-12-18")


@pytest.mark.asyncio
async def test_protected_areas_with_their_page_and_the_citation(sources: Sources) -> None:
    answer = await protected.areas_in((5.60, 51.205, 5.62, 51.215))
    area = answer["features"][0]["properties"]
    assert area["site_id"] == 333250 and area["url"] == "https://www.protectedplanet.net/333250"
    assert area["name"].startswith("Het Stamprooierbroek") and area["year"] == 2003
    assert area["country"] == "BEL" and area["conserved"] is False
    assert answer["features"][0]["geometry"]["type"] in ("Polygon", "MultiPolygon")
    asked = sources.asked[-1].params
    assert asked["geometry"] == "5.60000,51.20500,5.62000,51.21500" and asked["f"] == "geojson"
    assert asked["outSR"] == "4326" and asked["spatialRel"] == "esriSpatialRelIntersects"
    assert "Protected Planet" in await protected.citation()
