"""Shapes from a file with its own projection (decision D486): `protect_api.shape_files` and
`POST /projects/{id}/features/read-file`. A shapefile zip whose `.prj` is the ESRI text QGIS
and ArcGIS write lands where it belongs, checked against a published control point (the
browser's proj4 placed such a file about 100 m off on 2026-12-17); a datum PROJ cannot shift
is refused, as are a zip with other files, a lone `.shp`, too many shapes and coordinates that
are not degrees when no projection is named. GeoJSON's `crs` member and GeoParquet's `geo`
metadata are honoured. The files are written here, since the real one is a deployment's."""

import base64
import io
import json
import math
import warnings
import zipfile
from pathlib import Path
from typing import Any

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import pyogrio
import pytest
import shapely
from pyproj import CRS, Transformer

from protect_api.shape_files import MAX_SHAPES, ShapeFileError, read_shapes
from shared.enums import Role
from tests.api.conftest import create_project, project_actor

#: The `.prj` QGIS 3.22 wrote for RD New in the file of 2026-12-17: ESRI WKT, no TOWGS84.
RD_NEW_ESRI = (
    'PROJCS["RD_New",GEOGCS["GCS_Amersfoort",DATUM["D_Amersfoort",SPHEROID["Bessel_1841",'
    '6377397.155,299.1528128]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],'
    'PROJECTION["Double_Stereographic"],PARAMETER["False_Easting",155000.0],'
    'PARAMETER["False_Northing",463000.0],PARAMETER["Central_Meridian",5.38763888888889],'
    'PARAMETER["Scale_Factor",0.9999079],PARAMETER["Latitude_Of_Origin",52.1561605555556],'
    'UNIT["Meter",1.0]]'
)
#: Belgian Lambert 72 as ArcGIS writes it, a datum proj4 shifts with the wrong sign.
LAMBERT_72_ESRI = (
    'PROJCS["Belge_Lambert_1972",GEOGCS["GCS_Belge_1972",DATUM["D_Belge_1972",'
    'SPHEROID["International_1924",6378388.0,297.0]],PRIMEM["Greenwich",0.0],'
    'UNIT["Degree",0.0174532925199433]],PROJECTION["Lambert_Conformal_Conic"],'
    'PARAMETER["False_Easting",150000.013],PARAMETER["False_Northing",5400088.438],'
    'PARAMETER["Central_Meridian",4.367486666666666],PARAMETER["Standard_Parallel_1",'
    '51.16666723333333],PARAMETER["Standard_Parallel_2",49.8333339],'
    'PARAMETER["Latitude_Of_Origin",90.0],UNIT["Meter",1.0]]'
)
#: The Onze Lieve Vrouwetoren in Amersfoort, the origin of RD: (155000, 463000) is
#: 52.15517440 N, 5.38720621 E (Kadaster, RDNAPTRANS 2018).
TOWER_RD = (155000.0, 463000.0)
TOWER_WGS84 = (5.38720621, 52.15517440)


def metres_apart(a: tuple[float, float], b: tuple[float, float]) -> float:
    dx = (a[0] - b[0]) * 111_320 * math.cos(math.radians(b[1]))
    dy = (a[1] - b[1]) * 111_320
    return math.hypot(dx, dy)


def shapefile_zip(
    tmp_path: Path,
    points: list[tuple[float, float]],
    names: list[str],
    prj: str | None,
    extra: dict[str, bytes] | None = None,
) -> bytes:
    """A zip of a point shapefile with a `Naam` column and the given `.prj` text, or none."""
    folder = tmp_path / "shp"
    folder.mkdir()
    with warnings.catch_warnings():
        # the projection is written by hand below, as QGIS writes it
        warnings.simplefilter("ignore", UserWarning)
        pyogrio.raw.write(
            str(folder / "areas.shp"),
            geometry=np.array([shapely.to_wkb(shapely.Point(p)) for p in points], dtype=object),
            field_data=[np.array(names, dtype=object)],
            fields=["Naam"],
            geometry_type="Point",
            driver="ESRI Shapefile",
            crs=None,
        )
    (folder / "areas.prj").unlink(missing_ok=True)
    if prj is not None:
        (folder / "areas.prj").write_text(prj)
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for path in sorted(folder.iterdir()):
            archive.write(path, path.name)
        for name, data in (extra or {}).items():
            archive.writestr(name, data)
    return buffer.getvalue()


