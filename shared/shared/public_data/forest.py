"""Forest alerts from Global Forest Watch (phase 56, decision D493): the integrated deforestation
alerts (GLAD-L, GLAD-S2 and RADD together, 10 m, 30 N to 30 S, updated by the day) as map tiles
from GFW's tile cache, which needs no key (its OpenAPI at tiles.globalforestwatch.org, read
2026-12-18):
`/gfw_integrated_alerts/{version}/dynamic/{z}/{x}/{y}.png?render_type=true_color&start_date=&end_date=`.
The period only filters in `true_color`; `latest` as the version answers a redirect to the day's
version, so that is asked once and kept.

The alerts are tree cover disturbance, not confirmed deforestation, and GFW does not recommend
them for trends or area estimates; the screen says so. CC BY 4.0."""

from __future__ import annotations

from datetime import date

from shared.config import get_settings
from shared.public_data import http

COMPONENT = "gfw"
NAME = "Global Forest Watch"
DATASET = "gfw_integrated_alerts"
ATTRIBUTION = '"Integrated Deforestation Alerts". UMD/GLAD and WUR, Global Forest Watch'
#: The alerts are made between these latitudes alone.
SOUTH, NORTH = -30.0, 30.0
MAX_ZOOM = 14


def available() -> bool:
    settings = get_settings()
    return bool(settings.gfw_tiles_url.strip() and settings.gfw_api_url.strip())


async def latest_version() -> str:
    """The dataset's version of today, from the redirect `latest` answers."""
    base = get_settings().gfw_api_url.rstrip("/")
    response = await http.get(
        f"{base}/dataset/{DATASET}/latest", source=NAME, component=COMPONENT, accept=(307, 302)
    )
    version = str(response.headers.get("location", "")).rstrip("/").rsplit("/", 1)[-1]
    if not version.startswith("v"):
        raise http.unavailable(NAME, COMPONENT, "named no version of its alerts")
    return version


async def tile(version: str, z: int, x: int, y: int, date_from: date, date_to: date) -> bytes:
    """The alerts of the period in one tile, drawn by GFW in its pinks: a PNG."""
    base = get_settings().gfw_tiles_url.rstrip("/")
    response = await http.get(
        f"{base}/{DATASET}/{version}/dynamic/{z}/{x}/{y}.png",
        [
            ("render_type", "true_color"),
            ("start_date", date_from.isoformat()),
            ("end_date", date_to.isoformat()),
        ],
        source=NAME,
        component=COMPONENT,
        accept=(200, 204, 404),
    )
    return response.content if response.status_code == 200 else b""
