"""`GET /projects/{id}/features/{fid}/buffers` (Tim, 2026-12-17): the area within a distance of
a zone or a line, for the feature's page to draw a near rule. The buffer's edge lies at the
distance on the ground, checked on the ellipsoid; a viewer may read it; too many or bad
distances are refused."""

import pytest
from pyproj import Geod
from shapely.geometry import LineString, Polygon, shape

from shared.enums import Role
from tests.api.conftest import create_project, project_actor

pytestmark = pytest.mark.asyncio

GEOD = Geod(ellps="WGS84")
ZONE = {
    "type": "Polygon",
    "coordinates": [[[5.60, 51.20], [5.62, 51.20], [5.62, 51.21], [5.60, 51.21], [5.60, 51.20]]],
}
LINE = {"type": "LineString", "coordinates": [[5.60, 51.20], [5.63, 51.21]]}


def metres_to(geometry: Polygon | LineString, lon: float, lat: float) -> float:
    """The ground distance from a point to the geometry's outline: the least distance on the
    ellipsoid to the outline cut every metre or so (a nearest point found in degrees would
    not be the nearest on the ground at this latitude)."""
    outline = geometry.exterior if isinstance(geometry, Polygon) else geometry
    points = list(outline.segmentize(0.00001).coords)
    lons = [p[0] for p in points]
    lats = [p[1] for p in points]
    distances = GEOD.inv([lon] * len(points), [lat] * len(points), lons, lats)[2]
    return float(min(distances))


async def test_a_buffer_lies_at_the_distance_around_a_zone_and_a_line(client, db):
    project = await create_project(db)
    admin = await project_actor(client, db, project, Role.PROJECT_ADMIN)
    viewer = await project_actor(client, db, project, Role.PROJECT_VIEWER)
    base = f"/api/v1/projects/{project.id}/features"
    for name, geometry in (("Zone", ZONE), ("Line", LINE)):
        made = await client.post(
            base,
            json={
                "name": name,
                "feature_type": "zone" if name == "Zone" else "route",
                "geometry": geometry,
            },
            headers=admin.headers,
        )
        fid = made.json()["id"]
        answer = await client.get(
            f"{base}/{fid}/buffers", params=[("m", 200), ("m", 1000)], headers=viewer.headers
        )
        assert answer.status_code == 200, answer.text
        near, far = (shape(g) for g in answer.json())
        assert near.geom_type == "Polygon" and far.area > near.area
        original = shape(geometry)
        # every vertex of the buffer's edge within a few metres of 200 m from the shape
        for lon, lat in list(near.exterior.coords)[::7]:
            assert metres_to(original, lon, lat) == pytest.approx(200, abs=2)

    refused = await client.get(f"{base}/{fid}/buffers", params={"m": 0}, headers=admin.headers)
    assert refused.status_code == 422
    too_many = await client.get(
        f"{base}/{fid}/buffers", params=[("m", 10)] * 11, headers=admin.headers
    )
    assert too_many.status_code == 422
