"""Worker spool contract, schema version 1.

The API and the build worker are separate processes that never import each other
and share no database. They communicate only through three filesystem trees:

``requests``  (API writes, worker reads; the worker mounts it read-only)::

    <requests>/<jobId>/files/<manifest path>   snapshot files (regular files only)
    <requests>/<jobId>/ready.json              ReadyManifest, published LAST via rename
    <requests>/<jobId>/cancel.json             CancelRequest, written by the API at any time
    <requests>/<jobId>/rehydrate/<stem>.pdf    sync requests only, optional: see SyncRehydrate
    <requests>/<jobId>/rehydrate/<stem>.synctex.gz

``results``  (worker writes, API reads; the API mounts it read-only)::

    <results>/_worker/heartbeat.json           WorkerHeartbeat, rewritten every ~2 s
    <results>/<jobId>/build.log                streamed build log (builds only)
    <results>/<jobId>/artifacts/<name>         pdf / synctex copies (builds only)
    <results>/<jobId>/result.json              JobResult, published via rename
    <results>/<jobId>/complete                 marker, published after result.json

``jobs``  (worker scratch, never visible to the API)::

    <jobs>/<jobId>/src, out, ...               private build tree, retained for sync queries

A sync request for a build whose scratch was cleaned up carries a ``rehydrate`` block plus the
PDF and SyncTeX files, from which the worker rebuilds a minimal tree (ADR-0004).

Ordering guarantees given by the worker:

* ``result.json`` is renamed into place only after every artifact and the log are
  final and fsynced. It is never modified afterwards.
* ``complete`` is renamed into place after ``result.json``. Its content is the
  lowercase SHA-256 hex digest of the exact bytes of ``result.json``. Consumers
  must treat a result as available only when ``complete`` exists and the digest
  matches, and must still verify every artifact path, size and sha256 before
  copying (the worker is not a trusted component).
* A job id is never reused. If ``<results>/<jobId>`` exists the worker will not
  run that request again; a request that was started and never finished is
  reported as ``interrupted`` after a worker restart.
* Results expire: after the worker's result TTL (default 24 h) artifacts and the log are
  deleted; ``result.json`` and ``complete`` remain as a tombstone while the request
  directory exists, and the whole directory goes once the API has removed the request.
  Consumers should ingest results promptly and then remove their request directory.

Wire format is camelCase JSON. Request-side models forbid unknown fields.
Coordinates follow BACKEND_SCHEMA section 3: PDF user space (unrotated), 1-based
page, bottom-left origin, PDF points; text positions are 0-based line and
0-based UTF-16 code unit character.
"""

from __future__ import annotations

import json
import re
from enum import StrEnum
from pathlib import Path
from typing import Annotated, Any, Final, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, model_validator
from pydantic.alias_generators import to_camel

SCHEMA_VERSION: Final = 1

# --- layout and marker names -------------------------------------------------

READY_MARKER = "ready.json"
CANCEL_MARKER = "cancel.json"
REQUEST_FILES_DIR = "files"
REHYDRATE_DIR = "rehydrate"

RESULT_FILE = "result.json"
COMPLETE_MARKER = "complete"
LOG_FILE = "build.log"
ARTIFACTS_DIR = "artifacts"
WORKER_STATE_DIR = "_worker"
HEARTBEAT_FILE = "heartbeat.json"
HEARTBEAT_RELATIVE_PATH = f"{WORKER_STATE_DIR}/{HEARTBEAT_FILE}"

# Appended by the worker when the log hits its byte cap (UTF-8, ASCII only).
LOG_TRUNCATION_MARKER = "\n[latexws: log truncated, byte limit reached]\n"

TMP_SUFFIX = ".tmp"  # in-flight files, never to be read by consumers

# Identifier rule shared by producer and consumer. UUIDs satisfy it.
JOB_ID_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$"
_JOB_ID_RE = re.compile(JOB_ID_PATTERN)
SHA256_PATTERN = r"^[0-9a-f]{64}$"

# Snapshot limits enforced by the worker (TRD section 3).
MAX_SNAPSHOT_BYTES = 250 * 1024 * 1024
MAX_SNAPSHOT_ENTRIES = 10_000
MAX_PATH_BYTES = 1024
MAX_TIMEOUT_SECONDS = 3600


def is_valid_job_id(value: str) -> bool:
    return bool(_JOB_ID_RE.match(value))


class Engine(StrEnum):
    PDFLATEX = "pdflatex"
    XELATEX = "xelatex"
    LUALATEX = "lualatex"


