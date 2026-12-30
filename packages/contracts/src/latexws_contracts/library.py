"""Reference library DTOs (ADR-0007 §3): ``/library/*`` and the per-project usage routes.

References are exchanged as BibTeX: create, replace and import take BibTeX text and every
reference keeps its fields as parsed (raw values with their delimiters, ``#`` concatenations and
macros). The limits below are the domain's (``latex_api.domain.library``); a test keeps them
equal.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import Field, field_validator

from ._base import CamelModel, CamelRequest

CITEKEY_MAX = 200
FIELDS_MAX = 100
FIELD_VALUE_MAX = 20_000
IMPORT_MAX_BYTES = 5 * 1024 * 1024
IMPORT_MAX_ENTRIES = 5000
BATCH_MAX = 500

ORGANISATION_NAME_MAX = 80

ReadingState = Literal["unread", "reading", "read"]
TagColor = Literal["gray", "red", "orange", "yellow", "green", "teal", "blue", "purple"]
ImportStatus = Literal["new", "identical", "conflict"]
ConflictReason = Literal["citekey", "doi"]
ImportResolution = Literal["skip", "replace"]
ImportWarningKind = Literal["malformed", "invalid", "duplicate-key"]
LibraryFileState = Literal["absent", "synced", "modified", "missing", "unavailable"]


class ReferenceField(CamelModel):
    name: str = Field(description="Lowercased field name")
    value: str = Field(
        description="Raw BibTeX value as written: delimiters, `#` concatenation and macros kept"
    )


class ReferenceFile(CamelModel):
    """The temporary PDF of a reference (ADR-0014)."""

    original_name: str = Field(description="Name of the uploaded file")
    size_bytes: int = Field(gt=0)
    added_at: datetime
    expires_at: datetime = Field(
        description="When the copy may be deleted; opening the PDF postpones it"
    )


class ProjectSummary(CamelModel):
    id: str
    display_name: str


class CollectionSummary(CamelModel):
    id: str
    name: str


class TagSummary(CamelModel):
    id: str
    name: str
    color: TagColor


class Reference(CamelModel):
    id: str
    citekey: str = Field(max_length=CITEKEY_MAX)
    entry_type: str = Field(description="Lowercased entry type, e.g. `article`")
    fields: list[ReferenceField] = Field(max_length=FIELDS_MAX, description="In source order")
    doi: str | None = Field(
        default=None, description="Normalised: lowercase, without the doi.org or `doi:` prefix"
    )
    author: str | None = Field(default=None, description="Plain text (braces removed)")
    title: str | None = None
    year: str | None = None
    project_count: int = Field(ge=0, description="Projects that use this reference")
    projects: list[ProjectSummary] = Field(description="Those projects, by name")
    file: ReferenceFile | None = Field(default=None, description="Its temporary PDF, if any")
    collections: list[CollectionSummary] = Field(description="Where it is filed, by name")
    tags: list[TagSummary] = Field(description="By name")
    favorite: bool = False
    reading_state: ReadingState = "unread"
    created_at: datetime
    updated_at: datetime


class ReferenceList(CamelModel):
    items: list[Reference]
    total: int = Field(ge=0, description="References matching the filters across all pages")
    next_cursor: str | None = None


class BibtexRequest(CamelRequest):
    bibtex: str = Field(
        min_length=1,
        max_length=IMPORT_MAX_BYTES,
        description=(
            "BibTeX text. Create/replace: exactly one entry. Import: at most 5 MiB (UTF-8) and "
            f"{IMPORT_MAX_ENTRIES} entries."
        ),
    )


class ImportRequest(BibtexRequest):
    resolutions: dict[str, ImportResolution] = Field(
        default_factory=dict,
        max_length=IMPORT_MAX_ENTRIES,
        description=(
            "Per citekey (case-insensitive) choice for conflicts: `skip` (default) or `replace` "
            "(overwrite the existing reference named by `existingId` in the preview). Identical "
            "entries and duplicates inside the payload are always skipped."
        ),
    )


class ImportItem(CamelModel):
    citekey: str
    entry_type: str
    title: str | None = None
    status: ImportStatus
    existing_id: str | None = Field(
        default=None, description="The library reference it conflicts with or is identical to"
    )
    reason: ConflictReason | None = Field(
        default=None,
        description=(
            "`citekey`: the key exists with other content (or repeats in the payload); "
            "`doi`: the DOI belongs to a reference with another key"
        ),
    )


class ImportWarning(CamelModel):
    kind: ImportWarningKind
    message: str
    line: int | None = Field(default=None, description="1-based line (malformed entries)")
    key: str | None = None
    reason: str | None = Field(default=None, description="Parser code for `malformed`")


class ImportPreview(CamelModel):
    items: list[ImportItem] = Field(description="Every valid parsed entry, in source order")
    warnings: list[ImportWarning] = Field(
        description=(
            "Malformed entries (not importable), entries over the limits (`invalid`, skipped on "
            "import) and keys repeated in the payload"
        )
    )


class ImportResult(CamelModel):
    created: int = Field(ge=0)
    replaced: int = Field(ge=0)
    skipped: int = Field(ge=0, description="Identical, unresolved conflicts, duplicates, invalid")


class ReferenceBatchUsageRequest(CamelRequest):
    reference_ids: list[str] = Field(
        min_length=1, max_length=BATCH_MAX, description="Unique reference ids (1 to 500)"
    )
    project_id: str
    used: bool = Field(description="true: use in the project; false: stop using")

    @field_validator("reference_ids")
    @classmethod
    def _unique(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise ValueError("referenceIds must be unique")
        return value


class ReferenceBatchResult(CamelModel):
    items: list[Reference] = Field(description="The references, in request order")


# --- organisation (ADR-0016) ------------------------------------------------------------------

OrganisationName = Annotated[str, Field(min_length=1, max_length=ORGANISATION_NAME_MAX)]


class Collection(CamelModel):
    id: str
    name: str
    parent_id: str | None = Field(default=None, description="Omitted at the top level")
    reference_count: int = Field(ge=0, description="Filed in it, without its subcollections")


class CollectionList(CamelModel):
    items: list[Collection]


class CollectionCreateRequest(CamelRequest):
    name: OrganisationName
    parent_id: str | None = None


class CollectionUpdateRequest(CamelRequest):
    name: OrganisationName | None = None
    parent_id: str | None = Field(
        default=None, description="`null` moves it to the top; leave it out to not move it"
    )


class Tag(CamelModel):
    id: str
    name: str
    color: TagColor
    reference_count: int = Field(ge=0)


class TagList(CamelModel):
    items: list[Tag]


class TagCreateRequest(CamelRequest):
    name: OrganisationName
    color: TagColor = "gray"


class TagUpdateRequest(CamelRequest):
    name: OrganisationName | None = None
    color: TagColor | None = None


class ReferenceOrganizeRequest(CamelRequest):
    reference_ids: list[str] = Field(
        min_length=1, max_length=BATCH_MAX, description="Unique reference ids (1 to 500)"
    )
    add_collection_ids: list[str] = Field(default_factory=list, max_length=50)
    remove_collection_ids: list[str] = Field(default_factory=list, max_length=50)
    add_tag_ids: list[str] = Field(default_factory=list, max_length=50)
    remove_tag_ids: list[str] = Field(default_factory=list, max_length=50)
    favorite: bool | None = None
    reading_state: ReadingState | None = None


class LibraryFileStatus(CamelModel):
    path: str = Field(description="Project-relative path of the generated file")
    state: LibraryFileState = Field(
        description=(
            "`absent`: never generated; `synced`: Pliego's last generation; `modified`: changed "
            "on disk or not written by Pliego (never overwritten silently); `missing`: removed "
            "after Pliego generated it; `unavailable`: project root unavailable or in the trash"
        )
    )
    stale: bool = Field(
        description=(
            "The file is Pliego's but older than the library (a regeneration was skipped, e.g. "
            "while the project root was unavailable); `restore` brings it up to date"
        )
    )
    reference_count: int = Field(ge=0, description="References used by the project")
    loaded: bool = Field(
        description=(
            "The root .tex loads the file (`\\addbibresource{pliego.bib}` or `\\bibliography{…}` "
            "listing `pliego`), ignoring commented lines"
        )
    )
    root_tex: str | None = None


class AdoptEditsResult(CamelModel):
    created: list[str] = Field(description="Citekeys added to the library")
    updated: list[str] = Field(description="Citekeys whose library reference was replaced")
    unchanged: int = Field(ge=0)
    removed: list[str] = Field(description="Citekeys the project stopped using")
    file: LibraryFileStatus
