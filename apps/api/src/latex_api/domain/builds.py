"""Builds, artifacts and the ports the build scheduler needs (TRD §5/§6).

Must not import FastAPI, Starlette, SQLAlchemy, HTTPX or subprocess.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from enum import StrEnum
from typing import Any, BinaryIO, Protocol

from .projects import Engine


class BuildStatus(StrEnum):
    QUEUED = "queued"
    PREPARING = "preparing"
    RUNNING = "running"
    CANCELING = "canceling"
    VALIDATING = "validating"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELED = "canceled"
    INTERRUPTED = "interrupted"

    @property
    def terminal(self) -> bool:
        return self in TERMINAL

    @property
    def active(self) -> bool:
        return self in ACTIVE


TERMINAL: frozenset[BuildStatus] = frozenset(
    {BuildStatus.SUCCEEDED, BuildStatus.FAILED, BuildStatus.CANCELED, BuildStatus.INTERRUPTED}
)
# "Active" = dispatched to (or being prepared for) the worker. One at a time globally.
ACTIVE: frozenset[BuildStatus] = frozenset(
    {BuildStatus.PREPARING, BuildStatus.RUNNING, BuildStatus.CANCELING, BuildStatus.VALIDATING}
)

# TRD §5 state machine.
TRANSITIONS: Mapping[BuildStatus, frozenset[BuildStatus]] = {
    BuildStatus.QUEUED: frozenset({BuildStatus.PREPARING, BuildStatus.CANCELED}),
    BuildStatus.PREPARING: frozenset(
        {
            BuildStatus.RUNNING,
            BuildStatus.FAILED,
            BuildStatus.CANCELED,
            BuildStatus.INTERRUPTED,
        }
    ),
    BuildStatus.RUNNING: frozenset(
        {
            BuildStatus.CANCELING,
            BuildStatus.VALIDATING,
            BuildStatus.FAILED,
            BuildStatus.INTERRUPTED,
        }
    ),
    BuildStatus.CANCELING: frozenset(
        {BuildStatus.CANCELED, BuildStatus.INTERRUPTED, BuildStatus.VALIDATING}
    ),
    BuildStatus.VALIDATING: frozenset(
        {
            BuildStatus.SUCCEEDED,
            BuildStatus.FAILED,
            BuildStatus.CANCELED,
            BuildStatus.INTERRUPTED,
        }
    ),
}


def can_transition(src: BuildStatus, dst: BuildStatus) -> bool:
    return dst in TRANSITIONS.get(src, frozenset())


def sources_for(dst: BuildStatus) -> frozenset[BuildStatus]:
    """All states from which ``dst`` may be entered (for compare-and-set updates)."""
    return frozenset(src for src, targets in TRANSITIONS.items() if dst in targets)


class BuildTrigger(StrEnum):
    MANUAL = "manual"
    AUTO = "auto"
    CLI = "cli"
    MCP = "mcp"


@dataclass(frozen=True, slots=True)
class Build:
    id: str
    project_id: str
    root_tex: str
    engine: Engine
    trigger: BuildTrigger
    status: BuildStatus
    created_at: datetime
    started_at: datetime | None = None
    finished_at: datetime | None = None
    idempotency_key: str | None = None
    client_id: str | None = None  # client key (idempotency scope), see domain.clients
    exit_code: int | None = None
    error_code: str | None = None
    manifest_key: str | None = None
    log_key: str | None = None
    log_truncated: bool = False
    artifact_id: str | None = None  # joined from ``artifact``


@dataclass(frozen=True, slots=True)
class ArtifactRecord:
    id: str
    project_id: str
    build_id: str
    pdf_key: str
    synctex_key: str | None
    pdf_sha256: str
    byte_length: int
    server_validated: bool
    created_at: datetime


@dataclass(frozen=True, slots=True)
class BuildRequestInfo:
    """Sidecar facts about a build request that the ``build`` table has no column for."""

    fingerprint: str  # idempotency payload digest
    saved_only: bool = False
    source_label: str = "saved"  # "stale" when unsaved buffers were knowingly skipped
    dirty_paths: tuple[str, ...] = ()

    def to_json(self) -> dict[str, Any]:
        return {
            "fingerprint": self.fingerprint,
            "savedOnly": self.saved_only,
            "sourceLabel": self.source_label,
            "dirtyPaths": list(self.dirty_paths),
        }

    @classmethod
    def from_json(cls, data: Mapping[str, Any]) -> BuildRequestInfo:
        return cls(
            fingerprint=str(data.get("fingerprint", "")),
            saved_only=bool(data.get("savedOnly", False)),
            source_label="stale" if data.get("sourceLabel") == "stale" else "saved",
            dirty_paths=tuple(str(p) for p in data.get("dirtyPaths", ()) if isinstance(p, str)),
        )


@dataclass(frozen=True, slots=True)
class BuildDiagnostic:
    severity: str  # error | warning | info
    message: str
    tool: str
    path: str | None
    line: int | None
    raw: str


@dataclass(frozen=True, slots=True)
class BuildOutcome:
    """Validated summary of a worker result, persisted next to the build."""

    error_message: str | None = None
    log_bytes: int = 0
    diagnostics: tuple[BuildDiagnostic, ...] = ()


@dataclass(frozen=True, slots=True)
class SnapshotFile:
    path: str
    sha256: str
    size: int


@dataclass(frozen=True, slots=True)
class Snapshot:
    files: tuple[SnapshotFile, ...]

    def hashes(self) -> dict[str, str]:
        return {f.path: f.sha256 for f in self.files}


@dataclass(frozen=True, slots=True)
class WorkerInfo:
    available: bool
    state: str  # idle | busy | stopping | unknown
    age_seconds: float | None
    worker_version: str | None
    busy_job_id: str | None = None
    toolchain: Mapping[str, str | None] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class IngestedArtifacts:
    """Files copied into the immutable cache for one result."""

    pdf_key: str | None
    synctex_key: str | None
    pdf_sha256: str | None
    pdf_size: int
    log_key: str | None


@dataclass(frozen=True, slots=True)
class WorkerResult:
    """Validated worker ``result.json`` for a build (artifacts already copied)."""

    terminal_status: str  # succeeded | failed | canceled | interrupted
    exit_code: int | None
    error_code: str | None
    error_message: str | None
    log_truncated: bool
    outcome: BuildOutcome
    files: IngestedArtifacts


@dataclass(frozen=True, slots=True)
class SyncRehydration:
    """Cached files of an artifact sent along with a sync query (worker scratch is gone)."""

    root_tex: str
    pdf_key: str
    synctex_key: str
    manifest: Snapshot


@dataclass(frozen=True, slots=True)
class SyncAnswer:
    """Worker answer to a sync job; exactly one of boxes/locations/error is set."""

    boxes: tuple[tuple[int, float, float, float, float], ...] | None = None
    locations: tuple[tuple[str, int, int, str], ...] | None = None
    error_code: str | None = None
    error_message: str | None = None


class BuildRepository(Protocol):
    def get(self, project_id: str, build_id: str) -> Build | None: ...
    def get_any(self, build_id: str) -> Build | None: ...
    def find_idempotent(self, project_id: str, client_id: str, key: str) -> Build | None: ...
    def queued_for_project(self, project_id: str) -> Build | None: ...
    def add(self, build: Build) -> None: ...
    def upgrade_queued(
        self,
        build_id: str,
        *,
        trigger: BuildTrigger,
        client_id: str | None,
        idempotency_key: str | None,
        root_tex: str,
        engine: Engine,
    ) -> bool: ...
    def transition(
        self,
        build_id: str,
        dst: BuildStatus,
        *,
        expected: frozenset[BuildStatus] | None = None,
        **fields: Any,
    ) -> bool: ...
    def list(
        self, project_id: str, *, limit: int, before: tuple[datetime, str] | None
    ) -> Sequence[Build]: ...
    def latest_terminal(self, project_id: str) -> Build | None: ...
    def active(self) -> Sequence[Build]: ...
    def oldest_queued(self) -> Build | None: ...
    def terminal_ids_by_age(self, project_id: str) -> Sequence[str]: ...
    def delete(self, build_id: str) -> None: ...
    def all_ids(self) -> set[str]: ...
    def project_ids_with_builds(self) -> set[str]: ...
    # artifacts
    def add_artifact(self, artifact: ArtifactRecord) -> None: ...
    def get_artifact(self, project_id: str, artifact_id: str) -> ArtifactRecord | None: ...
    def artifact_for_build(self, build_id: str) -> ArtifactRecord | None: ...
    def set_last_good(self, project_id: str, artifact_id: str) -> None: ...
    def last_good(self, project_id: str) -> ArtifactRecord | None: ...
    def artifacts(self, project_id: str | None = None) -> Sequence[ArtifactRecord]: ...
    def delete_artifact(self, artifact_id: str) -> None: ...
    # editor lease (owned by the documents feature; read-only here)
    def lease_dirty_paths(self, project_id: str, now: datetime) -> tuple[str, ...]: ...


class SnapshotError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class ResultRejected(Exception):
    """The worker result failed validation; the build fails and last-good is kept."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class SpoolGateway(Protocol):
    """Filesystem spool shared with the worker (see ``latexws_contracts.spool``)."""

    def worker_info(self) -> WorkerInfo: ...
    def publish_build(
        self,
        *,
        job_id: str,
        project_id: str,
        project_root: str,
        root_tex: str,
        engine: str,
        timeout_seconds: int,
    ) -> Snapshot: ...
    def publish_sync(
        self,
        *,
        job_id: str,
        project_id: str,
        build_job_id: str,
        sync: Mapping[str, Any],
        rehydrate: SyncRehydration | None = None,
    ) -> None: ...
    def request_cancel(self, job_id: str, reason: str) -> None: ...
    def request_exists(self, job_id: str) -> bool: ...
    def result_complete(self, job_id: str) -> bool: ...
    def result_started(self, job_id: str) -> bool: ...
    def log_size(self, job_id: str) -> int | None: ...
    def read_live_log(self, job_id: str, offset: int, limit: int) -> bytes | None: ...
    def read_sync_result(self, job_id: str) -> SyncAnswer: ...
    def ingest_build_result(
        self, *, job_id: str, artifact_id: str, manifest: Snapshot
    ) -> WorkerResult: ...
    def remove_job(self, job_id: str) -> None: ...
    def job_ids(self) -> set[str]: ...