class JobKind(StrEnum):
    BUILD = "build"
    SYNC = "sync"


class TerminalStatus(StrEnum):
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELED = "canceled"
    INTERRUPTED = "interrupted"


class ErrorCode(StrEnum):
    INVALID_MANIFEST = "INVALID_MANIFEST"
    UNSUPPORTED_SCHEMA = "UNSUPPORTED_SCHEMA"
    LIMIT_EXCEEDED = "LIMIT_EXCEEDED"
    TOOLCHAIN_MISSING = "TOOLCHAIN_MISSING"
    BUILD_FAILED = "BUILD_FAILED"
    TIMEOUT = "TIMEOUT"
    NO_OUTPUT = "NO_OUTPUT"
    PDF_TOO_LARGE = "PDF_TOO_LARGE"
    WORKER_RESTARTED = "WORKER_RESTARTED"
    INTERNAL_ERROR = "INTERNAL_ERROR"
    INVALID_SYNC_REQUEST = "INVALID_SYNC_REQUEST"
    SYNC_UNAVAILABLE = "SYNC_UNAVAILABLE"
    SYNC_STALE = "SYNC_STALE"
    SYNC_FAILED = "SYNC_FAILED"


class _Model(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        extra="forbid",
    )


Sha256 = Annotated[str, Field(pattern=SHA256_PATTERN)]


# --- request side ------------------------------------------------------------


class SpoolFile(_Model):
    """One snapshot file. ``path`` is relative, POSIX separators, UTF-8."""

    path: str = Field(min_length=1)
    sha256: Sha256
    size: int = Field(ge=0)


class Position(_Model):
    """0-based line, 0-based UTF-16 code unit character."""

    line: int = Field(ge=0)
    character: int = Field(ge=0)


class ForwardSyncInput(_Model):
    direction: Literal["forward"] = "forward"
    path: str = Field(min_length=1)
    position: Position
    # Hash the caller believes the file has; the worker compares it with the
    # hash recorded in the retained build manifest and answers SYNC_STALE.
    disk_hash: Sha256 | None = None


class InverseSyncInput(_Model):
    direction: Literal["inverse"] = "inverse"
    page: int = Field(ge=1)  # 1-based
    x: float  # PDF user space, bottom-left origin, points
    y: float


SyncInput = Annotated[ForwardSyncInput | InverseSyncInput, Field(discriminator="direction")]


class SyncRehydrate(_Model):
    """What a sync request carries so the worker can answer after its scratch is gone.

    The files live in ``<request>/rehydrate/``: ``<stem>.pdf`` and ``<stem>.synctex.gz`` where
    ``<stem>`` is the stem of ``rootTex``. ``pdf`` and ``synctex`` list those two files by name
    with size and sha256, and ``files`` is the build manifest (paths and hashes) used for path
    mapping and staleness checks. Optional and additive, so ``schemaVersion`` stays 1.
    """

    root_tex: str = Field(min_length=1)
    files: list[SpoolFile] = Field(min_length=1)
    pdf: SpoolFile
    synctex: SpoolFile


class ReadyManifest(_Model):
    """``ready.json``: the complete description of a request."""

    schema_version: Literal[1] = SCHEMA_VERSION
    job_id: str = Field(pattern=JOB_ID_PATTERN)
    kind: JobKind
    project_id: str = Field(min_length=1, max_length=128)  # opaque to the worker
    # None lets the worker apply its default; the worker also clamps to its maximum.
    timeout_seconds: int | None = Field(default=None, gt=0, le=MAX_TIMEOUT_SECONDS)
    policy_version: int = Field(ge=0)
    # build jobs
    root_tex: str | None = None
    engine: Engine | None = None
    files: list[SpoolFile] = Field(default_factory=list)
    # sync jobs
    build_job_id: str | None = Field(default=None, pattern=JOB_ID_PATTERN)
    sync: SyncInput | None = None
    rehydrate: SyncRehydrate | None = None

    @model_validator(mode="after")
    def _check_kind(self) -> ReadyManifest:
        if self.kind is JobKind.BUILD:
            if self.root_tex is None or self.engine is None or not self.files:
                raise ValueError("build requests need rootTex, engine and files")
            if self.sync is not None or self.build_job_id is not None or self.rehydrate is not None:
                raise ValueError("build requests must not carry sync fields")
        else:
            if self.sync is None or self.build_job_id is None:
                raise ValueError("sync requests need sync and buildJobId")
            if self.files:
                raise ValueError("sync requests must not carry files")
        return self


