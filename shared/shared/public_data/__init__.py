"""Public data beside a project's own (phase 56, decision D493): fires from NASA FIRMS, forest
alerts from Global Forest Watch and protected areas from Protected Planet, each a layer on the
live map. Like GBIF's observations (phase 55) everything is read live and kept for a while in
Redis; nothing is stored, and nothing is asked outside the ground a project names: its public
data areas (`settings["gbif_areas"]`, the zones chosen for the observations) with a margin.

A project switches each source on in `settings["public_sources"]`, a list of source ids; a
source is off until it is named there."""

from __future__ import annotations

import math
from typing import Any

from pydantic import TypeAdapter, ValidationError
from shapely.geometry import box
from shapely.geometry.base import BaseGeometry

#: Where a project keeps the sources it switched on.
SOURCES_KEY = "public_sources"
FIRES = "fires"
FOREST = "forest_alerts"
PROTECTED = "protected_areas"
#: Every source a project can switch on, in the order they are listed.
SOURCES = (FIRES, FOREST, PROTECTED)
#: How far around the named areas the layers reach: a fire or a clearing just outside the
#: boundary matters as much as one inside (Tim, 2026-12-18).
MARGIN_M = 10_000.0

_SOURCES = TypeAdapter(list[str])


def project_sources(settings: dict[str, Any] | None) -> list[str]:
    """The sources a project switched on, in the listed order. Malformed or unknown is an
    error, raised: the project update refuses it."""
    named = _SOURCES.validate_python((settings or {}).get(SOURCES_KEY) or [])
    unknown = sorted(set(named) - set(SOURCES))
    if unknown:
        raise ValueError(f"Unknown public source: {', '.join(unknown)}")
    return [source for source in SOURCES if source in named]


def check_sources(settings: dict[str, Any] | None) -> str | None:
    """Why a settings document's public sources cannot be kept, or None when they can."""
    try:
        project_sources(settings)
    except (ValidationError, ValueError) as error:
        return str(error).splitlines()[0]
    return None


def ground(areas: BaseGeometry, margin_m: float = MARGIN_M) -> tuple[float, float, float, float]:
    """The box the layers are read for: around the areas with the margin on every side, as
    west, south, east, north in degrees. A box, since that is what the sources take."""
    west, south, east, north = areas.bounds
    middle = (south + north) / 2
    dlat = margin_m / 110_574.0
    dlon = margin_m / (111_320.0 * max(math.cos(math.radians(middle)), 0.01))
    return (
        max(west - dlon, -180.0),
        max(south - dlat, -90.0),
        min(east + dlon, 180.0),
        min(north + dlat, 90.0),
    )


def touches(
    bounds: tuple[float, float, float, float], other: tuple[float, float, float, float]
) -> bool:
    """Whether two boxes share ground."""
    return bool(box(*bounds).intersects(box(*other)))


__all__ = [
    "FIRES",
    "FOREST",
    "MARGIN_M",
    "PROTECTED",
    "SOURCES",
    "SOURCES_KEY",
    "check_sources",
    "ground",
    "project_sources",
    "touches",
]
