"""Public species observations from GBIF (phase 55, decision D491): the species a project
follows, as a map layer and per area. Everything is read live from GBIF's public API and kept a
day in Redis (`shared/biodiversity/cache.py`); nothing is stored. The project's list of taxa is
`settings["gbif_taxa"]`, written through the project update by whoever may change the project.

GBIF not answering never breaks a page: a tile comes back empty, a read answers 424 with the
reason. Observers' names are never passed on; every answer names its datasets and licences, since
most records are CC BY-NC and ask for attribution."""

import asyncio
import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from geoalchemy2.shape import to_shape
from pydantic import BaseModel
from shapely.geometry import box
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from protect_api.deps import ProjectContext, language, require_permission
from protect_api.routers.entities import _project_feature
from protect_api.upstream import UPSTREAM_FAILED
from shared.biodiversity import Taxon, gbif, project_areas, project_taxa, source_on
from shared.biodiversity.cache import cache_key, cached_bytes, cached_json
from shared.config import get_settings
from shared.database import get_session
from shared.logger import get_logger
from shared.models import Feature
from shared.permissions import Permission
from shared.trace import ApplicationError

log = get_logger(__name__)

router = APIRouter(prefix="/projects/{project_id}", tags=["biodiversity"])

#: The longest period one question covers.
MAX_PERIOD = timedelta(days=3660)
#: The period asked when none is named: a year back.
DEFAULT_PERIOD = timedelta(days=365)
#: The farthest from a click records are listed.
MAX_RADIUS_M = 5000.0
#: The most records listed at a click, and the most species listed for an area.
MAX_RECORDS = 50
MAX_SPECIES = 40
#: How many GBIF lookups of names run at once.
LOOKUPS = 8
ATTRIBUTION = "GBIF.org"


class SpeciesHitRead(BaseModel):
    key: int
    name: str
    scientific_name: str
    rank: str
    group: str | None = None
    count: int | None = None


class FollowedTaxonRead(BaseModel):
    """A taxon the project follows, named in the reader's language, with the group the map's
    layer panel sorts it under (`birds`, `mammals`, `plants`, ... or `other`)."""

    key: int
    name: str
    scientific_name: str
    rank: str
    sort: str


class DatasetRead(BaseModel):
    key: str
    title: str
    licence: str
    doi: str | None
    count: int


class SpeciesCountRead(BaseModel):
    key: int
    name: str
    scientific_name: str
    count: int
    red_list: str | None


class AreaSpeciesRead(BaseModel):
    """The followed species seen in an area over a period, with where the records come from."""

    date_from: date
    date_to: date
    total: int
    species: list[SpeciesCountRead]
    datasets: list[DatasetRead]
    attribution: str
    gbif_url: str


class RecordRead(BaseModel):
    key: int
    name: str
    scientific_name: str
    event_date: str | None
    lon: float
    lat: float
    uncertainty_m: float | None
    dataset: str
    licence: str
    red_list: str | None
    url: str


def _enabled() -> None:
    if not get_settings().gbif_api_url.strip():
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "Public observations are switched off on this server"
        )


def _period(date_from: date | None, date_to: date | None) -> tuple[date, date]:
    end = date_to or datetime.now(UTC).date()
    start = date_from or end - DEFAULT_PERIOD
    if start > end:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "`from` is after `to`")
    if end - start > MAX_PERIOD:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "The period is at most ten years"
        )
    return start, end


def _taxa(context: ProjectContext) -> list[Taxon]:
    """The taxa the project's reads are about: its list, or nothing while it has GBIF off."""
    settings = context.project.settings
    return project_taxa(settings) if source_on(settings) else []


def _keys(context: ProjectContext, only: list[int] | None) -> list[int]:
    """The keys of the project's taxa a question is about: all of them, or the ones of `only`
    the project follows (the map's rows per species; a key it does not follow asks nothing)."""
    keys = sorted(t.key for t in _taxa(context))
    return keys if only is None else [k for k in keys if k in set(only)]


async def _areas(session: AsyncSession, context: ProjectContext) -> BaseGeometry | None:
    """The ground the project's map shows observations on: its named zones and geofences as one
    shape, or None when it names none (a deleted feature simply no longer counts)."""
    ids = project_areas(context.project.settings)
    if not ids:
        return None
    geoms = (
        await session.scalars(
            select(Feature.geom).where(
                Feature.project_id == context.project.id, Feature.id.in_(ids)
            )
        )
    ).all()
    shapes = [s for s in map(to_shape, geoms) if s.geom_type in ("Polygon", "MultiPolygon")]
    return unary_union(shapes) if shapes else None


