"""Public data on the live map (phase 56, decision D493): fires from NASA FIRMS, forest alerts
from Global Forest Watch and protected areas from Protected Planet. A project switches each on
in its settings (`public_sources`); every read is for the ground around the project's public
data areas alone (`shared.public_data.ground`: the zones chosen for the observations with ten
kilometres around them), fetched by this server and kept in Redis for as long as the source's
data lasts. Nothing is stored.

A source not answering never breaks the map: a tile comes back empty, a read answers 424 with
the reason. A source this server has no key or address for is said to be unavailable."""

import base64
from datetime import UTC, date, datetime, timedelta
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from protect_api.deps import ProjectContext, require_permission
from protect_api.routers.biodiversity import _areas
from protect_api.upstream import UPSTREAM_FAILED
from shared.biodiversity import gbif
from shared.biodiversity.cache import cache_key, cached_bytes, cached_json
from shared.database import get_session
from shared.logger import get_logger
from shared.permissions import Permission
from shared.public_data import (
    FIRES,
    FOREST,
    PROTECTED,
    SOURCES,
    fires,
    forest,
    ground,
    project_sources,
    protected,
    touches,
)
from shared.trace import ApplicationError

log = get_logger(__name__)

router = APIRouter(prefix="/projects/{project_id}/public", tags=["public data"])

#: Fires are new by the overpass, a few times a day; the map may be half an hour behind.
FIRES_TTL = 30 * 60
#: The most fires sent to one map: a region on fire is read from the cloud of dots long before.
MAX_FIRES = 5000
#: The longest period of forest alerts one map shows.
MAX_FOREST_PERIOD = timedelta(days=1830)
#: What an empty map tile is: one clear pixel.
CLEAR_TILE = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABeqhXUAAAAABJRU5ErkJggg=="
)

AVAILABLE = {FIRES: fires.available, FOREST: forest.available, PROTECTED: protected.available}


class SourceRead(BaseModel):
    """A public source for this project: whether this server can read it (its address, and
    its key where it needs one) and whether the project switched it on."""

    id: str
    available: bool
    on: bool


class PublicDataRead(BaseModel):
    sources: list[SourceRead]
    #: The ground the layers are read for (west, south, east, north), or None when the project
    #: names no area.
    bounds: tuple[float, float, float, float] | None


async def _ground(
    session: AsyncSession, context: ProjectContext
) -> tuple[float, float, float, float] | None:
    areas = await _areas(session, context)
    return ground(areas) if areas is not None else None


def _on(context: ProjectContext, source: str) -> bool:
    return source in project_sources(context.project.settings) and AVAILABLE[source]()


async def _bounds_of(
    session: AsyncSession, context: ProjectContext, source: str
) -> tuple[float, float, float, float]:
    """The ground a read of the source is for; a 404 says in words why there is none."""
    if not AVAILABLE[source]():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This source is not set up on this server")
    if source not in project_sources(context.project.settings):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "The project has this source switched off")
    bounds = await _ground(session, context)
    if bounds is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "The project names no area for public data")
    return bounds


@router.get("/sources", response_model=PublicDataRead)
async def public_sources(
    context: ProjectContext = Depends(require_permission(Permission.PROJECT_READ)),
    session: AsyncSession = Depends(get_session),
) -> PublicDataRead:
    """The public sources as this project has them, and the ground their layers cover."""
    named = project_sources(context.project.settings)
    return PublicDataRead(
        sources=[
            SourceRead(id=source, available=AVAILABLE[source](), on=source in named)
            for source in SOURCES
        ],
        bounds=await _ground(session, context),
    )


@router.get("/fires")
async def public_fires(
    days: int = Query(default=1, ge=1, le=fires.MAX_DAYS),
    context: ProjectContext = Depends(require_permission(Permission.PROJECT_READ)),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """The fires satellites saw around the project over the last days, as GeoJSON points with
    the moment (UTC), the satellite, the confidence and the radiative power."""
    bounds = await _bounds_of(session, context, FIRES)

    async def read() -> list[dict[str, Any]]:
        return [
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [fire.lon, fire.lat]},
                "properties": {
                    "time": fire.time.isoformat(),
                    "satellite": fire.satellite,
                    "confidence": fire.confidence,
                    "frp": fire.frp,
                    "day": fire.day,
                },
            }
            for fire in (await fires.fires_in(bounds, days))[:MAX_FIRES]
        ]

    try:
        features = await cached_json(cache_key("fires", bounds, days), read, FIRES_TTL)
    except ApplicationError as error:
        raise HTTPException(UPSTREAM_FAILED, error.message) from error
    return {"type": "FeatureCollection", "features": features, "attribution": fires.ATTRIBUTION}


@router.get("/forest/tiles/{z}/{x}/{y}.png", response_class=Response)
async def forest_tile(
    z: int,
    x: int,
    y: int,
    date_from: date | None = Query(default=None, alias="from"),
    date_to: date | None = Query(default=None, alias="to"),
    context: ProjectContext = Depends(require_permission(Permission.PROJECT_READ)),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Global Forest Watch's integrated deforestation alerts of the period as a map tile, for
    the ground around the project alone. A clear tile, and no question to the source, when the
    source is off, the tile lies elsewhere or beyond the latitudes the alerts are made for; a
    clear tile too when the source does not answer."""
    if not (0 <= z <= 22) or not (0 <= x < 2**z) or not (0 <= y < 2**z):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Tile out of range")
    end = date_to or datetime.now(UTC).date()
    start = date_from or end - timedelta(days=90)
    if start > end or end - start > MAX_FOREST_PERIOD:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "The period is at most five years"
        )
    tile = b""
    bounds = await _ground(session, context) if _on(context, FOREST) else None
    here = gbif.tile_bounds(z, x, y)
    made = (-180.0, forest.SOUTH, 180.0, forest.NORTH)
    if bounds is not None and touches(bounds, here) and touches(here, made):
        try:
            version = (
                await cached_bytes(cache_key("forest-version", end), lambda: _version(), 6 * 3600)
            ).decode()
            tile = await cached_bytes(
                cache_key("forest-tile", version, z, x, y, start, end),
                lambda: forest.tile(version, z, x, y, start, end),
            )
        except ApplicationError as error:
            log.warning("forest tile unavailable", reason=error.message)
    return Response(
        content=tile or CLEAR_TILE,
        media_type="image/png",
        headers={"Cache-Control": "private, max-age=3600"},
    )


async def _version() -> bytes:
    return (await forest.latest_version()).encode()


@router.get("/protected")
async def public_protected(
    context: ProjectContext = Depends(require_permission(Permission.PROJECT_READ)),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """The protected and conserved areas around the project, as GeoJSON with each area's name,
    designation and page on Protected Planet, and the citation its terms ask to be shown. For
    the map alone: the terms forbid passing the data on."""
    bounds = await _bounds_of(session, context, PROTECTED)

    async def read() -> dict[str, Any]:
        areas = await protected.areas_in(bounds)
        return areas | {"citation": await protected.citation()}

    try:
        answer: dict[str, Any] = await cached_json(cache_key("protected", bounds), read)
    except ApplicationError as error:
        raise HTTPException(UPSTREAM_FAILED, error.message) from error
    return answer
