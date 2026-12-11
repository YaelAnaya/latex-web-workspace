"""Files, documents, editor lease, drafts and session DTOs (M2-02/04/05).

Paths are project-relative, ``/``-separated UTF-8 strings carried in the body or query string,
never interpolated into URL paths. ``diskHash`` is the SHA-256 hex digest of the exact bytes on
disk and is also the strong ``ETag`` (``"<sha256>"``) of ``GET/PUT …/document``.

Event payloads (``data`` of the envelope in ``latexws_contracts.events``) are defined at the
end of this module.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import Field

from ._base import CamelModel, CamelRequest

FileKind = Literal["file", "dir", "asset"]
EolStyle = Literal["LF", "CRLF", "MIXED"]
WriteEol = Literal["LF", "CRLF"]
ChangeOrigin = Literal["ui", "cli", "mcp", "external"]
Sha256 = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$", description="SHA-256 hex")]
RelPath = Annotated[str, Field(min_length=1, max_length=1024)]
Generation = Annotated[str, Field(min_length=1, max_length=64)]


# --- tree --------------------------------------------------------------------------


class FileEntry(CamelModel):
    name: str
    path: str
    kind: FileKind
    size: int | None = Field(description="Bytes; null for directories")
    modified_at: datetime
    textual: bool | None = Field(description="True if editable as UTF-8 text; null for directories")


class FileList(CamelModel):
    """One directory level: directories first, then files, in natural order."""

    parent: str
    items: list[FileEntry]
    next_cursor: str | None = None


class FileManifest(CamelModel):
    """Precondition value for renaming/deleting: a file's hash or a directory's manifest."""

    path: str
    kind: Literal["file", "dir"]
    hash: str = Field(description="diskHash for files, manifest hash for directories")
    entry_count: int


class FileRenameRequest(CamelRequest):
    source: RelPath = Field(alias="from")
    to: RelPath
    base_hash: Sha256 | None = Field(default=None, description="Required for files")
    manifest_hash: Sha256 | None = Field(default=None, description="Required for directories")
    generation: Generation | None = Field(
        default=None,
        description="Editor lease generation (browser editor; required while a lease is active)",
    )


# --- documents -------------------------------------------------------------------------


class DocumentSnapshot(CamelModel):
    path: str
    text: str = Field(description="UTF-8 text with '\\n' line endings (BOM removed)")
    disk_hash: str
    eol: EolStyle
    bom: bool


class DocumentWriteRequest(CamelRequest):
    """``PUT …/document`` with ``If-Match: "<diskHash>"`` (overwrite) or ``If-None-Match: *``.

    ``text`` uses ``\\n``; the server re-applies ``eol``/``bom`` (defaulting to the file's
    current style, or LF/no BOM on create). A ``MIXED`` file requires an explicit ``eol``.
    ``generation``/``version`` identify the editor buffer; a matching draft is removed after
    the save.
    """

    path: RelPath
    text: str
    eol: WriteEol | None = None
    bom: bool | None = None
    generation: Generation | None = None
    version: int | None = Field(default=None, ge=0)


class DocumentWriteResult(CamelModel):
    path: str
    disk_hash: str
    eol: WriteEol
    bom: bool
    created: bool
    generation: str | None = None
    version: int | None = None


# --- editor lease ----------------------------------------------------------------------


class LeaseAcquireRequest(CamelRequest):
    takeover: bool = Field(
        default=False, description="Replace another tab's active lease (after a warning)"
    )
    dirty_paths: list[RelPath] = Field(default_factory=list, max_length=500)


class LeaseRenewRequest(CamelRequest):
    generation: Generation
    dirty_paths: list[RelPath] = Field(default_factory=list, max_length=500)


class Lease(CamelModel):
    generation: str
    expires_at: datetime
    heartbeat_seconds: int
    ttl_seconds: int
    dirty_paths: list[str]


class LeaseStatus(CamelModel):
    active: bool
    expires_at: datetime | None = None
    dirty_paths: list[str] = Field(default_factory=list)


# --- drafts -------------------------------------------------------------------------------


class DraftSupersede(CamelRequest):
    """The exact draft of another editor generation that this write replaces."""

    generation: Generation
    version: int = Field(ge=0, description="bufferVersion of the draft being replaced")


class DraftWriteRequest(CamelRequest):
    """Store an unsaved buffer.

    A draft left by another editor generation (e.g. a crashed tab) is never replaced silently:
    the write is refused with ``409 DRAFT_RECOVERY_PENDING`` (``pendingDraft`` describes it)
    unless ``supersede`` names that exact draft, proving the user restored or resolved it.
    """

    path: RelPath
    text: str
    base_hash: Sha256 | None = Field(description="diskHash the buffer was loaded from")
    eol: EolStyle
    bom: bool
    generation: Generation
    buffer_version: int = Field(ge=0)
    supersede: DraftSupersede | None = None


class Draft(CamelModel):
    path: str
    base_hash: str | None
    eol: EolStyle
    bom: bool
    generation: str
    buffer_version: int
    updated_at: datetime
    size_bytes: int
    disk_hash: str | None = Field(
        default=None, description="Current diskHash (null if the file is missing/unreadable)"
    )
    text: str | None = Field(default=None, description="Only when a single path is requested")


class DraftList(CamelModel):
    items: list[Draft]


# --- session -----------------------------------------------------------------------------


class CursorPosition(CamelRequest):
    line: int = Field(ge=0)
    character: int = Field(ge=0)


class SessionTab(CamelRequest):
    path: RelPath
    cursor: CursorPosition
    scroll_top: float = Field(default=0, ge=0, allow_inf_nan=False)


class SessionUpdateRequest(CamelRequest):
    """Replaces the whole session. Tab order is the array order."""

    active_path: RelPath | None = None
    tabs: list[SessionTab] = Field(default_factory=list, max_length=100)
    layout: dict[str, Any] = Field(default_factory=dict)
    viewer: dict[str, Any] = Field(default_factory=dict)


class SessionState(CamelModel):
    active_path: str | None
    tabs: list[SessionTab]
    layout: dict[str, Any]
    viewer: dict[str, Any]
    updated_at: datetime | None = None


# --- event payloads ------------------------------------------------------------------------


class DocumentChangedData(CamelModel):
    path: str
    disk_hash: str
    origin: ChangeOrigin


class FileCreatedData(CamelModel):
    path: str
    kind: FileKind
    disk_hash: str | None = None
    origin: ChangeOrigin


class FileDeletedData(CamelModel):
    path: str
    kind: FileKind
    origin: ChangeOrigin


class FileRenamedData(CamelModel):
    source: str = Field(alias="from")
    to: str
    kind: FileKind
    disk_hash: str | None = None
    origin: ChangeOrigin


LeaseChange = Literal["acquired", "taken_over", "updated", "released"]


class LeaseChangedData(CamelModel):
    change: LeaseChange
    active: bool
    generation: str | None = None
    expires_at: datetime | None = None
    dirty_paths: list[str] = Field(default_factory=list)
