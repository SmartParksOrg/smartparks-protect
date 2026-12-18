"""Public species observations (phase 55, decision D491): what GBIF holds around a project, for
the species the project follows, read live and kept a day. The project's list is
`settings["gbif_taxa"]`, set by a project admin; nothing of GBIF's is stored beyond the cache.
The map shows them inside the areas the project names alone (`settings["gbif_areas"]`, the ids
of its zones and geofences): a map full of everyone's records gives no overview and asks GBIF for
ground the project does not work on."""

from __future__ import annotations

import uuid
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError

#: Where a project keeps the taxa it follows.
TAXA_KEY = "gbif_taxa"
#: The most taxa one project follows: a list a ranger reads, not a checklist.
MAX_TAXA = 50
#: Where a project keeps the areas its map shows the observations in: ids of its features.
AREAS_KEY = "gbif_areas"
#: The most areas one project names.
MAX_AREAS = 20


class Taxon(BaseModel):
    """A species or a higher group of GBIF's backbone the project follows: its key, a name in
    words, the scientific name and the rank."""

    model_config = ConfigDict(extra="forbid")

    key: int = Field(gt=0)
    name: str = Field(min_length=1, max_length=200)
    scientific_name: str = Field(min_length=1, max_length=200)
    rank: str = Field(min_length=1, max_length=32)


#: Where a project switches GBIF off without losing its list: true is off, absent is on.
OFF_KEY = "gbif_off"

_TAXA = TypeAdapter(list[Taxon])
_AREAS = TypeAdapter(list[uuid.UUID])


def project_areas(settings: dict[str, Any] | None) -> list[uuid.UUID]:
    """The features a project's map shows the observations in, in its order. Malformed is an
    error, as for the taxa."""
    areas = _AREAS.validate_python((settings or {}).get(AREAS_KEY) or [])
    if len(areas) > MAX_AREAS:
        raise ValueError(f"A project names at most {MAX_AREAS} areas for its observations")
    return areas


def project_taxa(settings: dict[str, Any] | None) -> list[Taxon]:
    """The taxa a project follows, in its order. A malformed list is an error, raised: the
    project update refuses one, so a stored one means a bug."""
    raw = (settings or {}).get(TAXA_KEY) or []
    taxa = _TAXA.validate_python(raw)
    if len(taxa) > MAX_TAXA:
        raise ValueError(f"A project follows at most {MAX_TAXA} taxa")
    return taxa


def source_on(settings: dict[str, Any] | None) -> bool:
    """Whether the project uses GBIF: on unless switched off. Off keeps the list and the
    areas; the map's layer and the areas' cards show nothing."""
    off = (settings or {}).get(OFF_KEY, False)
    if not isinstance(off, bool):
        raise ValueError("Whether GBIF is off is true or false")
    return not off


def check_taxa(settings: dict[str, Any] | None) -> str | None:
    """Why a settings document's list of taxa cannot be kept, or None when it can."""
    try:
        project_taxa(settings)
        project_areas(settings)
        source_on(settings)
    except (ValidationError, ValueError) as error:
        return str(error).splitlines()[0]
    return None


__all__ = [
    "AREAS_KEY",
    "MAX_AREAS",
    "MAX_TAXA",
    "OFF_KEY",
    "TAXA_KEY",
    "Taxon",
    "check_taxa",
    "project_areas",
    "project_taxa",
    "source_on",
]
