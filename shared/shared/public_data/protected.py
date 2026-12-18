"""Protected areas from Protected Planet (phase 56, decision D493): the World Database on
Protected and Conserved Areas of UNEP-WCMC and IUCN, read from the feature service Protected
Planet's own download page links to
(`data-gis.unep-wcmc.org/.../ProtectedPlanet/WDPCA/FeatureServer`, layer 1, the polygons; read
2026-12-18, no token). Its API has no search by place, the service has.

The terms (protectedplanet.net/en/legal) let the data be shown with the citation, the month of
the version and a link to the source, and forbid passing it on or keeping a superseded version:
so the areas are shown and never imported, never exported, and kept a day at most. Use is
non-commercial."""

from __future__ import annotations

from typing import Any

from shared.config import get_settings
from shared.public_data import http

COMPONENT = "protected_planet"
NAME = "Protected Planet"
SITE = "https://www.protectedplanet.net"
#: The most areas read for one project: the service gives 2000 a page, a map reads fewer.
MAX_AREAS = 300
FIELDS = "site_id,site_type,name_eng,name,desig_eng,iucn_cat,status_yr,gov_type,iso3,rep_area"
#: Shapes are thinned for the map by about this many degrees (some 20 m).
OFFSET_DEG = 0.0002


def available() -> bool:
    return bool(get_settings().protected_planet_url.strip())


def _service() -> str:
    return get_settings().protected_planet_url.rstrip("/")


async def citation() -> str:
    """The citation the service carries, with the month and year of its version."""
    response = await http.get(_service(), [("f", "json")], source=NAME, component=COMPONENT)
    try:
        text = str(response.json().get("copyrightText") or "")
    except ValueError:
        text = ""
    return (
        text
        or "UNEP-WCMC and IUCN, Protected Planet: The World Database on Protected and "
        "Conserved Areas (WDPCA)"
    )


async def areas_in(bounds: tuple[float, float, float, float]) -> dict[str, Any]:
    """The protected areas that touch the box, as a GeoJSON feature collection with each area's
    name, designation, IUCN category, year and its page on Protected Planet."""
    west, south, east, north = bounds
    response = await http.get(
        f"{_service()}/1/query",
        [
            ("geometry", f"{west:.5f},{south:.5f},{east:.5f},{north:.5f}"),
            ("geometryType", "esriGeometryEnvelope"),
            ("inSR", "4326"),
            ("spatialRel", "esriSpatialRelIntersects"),
            ("outFields", FIELDS),
            ("outSR", "4326"),
            ("geometryPrecision", "5"),
            ("maxAllowableOffset", str(OFFSET_DEG)),
            ("resultRecordCount", str(MAX_AREAS)),
            ("f", "geojson"),
        ],
        source=NAME,
        component=COMPONENT,
    )
    try:
        body = response.json()
    except ValueError:
        raise http.unavailable(NAME, COMPONENT, "answered something that is not JSON") from None
    if not isinstance(body, dict) or "features" not in body:
        # ArcGIS says no with a 200 and an error object
        why = (
            str((body.get("error") or {}).get("message") or "no areas")
            if isinstance(body, dict)
            else "no areas"
        )
        raise http.unavailable(NAME, COMPONENT, f"refused: {why[:120]}")
    features = []
    for feature in body["features"]:
        props = feature.get("properties") or {}
        geometry = feature.get("geometry")
        if not geometry or props.get("site_id") is None:
            continue
        year = props.get("status_yr")
        features.append(
            {
                "type": "Feature",
                "geometry": geometry,
                "properties": {
                    "site_id": int(props["site_id"]),
                    "name": str(props.get("name_eng") or props.get("name") or props["site_id"]),
                    "designation": props.get("desig_eng") or None,
                    "iucn_category": props.get("iucn_cat") or None,
                    "year": int(year) if year else None,
                    "governance": props.get("gov_type") or None,
                    "country": props.get("iso3") or None,
                    "conserved": str(props.get("site_type") or "").lower() == "oecm",
                    "url": f"{SITE}/{int(props['site_id'])}",
                },
            }
        )
    return {"type": "FeatureCollection", "features": features}
