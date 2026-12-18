"""The calls to GBIF's public API (phase 55, decision D491): species by name, counts per species
in an area and a period, the records near a point, a map tile of a list of taxa, a dataset's
title and licence. No account is needed; every call carries a plain User-Agent and nothing of the
person asking. Observers' names, which GBIF records carry, are never read out.

GBIF answers a burst with 429 and a busy moment with a 5xx, so a call is made again after a
pause; its final word (a 400 on a bad query, a 404) is not repeated. Read live on 2026-12-18:
`/v1/occurrence/search` (300 records a page at most, facets with `limit=0`),
`/v1/species/search` and `/v1/species/suggest`, `/v1/species/{key}/vernacularNames` and
`/iucnRedListCategory`, `/v1/dataset/{key}`, and `/v2/map/occurrence/adhoc/{z}/{x}/{y}.mvt`
(several `taxonKey`, `eventDate=from,to`; layer `occurrence`, points with `total`). The fixtures
under `tests/fixtures/payloads/gbif/` are those answers.
"""

from __future__ import annotations

import asyncio
import math
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import date
from typing import Any

import httpx
from shapely.geometry import MultiPolygon, Polygon, box
from shapely.geometry.base import BaseGeometry
from shapely.geometry.polygon import orient
from shapely.ops import unary_union

from shared.config import get_settings
from shared.enums import ErrorCode
from shared.trace import ApplicationError
from shared.version import __version__

TIMEOUT_S = 20
USER_AGENT = f"SmartParksProtect/{__version__} (public observations)"
COMPONENT = "gbif"
ATTEMPTS = 3
RETRY_PAUSE_S = 1.5
RETRYABLE_STATUS = (429, 500, 502, 503, 504)
#: GBIF's backbone taxonomy, the one list of species every record is matched to.
BACKBONE = "d7dddbf4-2cf0-4f39-9b2a-bb099caae36c"
#: The ranks a project may follow: a species, or a group a ranger names.
RANKS = ("SPECIES", "GENUS", "FAMILY", "ORDER", "CLASS")
#: The most vertices of an area sent to GBIF: a query string, not a survey.
MAX_VERTICES = 200
#: GBIF's language codes for the interface's languages.
LANGUAGES = {"nl": "nld", "en": "eng"}

#: Set by tests to answer from recorded payloads instead of the network.
transport: httpx.AsyncBaseTransport | None = None


async def _get(path: str, params: Sequence[tuple[str, str]] = ()) -> httpx.Response:
    """One GET to GBIF, made again on a busy answer; an `ApplicationError` saying why there is
    no answer. A 404 comes back as the response, for the caller to read as "none"."""
    url = f"{get_settings().gbif_api_url.rstrip('/')}{path}"
    async with httpx.AsyncClient(timeout=TIMEOUT_S, transport=transport) as client:
        for attempt in range(ATTEMPTS):
            try:
                response = await client.get(
                    url, params=list(params), headers={"User-Agent": USER_AGENT}
                )
            except httpx.HTTPError as error:
                if attempt == ATTEMPTS - 1:
                    raise ApplicationError(
                        code=ErrorCode.CONNECTIVITY_UNAVAILABLE,
                        message=f"GBIF did not answer: {error.__class__.__name__}",
                        component=COMPONENT,
                        retryable=True,
                    ) from error
            else:
                # 204 is GBIF's answer for a map tile with nothing in it
                if response.status_code in (200, 204, 404):
                    return response
                if response.status_code not in RETRYABLE_STATUS or attempt == ATTEMPTS - 1:
                    raise ApplicationError(
                        code=ErrorCode.CONNECTIVITY_UNAVAILABLE,
                        message=f"GBIF answered {response.status_code}",
                        component=COMPONENT,
                        retryable=response.status_code in RETRYABLE_STATUS,
                        context={"path": path, "body": response.text[:200]},
                    )
            await asyncio.sleep(RETRY_PAUSE_S * (attempt + 1))
    raise AssertionError("unreachable")


async def _json(path: str, params: Sequence[tuple[str, str]] = ()) -> Any:
    response = await _get(path, params)
    if response.status_code != 200:
        return None
    try:
        return response.json()
    except ValueError as error:
        raise ApplicationError(
            code=ErrorCode.CONNECTIVITY_UNAVAILABLE,
            message="GBIF answered something that is not JSON",
            component=COMPONENT,
        ) from error


