"""The files features are imported from (decision D488): the import saves the file as it was
uploaded together with the features kept from it, in one request; each feature remembers what
the file gave it, so its page can offer the file for download and "Restore from file" puts its
name and shape back. A file is stored only when at least one feature is saved from it."""

import json
import re
import uuid
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, Form, HTTPException, UploadFile, status
from fastapi.responses import StreamingResponse
from pydantic import TypeAdapter, ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from protect_api.audit import record_audit
from protect_api.crud import flush_or_409, geojson_to_geom
from protect_api.deps import ProjectContext, require_permission
from protect_api.routers.entities import _project_feature, feature_read
from protect_api.schemas.domain import (
    FeatureFileListed,
    FeatureFileRead,
    FeatureRead,
    ImportedFeatureCreate,
)
from protect_api.shape_files import MAX_FILE_BYTES, MAX_SHAPES
from shared.config import get_settings
from shared.database import get_session
from shared.domain.fence import recompute_fence
from shared.enums import FeatureType
from shared.models import Feature, FeatureFile
from shared.permissions import Permission
from shared.storage import put_object, remove_object, sha256, stream_object
from shared.timeutil import utc_now

router = APIRouter(prefix="/projects/{project_id}", tags=["features"])

KEY_PREFIX = "feature-files"
_UNSAFE = re.compile(r"[^A-Za-z0-9._-]+")
_FEATURES = TypeAdapter(list[ImportedFeatureCreate])


def file_key(project_id: uuid.UUID, file_id: uuid.UUID, filename: str) -> str:
    """Where a file is kept in the uploads bucket: by project and file, under a name that is
    safe in a key; the original name stays on the row."""
    safe = _UNSAFE.sub("_", filename).strip("._") or "file"
    return f"{KEY_PREFIX}/{project_id}/{file_id}/{safe[:120]}"


@router.post(
    "/features/import",
    response_model=list[FeatureRead],
    status_code=status.HTTP_201_CREATED,
)
async def import_features(
    file: UploadFile,
    features: str = Form(description="The kept features, a JSON list of ImportedFeatureCreate"),
    crs: str | None = Form(default=None, max_length=255),
    context: ProjectContext = Depends(require_permission(Permission.FEATURES_WRITE)),
    session: AsyncSession = Depends(get_session),
) -> list[FeatureRead]:
    """Save the features kept from a file and the file itself, in one go (decision D488). Every
    name is checked first, so a name in use refuses the whole import with the names that
    clash rather than leaving half of it."""
    try:
        rows = _FEATURES.validate_python(json.loads(features))
    except (ValueError, ValidationError) as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, f"The features are not readable: {exc}"
        ) from None
    if not rows:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "No feature to import")
    if len(rows) > MAX_SHAPES:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"At most {MAX_SHAPES} features are imported at once",
        )
    data = await file.read(MAX_FILE_BYTES + 1)
    if len(data) > MAX_FILE_BYTES:
        raise HTTPException(
            status.HTTP_413_CONTENT_TOO_LARGE, f"The file exceeds {MAX_FILE_BYTES} bytes"
        )
    if not data:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "The file is empty")
    names = [r.name.strip() for r in rows]
    twice = sorted({n for n in names if names.count(n) > 1})
    taken = sorted(
        (
            await session.scalars(
                select(Feature.name).where(
                    Feature.project_id == context.project.id, Feature.name.in_(names)
                )
            )
        ).all()
    )
    if twice or taken:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "These names are in use already: " + ", ".join(sorted(set(twice) | set(taken))),
        )
    filename = (file.filename or "import")[:255]
    stored = FeatureFile(
        project_id=context.project.id,
        filename=filename,
        content_type=(file.content_type or "application/octet-stream")[:255],
        size_bytes=len(data),
        sha256=sha256(data),
        object_key="",
        crs=crs,
        created_by_user_id=context.user.id,
    )
    session.add(stored)
    await session.flush()
    stored.object_key = file_key(context.project.id, stored.id, filename)
    made: list[Feature] = []
    for row, name in zip(rows, names, strict=True):
        geometry = row.geometry.as_dict()
        feature = Feature(
            project_id=context.project.id,
            feature_type=row.feature_type,
            name=name,
            geom=geojson_to_geom(geometry),
            icon_key=row.icon_key,
            color=row.color,
            attributes={**row.attributes, "imported_from": filename},
            import_file_id=stored.id,
            imported={
                "name": name,
                "geometry": geometry,
                "properties": row.source.properties,
                # JSONB keeps an object's keys in its own order, a list in the file's
                "columns": list(row.source.properties),
                "index": row.source.index,
                "part": row.source.part,
            },
        )
        session.add(feature)
        made.append(feature)
    await flush_or_409(session, "Feature")
    await put_object(
        get_settings().minio_bucket_uploads, stored.object_key, data, stored.content_type
    )
    await record_audit(
        session,
        user=context.user,
        action="features.imported",
        object_type="feature_file",
        object_id=str(stored.id),
        project_id=context.project.id,
        details={"filename": filename, "bytes": len(data), "features": names},
    )
    await session.commit()
    return [feature_read(f) for f in made]


