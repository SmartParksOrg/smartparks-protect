"""Shapes from a file that may carry its own projection (decision D486): a shapefile zip, a
GeoParquet file, or a GeoJSON document with a `crs` member. The Features page's import reads
KML, KMZ, GPX and plain GeoJSON in the browser, since those are longitude and latitude by
definition; a file in a national grid comes here, because the browser's proj4 loses the datum
shift of the grids most used (RD New about 100 m off, Belgian Lambert 72 about 190 m).

The file is read with GDAL (pyogrio) or pyarrow and brought to WGS 84 with PROJ's own choice of
transformation (pyproj). A projection with no known datum transformation is refused rather than
placed with a ballpark offset, which is the error this module exists to stop. Nothing is
stored: the shapes go back to the browser, which previews them and saves the kept ones through
the features API as before.
"""

import io
import json
import math
import tempfile
import zipfile
from dataclasses import dataclass
from datetime import date, datetime, time
from decimal import Decimal
from pathlib import Path, PurePosixPath
from typing import Any

import numpy as np
import pyarrow.parquet as pq
import pyogrio
import shapely
from pyproj import CRS
from pyproj.transformer import Transformer, TransformerGroup
from shapely.geometry import mapping
from shapely.geometry.base import BaseGeometry

#: The largest file read. A shapefile of 200 shapes is far below it; a larger file is a
#: dataset, not a set of areas.
MAX_FILE_BYTES = 50 * 1024 * 1024
#: The most shapes one file may bring, as the browser's preview counts them (`MAX_SHAPES`).
MAX_SHAPES = 200
#: The most a zip may unpack to, so a small zip cannot fill the disk.
MAX_UNPACKED_BYTES = 200 * 1024 * 1024

#: The files a shapefile zip may hold: the shapefile's own parts and the sidecars QGIS and
#: ArcGIS write beside them. Anything else (a VRT above all, which can point GDAL at other
#: files) is refused before GDAL opens the folder.
SHAPEFILE_PARTS = frozenset(
    {".shp", ".shx", ".dbf", ".prj", ".cpg", ".qmd", ".qpj", ".qix", ".sbn", ".sbx", ".xml"}
)

WGS84 = CRS.from_epsg(4326)


class ShapeFileError(ValueError):
    """The file cannot be read, said in words the person importing it can act on."""


@dataclass(frozen=True)
class FileShapes:
    #: The projection the file was in, by name, or None when it named none (then its
    #: coordinates were longitude and latitude already).
    crs: str | None
    #: GeoJSON features in WGS 84, two dimensions, with the file's attributes as properties.
    features: list[dict[str, Any]]


def read_shapes(data: bytes, file_name: str) -> FileShapes:
    """The shapes of a file, by its extension, in WGS 84."""
    if len(data) > MAX_FILE_BYTES:
        raise ShapeFileError(f"The file is larger than {MAX_FILE_BYTES // (1024 * 1024)} MB")
    extension = PurePosixPath(file_name.lower()).suffix
    if extension == ".zip":
        return _shapefile_zip(data)
    if extension == ".shp":
        raise ShapeFileError(
            "A shapefile is read from a zip with its .shp, .shx, .dbf and .prj files, "
            "since the projection and the names live beside the .shp"
        )
    if extension == ".parquet":
        return _geoparquet(data)
    if extension in (".geojson", ".json"):
        return _geojson(data)
    raise ShapeFileError(f"Unknown file type {extension or '(none)'}")


def _shapefile_zip(data: bytes) -> FileShapes:
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as exc:
        raise ShapeFileError("The file is not a zip") from exc
    members = [
        m
        for m in archive.infolist()
        if not m.is_dir()
        and not m.filename.startswith("__MACOSX/")
        and not PurePosixPath(m.filename).name.startswith(".")
    ]
    if sum(m.file_size for m in members) > MAX_UNPACKED_BYTES:
        raise ShapeFileError("The zip unpacks to more than the import reads")
    names: set[str] = set()
    for member in members:
        name = PurePosixPath(member.filename).name
        if PurePosixPath(name.lower()).suffix not in SHAPEFILE_PARTS:
            raise ShapeFileError(f"The zip holds {name}, which is not part of a shapefile")
        if name.lower() in names:
            raise ShapeFileError(f"The zip holds {name} twice")
        names.add(name.lower())
    shapefiles = sorted(n for n in names if n.endswith(".shp"))
    if not shapefiles:
        raise ShapeFileError("The zip holds no .shp file")
    with tempfile.TemporaryDirectory(prefix="protect-shapes-") as folder:
        for member in members:
            # only the base name is written, so no path in the zip reaches outside the folder
            target = Path(folder) / PurePosixPath(member.filename).name.lower()
            target.write_bytes(archive.read(member))
        crs_names: list[str] = []
        features: list[dict[str, Any]] = []
        for shp in shapefiles:
            layer = _ogr_layer(str(Path(folder) / shp))
            crs_names.append(layer.crs or "")
            features.extend(layer.features)
            _check_count(len(features))
    named = sorted({c for c in crs_names if c})
    return FileShapes(crs=", ".join(named) or None, features=features)


def _geojson(data: bytes) -> FileShapes:
    try:
        json.loads(data)
    except ValueError as exc:
        raise ShapeFileError("The file is not JSON") from exc
    return _ogr_layer(data)


