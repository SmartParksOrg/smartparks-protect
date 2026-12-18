"""Active fires from NASA FIRMS (phase 56, decision D493), read from the Area API as documented
at https://firms.modaps.eosdis.nasa.gov/api/area/ (read 2026-12-18):
`/api/area/csv/[MAP_KEY]/[SOURCE]/[west,south,east,north]/[DAY_RANGE]`, at most five days, the
most recent days when no date is given. A free MAP_KEY is needed (`FIRMS_MAP_KEY`); 5000
transactions per ten minutes.

The two VIIRS instruments still flying are read, NOAA-20 and NOAA-21: S-NPP stopped on
2026-11-02 and Terra on 2026-12-01 (FIRMS' notice). Outside North America a detection is there
within about three hours of the overpass. FIRMS' status codes are not to be trusted (an invalid
key is a 400, a 401, a 403 or a 200 by endpoint), so an answer counts when its first line is the
table's header."""

from __future__ import annotations

import asyncio
import csv
import io
from dataclasses import dataclass
from datetime import UTC, datetime

from shared.config import get_settings
from shared.public_data import http

COMPONENT = "firms"
NAME = "NASA FIRMS"
ATTRIBUTION = "NASA FIRMS"
#: The instruments read, by FIRMS' source id.
INSTRUMENTS = ("VIIRS_NOAA20_NRT", "VIIRS_NOAA21_NRT")
#: The day ranges FIRMS takes.
MAX_DAYS = 5
#: VIIRS says its confidence in a letter.
CONFIDENCE = {"l": "low", "n": "nominal", "h": "high"}
SATELLITES = {"N20": "NOAA-20", "N21": "NOAA-21", "N": "Suomi NPP"}


@dataclass(slots=True)
class Fire:
    lon: float
    lat: float
    #: When the satellite saw it, UTC.
    time: datetime
    satellite: str
    #: low, nominal or high.
    confidence: str
    #: Fire radiative power as FIRMS reports it, or None.
    frp: float | None
    #: True by day, False by night, as the orbit says.
    day: bool


def available() -> bool:
    settings = get_settings()
    return bool(settings.firms_api_url.strip() and settings.firms_map_key.strip())


def parse(text: str) -> list[Fire]:
    """The fires of one answer. Anything that does not start with the table's header is FIRMS
    saying no in words ("Invalid MAP_KEY."), raised with those words."""
    first = text.lstrip().splitlines()[0].strip() if text.strip() else ""
    if not first.startswith("latitude,longitude"):
        raise http.unavailable(NAME, COMPONENT, f"refused: {first[:120] or 'an empty answer'}")
    fires: list[Fire] = []
    for row in csv.DictReader(io.StringIO(text.lstrip())):
        try:
            # acq_time is HHMM in UTC without its leading zeros ("1" is 00:01)
            clock = str(row["acq_time"]).strip().zfill(4)
            when = datetime.strptime(f"{row['acq_date']} {clock}", "%Y-%m-%d %H%M").replace(
                tzinfo=UTC
            )
            lon, lat = float(row["longitude"]), float(row["latitude"])
        except (KeyError, ValueError):
            continue  # a row that names no place or moment is not a fire to show
        frp = (row.get("frp") or "").strip()
        satellite = (row.get("satellite") or "").strip()
        confidence = (row.get("confidence") or "").strip().lower()
        fires.append(
            Fire(
                lon=lon,
                lat=lat,
                time=when,
                satellite=SATELLITES.get(satellite, satellite),
                confidence=CONFIDENCE.get(confidence, confidence),
                frp=float(frp) if _number(frp) else None,
                day=(row.get("daynight") or "").strip().upper() == "D",
            )
        )
    return fires


def _number(text: str) -> bool:
    try:
        float(text)
    except ValueError:
        return False
    return True


async def fires_in(bounds: tuple[float, float, float, float], days: int) -> list[Fire]:
    """The fires both instruments saw in the box over the last `days` days, newest first."""
    settings = get_settings()
    days = max(1, min(days, MAX_DAYS))
    west, south, east, north = bounds
    area = f"{west:.4f},{south:.4f},{east:.4f},{north:.4f}"
    base = settings.firms_api_url.rstrip("/")
    key = settings.firms_map_key.strip()

    async def one(instrument: str) -> list[Fire]:
        response = await http.get(
            f"{base}/api/area/csv/{key}/{instrument}/{area}/{days}",
            source=NAME,
            component=COMPONENT,
            # the body says whether it is an answer; see the module's note on the codes
            accept=(200, 400, 401, 403),
        )
        return parse(response.text)

    found = await asyncio.gather(*(one(instrument) for instrument in INSTRUMENTS))
    return sorted((fire for fires in found for fire in fires), key=lambda f: f.time, reverse=True)