def point_of(feature: dict[str, Any]) -> tuple[float, float]:
    x, y = feature["geometry"]["coordinates"]
    return (x, y)


def test_an_esri_rd_new_shapefile_lands_on_the_control_point(tmp_path: Path) -> None:
    shapes = read_shapes(shapefile_zip(tmp_path, [TOWER_RD], ["Toren"], RD_NEW_ESRI), "x.zip")
    assert shapes.crs == "Amersfoort / RD New"
    [feature] = shapes.features
    assert feature["properties"] == {"Naam": "Toren"}
    assert metres_apart(point_of(feature), TOWER_WGS84) < 1.0


def test_an_esri_lambert_72_shapefile_takes_the_official_transformation(tmp_path: Path) -> None:
    here = (233000.0, 210000.0)  # near Hasselt, the Belgian side of Kempen-Broek
    shapes = read_shapes(shapefile_zip(tmp_path, [here], ["Hier"], LAMBERT_72_ESRI), "x.zip")
    expected = Transformer.from_crs(31370, 4326, always_xy=True).transform(*here)
    assert metres_apart(point_of(shapes.features[0]), expected) < 0.01


def test_a_shapefile_without_a_prj_is_read_as_degrees_or_refused(tmp_path: Path) -> None:
    degrees = read_shapes(shapefile_zip(tmp_path, [(5.6, 51.2)], ["A"], None), "x.zip")
    assert degrees.crs is None
    assert point_of(degrees.features[0]) == (5.6, 51.2)
    (tmp_path / "again").mkdir()
    with pytest.raises(ShapeFileError, match="names no projection"):
        read_shapes(shapefile_zip(tmp_path / "again", [TOWER_RD], ["A"], None), "x.zip")


def test_a_datum_proj_cannot_shift_is_refused(tmp_path: Path) -> None:
    unknown = CRS.from_proj4(
        "+proj=sterea +lat_0=52.15616055555555 +lon_0=5.38763888888889 +k=0.9999079 "
        "+x_0=155000 +y_0=463000 +ellps=bessel +units=m +no_defs"
    ).to_wkt("WKT1_ESRI")
    with pytest.raises(ShapeFileError, match="names no datum"):
        read_shapes(shapefile_zip(tmp_path, [TOWER_RD], ["A"], unknown), "x.zip")


def test_a_zip_with_other_files_a_lone_shp_and_too_many_shapes_are_refused(
    tmp_path: Path,
) -> None:
    with pytest.raises(ShapeFileError, match="not part of a shapefile"):
        read_shapes(
            shapefile_zip(tmp_path, [TOWER_RD], ["A"], RD_NEW_ESRI, {"areas.vrt": b"<x/>"}),
            "x.zip",
        )
    with pytest.raises(ShapeFileError, match="from a zip"):
        read_shapes(b"anything", "areas.shp")
    with pytest.raises(ShapeFileError, match="not a zip"):
        read_shapes(b"not a zip", "areas.zip")
    (tmp_path / "many").mkdir()
    many = [(5.0 + i / 1000, 51.0) for i in range(MAX_SHAPES + 1)]
    with pytest.raises(ShapeFileError, match=f"at most {MAX_SHAPES}"):
        read_shapes(shapefile_zip(tmp_path / "many", many, ["A"] * len(many), None), "x.zip")


def test_geojson_with_a_crs_member_is_brought_to_wgs84() -> None:
    document = {
        "type": "FeatureCollection",
        "crs": {"type": "name", "properties": {"name": "urn:ogc:def:crs:EPSG::28992"}},
        "features": [
            {
                "type": "Feature",
                "properties": {"name": "Toren", "since": None},
                "geometry": {"type": "Point", "coordinates": list(TOWER_RD)},
            }
        ],
    }
    shapes = read_shapes(json.dumps(document).encode(), "areas.geojson")
    assert shapes.crs == "Amersfoort / RD New"
    assert metres_apart(point_of(shapes.features[0]), TOWER_WGS84) < 1.0
    assert shapes.features[0]["properties"]["name"] == "Toren"