async def _species_card(key: int, lang: str) -> dict[str, Any]:
    """A species' names and red-list code, kept a day: three small reads of GBIF."""

    async def read() -> dict[str, Any]:
        record, name, code = await asyncio.gather(
            gbif.species(key), gbif.species_name(key, lang), gbif.red_list(key)
        )
        scientific = str((record or {}).get("canonicalName") or key)
        return {
            "scientific_name": scientific,
            "name": name or scientific,
            "group": (record or {}).get("class"),
            "sort": gbif.group_of(record),
            "red_list": code,
        }

    card: dict[str, Any] = await cached_json(cache_key("species-v3", key, lang), read)
    return card


async def _cards(keys: list[int], lang: str) -> list[dict[str, Any]]:
    gate = asyncio.Semaphore(LOOKUPS)

    async def one(key: int) -> dict[str, Any]:
        async with gate:
            return await _species_card(key, lang)

    return list(await asyncio.gather(*(one(k) for k in keys)))


async def _datasets(counts: list[tuple[str, int]]) -> list[DatasetRead]:
    async def one(key: str, count: int) -> DatasetRead:
        async def read() -> dict[str, Any]:
            found = await gbif.dataset(key)
            return (
                {"title": found.title, "licence": found.licence, "doi": found.doi}
                if found
                else {"title": key, "licence": "unknown", "doi": None}
            )

        body = await cached_json(cache_key("dataset", key), read)
        return DatasetRead(key=key, count=count, **body)

    return list(await asyncio.gather(*(one(k, c) for k, c in counts[:20])))


@router.get("/biodiversity/species-search", response_model=list[SpeciesHitRead])
async def search_species(
    q: str = Query(min_length=2, max_length=100),
    lang: str = Depends(language),
    context: ProjectContext = Depends(require_permission(Permission.PROJECT_WRITE)),
) -> list[SpeciesHitRead]:
    """Species and groups by a name, for the project's list: Dutch, English or scientific."""
    _enabled()
    try:
        hits = await cached_json(
            cache_key("search-v2", q.strip().lower(), lang),
            lambda: _search(q, lang),
        )
    except ApplicationError as error:
        raise HTTPException(UPSTREAM_FAILED, error.message) from error
    return [SpeciesHitRead(**hit) for hit in hits]


async def _search(q: str, lang: str) -> list[dict[str, Any]]:
    hits = await gbif.species_search(q, lang)
    # a hit GBIF gave no name for in the reader's language (a suggestion on the scientific
    # name carries none) gets the one its species record has
    nameless = [h for h in hits if h.name == h.scientific_name]
    names = await asyncio.gather(*(gbif.species_name(h.key, lang) for h in nameless))
    found = {h.key: name for h, name in zip(nameless, names, strict=True) if name}
    return [
        {
            "key": h.key,
            "name": found.get(h.key, h.name),
            "scientific_name": h.scientific_name,
            "rank": h.rank,
            "group": h.class_name,
        }
        for h in hits
    ]


@router.get("/biodiversity/suggestions", response_model=list[SpeciesHitRead])
async def suggest_species(
    lang: str = Depends(language),
    context: ProjectContext = Depends(require_permission(Permission.PROJECT_WRITE)),
    session: AsyncSession = Depends(get_session),
) -> list[SpeciesHitRead]:
    """The species seen most around the project's features in the last two years, for the list:
    what is there to choose, in the reader's language. Empty when the project has no features."""
    _enabled()
    geoms = (
        await session.scalars(
            select(Feature.geom).where(Feature.project_id == context.project.id).limit(500)
        )
    ).all()
    if not geoms:
        return []
    west, south, east, north = unary_union([to_shape(g) for g in geoms]).bounds
    # a little room around what is drawn, and never a box so small nothing was seen in it
    pad = max(0.02, (east - west) * 0.1, (north - south) * 0.1)
    area = box(west - pad, south - pad, east + pad, north + pad)
    end = datetime.now(UTC).date()
    start = end - timedelta(days=730)
    try:
        seen = await cached_json(
            cache_key("seen", gbif.area_wkt(area), start, end),
            lambda: _seen(gbif.area_wkt(area), start, end),
        )
        cards = await _cards([key for key, _ in seen], lang)
    except ApplicationError as error:
        raise HTTPException(UPSTREAM_FAILED, error.message) from error
    return [
        SpeciesHitRead(
            key=key,
            name=card["name"],
            scientific_name=card["scientific_name"],
            rank="SPECIES",
            group=card["group"],
            count=count,
        )
        for (key, count), card in zip(seen, cards, strict=True)
    ]


