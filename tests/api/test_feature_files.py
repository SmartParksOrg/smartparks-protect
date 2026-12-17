"""The file features are imported from (decision D488): `POST /projects/{id}/features/import`
saves the file and the kept features in one go, a name in use refuses the whole import, the
file downloads byte for byte under its own name, and "Restore from file" puts back the name
and shape the file gave a feature after it was renamed and redrawn; a feature made by hand has
nothing to restore. features:write to import and restore, project:read to download."""

import json

import pytest

from shared.enums import Role
from tests.api.conftest import create_project, project_actor

pytestmark = pytest.mark.asyncio

SQUARE = {
    "type": "Polygon",
    "coordinates": [[[5.6, 51.2], [5.61, 51.2], [5.61, 51.21], [5.6, 51.2]]],
}
MOVED = {
    "type": "Polygon",
    "coordinates": [[[5.7, 51.2], [5.71, 51.2], [5.71, 51.21], [5.7, 51.2]]],
}
FILE = b"PK\x03\x04 not really a zip, the server keeps what it is given"


def kept(name: str, index: int) -> dict:
    return {
        "name": name,
        "feature_type": "zone",
        "geometry": SQUARE,
        "color": "#2832BD",
        "source": {"index": index, "part": 0, "properties": {"Naam": name, "Ras": "Tauros"}},
    }


async def test_an_import_keeps_the_file_and_restores_a_feature(client, db):
    project = await create_project(db)
    admin = await project_actor(client, db, project, Role.PROJECT_ADMIN)
    base = f"/api/v1/projects/{project.id}"

    made = await client.post(
        f"{base}/features/import",
        files={"file": ("Kempen Broek é.zip", FILE, "application/zip")},
        data={
            "features": json.dumps([kept("Kettingdijk", 0), kept("Wijfelterbroek", 1)]),
            "crs": "Amersfoort / RD New",
        },
        headers=admin.headers,
    )
    assert made.status_code == 201, made.text
    first, second = made.json()
    assert first["color"] == "#2832bd"
    assert first["attributes"]["imported_from"] == "Kempen Broek é.zip"
    assert first["import_source"] == {
        "name": "Kettingdijk",
        "properties": {"Naam": "Kettingdijk", "Ras": "Tauros"},
        "index": 0,
        "part": 0,
        "differs": False,
    }
    file_id = first["import_file_id"]
    assert file_id and second["import_file_id"] == file_id

    info = await client.get(f"{base}/feature-files/{file_id}", headers=admin.headers)
    assert info.json()["crs"] == "Amersfoort / RD New"
    assert info.json()["size_bytes"] == len(FILE)
    viewer = await project_actor(client, db, project, Role.PROJECT_VIEWER)
    download = await client.get(f"{base}/feature-files/{file_id}/download", headers=viewer.headers)
    assert download.status_code == 200
    assert download.content == FILE
    assert "filename*=UTF-8''Kempen%20Broek%20%C3%A9.zip" in download.headers["content-disposition"]

    changed = await client.patch(
        f"{base}/features/{first['id']}",
        json={"name": "Kettingdijk noord", "geometry": MOVED},
        headers=admin.headers,
    )
    assert changed.json()["import_source"]["differs"] is True
    refused = await client.post(f"{base}/features/{first['id']}/restore", headers=viewer.headers)
    assert refused.status_code == 403
    restored = await client.post(f"{base}/features/{first['id']}/restore", headers=admin.headers)
    assert restored.status_code == 200, restored.text
    body = restored.json()
    assert body["name"] == "Kettingdijk"
    assert body["geometry"]["coordinates"][0][0] == [5.6, 51.2]
    assert body["color"] == "#2832bd"
    assert body["import_source"]["differs"] is False


async def test_a_name_in_use_refuses_the_whole_import_and_a_drawn_feature_has_no_file(client, db):
    project = await create_project(db)
    admin = await project_actor(client, db, project, Role.PROJECT_ADMIN)
    base = f"/api/v1/projects/{project.id}"
    drawn = await client.post(
        f"{base}/features",
        json={"name": "Kettingdijk", "feature_type": "zone", "geometry": SQUARE},
        headers=admin.headers,
    )
    assert drawn.json()["import_file_id"] is None
    assert drawn.json()["import_source"] is None

    clash = await client.post(
        f"{base}/features/import",
        files={"file": ("areas.zip", FILE)},
        data={"features": json.dumps([kept("Kettingdijk", 0), kept("Nieuw", 1)])},
        headers=admin.headers,
    )
    assert clash.status_code == 409
    assert "Kettingdijk" in clash.json()["detail"]
    listed = await client.get(f"{base}/features", headers=admin.headers)
    assert [f["name"] for f in listed.json()["items"]] == ["Kettingdijk"]

    nothing = await client.post(
        f"{base}/features/{drawn.json()['id']}/restore", headers=admin.headers
    )
    assert nothing.status_code == 409