def geoparquet(points: list[tuple[float, float]], column_meta: dict[str, Any] | None) -> bytes:
    table = pa.table(
        {
            "Naam": [f"P{i}" for i in range(len(points))],
            "geometry": [shapely.to_wkb(shapely.Point(p)) for p in points],
        }
    )
    if column_meta is not None:
        geo = {
            "version": "1.1.0",
            "primary_column": "geometry",
            "columns": {"geometry": column_meta},
        }
        table = table.replace_schema_metadata({b"geo": json.dumps(geo).encode()})
    buffer = io.BytesIO()
    pq.write_table(table, buffer)
    return buffer.getvalue()


def test_geoparquet_takes_its_crs_and_defaults_to_crs84() -> None:
    rd = read_shapes(
        geoparquet(
            [TOWER_RD],
            {"encoding": "WKB", "geometry_types": ["Point"], "crs": CRS(28992).to_json_dict()},
        ),
        "areas.parquet",
    )
    assert rd.crs == "Amersfoort / RD New"
    assert metres_apart(point_of(rd.features[0]), TOWER_WGS84) < 1.0
    assert rd.features[0]["properties"] == {"Naam": "P0"}

    plain = read_shapes(
        geoparquet([(4.6, 52.5)], {"encoding": "WKB", "geometry_types": ["Point"]}),
        "areas.parquet",
    )
    assert point_of(plain.features[0]) == pytest.approx((4.6, 52.5))

    with pytest.raises(ShapeFileError, match="without GeoParquet metadata"):
        read_shapes(geoparquet([(4.6, 52.5)], None), "areas.parquet")
    with pytest.raises(ShapeFileError, match="not supported"):
        read_shapes(geoparquet([(4.6, 52.5)], {"encoding": "point"}), "areas.parquet")


@pytest.mark.asyncio
async def test_the_endpoint_reads_for_features_write_and_says_why_it_refuses(client, db, tmp_path):
    project = await create_project(db)
    admin = await project_actor(client, db, project, Role.PROJECT_ADMIN)
    url = f"/api/v1/projects/{project.id}/features/read-file"
    data = shapefile_zip(tmp_path, [TOWER_RD], ["Toren"], RD_NEW_ESRI)

    read = await client.post(url, files={"file": ("areas.zip", data)}, headers=admin.headers)
    assert read.status_code == 200, read.text
    body = read.json()
    assert body["crs"] == "Amersfoort / RD New"
    assert body["features"][0]["properties"]["Naam"] == "Toren"
    assert metres_apart(point_of(body["features"][0]), TOWER_WGS84) < 1.0

    refused = await client.post(
        url, files={"file": ("areas.zip", b"not a zip")}, headers=admin.headers
    )
    assert refused.status_code == 422
    assert "not a zip" in refused.json()["detail"]

    viewer = await project_actor(client, db, project, Role.PROJECT_VIEWER)
    forbidden = await client.post(url, files={"file": ("areas.zip", data)}, headers=viewer.headers)
    assert forbidden.status_code == 403


GEOPARQUET = Path(__file__).resolve().parents[1] / "fixtures" / "geoparquet"


def fixture_bytes(name: str) -> bytes:
    return base64.b64decode((GEOPARQUET / f"{name}.parquet.b64").read_text().strip())


def test_geoparquet_files_from_geopandas_are_read() -> None:
    """The files the browser read until D486, written by GeoPandas: snappy and zstd."""
    areas = read_shapes(fixture_bytes("areas"), "areas.parquet")
    assert [(f["properties"]["name"], f["geometry"]["type"]) for f in areas.features] == [
        ("North block", "Polygon"),
        ("Patrol road", "LineString"),
    ]
    assert areas.features[0]["geometry"]["coordinates"][0][0] == pytest.approx((4.6, 52.5))
    camp = read_shapes(fixture_bytes("camp-zstd"), "camp.parquet")
    assert camp.features[0]["properties"]["NAME"] == "Camp"
    assert point_of(camp.features[0]) == pytest.approx((4.7, 52.6))
    with pytest.raises(ShapeFileError, match="without GeoParquet metadata"):
        read_shapes(fixture_bytes("plain"), "plain.parquet")