class ArtifactStore(Protocol):
    """Immutable cache under ARTIFACTS_DIR plus per-build metadata sidecars."""

    def write_request_info(self, build_id: str, info: BuildRequestInfo) -> None: ...
    def read_request_info(self, build_id: str) -> BuildRequestInfo | None: ...
    def write_manifest(self, build_id: str, snapshot: Snapshot) -> str: ...
    def read_manifest(self, build_id: str) -> Snapshot | None: ...
    def write_outcome(self, build_id: str, outcome: BuildOutcome) -> None: ...
    def read_outcome(self, build_id: str) -> BuildOutcome | None: ...
    def read_log(self, key: str, offset: int, limit: int) -> bytes: ...
    def log_size(self, key: str) -> int: ...
    def open_blob(self, key: str) -> tuple[BinaryIO, int]: ...
    def delete_build(self, build_id: str) -> None: ...
    def delete_artifact(self, artifact_id: str) -> None: ...
    def artifact_bytes(self, artifact_id: str) -> int: ...
    def build_ids(self) -> set[str]: ...
    def artifact_ids(self) -> set[str]: ...


class ProjectSourceScanner(Protocol):
    """Current saved state of a project tree, with the same rules as the snapshot."""

    def current_hashes(self, project_root: str) -> dict[str, str]: ...
    def file_hash(self, project_root: str, path: str) -> str | None: ...


# rootTex ends up on the worker's latexmk command line; the worker enforces the same alphabet.
_ROOT_TEX_RE = re.compile(r"^[\w.+/ -]+\.tex$")


def validate_root_tex(value: str) -> str | None:
    """Return a reason string if ``value`` is not an acceptable root .tex path."""
    if not value or len(value.encode("utf-8")) > 1024:
        return "rootTex must be a non-empty relative path"
    parts = value.split("/")
    if any(p in ("", ".", "..") or p.startswith(".") for p in parts):
        return "rootTex must not contain empty, hidden, '.' or '..' components"
    if parts[0].startswith("-") or not _ROOT_TEX_RE.match(value):
        return "rootTex must be a .tex file with a plain name (letters, digits, . + - _ space)"
    return None