async def _seen(wkt: str, start: date, end: date) -> list[list[int]]:
    counts = await gbif.seen_species(wkt, start, end, limit=MAX_SPECIES)
    return [[key, count] for key, count in counts.species]


@router.get("/biodiversity/taxa", response_model=list[FollowedTaxonRead])
async def followed_taxa(
    lang: str = Depends(language),
    context: ProjectContext = Depends(require_permission(Permission.PROJECT_READ)),
) -> list[FollowedTaxonRead]:
    """The taxa the project follows, each with its name in the reader's language and its
    group: the rows of the map's layer panel. GBIF not answering leaves the names as the
    project keeps them, all under `other`, so the rows still show."""
    taxa = _taxa(context)
    cards: list[dict[str, Any]] = [{} for _ in taxa]
    if taxa and get_settings().gbif_api_url.strip():
        try:
            cards = await _cards([t.key for t in taxa], lang)
        except ApplicationError as error:
            log.warning("gbif taxa unavailable", reason=error.message)
    return [
        FollowedTaxonRead(
            key=t.key,
            name=card.get("name") or t.name,
            scientific_name=t.scientific_name,
            rank=t.rank,
            sort=card.get("sort") or "other",
        )
        for t, card in zip(taxa, cards, strict=True)
    ]


@router.get("/biodiversity/tiles/{z}/{x}/{y}.mvt", response_class=Response)
async def observations_tile(
    z: int,
    x: int,
    y: int,
    date_from: date | None = Query(default=None, alias="from"),
    date_to: date | None = Query(default=None, alias="to"),
    taxa: list[int] | None = Query(default=None, max_length=50),
    context: ProjectContext = Depends(require_permission(Permission.PROJECT_READ)),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """GBIF's records of the project's taxa inside the project's named areas as a vector tile
    (layer `occurrence`, a point per cell with its `total`), fetched by this server so GBIF
    does not see who looks where, and kept a day. Empty, and no question to GBIF, when the
    project follows nothing, names no area or the tile lies outside its areas; empty too when
    GBIF does not answer."""
    if not (0 <= z <= 22) or not (0 <= x < 2**z) or not (0 <= y < 2**z):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Tile out of range")
    start, end = _period(date_from, date_to)
    keys = _keys(context, taxa)
    tile = b""
    areas = await _areas(session, context) if keys else None
    if (
        areas is not None
        and get_settings().gbif_api_url.strip()
        and areas.intersects(box(*gbif.tile_bounds(z, x, y)))
    ):
        wkt = gbif.area_wkt(areas)
        try:
            tile = await cached_bytes(
                cache_key("tile", z, x, y, keys, start, end, wkt),
                lambda: gbif.adhoc_tile(z, x, y, keys, start, end, wkt),
            )
        except ApplicationError as error:
            log.warning("gbif tile unavailable", reason=error.message)
    return Response(
        content=tile,
        media_type="application/vnd.mapbox-vector-tile",
        headers={"Cache-Control": "private, max-age=3600"},
    )


@router.get("/biodiversity/near", response_model=list[RecordRead])
async def observations_near(
    lon: float = Query(ge=-180, le=180),
    lat: float = Query(ge=-90, le=90),
    radius_m: float = Query(default=250, gt=0, le=MAX_RADIUS_M),
    date_from: date | None = Query(default=None, alias="from"),
    date_to: date | None = Query(default=None, alias="to"),
    taxa: list[int] | None = Query(default=None, max_length=50),
    lang: str = Depends(language),
    context: ProjectContext = Depends(require_permission(Permission.PROJECT_READ)),
    session: AsyncSession = Depends(get_session),
) -> list[RecordRead]:
    """The records of the project's taxa near a point, inside the project's named areas: what
    a click on the layer lists."""
    _enabled()
    start, end = _period(date_from, date_to)
    keys = _keys(context, taxa)
    areas = await _areas(session, context) if keys else None
    if areas is None:
        return []
    try:
        rows = await cached_json(
            cache_key("near", round(lon, 5), round(lat, 5), radius_m, keys, start, end, areas.wkt),
            lambda: _near(lon, lat, radius_m, keys, start, end, areas),
        )
    except ApplicationError as error:
        raise HTTPException(UPSTREAM_FAILED, error.message) from error
    # the names in the reader's language, as the lists have them: a record carries one name,
    # usually English
    keys = sorted({row["species_key"] for row in rows if row["species_key"]})
    try:
        names = dict(zip(keys, await _cards(keys, lang), strict=True))
    except ApplicationError as error:
        raise HTTPException(UPSTREAM_FAILED, error.message) from error
    return [
        RecordRead(
            **{k: v for k, v in row.items() if k != "species_key"}
            | ({"name": names[row["species_key"]]["name"]} if row["species_key"] in names else {})
        )
        for row in rows
    ]


async def _near(
    lon: float,
    lat: float,
    radius_m: float,
    keys: list[int],
    start: date,
    end: date,
    areas: BaseGeometry,
) -> list[dict[str, Any]]:
    records = await gbif.occurrences_near(
        lon, lat, radius_m, keys, start, end, MAX_RECORDS, within=areas
    )
    return [
        {
            "key": r.key,
            "species_key": r.species_key,
            "name": r.name,
            "scientific_name": r.scientific_name,
            "event_date": r.event_date,
            "lon": r.lon,
            "lat": r.lat,
            "uncertainty_m": r.uncertainty_m,
            "dataset": r.dataset or r.dataset_key,
            "licence": r.licence,
            "red_list": r.red_list,
            "url": r.url,
        }
        for r in records
    ]


@router.get("/features/{feature_id}/species", response_model=AreaSpeciesRead)
async def feature_species(
    feature_id: uuid.UUID,
    date_from: date | None = Query(default=None, alias="from"),
    date_to: date | None = Query(default=None, alias="to"),
    lang: str = Depends(language),
    context: ProjectContext = Depends(require_permission(Permission.PROJECT_READ)),
    session: AsyncSession = Depends(get_session),
) -> AreaSpeciesRead:
    """The followed species seen in an area over a period: a count per species with its
    red-list code, and the datasets with their licences for the attribution."""
    _enabled()
    start, end = _period(date_from, date_to)
    feature = await _project_feature(session, context, feature_id)
    shape = to_shape(feature.geom)
    if shape.geom_type not in ("Polygon", "MultiPolygon"):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Species are counted in an area")
    keys = sorted(t.key for t in _taxa(context))
    wkt = gbif.area_wkt(shape)
    taxa = "&".join(f"taxon_key={k}" for k in keys)
    gbif_url = (
        "https://www.gbif.org/occurrence/search?"
        f"{taxa}&event_date={start.isoformat()},{end.isoformat()}&geometry={wkt}"
    )
    if not keys:
        return AreaSpeciesRead(
            date_from=start,
            date_to=end,
            total=0,
            species=[],
            datasets=[],
            attribution=ATTRIBUTION,
            gbif_url=gbif_url,
        )
    try:
        counts = await cached_json(
            cache_key("counts", wkt, keys, start, end), lambda: _counts(wkt, keys, start, end)
        )
        top = counts["species"][:MAX_SPECIES]
        cards, datasets = await asyncio.gather(
            _cards([key for key, _ in top], lang),
            _datasets([(key, count) for key, count in counts["datasets"]]),
        )
    except ApplicationError as error:
        raise HTTPException(UPSTREAM_FAILED, error.message) from error
    return AreaSpeciesRead(
        date_from=start,
        date_to=end,
        total=counts["total"],
        species=[
            SpeciesCountRead(
                key=key,
                name=card["name"],
                scientific_name=card["scientific_name"],
                count=count,
                red_list=card["red_list"],
            )
            for (key, count), card in zip(top, cards, strict=True)
        ],
        datasets=datasets,
        attribution=ATTRIBUTION,
        gbif_url=gbif_url,
    )


async def _counts(wkt: str, keys: list[int], start: date, end: date) -> dict[str, Any]:
    counts = await gbif.species_counts(wkt, keys, start, end)
    return {
        "total": counts.total,
        "species": [[k, c] for k, c in counts.species],
        "datasets": [[k, c] for k, c in counts.datasets],
    }