def _ogr_layer(source: str | bytes) -> FileShapes:
    """One layer through GDAL: its geometry as WKB, its fields, and its projection."""
    try:
        meta, _, wkbs, fields = pyogrio.raw.read(source)
    except Exception as exc:  # GDAL's own errors carry its message, which is the reason
        raise ShapeFileError(f"The file cannot be read: {exc}") from exc
    _check_count(len(wkbs))
    names = [str(n) for n in meta["fields"]]
    columns = [np.asarray(values).tolist() for values in fields]
    rows = [
        {n: column[i] for n, column in zip(names, columns, strict=True)} for i in range(len(wkbs))
    ]
    geometries = [shapely.from_wkb(w) if w is not None else None for w in wkbs]
    return _in_wgs84(geometries, rows, meta["crs"])


def _geoparquet(data: bytes) -> FileShapes:
    """A GeoParquet file (decision D312): the `geo` metadata names the geometry column and its
    projection; WKB is the encoding read, as QGIS, ArcGIS and GeoPandas write by default."""
    try:
        parquet = pq.ParquetFile(io.BytesIO(data))
    except Exception as exc:
        raise ShapeFileError("The file is not Parquet") from exc
    metadata = parquet.schema_arrow.metadata or {}
    if b"geo" not in metadata:
        raise ShapeFileError(
            "The file is Parquet without GeoParquet metadata, so no column is known to hold "
            "the shapes"
        )
    geo = json.loads(metadata[b"geo"])
    column = geo.get("primary_column") or next(iter(geo.get("columns") or {}), None)
    spec = (geo.get("columns") or {}).get(column) if column else None
    if not column or not spec:
        raise ShapeFileError("The GeoParquet metadata names no geometry column")
    if spec.get("encoding") != "WKB":
        raise ShapeFileError(
            f"The geometry encoding {spec.get('encoding')} is not supported, WKB is"
        )
    _check_count(parquet.metadata.num_rows)
    # GeoParquet: a missing `crs` means OGC:CRS84, an explicit null means unknown
    crs: str | None
    if "crs" not in spec:
        crs = "OGC:CRS84"
    elif spec["crs"] is None:
        crs = None
    else:
        crs = CRS.from_json_dict(spec["crs"]).to_wkt()
    table = parquet.read()
    geometries = [
        shapely.from_wkb(w) if w is not None else None for w in table.column(column).to_pylist()
    ]
    rows = table.drop_columns([column]).to_pylist()
    return _in_wgs84(geometries, rows, crs)


def _check_count(count: int) -> None:
    if count > MAX_SHAPES:
        raise ShapeFileError(
            f"The file holds {count} shapes; at most {MAX_SHAPES} are imported at once"
        )


def _transformer(crs: CRS) -> Transformer | None:
    """PROJ's best available transformation to WGS 84, or None when the file is in WGS 84
    already. A ballpark offset (PROJ's answer when it knows no datum shift) is refused."""
    if crs.equals(WGS84, ignore_axis_order=True) or crs.equals(CRS("OGC:CRS84")):
        return None
    group = TransformerGroup(crs, WGS84, always_xy=True)
    if not group.transformers:
        raise ShapeFileError(
            f"No transformation from {crs.name} to WGS 84 is available on this server"
        )
    best = group.transformers[0]
    if "ballpark" in best.description.lower():
        raise ShapeFileError(
            f"The file's projection ({crs.name}) names no datum Protect knows how to shift to "
            "WGS 84, so its shapes could land hundreds of metres off. Save the file in WGS 84 "
            "(EPSG:4326) and import it again"
        )
    return best


def _in_wgs84(
    geometries: list[BaseGeometry | None], rows: list[dict[str, Any]], crs_text: str | None
) -> FileShapes:
    crs = CRS.from_user_input(crs_text) if crs_text else None
    transformer = _transformer(crs) if crs is not None else None
    features: list[dict[str, Any]] = []
    for geometry, row in zip(geometries, rows, strict=True):
        if geometry is None or geometry.is_empty:
            continue
        if transformer is not None:
            geometry = shapely.transform(geometry, lambda xy, t=transformer: _apply(t, xy))
        else:
            geometry = shapely.force_2d(geometry)
        west, south, east, north = geometry.bounds
        if not (-180 <= west <= east <= 180 and -90 <= south <= north <= 90):
            raise ShapeFileError(
                "The file names no projection (in a shapefile, the .prj file is missing) and "
                "its coordinates are not longitude and latitude"
                if crs is None
                else f"The shapes lie outside the world after reading them as {crs.name}"
            )
        features.append(
            {
                "type": "Feature",
                "geometry": mapping(geometry),
                "properties": {k: _json_value(v) for k, v in row.items()},
            }
        )
    return FileShapes(crs=crs.name if crs is not None else None, features=features)


def _apply(transformer: Transformer, xy: np.ndarray) -> np.ndarray:
    x, y = transformer.transform(xy[:, 0], xy[:, 1], errcheck=True)
    return np.column_stack([x, y])


def _json_value(value: Any) -> Any:
    """A field value as JSON takes it: dates as ISO text, NaN as null, bytes left out."""
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if isinstance(value, datetime | date | time):
        return value.isoformat()
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, bytes | bytearray | memoryview):
        return None
    if isinstance(value, np.generic):
        return _json_value(value.item())
    return value