def area_wkt(geometry: BaseGeometry) -> str:
    """An area as GBIF takes it: polygons counter-clockwise, simplified to at most
    `MAX_VERTICES` vertices, a point or a line as its bounding box."""
    shape = geometry if geometry.geom_type in ("Polygon", "MultiPolygon") else box(*geometry.bounds)
    tolerance = 0.0
    while _vertices(shape) > MAX_VERTICES:
        tolerance = tolerance * 2 or 0.0001
        shape = shape.simplify(tolerance, preserve_topology=True)
    if isinstance(shape, Polygon):
        return str(orient(shape, sign=1.0).wkt)
    return str(MultiPolygon([orient(p, sign=1.0) for p in shape.geoms]).wkt)


def _vertices(shape: BaseGeometry) -> int:
    polygons = [shape] if isinstance(shape, Polygon) else list(getattr(shape, "geoms", []))
    return sum(len(p.exterior.coords) + sum(len(i.coords) for i in p.interiors) for p in polygons)


def period(date_from: date, date_to: date) -> str:
    return f"{date_from.isoformat()},{date_to.isoformat()}"


def licence(value: str | None) -> str:
    """A licence as people read it: GBIF gives a URL or a code (`CC_BY_NC_4_0`)."""
    text = (value or "").lower()
    if "by-nc" in text or "by_nc" in text:
        return "CC BY-NC 4.0"
    if "/by/" in text or text.startswith("cc_by_4"):
        return "CC BY 4.0"
    if "zero" in text or "cc0" in text:
        return "CC0 1.0"
    return value or "unknown"


@dataclass(slots=True)
class SpeciesHit:
    key: int
    scientific_name: str
    rank: str
    name: str
    class_name: str | None = None


def _name_in(names: Sequence[dict[str, Any]], language: str) -> str | None:
    """A taxon's name in the language: the one most of GBIF's sources use. A species carries
    tens of names from as many checklists, and the first is as likely an oddity ("C F" for the
    chaffinch, "Domesticated Geese" for the greylag goose, seen 2026-12-18) as the usual name."""
    wanted = LANGUAGES.get(language, "eng")
    counts: dict[str, int] = {}
    spelling: dict[str, str] = {}
    for entry in names:
        name = str(entry.get("vernacularName") or "").strip()
        if entry.get("language") != wanted or not name:
            continue
        key = name.lower()
        counts[key] = counts.get(key, 0) + 1
        spelling.setdefault(key, name)
    if not counts:
        return None
    usual = max(counts, key=lambda key: counts[key])  # the first seen wins a tie
    chosen = spelling[usual]
    return chosen[:1].upper() + chosen[1:]


#: GBIF's keys of the classes people most often follow, mammals and birds: a vernacular name is
#: searched within them as well, since GBIF's own ranking puts "wolf" at place 240 of 386, behind
#: every wolf spider and plant named after a Wolf, but among the first five mammals.
FOLLOWED_CLASSES = (359, 212)


async def species_search(q: str, language: str) -> list[SpeciesHit]:
    """Species and groups for a name typed in a picker: GBIF's suggestions on the scientific
    name and its search of vernacular names, over everything and within mammals and birds,
    merged. A name equal to what was typed comes first, mammals and birds before the rest,
    species before groups."""
    wanted = q.strip()
    vernacular = [("q", wanted), ("qField", "VERNACULAR"), ("datasetKey", BACKBONE)]
    suggest, *searches = await asyncio.gather(
        _json("/v1/species/suggest", [("q", wanted), ("datasetKey", BACKBONE), ("limit", "10")]),
        *(
            _json(
                "/v1/species/search",
                [
                    *vernacular,
                    ("highertaxonKey", str(key)),
                    ("status", "ACCEPTED"),
                    ("limit", "20"),
                ],
            )
            for key in FOLLOWED_CLASSES
        ),
        _json("/v1/species/search", [*vernacular, ("limit", "20")]),
    )
    sources: list[tuple[list[dict[str, Any]], int]] = [(suggest or [], 1)]
    sources += [((found or {}).get("results") or [], 0) for found in searches[:-1]]
    sources.append(((searches[-1] or {}).get("results") or [], 2))
    hits: dict[int, tuple[int, SpeciesHit]] = {}
    order = 0
    for rows, source in sources:
        for row in rows:
            order += 1
            rank = str(row.get("rank") or "")
            key = row.get("key") or row.get("nubKey")
            if rank not in RANKS or not key or int(key) in hits:
                continue
            names = row.get("vernacularNames") or []
            scientific = str(row.get("canonicalName") or row.get("scientificName"))
            exact = (
                any(str(n.get("vernacularName", "")).lower() == wanted.lower() for n in names)
                or scientific.lower() == wanted.lower()
            )
            score = (
                (0 if exact else 1) * 1_000_000
                + (0 if rank == "SPECIES" else 1) * 100_000
                + source * 10_000
                + order
            )
            hits[int(key)] = (
                score,
                SpeciesHit(
                    key=int(key),
                    scientific_name=scientific,
                    rank=rank,
                    name=_name_in(names, language) or scientific,
                    class_name=row.get("class"),
                ),
            )
    return [hit for _, hit in sorted(hits.values(), key=lambda item: item[0])][:15]