async def _project_file(
    session: AsyncSession, context: ProjectContext, file_id: uuid.UUID
) -> FeatureFile:
    row = await session.scalar(
        select(FeatureFile).where(
            FeatureFile.id == file_id, FeatureFile.project_id == context.project.id
        )
    )
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such file")
    return row


#: The most files one list returns; a project imports a handful, not hundreds.
MAX_LISTED = 200


@router.get("/feature-files", response_model=list[FeatureFileListed])
async def list_feature_files(
    context: ProjectContext = Depends(require_permission(Permission.PROJECT_READ)),
    session: AsyncSession = Depends(get_session),
) -> list[FeatureFileListed]:
    """The project's stored import files, newest first, with how many features still come
    from each (decision D488)."""
    counts = (
        select(Feature.import_file_id, func.count().label("n"))
        .where(Feature.project_id == context.project.id, Feature.import_file_id.is_not(None))
        .group_by(Feature.import_file_id)
        .subquery()
    )
    rows = await session.execute(
        select(FeatureFile, func.coalesce(counts.c.n, 0))
        .outerjoin(counts, counts.c.import_file_id == FeatureFile.id)
        .where(FeatureFile.project_id == context.project.id)
        .order_by(FeatureFile.created_at.desc())
        .limit(MAX_LISTED)
    )
    return [
        FeatureFileListed(**FeatureFileRead.model_validate(f).model_dump(), features=int(n))
        for f, n in rows.all()
    ]


@router.get("/feature-files/{file_id}", response_model=FeatureFileRead)
async def get_feature_file(
    file_id: uuid.UUID,
    context: ProjectContext = Depends(require_permission(Permission.PROJECT_READ)),
    session: AsyncSession = Depends(get_session),
) -> FeatureFile:
    return await _project_file(session, context, file_id)


@router.get("/feature-files/{file_id}/download")
async def download_feature_file(
    file_id: uuid.UUID,
    context: ProjectContext = Depends(require_permission(Permission.PROJECT_READ)),
    session: AsyncSession = Depends(get_session),
) -> StreamingResponse:
    """The file as it was uploaded, byte for byte, under its own name."""
    row = await _project_file(session, context, file_id)
    plain = row.filename.encode("ascii", "replace").decode().replace('"', "")
    return StreamingResponse(
        stream_object(get_settings().minio_bucket_uploads, row.object_key),
        media_type=row.content_type,
        headers={
            "Content-Disposition": (
                f"attachment; filename=\"{plain}\"; filename*=UTF-8''{quote(row.filename)}"
            )
        },
    )


@router.post("/features/{feature_id}/restore", response_model=FeatureRead)
async def restore_feature(
    feature_id: uuid.UUID,
    context: ProjectContext = Depends(require_permission(Permission.FEATURES_WRITE)),
    session: AsyncSession = Depends(get_session),
) -> FeatureRead:
    """Put back the name and the shape the import file gave the feature (decision D488). The
    type, the colour and the rest stay as they are."""
    feature = await _project_feature(session, context, feature_id)
    if feature.imported is None:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "This feature was not imported from a stored file"
        )
    before: dict[str, Any] = {"name": feature.name}
    feature.name = feature.imported["name"]
    feature.geom = geojson_to_geom(feature.imported["geometry"])
    await flush_or_409(session, "Feature")
    if feature.feature_type == FeatureType.FENCE:
        await recompute_fence(session, feature.id, utc_now())
    await record_audit(
        session,
        user=context.user,
        action="feature.restored",
        object_type="feature",
        object_id=str(feature.id),
        project_id=context.project.id,
        details={"from": before, "file_id": str(feature.import_file_id)},
    )
    await session.commit()
    await session.refresh(feature)
    return feature_read(feature)


@router.delete("/feature-files/{file_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_feature_file(
    file_id: uuid.UUID,
    context: ProjectContext = Depends(require_permission(Permission.FEATURES_WRITE)),
    session: AsyncSession = Depends(get_session),
) -> None:
    """Delete a stored import file (decision D488). Only the file goes: the features made from
    it stay, and each keeps what the file gave it, so it can still be restored; the download
    is what is lost."""
    row = await _project_file(session, context, file_id)
    key = row.object_key
    await record_audit(
        session,
        user=context.user,
        action="feature_file.deleted",
        object_type="feature_file",
        object_id=str(row.id),
        project_id=context.project.id,
        details={"filename": row.filename, "bytes": row.size_bytes},
    )
    await session.delete(row)
    await session.commit()
    await remove_object(get_settings().minio_bucket_uploads, key)
