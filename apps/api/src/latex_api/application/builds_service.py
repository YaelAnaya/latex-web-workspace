"""Build, log, diagnostics, artifact and SyncTeX use cases (M4-01/02/04/05, M5-01/03).

Authorization happens here (``Guard``); the transport only authenticates. Dispatching to the
worker and ingesting results is the job of :mod:`.builds_scheduler`.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import logging
import re
import threading
import time
import uuid
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from typing import Any, BinaryIO

from latex_api.domain.auth import Principal, PrincipalKind, Requirement, Scope
from latex_api.domain.builds import (
    ArtifactRecord,
    ArtifactStore,
    Build,
    BuildDiagnostic,
    BuildRequestInfo,
    BuildStatus,
    BuildTrigger,
    ProjectSourceScanner,
    Snapshot,
    SpoolGateway,
    SyncAnswer,
    SyncRehydration,
    WorkerInfo,
    validate_root_tex,
)
from latex_api.domain.errors import (
    Conflict,
    DomainError,
    InvalidInput,
    NotFound,
    ServiceUnavailable,
)
from latex_api.domain.ports import Clock, EventPublisher, UnitOfWork, UnitOfWorkFactory
from latex_api.domain.projects import Engine, Project

from .context import CallContext
from .guard import Guard

log = logging.getLogger(__name__)

MAX_PAGE = 200
MAX_LOG_CHUNK = 1024 * 1024
_IDEMPOTENCY_RE = re.compile(r"^[\x21-\x7e]{1,128}$")
_TRIGGER_BY_KIND = {
    PrincipalKind.BROWSER: BuildTrigger.MANUAL,
    PrincipalKind.CLI: BuildTrigger.CLI,
    PrincipalKind.MCP: BuildTrigger.MCP,
}
PIN_SECONDS = 600.0


# --- views ----------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class BuildView:
    build: Build
    source_label: str = "saved"
    error_message: str | None = None
    coalesced: bool = False


@dataclass(frozen=True, slots=True)
class LogView:
    build_id: str
    offset: int
    next_offset: int
    text: str
    size: int
    eof: bool
    truncated: bool


@dataclass(frozen=True, slots=True)
class DiagnosticView:
    diagnostic: BuildDiagnostic
    build_id: str
    stale: bool


@dataclass(frozen=True, slots=True)
class DiagnosticsView:
    build_id: str | None
    items: list[DiagnosticView]
    stale: bool


@dataclass(frozen=True, slots=True)
class LatestArtifactView:
    artifact: ArtifactRecord
    build: BuildView
    stale: bool
    changed_paths: list[str]
    dirty_paths: list[str]


@dataclass(frozen=True, slots=True)
class PdfView:
    artifact: ArtifactRecord
    filename: str
    open: Callable[[], tuple[BinaryIO, int]]


@dataclass(frozen=True, slots=True)
class SyncView:
    artifact_id: str
    boxes: list[tuple[int, float, float, float, float]] | None = None
    locations: list[tuple[str, int, int, str]] | None = None


@dataclass(frozen=True, slots=True)
class ForwardSync:
    path: str
    line: int
    character: int
    disk_hash: str


@dataclass(frozen=True, slots=True)
class InverseSync:
    page: int
    x: float
    y: float


# --- helpers --------------------------------------------------------------------


class ArtifactPins:
    """Artifacts recently served to a viewer are protected from retention for a while."""

    def __init__(self, ttl_seconds: float = PIN_SECONDS) -> None:
        self._ttl = ttl_seconds
        self._lock = threading.Lock()
        self._until: dict[str, float] = {}

    def pin(self, artifact_id: str) -> None:
        with self._lock:
            self._until[artifact_id] = time.monotonic() + self._ttl

    def pinned(self) -> set[str]:
        now = time.monotonic()
        with self._lock:
            self._until = {k: v for k, v in self._until.items() if v > now}
            return set(self._until)


def _encode_cursor(payload: Any) -> str:
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _decode_cursor(cursor: str) -> tuple[datetime, str]:
    try:
        pad = "=" * (-len(cursor) % 4)
        data = json.loads(base64.urlsafe_b64decode(cursor + pad).decode("utf-8"))
        return datetime.fromisoformat(data[0]), str(data[1])
    except (ValueError, UnicodeDecodeError, TypeError, IndexError, KeyError) as exc:
        raise InvalidInput("Invalid cursor", code="CURSOR_INVALID") from exc


def fingerprint(root_tex: str | None, engine: str | None, saved_only: bool) -> str:
    payload = {"rootTex": root_tex, "engine": engine, "savedOnly": saved_only}
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _char_len(lead: int) -> int:
    if lead < 0x80:
        return 1
    if lead >> 5 == 0b110:
        return 2
    if lead >> 4 == 0b1110:
        return 3
    return 4


def decode_log_chunk(data: bytes, offset: int, limit: int, *, final: bool) -> tuple[int, bytes]:
    """Return (start offset, bytes) cut on UTF-8 character boundaries.

    ``data`` starts at ``offset`` and may hold up to 3 bytes more than ``limit``, so a character
    straddling the limit is never split. An incomplete character at the end of a log that is
    still being written is left for the next request; at the end of a finished log it is
    returned as is (and decoded with U+FFFD) so the reader always reaches EOF.
    """
    skip = 0
    while offset + skip > 0 and skip < min(3, len(data)) and 0x80 <= data[skip] <= 0xBF:
        skip += 1  # resumed in the middle of a character: move to the next boundary
    data = data[skip:]
    chunk = data[:limit]
    if final and len(data) <= limit:
        return offset + skip, chunk
    cut = len(chunk)
    for back in range(1, min(4, len(chunk)) + 1):
        byte = chunk[-back]
        if byte & 0xC0 == 0x80:
            continue  # continuation byte, keep looking for the lead byte
        if _char_len(byte) > back:
            cut = len(chunk) - back
        break
    if cut == 0 and chunk:
        need = _char_len(chunk[0])
        # a limit smaller than one character still makes progress; otherwise wait for bytes
        return offset + skip, data[:need] if limit < need and len(data) >= need else b""
    return offset + skip, chunk[:cut]


def safe_pdf_filename(root_tex: str) -> str:
    stem = root_tex.rsplit("/", 1)[-1]
    stem = stem[:-4] if stem.lower().endswith(".tex") else stem
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", stem).strip("._-")[:80]
    return f"{cleaned or 'document'}.pdf"


# --- service ----------------------------------------------------------------------


class BuildService:
    def __init__(
        self,
        *,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        guard: Guard,
        spool: SpoolGateway,
        store: ArtifactStore,
        scanner: ProjectSourceScanner,
        events: EventPublisher,
        pins: ArtifactPins,
        sync_timeout_seconds: float = 10.0,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._guard = guard
        self._spool = spool
        self._store = store
        self._scanner = scanner
        self._events = events
        self._pins = pins
        self._sync_timeout = sync_timeout_seconds
        self._wake: Callable[[], None] = lambda: None
        self._pending_sync: set[str] = set()
        self._pending_lock = threading.Lock()

    def set_waker(self, wake: Callable[[], None]) -> None:
        self._wake = wake

    def pending_sync_jobs(self) -> set[str]:
        with self._pending_lock:
            return set(self._pending_sync)

    # -- views -------------------------------------------------------------------------

    def view(self, build: Build, *, coalesced: bool = False) -> BuildView:
        info = self._store.read_request_info(build.id)
        message = None
        if build.status.terminal:
            outcome = self._store.read_outcome(build.id)
            message = outcome.error_message if outcome else None
        return BuildView(
            build=build,
            source_label=info.source_label if info else "saved",
            error_message=message,
            coalesced=coalesced,
        )

    def worker_info(self) -> WorkerInfo:
        return self._spool.worker_info()

    def _project(self, uow: UnitOfWork, project_id: str) -> Project:
        project = uow.projects.get(project_id)
        if project is None:
            raise NotFound("Project not found", code="PROJECT_NOT_FOUND")
        return project

    def _load_project(self, project_id: str) -> Project:
        with self._uow() as uow:
            return self._project(uow, project_id)

    def _load_build(self, project_id: str, build_id: str) -> Build:
        with self._uow() as uow:
            self._project(uow, project_id)
            build = uow.builds.get(project_id, build_id)
        if build is None:
            raise NotFound("Build not found", code="BUILD_NOT_FOUND")
        return build

    # -- commands -----------------------------------------------------------------------

    def request_build(
        self,
        ctx: CallContext,
        project_id: str,
        *,
        root_tex: str | None,
        engine: str | None,
        saved_only: bool,
        idempotency_key: str | None,
    ) -> BuildView:
        principal = self._guard.require(
            ctx,
            Requirement(scopes=(Scope.BUILDS_RUN,), project_id=project_id),
            action="build.request",
        )
        if idempotency_key is not None and not _IDEMPOTENCY_RE.match(idempotency_key):
            raise InvalidInput(
                "Idempotency-Key must be 1-128 visible ASCII characters",
                code="IDEMPOTENCY_KEY_INVALID",
            )
        project = self._load_project(project_id)
        if not project.trusted:
            self._guard.record_separately(
                ctx,
                action="build.request",
                outcome="denied",
                project_id=project_id,
                metadata={"code": "PROJECT_NOT_TRUSTED"},
            )
            raise Conflict(
                "Builds run only in projects an administrator marked as trusted",
                code="PROJECT_NOT_TRUSTED",
            )
        digest = fingerprint(root_tex, engine, saved_only)
        if idempotency_key is not None:
            existing = self._idempotent(project_id, principal, idempotency_key, digest)
            if existing is not None:
                return existing
        resolved_root, resolved_engine = self._resolve(project, root_tex, engine)
        trigger = _TRIGGER_BY_KIND[principal.kind]
        with self._uow() as uow:
            dirty = uow.builds.lease_dirty_paths(project_id, self._clock.now())
        if dirty and trigger in (BuildTrigger.CLI, BuildTrigger.MCP) and not saved_only:
            raise Conflict(
                "The editor has unsaved changes; save them or pass savedOnly=true",
                code="DIRTY_DOCUMENT",
            )
        info = BuildRequestInfo(
            fingerprint=digest,
            saved_only=saved_only,
            source_label="stale" if dirty else "saved",
            dirty_paths=dirty,
        )
        return self._enqueue(
            project,
            trigger=trigger,
            principal_id=principal.id,
            idempotency_key=idempotency_key,
            root_tex=resolved_root,
            engine=resolved_engine,
            info=info,
            ctx=ctx,
        )

    def enqueue_auto(self, project_id: str) -> BuildView | None:
        """Auto build after a confirmed save (no caller: the scheduler checks the settings)."""
        try:
            project = self._load_project(project_id)
        except NotFound:
            return None
        settings = project.settings
        if not (settings.auto_build and project.trusted and settings.root_tex):
            return None
        if validate_root_tex(settings.root_tex) is not None:
            return None
        with self._uow() as uow:
            dirty = uow.builds.lease_dirty_paths(project_id, self._clock.now())
        info = BuildRequestInfo(
            fingerprint=fingerprint(None, None, False),
            source_label="stale" if dirty else "saved",
            dirty_paths=dirty,
        )
        return self._enqueue(
            project,
            trigger=BuildTrigger.AUTO,
            principal_id=None,
            idempotency_key=None,
            root_tex=settings.root_tex,
            engine=settings.engine,
            info=info,
            ctx=None,
        )

    def _resolve(
        self, project: Project, root_tex: str | None, engine: str | None
    ) -> tuple[str, Engine]:
        root = root_tex if root_tex is not None else project.settings.root_tex
        if not root:
            raise InvalidInput(
                "No rootTex given and the project has none configured", code="ROOT_TEX_REQUIRED"
            )
        reason = validate_root_tex(root)
        if reason is not None:
            raise InvalidInput(reason, code="ROOT_TEX_INVALID")
        try:
            resolved_engine = Engine(engine) if engine is not None else project.settings.engine
        except ValueError as exc:
            raise InvalidInput("Unknown engine", code="ENGINE_INVALID") from exc
        return root, resolved_engine

    def _idempotent(
        self, project_id: str, principal: Principal, key: str, digest: str
    ) -> BuildView | None:
        with self._uow() as uow:
            existing = uow.builds.find_idempotent(project_id, principal.id, key)
        if existing is None:
            return None
        info = self._store.read_request_info(existing.id)
        if info is None or info.fingerprint != digest:
            raise Conflict(
                "Idempotency-Key was already used with a different request",
                code="IDEMPOTENCY_KEY_REUSED",
            )
        return self.view(existing)

    def _enqueue(
        self,
        project: Project,
        *,
        trigger: BuildTrigger,
        principal_id: str | None,
        idempotency_key: str | None,
        root_tex: str,
        engine: Engine,
        info: BuildRequestInfo,
        ctx: CallContext | None,
    ) -> BuildView:
        """Insert a queued build, or coalesce into the project's pending one.

        At most one queued build per project. A request coalesces into it; a manual/CLI/MCP
        request takes over a queued *auto* build (manual priority, FIFO position kept). A
        queued manual build is never replaced silently: a request with different parameters
        gets 409 BUILD_ALREADY_QUEUED.
        """
        now = self._clock.now()
        coalesced = False
        published: Build
        with self._uow(write=True) as uow:
            if idempotency_key is not None and principal_id is not None:
                again = uow.builds.find_idempotent(project.id, principal_id, idempotency_key)
                if again is not None:  # concurrent retry won the race
                    stored = self._store.read_request_info(again.id)
                    if stored is None or stored.fingerprint != info.fingerprint:
                        raise Conflict(
                            "Idempotency-Key was already used with a different request",
                            code="IDEMPOTENCY_KEY_REUSED",
                        )
                    return self.view(again)
            queued = uow.builds.queued_for_project(project.id)
            if queued is not None:
                coalesced = True
                if queued.trigger is BuildTrigger.AUTO and trigger is not BuildTrigger.AUTO:
                    uow.builds.upgrade_queued(
                        queued.id,
                        trigger=trigger,
                        principal_id=principal_id,
                        idempotency_key=idempotency_key,
                        root_tex=root_tex,
                        engine=engine,
                    )
                    self._store.write_request_info(queued.id, info)
                    published = replace(
                        queued,
                        trigger=trigger,
                        principal_id=principal_id,
                        idempotency_key=idempotency_key,
                        root_tex=root_tex,
                        engine=engine,
                    )
                elif trigger is BuildTrigger.AUTO or (
                    queued.root_tex == root_tex and queued.engine == engine
                ):
                    return self.view(queued, coalesced=True)
                else:
                    raise Conflict(
                        "Another build with different settings is already queued for this "
                        "project; cancel it first",
                        code="BUILD_ALREADY_QUEUED",
                    )
            else:
                published = Build(
                    id=str(uuid.uuid4()),
                    project_id=project.id,
                    root_tex=root_tex,
                    engine=engine,
                    trigger=trigger,
                    status=BuildStatus.QUEUED,
                    created_at=now,
                    idempotency_key=idempotency_key,
                    principal_id=principal_id,
                )
                self._store.write_request_info(published.id, info)
                uow.builds.add(published)
            if ctx is not None:
                self._guard.record(
                    uow,
                    ctx,
                    action="build.request",
                    project_id=project.id,
                    metadata={
                        "buildId": published.id,
                        "trigger": trigger.value,
                        "coalesced": coalesced,
                        "savedOnly": info.saved_only,
                    },
                )
            uow.commit()
        self.publish_status(published)
        self._wake()
        return BuildView(published, info.source_label, None, coalesced)

    def cancel(self, ctx: CallContext, project_id: str, build_id: str) -> BuildView:
        self._guard.require(
            ctx,
            Requirement(scopes=(Scope.BUILDS_RUN,), project_id=project_id),
            action="build.cancel",
        )
        build = self._load_build(project_id, build_id)
        changed: Build | None = None
        for _ in range(4):
            now = self._clock.now()
            with self._uow(write=True) as uow:
                current = uow.builds.get(project_id, build_id)
                if current is None:
                    raise NotFound("Build not found", code="BUILD_NOT_FOUND")
                build = current
                if current.status in (BuildStatus.QUEUED, BuildStatus.PREPARING):
                    dst = BuildStatus.CANCELED
                    ok = uow.builds.transition(
                        build_id,
                        dst,
                        expected=frozenset({current.status}),
                        finished_at=now,
                        error_code="CANCELED",
                    )
                elif current.status is BuildStatus.RUNNING:
                    dst = BuildStatus.CANCELING
                    ok = uow.builds.transition(
                        build_id, dst, expected=frozenset({BuildStatus.RUNNING})
                    )
                else:
                    break  # canceling, validating or terminal: nothing to do
                if not ok:
                    continue  # the scheduler moved it meanwhile; look again
                self._guard.record(
                    uow,
                    ctx,
                    action="build.cancel",
                    project_id=project_id,
                    metadata={"buildId": build_id, "from": current.status.value},
                )
                uow.commit()
                changed = replace(current, status=dst)
                build = changed
                break
        if changed is not None:
            if changed.status is BuildStatus.CANCELING:
                self._spool.request_cancel(build_id, "canceled by user")
            self.publish_status(changed)
            self._wake()
        return self.view(build)

    def publish_status(self, build: Build) -> None:
        data: dict[str, Any] = {
            "buildId": build.id,
            "status": build.status.value,
            "trigger": build.trigger.value,
        }
        if build.error_code:
            data["errorCode"] = build.error_code
        if build.artifact_id:
            data["artifactId"] = build.artifact_id
        self._events.publish(build.project_id, "build.status", data)

    # -- queries ----------------------------------------------------------------------

    def list_builds(
        self, ctx: CallContext, project_id: str, *, cursor: str | None, limit: int
    ) -> tuple[list[BuildView], str | None, WorkerInfo]:
        self._guard.require(
            ctx,
            Requirement(scopes=(Scope.BUILDS_READ,), project_id=project_id),
            action="build.list",
        )
        before = _decode_cursor(cursor) if cursor else None
        limit = max(1, min(limit, MAX_PAGE))
        with self._uow() as uow:
            self._project(uow, project_id)
            rows = list(uow.builds.list(project_id, limit=limit + 1, before=before))
        has_more = len(rows) > limit
        rows = rows[:limit]
        next_cursor = None
        if has_more and rows:
            next_cursor = _encode_cursor([rows[-1].created_at.isoformat(), rows[-1].id])
        return [self.view(b) for b in rows], next_cursor, self._spool.worker_info()

    def get_build(self, ctx: CallContext, project_id: str, build_id: str) -> BuildView:
        self._guard.require(
            ctx,
            Requirement(scopes=(Scope.BUILDS_READ,), project_id=project_id),
            action="build.get",
        )
        return self.view(self._load_build(project_id, build_id))

    def read_log(
        self, ctx: CallContext, project_id: str, build_id: str, *, offset: int, limit: int
    ) -> LogView:
        self._guard.require(
            ctx,
            Requirement(scopes=(Scope.BUILDS_READ,), project_id=project_id),
            action="build.logs",
        )
        if offset < 0:
            raise InvalidInput("offset must be >= 0")
        limit = max(1, min(limit, MAX_LOG_CHUNK))
        build = self._load_build(project_id, build_id)
        data = b""
        size = 0
        if build.status.terminal or build.log_key:
            if build.log_key:
                size = self._store.log_size(build.log_key)
                data = self._store.read_log(build.log_key, offset, limit + 3)
        elif build.status in (BuildStatus.RUNNING, BuildStatus.CANCELING, BuildStatus.VALIDATING):
            live = self._spool.read_live_log(build.id, offset, limit + 3)
            size = self._spool.log_size(build.id) or 0
            data = live or b""
        if offset > size:
            offset, data = size, b""
        start, chunk = decode_log_chunk(data, offset, limit, final=build.status.terminal)
        next_offset = start + len(chunk)
        return LogView(
            build_id=build.id,
            offset=start,
            next_offset=next_offset,
            text=chunk.decode("utf-8", errors="replace"),
            size=size,
            eof=build.status.terminal and next_offset >= size,
            truncated=build.log_truncated,
        )

    def _staleness(
        self, project: Project, manifest: Snapshot | None
    ) -> tuple[set[str], dict[str, str]]:
        """Paths whose saved bytes differ from the build snapshot (added/removed/changed)."""
        if manifest is None:
            return set(), {}
        try:
            current = self._scanner.current_hashes(project.root_relative_path)
        except DomainError:
            current = {}
        recorded = manifest.hashes()
        changed = {p for p, h in recorded.items() if current.get(p) != h}
        changed |= set(current) - set(recorded)
        return changed, current

    def diagnostics(
        self,
        ctx: CallContext,
        project_id: str,
        *,
        source: str,
        build_id: str | None,
        path: str | None,
    ) -> DiagnosticsView:
        self._guard.require(
            ctx,
            Requirement(scopes=(Scope.PROJECT_READ,), project_id=project_id),
            action="diagnostics.list",
        )
        with self._uow() as uow:
            project = self._project(uow, project_id)
            if build_id is not None:
                build = uow.builds.get(project_id, build_id)
                if build is None:
                    raise NotFound("Build not found", code="BUILD_NOT_FOUND")
            else:
                build = uow.builds.latest_terminal(project_id)
        if source == "lsp":  # LSP diagnostics are merged in by the transport layer
            return DiagnosticsView(None, [], False)
        if build is None:
            return DiagnosticsView(None, [], False)
        outcome = self._store.read_outcome(build.id)
        diags = list(outcome.diagnostics) if outcome else []
        if path is not None:
            diags = [d for d in diags if d.path == path]
        changed, _ = self._staleness(project, self._store.read_manifest(build.id))
        items = [
            DiagnosticView(d, build.id, (d.path in changed) if d.path else bool(changed))
            for d in diags
        ]
        return DiagnosticsView(build.id, items, bool(changed))

    def latest_artifact(self, ctx: CallContext, project_id: str) -> LatestArtifactView:
        self._guard.require(
            ctx,
            Requirement(scopes=(Scope.BUILDS_READ,), project_id=project_id),
            action="artifact.latest",
        )
        with self._uow() as uow:
            project = self._project(uow, project_id)
            artifact = uow.builds.last_good(project_id)
            build = uow.builds.get_any(artifact.build_id) if artifact else None
            dirty = uow.builds.lease_dirty_paths(project_id, self._clock.now())
        if artifact is None or build is None:
            raise NotFound("No successful build yet", code="ARTIFACT_NOT_FOUND")
        changed, _ = self._staleness(project, self._store.read_manifest(build.id))
        return LatestArtifactView(
            artifact=artifact,
            build=self.view(build),
            stale=bool(changed or dirty),
            changed_paths=sorted(changed),
            dirty_paths=list(dirty),
        )

    def _artifact(self, project_id: str, artifact_id: str) -> tuple[ArtifactRecord, Build]:
        with self._uow() as uow:
            self._project(uow, project_id)
            artifact = uow.builds.get_artifact(project_id, artifact_id)
            build = uow.builds.get_any(artifact.build_id) if artifact else None
        if artifact is None or build is None:
            raise NotFound("Artifact not found", code="ARTIFACT_NOT_FOUND")
        return artifact, build

    def open_pdf(self, ctx: CallContext, project_id: str, artifact_id: str) -> PdfView:
        self._guard.require(
            ctx,
            Requirement(scopes=(Scope.BUILDS_READ,), project_id=project_id),
            action="artifact.pdf",
        )
        artifact, build = self._artifact(project_id, artifact_id)
        self._pins.pin(artifact.id)
        key = artifact.pdf_key

        def _open() -> tuple[BinaryIO, int]:
            try:
                return self._store.open_blob(key)
            except (OSError, ValueError) as exc:
                raise NotFound("Artifact file is gone", code="ARTIFACT_NOT_FOUND") from exc

        return PdfView(artifact, safe_pdf_filename(build.root_tex), _open)

    # -- SyncTeX ------------------------------------------------------------------------

    def _prepare_sync(
        self,
        ctx: CallContext,
        project_id: str,
        artifact_id: str,
        request: ForwardSync | InverseSync,
    ) -> tuple[ArtifactRecord, Snapshot, SyncRehydration]:
        self._guard.require(
            ctx,
            Requirement(scopes=(Scope.BUILDS_READ,), project_id=project_id),
            action="artifact.sync",
        )
        artifact, build = self._artifact(project_id, artifact_id)
        manifest = self._store.read_manifest(build.id)
        if artifact.synctex_key is None or manifest is None:
            raise Conflict("SyncTeX data is not available for this PDF", code="SYNC_UNAVAILABLE")
        if isinstance(request, ForwardSync):
            recorded = manifest.hashes()
            if request.path not in recorded:
                raise InvalidInput(
                    "The file is not part of this build", code="SYNC_PATH_NOT_IN_BUILD"
                )
            if recorded[request.path] != request.disk_hash:
                raise Conflict(
                    "The file changed since this build; save and recompile", code="SYNC_STALE"
                )
        if not self._spool.worker_info().available:
            raise ServiceUnavailable("The build worker is not available", code="WORKER_UNAVAILABLE")
        rehydrate = SyncRehydration(
            build.root_tex, artifact.pdf_key, artifact.synctex_key, manifest
        )
        return artifact, manifest, rehydrate

    async def _query_worker(
        self,
        project_id: str,
        build_job_id: str,
        sync: Mapping[str, Any],
        rehydrate: SyncRehydration | None,
    ) -> SyncAnswer:
        job_id = str(uuid.uuid4())
        with self._pending_lock:
            self._pending_sync.add(job_id)
        try:
            await asyncio.to_thread(
                self._spool.publish_sync,
                job_id=job_id,
                project_id=project_id,
                build_job_id=build_job_id,
                sync=sync,
                rehydrate=rehydrate,
            )
            deadline = time.monotonic() + self._sync_timeout
            while not await asyncio.to_thread(self._spool.result_complete, job_id):
                if time.monotonic() >= deadline:
                    await asyncio.to_thread(self._spool.request_cancel, job_id, "sync timeout")
                    raise ServiceUnavailable(
                        "The worker did not answer the SyncTeX query in time",
                        code="SYNC_TIMEOUT",
                    )
                await asyncio.sleep(0.05)
            answer = await asyncio.to_thread(self._spool.read_sync_result, job_id)
            await asyncio.to_thread(self._spool.remove_job, job_id)
            return answer
        finally:
            with self._pending_lock:
                self._pending_sync.discard(job_id)

    async def sync(
        self,
        ctx: CallContext,
        project_id: str,
        artifact_id: str,
        request: ForwardSync | InverseSync,
    ) -> SyncView:
        artifact, manifest, rehydrate = await asyncio.to_thread(
            self._prepare_sync, ctx, project_id, artifact_id, request
        )
        sync: Mapping[str, Any]
        if isinstance(request, ForwardSync):
            sync = {
                "direction": "forward",
                "path": request.path,
                "position": {"line": request.line, "character": request.character},
                "diskHash": request.disk_hash,
            }
        else:
            sync = {"direction": "inverse", "page": request.page, "x": request.x, "y": request.y}
        # Cheap path first: the worker still has this build's scratch. Only when it reports
        # SYNC_UNAVAILABLE is the cached PDF + SyncTeX shipped along so it can rehydrate
        # (ADR-0004); a retry avoids copying up to 100 MiB per query for recent builds.
        answer = await self._query_worker(project_id, artifact.build_id, sync, None)
        if answer.error_code == "SYNC_UNAVAILABLE":
            answer = await self._query_worker(project_id, artifact.build_id, sync, rehydrate)
        if answer.error_code is not None:
            raise _sync_error(answer.error_code, answer.error_message)
        if answer.boxes is not None:
            return SyncView(artifact.id, boxes=list(answer.boxes))
        recorded = manifest.hashes()
        locations = [
            loc
            for loc in answer.locations or ()
            if recorded.get(loc[0]) == loc[3]  # only manifest paths, with the snapshot hash
        ]
        return SyncView(artifact.id, locations=locations)


def _sync_error(code: str, message: str | None) -> DomainError:
    detail = (message or "SyncTeX query failed")[:300]
    if code == "SYNC_STALE":
        return Conflict("The file changed since this build; save and recompile", code=code)
    if code == "SYNC_UNAVAILABLE":
        return Conflict("SyncTeX data for this build is no longer available", code=code)
    if code == "INVALID_SYNC_REQUEST":
        return InvalidInput(detail, code="SYNC_INVALID")
    return ServiceUnavailable(detail, code="SYNC_FAILED")


__all__: Sequence[str] = ["BuildService", "BuildView", "ArtifactPins"]