async def species_name(key: int, language: str) -> str | None:
    """A taxon's name in the language, or None when GBIF has none."""
    body = await _json(f"/v1/species/{key}/vernacularNames", [("limit", "200")])
    return _name_in((body or {}).get("results") or [], language)


#: The groups people sort species by, from a backbone record's class or kingdom name. A taxon
#: above the class (a phylum) or of another class is "other".
GROUPS_BY_CLASS = {
    "Aves": "birds",
    "Mammalia": "mammals",
    "Amphibia": "amphibians",
    "Insecta": "insects",
    # the backbone knows the reptiles as one class or as their orders raised to classes
    "Reptilia": "reptiles",
    "Squamata": "reptiles",
    "Testudines": "reptiles",
    "Crocodylia": "reptiles",
    "Sphenodontia": "reptiles",
    "Actinopterygii": "fish",
    "Elasmobranchii": "fish",
    "Holocephali": "fish",
    "Petromyzonti": "fish",
    "Myxini": "fish",
    "Coelacanthi": "fish",
    "Dipneusti": "fish",
}
GROUPS_BY_KINGDOM = {"Plantae": "plants", "Fungi": "fungi"}
GROUPS = (
    "birds",
    "mammals",
    "reptiles",
    "amphibians",
    "fish",
    "insects",
    "plants",
    "fungi",
    "other",
)


def group_of(record: dict[str, Any] | None) -> str:
    """The group a backbone record falls in: by its class, else by its kingdom, else other."""
    record = record or {}
    by_class = GROUPS_BY_CLASS.get(str(record.get("class") or ""))
    if by_class:
        return by_class
    if record.get("phylum") == "Chordata" and not record.get("class") and record.get("order"):
        # the backbone gives the bony fishes an order and no class (the brown trout under
        # Salmoniformes, seen 2026-12-18); every other vertebrate order has its class
        return "fish"
    return GROUPS_BY_KINGDOM.get(str(record.get("kingdom") or ""), "other")


async def species(key: int) -> dict[str, Any] | None:
    """A taxon's record in the backbone: scientific name, rank, class."""
    body = await _json(f"/v1/species/{key}")
    return body if isinstance(body, dict) else None


async def red_list(key: int) -> str | None:
    """A taxon's IUCN red-list code (LC, NT, VU, EN, CR, ...), or None when it has none."""
    body = await _json(f"/v1/species/{key}/iucnRedListCategory")
    return str(body["code"]) if isinstance(body, dict) and body.get("code") else None


@dataclass(slots=True)
class Counts:
    total: int
    species: list[tuple[int, int]] = field(default_factory=list)
    datasets: list[tuple[str, int]] = field(default_factory=list)


async def species_counts(
    wkt: str, taxon_keys: Sequence[int], date_from: date, date_to: date
) -> Counts:
    """How many records of each species of the taxa fall in the area over the period, and
    which datasets they come from: one facet query, no records."""
    params = [
        ("geometry", wkt),
        ("eventDate", period(date_from, date_to)),
        ("limit", "0"),
        ("facet", "speciesKey"),
        ("facet", "datasetKey"),
        ("facetLimit", "100"),
        *[("taxonKey", str(k)) for k in taxon_keys],
    ]
    body = await _json("/v1/occurrence/search", params) or {}
    facets = {f["field"]: f["counts"] for f in body.get("facets") or []}
    return Counts(
        total=int(body.get("count") or 0),
        species=[(int(c["name"]), int(c["count"])) for c in facets.get("SPECIES_KEY", [])],
        datasets=[(str(c["name"]), int(c["count"])) for c in facets.get("DATASET_KEY", [])],
    )


async def seen_species(wkt: str, date_from: date, date_to: date, limit: int = 40) -> Counts:
    """The species seen most in the area over the period, whatever they are: what a picker
    offers a project admin first."""
    params = [
        ("geometry", wkt),
        ("eventDate", period(date_from, date_to)),
        ("limit", "0"),
        ("facet", "speciesKey"),
        ("facetLimit", str(limit)),
    ]
    body = await _json("/v1/occurrence/search", params) or {}
    facets = {f["field"]: f["counts"] for f in body.get("facets") or []}
    return Counts(
        total=int(body.get("count") or 0),
        species=[(int(c["name"]), int(c["count"])) for c in facets.get("SPECIES_KEY", [])],
    )


