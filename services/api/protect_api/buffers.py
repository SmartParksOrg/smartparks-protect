"""The area within a distance of a feature (Tim, 2026-12-17): what a near rule on a zone or a
line covers, drawn on the feature's page while the distance is set. The shape is projected to
an azimuthal equidistant plane around its centre, so a buffer of 200 m is 200 m on the ground
across the extent of a reserve, buffered there and brought back to WGS 84."""

from typing import Any

import numpy as np
import shapely
from pyproj import CRS, Transformer
from shapely.geometry import mapping
from shapely.geometry.base import BaseGeometry

#: The most distances one request draws: the one being set and the feature's rules.
MAX_DISTANCES = 10
#: The largest distance drawn, as the near and far conditions allow.
MAX_METRES = 100_000.0


def buffers(geometry: BaseGeometry, distances: list[float]) -> list[dict[str, Any]]:
    """The GeoJSON polygon within each distance of the geometry, in the order asked."""
    centre = geometry.centroid
    local = CRS.from_proj4(
        f"+proj=aeqd +lat_0={centre.y} +lon_0={centre.x} +datum=WGS84 +units=m +no_defs"
    )
    there = Transformer.from_crs("EPSG:4326", local, always_xy=True)
    back = Transformer.from_crs(local, "EPSG:4326", always_xy=True)
    flat = shapely.transform(geometry, lambda xy: _apply(there, xy))
    out: list[dict[str, Any]] = []
    for metres in distances:
        # a vertex every few degrees of arc, then thinned to a fiftieth of the distance: smooth
        # on the map and a few hundred vertices at most
        shape = flat.buffer(metres, quad_segs=16).simplify(metres / 50)
        out.append(mapping(shapely.transform(shape, lambda xy: _apply(back, xy))))
    return out


def _apply(transformer: Transformer, xy: np.ndarray) -> np.ndarray:
    x, y = transformer.transform(xy[:, 0], xy[:, 1])
    return np.column_stack([x, y])