class CancelRequest(_Model):
    """``cancel.json``. Only its existence is significant to the worker."""

    schema_version: Literal[1] = SCHEMA_VERSION
    job_id: str = Field(pattern=JOB_ID_PATTERN)
    requested_at: str | None = None  # RFC 3339 UTC
    reason: str | None = Field(default=None, max_length=200)


# --- worker status -----------------------------------------------------------


class WorkerHeartbeat(_Model):
    """``<results>/_worker/heartbeat.json``."""

    schema_version: Literal[1] = SCHEMA_VERSION
    worker_version: str
    pid: int
    started_at: str  # RFC 3339 UTC
    updated_at: str  # RFC 3339 UTC
    seq: int = Field(ge=0)  # increments on every write
    state: Literal["idle", "busy", "stopping"]
    busy_job_id: str | None = None
    toolchain: dict[str, str | None] = Field(default_factory=dict)  # name -> version or null


# --- result side -------------------------------------------------------------


class Artifact(_Model):
    kind: Literal["pdf", "synctex", "log"]
    name: str
    path: str  # relative to <results>/<jobId>/, never a URL
    sha256: Sha256
    size: int = Field(ge=0)


class Diagnostic(_Model):
    """Build diagnostic parsed from the log.

    ``path`` is manifest-relative and ``line`` is 0-based; both are absent when
    the log gives no trustworthy location. ``line`` is never set without ``path``.
    """

    severity: Literal["error", "warning", "info"]
    message: str
    source: Literal["tex", "bibtex", "biber", "latexmk"] = "tex"
    path: str | None = None
    line: int | None = Field(default=None, ge=0)
    raw: str = ""

    @model_validator(mode="after")
    def _line_needs_path(self) -> Diagnostic:
        if self.line is not None and self.path is None:
            raise ValueError("line requires path")
        return self


class SyncBox(_Model):
    page: int = Field(ge=1)
    x: float  # left edge, PDF user space points
    y: float  # bottom edge, bottom-left origin
    width: float = Field(ge=0)
    height: float = Field(ge=0)


class SyncLocation(_Model):
    path: str
    position: Position
    disk_hash: Sha256  # hash of that file in the build snapshot


class SyncBoxesResult(_Model):
    kind: Literal["boxes"] = "boxes"
    boxes: list[SyncBox] = Field(default_factory=list)


class SyncLocationsResult(_Model):
    kind: Literal["locations"] = "locations"
    locations: list[SyncLocation] = Field(default_factory=list)


SyncResult = Annotated[SyncBoxesResult | SyncLocationsResult, Field(discriminator="kind")]


class JobResult(_Model):
    """``result.json``."""

    schema_version: Literal[1] = SCHEMA_VERSION
    job_id: str
    kind: JobKind
    terminal_status: TerminalStatus
    exit_code: int | None = None  # latexmk exit status; negative = killed by signal
    error_code: ErrorCode | None = None
    error_message: str | None = Field(default=None, max_length=2000)
    started_at: str | None = None
    finished_at: str
    log_bytes: int = Field(default=0, ge=0)
    log_truncated: bool = False
    artifacts: list[Artifact] = Field(default_factory=list)
    diagnostics: list[Diagnostic] = Field(default_factory=list)
    build_job_id: str | None = None  # sync jobs: the build they queried
    sync: SyncResult | None = None


# --- JSON Schema export ------------------------------------------------------

SCHEMA_MODELS: dict[str, Any] = {
    "ready": ReadyManifest,
    "cancel": CancelRequest,
    "heartbeat": WorkerHeartbeat,
    "result": JobResult,
}


def json_schemas() -> dict[str, dict[str, Any]]:
    """Return ``{name: JSON Schema}`` for every spool document (input mode)."""
    return {
        name: TypeAdapter(model).json_schema(by_alias=True, mode="validation")
        for name, model in SCHEMA_MODELS.items()
    }


def write_json_schemas(directory: Path) -> list[Path]:
    """Write ``spool.<name>.schema.json`` files into ``directory``; return the paths."""
    directory.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []
    for name, schema in json_schemas().items():
        target = directory / f"spool.{name}.schema.json"
        target.write_text(json.dumps(schema, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        written.append(target)
    return written


if __name__ == "__main__":  # pragma: no cover
    import sys

    out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("spool-schemas")
    for p in write_json_schemas(out):
        print(p)