@dataclass(slots=True)
class Record:
    key: int
    species_key: int | None
    name: str
    scientific_name: str
    event_date: str | None
    lon: float
    lat: float
    uncertainty_m: float | None
    dataset_key: str
    dataset: str | None
    licence: str
    red_list: str | None
    url: str


def _record(row: dict[str, Any]) -> Record:
    # what a record says of a sighting, never who made it
    return Record(
        key=int(row["key"]),
        species_key=row.get("speciesKey"),
        name=str(row.get("vernacularName") or row.get("species") or row.get("scientificName")),
        scientific_name=str(row.get("species") or row.get("scientificName")),
        event_date=(str(row["eventDate"])[:10] if row.get("eventDate") else None),
        lon=float(row["decimalLongitude"]),
        lat=float(row["decimalLatitude"]),
        uncertainty_m=row.get("coordinateUncertaintyInMeters"),
        dataset_key=str(row.get("datasetKey")),
        dataset=row.get("datasetName"),
        licence=licence(row.get("license")),
        red_list=row.get("iucnRedListCategory"),
        url=f"https://www.gbif.org/occurrence/{row['key']}",
    )


async def occurrences_near(
    lon: float,
    lat: float,
    radius_m: float,
    taxon_keys: Sequence[int],
    date_from: date,
    date_to: date,
    limit: int = 50,
    within: BaseGeometry | None = None,
) -> list[Record]:
    """The records of the taxa within about `radius_m` of a point over the period, newest
    first as GBIF orders them, at most `limit`; inside `within` alone when given."""
    west, south, east, north = around(lon, lat, radius_m)
    if within is None:
        place = [
            ("decimalLatitude", f"{south:.6f},{north:.6f}"),
            ("decimalLongitude", f"{west:.6f},{east:.6f}"),
        ]
    else:
        ground = within.intersection(box(west, south, east, north))
        ground = unary_union(
            [g for g in getattr(ground, "geoms", [ground]) if g.geom_type.endswith("Polygon")]
        )
        if ground.is_empty:
            return []
        place = [("geometry", area_wkt(ground))]
    params = [
        *place,
        ("eventDate", period(date_from, date_to)),
        ("hasCoordinate", "true"),
        ("limit", str(limit)),
        *[("taxonKey", str(k)) for k in taxon_keys],
    ]
    body = await _json("/v1/occurrence/search", params) or {}
    return [
        _record(row)
        for row in body.get("results") or []
        if row.get("decimalLatitude") is not None and row.get("decimalLongitude") is not None
    ]


def around(lon: float, lat: float, radius_m: float) -> tuple[float, float, float, float]:
    """The box about `radius_m` around a point: west, south, east, north."""
    dlat = radius_m / 110_574.0
    dlon = radius_m / (111_320.0 * max(math.cos(math.radians(lat)), 0.01))
    return lon - dlon, lat - dlat, lon + dlon, lat + dlat


def tile_bounds(z: int, x: int, y: int) -> tuple[float, float, float, float]:
    """A web map tile's ground: west, south, east, north in degrees."""

    def lat(row: int) -> float:
        return math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * row / 2**z))))

    return x / 2**z * 360 - 180, lat(y + 1), (x + 1) / 2**z * 360 - 180, lat(y)


async def adhoc_tile(
    z: int,
    x: int,
    y: int,
    taxon_keys: Sequence[int],
    date_from: date,
    date_to: date,
    wkt: str | None = None,
) -> bytes:
    """The map tile of the taxa's records over the period: Mapbox vector tile, layer
    `occurrence`, a point per cell with its `total`. With `wkt` the records inside that area
    alone (GBIF's tiles take the search's `geometry`, checked 2026-12-18)."""
    params = [
        ("srs", "EPSG:3857"),
        ("mode", "GEO_CENTROID"),
        ("eventDate", period(date_from, date_to)),
        *([("geometry", wkt)] if wkt else []),
        *[("taxonKey", str(k)) for k in taxon_keys],
    ]
    response = await _get(f"/v2/map/occurrence/adhoc/{z}/{x}/{y}.mvt", params)
    return response.content if response.status_code == 200 else b""


@dataclass(slots=True)
class Dataset:
    key: str
    title: str
    licence: str
    doi: str | None


async def dataset(key: str) -> Dataset | None:
    """A dataset's title, licence and DOI, for the attribution."""
    body = await _json(f"/v1/dataset/{key}")
    if not isinstance(body, dict):
        return None
    return Dataset(
        key=str(body.get("key") or key),
        title=str(body.get("title") or key),
        licence=licence(body.get("license")),
        doi=body.get("doi"),
    )
