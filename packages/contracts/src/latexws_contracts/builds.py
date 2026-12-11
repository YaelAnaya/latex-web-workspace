"""REST DTOs for builds, logs, diagnostics, artifacts and SyncTeX (camelCase on the wire).

Routes (``P`` = ``/api/v1/projects/{projectId}``):

* ``POST P/builds`` (``Idempotency-Key`` header) → 202 :class:`Build`
* ``GET P/builds`` → :class:`BuildList`; ``GET P/builds/{id}`` → :class:`Build`
* ``POST P/builds/{id}/cancel`` → 202 :class:`Build`
* ``GET P/builds/{id}/logs?offset=&limit=`` → :class:`LogChunk`
* ``GET P/diagnostics?source=build&buildId=&path=`` → :class:`DiagnosticList`
* ``GET P/artifacts/latest`` → :class:`LatestArtifact`
* ``GET P/artifacts/{id}/pdf`` → ``application/pdf`` (Range/206, strong ETag)
* ``POST P/artifacts/{id}/sync`` :class:`ForwardSyncRequest` | :class:`InverseSyncRequest`
  → :class:`SyncBoxesResult` | :class:`SyncLocationsResult`

Coordinates follow BACKEND_SCHEMA §3: PDF user space (unrotated), 1-based page, bottom-left
origin, PDF points; text positions are 0-based line and 0-based UTF-16 character.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import Field

from ._base import CamelModel, CamelRequest

Engine = Literal["pdflatex", "xelatex", "lualatex"]
BuildStatus = Literal[
    "queued",
    "preparing",
    "running",
    "canceling",
    "validating",
    "succeeded",
    "failed",
    "canceled",
    "interrupted",
]
BuildTrigger = Literal["manual", "auto", "cli", "mcp"]
SourceLabel = Literal["saved", "stale"]
Sha256 = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]

TERMINAL_BUILD_STATUSES: frozenset[str] = frozenset(
    {"succeeded", "failed", "canceled", "interrupted"}
)


# --- builds -------------------------------------------------------------------


class BuildCreateRequest(CamelRequest):
    root_tex: str | None = Field(
        default=None,
        max_length=1024,
        description="Project-relative root .tex; defaults to the project setting",
    )
    engine: Engine | None = Field(default=None, description="Defaults to the project setting")
    saved_only: bool = Field(
        default=False,
        description=(
            "Build the saved files even if the editor reports unsaved buffers. The build is "
            "then labelled `stale`. Without it CLI/MCP requests get 409 DIRTY_DOCUMENT."
        ),
    )


class Build(CamelModel):
    id: str
    project_id: str
    root_tex: str
    engine: Engine
    status: BuildStatus
    trigger: BuildTrigger
    source_label: SourceLabel = Field(
        default="saved",
        description="`stale` when unsaved editor buffers existed and were not included",
    )
    artifact_id: str | None = None
    error_code: str | None = None
    error_message: str | None = None
    exit_code: int | None = None
    created_at: datetime
    started_at: datetime | None = None
    finished_at: datetime | None = None
    log_truncated: bool = False
    coalesced: bool = Field(
        default=False,
        description="True when this request was merged into an already queued build",
    )


class WorkerStatus(CamelModel):
    available: bool = Field(description="Heartbeat fresh; new builds are dispatched only then")
    state: Literal["idle", "busy", "stopping", "unknown"]
    heartbeat_age_seconds: float | None = None
    worker_version: str | None = None


class BuildList(CamelModel):
    items: list[Build]
    next_cursor: str | None = None
    worker: WorkerStatus


# --- logs ---------------------------------------------------------------------


class LogChunk(CamelModel):
    build_id: str
    offset: int = Field(ge=0, description="Byte offset of the first byte of `text`")
    next_offset: int = Field(ge=0, description="Byte offset to request next")
    text: str = Field(description="UTF-8 decoded; never splits a multi-byte character")
    size: int = Field(ge=0, description="Bytes currently available")
    eof: bool = Field(description="Build finished and nextOffset reached the end of the log")
    truncated: bool = Field(description="The worker stopped writing at its byte limit")


# --- diagnostics --------------------------------------------------------------


class Position(CamelModel):
    line: int = Field(ge=0)
    character: int = Field(ge=0)


class Range(CamelModel):
    start: Position
    end: Position


class Diagnostic(CamelModel):
    source: Literal["lsp", "build"]
    message: str
    severity: Literal["error", "warning", "info", "hint"]
    path: str | None = None
    range: Range | None = None
    build_id: str | None = None
    tool: str | None = Field(default=None, description="tex, bibtex, biber or latexmk")
    raw: str | None = None
    stale: bool = Field(description="The file changed on disk since the build snapshot")


class DiagnosticList(CamelModel):
    build_id: str | None
    items: list[Diagnostic]
    stale: bool = Field(description="Some source file changed since the build snapshot")


# --- artifacts ----------------------------------------------------------------


class Artifact(CamelModel):
    id: str
    project_id: str
    build_id: str
    pdf_sha256: Sha256
    byte_length: int = Field(gt=0)
    has_synctex: bool
    server_validated: bool
    created_at: datetime


class LatestArtifact(CamelModel):
    artifact: Artifact
    build: Build
    stale: bool = Field(description="Saved sources or editor buffers differ from the snapshot")
    changed_paths: list[str] = Field(description="Paths changed/added/removed on disk")
    dirty_paths: list[str] = Field(description="Unsaved paths reported by the editor lease")


# --- SyncTeX ------------------------------------------------------------------


class ForwardSyncRequest(CamelRequest):
    direction: Literal["forward"]
    path: str = Field(min_length=1, max_length=1024)
    position: Position
    disk_hash: Sha256 = Field(description="Hash of the file the cursor is in (must match build)")


class InverseSyncRequest(CamelRequest):
    direction: Literal["inverse"]
    page: int = Field(ge=1, le=100_000)
    x: float = Field(ge=-1e6, le=1e6)
    y: float = Field(ge=-1e6, le=1e6)


SyncRequest = Annotated[ForwardSyncRequest | InverseSyncRequest, Field(discriminator="direction")]


class SyncBox(CamelModel):
    page: int = Field(ge=1)
    x: float
    y: float
    width: float = Field(ge=0)
    height: float = Field(ge=0)


class SyncLocation(CamelModel):
    path: str
    position: Position
    disk_hash: Sha256 = Field(description="Hash of the file in the build snapshot")


class SyncBoxesResult(CamelModel):
    kind: Literal["boxes"] = "boxes"
    artifact_id: str
    boxes: list[SyncBox]


class SyncLocationsResult(CamelModel):
    kind: Literal["locations"] = "locations"
    artifact_id: str
    locations: list[SyncLocation]


SyncResult = Annotated[SyncBoxesResult | SyncLocationsResult, Field(discriminator="kind")]


# --- event payloads (``EventEnvelope.data``) -----------------------------------------


class BuildStatusEventData(CamelModel):
    """``build.status``: a build changed state (refetch ``GET P/builds/{id}``)."""

    build_id: str
    status: BuildStatus
    trigger: BuildTrigger
    error_code: str | None = None
    artifact_id: str | None = None


class BuildLogAvailableEventData(CamelModel):
    """``build.log_available``: more log bytes can be read; ``final`` after the build ended."""

    build_id: str
    bytes: int = Field(ge=0)
    final: bool


class ArtifactReadyEventData(CamelModel):
    """``artifact.ready``: a validated PDF became the project's last good artifact."""

    artifact_id: str
    build_id: str
    pdf_sha256: Sha256
    byte_length: int = Field(gt=0)
    has_synctex: bool


class DiagnosticsUpdatedEventData(CamelModel):
    """``diagnostics.updated``: build diagnostics were replaced by those of ``buildId``."""

    source: Literal["build"]
    build_id: str
    count: int = Field(ge=0)
    errors: int = Field(default=0, ge=0)
    warnings: int = Field(default=0, ge=0)
