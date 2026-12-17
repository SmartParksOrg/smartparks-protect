"""A feature's own colour on the map (decision D487): set when it is made, changed and brought
back to the usual green with an explicit null, kept in lower case, and anything but `#rrggbb`
refused; a patch that leaves it out leaves it alone."""

import pytest

from shared.enums import Role
from tests.api.conftest import create_project, project_actor

pytestmark = pytest.mark.asyncio

SQUARE = {
    "type": "Polygon",
    "coordinates": [[[5.6, 51.2], [5.61, 51.2], [5.61, 51.21], [5.6, 51.2]]],
}


async def test_a_feature_takes_a_colour_and_gives_it_back(client, db):
    project = await create_project(db)
    admin = await project_actor(client, db, project, Role.PROJECT_ADMIN)
    base = f"/api/v1/projects/{project.id}/features"

    made = await client.post(
        base,
        json={
            "name": "Kettingdijk",
            "feature_type": "zone",
            "geometry": SQUARE,
            "color": "#C0392B",
        },
        headers=admin.headers,
    )
    assert made.status_code == 201, made.text
    feature = made.json()
    assert feature["color"] == "#c0392b"

    renamed = await client.patch(
        f"{base}/{feature['id']}", json={"name": "Kettingdijk noord"}, headers=admin.headers
    )
    assert renamed.json()["color"] == "#c0392b"

    usual = await client.patch(
        f"{base}/{feature['id']}", json={"color": None}, headers=admin.headers
    )
    assert usual.status_code == 200, usual.text
    assert usual.json()["color"] is None

    for wrong in ("red", "#c0392", "#c0392bff", "c0392b"):
        refused = await client.patch(
            f"{base}/{feature['id']}", json={"color": wrong}, headers=admin.headers
        )
        assert refused.status_code == 422, wrong

    plain = await client.post(
        base,
        json={"name": "Wijfelterbroek", "feature_type": "zone", "geometry": SQUARE},
        headers=admin.headers,
    )
    assert plain.json()["color"] is None
