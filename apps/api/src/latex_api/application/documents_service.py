"""Text document use cases: read with ETag, CAS save (M2-02, TRD §3, FR-02).

Save algorithm (under the per-project lock):

1. Refuse writes by non-browser principals while the editor has the path dirty or a draft
   exists for it (``409 DIRTY_DOCUMENT``); refuse browser writes from a tab that does not hold
   the active lease (``409 LEASE_CONFLICT``).
2. Read the current bytes and check the precondition: ``If-Match`` hash (``412`` with
   ``currentHash`` on mismatch) or ``If-None-Match: *`` (``412`` if the file exists).
3. Re-apply EOL/BOM (current style by default; ``MIXED`` needs an explicit choice) and refuse
   to rewrite non-UTF-8/binary files.
4. Write a temp file in the same directory, fsync, re-check the hash, atomic rename, fsync the
   directory. Tell the watcher the expected hash so it does not re-announce our own write.
5. After the write: drop the draft confirmed by ``(generation, version)``, audit non-browser
   writes, publish ``document.changed``/``file.created`` with ``origin`` and ``diskHash``.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from latex_api.domain.auth import PrincipalKind, Requirement, Scope
from latex_api.domain.errors import (
    Conflict,
    InvalidInput,
    NotFound,
    PayloadTooLarge,
    PreconditionFailed,
    PreconditionRequired,
)
from latex_api.domain.files import (
    MAX_SOURCE_BYTES,
    ChangeTracker,
    Eol,
    ProjectFilesystem,
    classify,
    decode_text,
    encode_text,
    origin_for,
    sha256_hex,
)
from latex_api.domain.ports import Clock, EventPublisher, UnitOfWork, UnitOfWorkFactory

from .context import CallContext
from .guard import Guard
from .pending_edits import assert_no_pending_edits, load_project
from .project_locks import ProjectLocks


@dataclass(frozen=True, slots=True)
class DocumentView:
    path: str
    text: str
    disk_hash: str
    eol: Eol
    bom: bool


@dataclass(frozen=True, slots=True)
class WriteCondition:
    """Parsed HTTP precondition: ``If-Match: "<hash>"`` or ``If-None-Match: *``."""

    if_match: str | None = None
    create_only: bool = False


@dataclass(frozen=True, slots=True)
class SaveResult:
    path: str
    disk_hash: str
    eol: Eol
    bom: bool
    created: bool
    generation: str | None
    version: int | None


class DocumentService:
    def __init__(
        self,
        *,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        guard: Guard,
        fs: ProjectFilesystem,
        events: EventPublisher,
        locks: ProjectLocks,
        tracker: ChangeTracker,
        max_source_bytes: int = MAX_SOURCE_BYTES,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._guard = guard
        self._fs = fs
        self._events = events
        self._locks = locks
        self._tracker = tracker
        self._max = max_source_bytes

    def get_document(self, ctx: CallContext, project_id: str, path: str) -> DocumentView:
        self._guard.require(
            ctx,
            Requirement(scopes=(Scope.PROJECT_READ,), project_id=project_id),
            action="document.read",
        )
        rel = self._fs.normalize(path)
        with self._uow() as uow:
            project = load_project(uow, project_id)
        data = self._fs.read_file(project.root_relative_path, rel, max_bytes=self._max)
        if data is None:
            raise NotFound("Document not found", code="DOCUMENT_NOT_FOUND")
        decoded = decode_text(data)
        return DocumentView(rel, decoded.text, sha256_hex(data), decoded.eol, decoded.bom)

    def save_document(
        self,
        ctx: CallContext,
        project_id: str,
        *,
        path: str,
        text: str,
        condition: WriteCondition,
        eol: Eol | None = None,
        bom: bool | None = None,
        generation: str | None = None,
        version: int | None = None,
    ) -> SaveResult:
        principal = self._guard.require(
            ctx,
            Requirement(scopes=(Scope.FILES_WRITE,), human=True, project_id=project_id),
            action="document.write",
        )
        if condition.if_match is None and not condition.create_only:
            raise PreconditionRequired(
                'Send If-Match: "<diskHash>" to overwrite or If-None-Match: * to create'
            )
        if (generation is None) != (version is None):
            raise InvalidInput("generation and version must be sent together")
        if eol is Eol.MIXED:
            raise InvalidInput("Choose LF or CRLF", code="EOL_CHOICE_REQUIRED")
        rel = self._fs.normalize(path)
        with self._uow() as uow:
            root = load_project(uow, project_id).root_relative_path

        with self._locks.hold(project_id):
            now = self._clock.now()
            with self._uow() as uow:
                assert_no_pending_edits(uow, principal, project_id, [rel], now)
                if principal.kind is PrincipalKind.BROWSER:
                    self._check_lease(uow, project_id, generation, now)
            current = self._fs.read_file(root, rel, max_bytes=self._max)
            current_hash = sha256_hex(current) if current is not None else None
            if condition.create_only:
                if current is not None:
                    raise PreconditionFailed(
                        "The document already exists", extensions={"currentHash": current_hash}
                    )
                target_eol, target_bom = eol or Eol.LF, bool(bom)
            else:
                if current is None:
                    raise PreconditionFailed("The document does not exist")
                if current_hash != condition.if_match:
                    raise PreconditionFailed(
                        "The document changed on disk", extensions={"currentHash": current_hash}
                    )
                decoded = decode_text(current)  # never rewrite binary / non-UTF-8 files
                target_eol = eol or decoded.eol
                target_bom = decoded.bom if bom is None else bom
            data = encode_text(text, target_eol, target_bom)
            if len(data) > self._max:
                raise PayloadTooLarge("The document exceeds the size limit", code="FILE_TOO_LARGE")
            new_hash = sha256_hex(data)
            changed = new_hash != current_hash
            if condition.create_only:
                try:
                    self._fs.create_file(root, rel, data)
                except Conflict as exc:
                    raise PreconditionFailed("The document already exists") from exc
            elif changed:
                assert current_hash is not None
                self._fs.replace_file(root, rel, data, expected_hash=current_hash)
            if changed:
                self._tracker.note_written(project_id, rel, new_hash)

        if generation is not None and version is not None:
            self._drop_confirmed_draft(project_id, rel, generation, version)
        origin = origin_for(principal)
        if principal.kind is not PrincipalKind.BROWSER and changed:
            with self._uow(write=True) as uow:
                self._guard.record(
                    uow,
                    ctx,
                    action="document.write",
                    project_id=project_id,
                    metadata={"path": rel, "created": condition.create_only, "hash": new_hash},
                )
                uow.commit()
        if condition.create_only:
            self._events.publish(
                project_id,
                "file.created",
                {
                    "path": rel,
                    "kind": classify(rel.rsplit("/", 1)[-1])[0].value,
                    "diskHash": new_hash,
                    "origin": origin.value,
                },
            )
        elif changed:
            self._events.publish(
                project_id,
                "document.changed",
                {"path": rel, "diskHash": new_hash, "origin": origin.value},
            )
        return SaveResult(
            rel, new_hash, target_eol, target_bom, condition.create_only, generation, version
        )

    @staticmethod
    def _check_lease(
        uow: UnitOfWork, project_id: str, generation: str | None, now: datetime
    ) -> None:
        lease = uow.leases.get(project_id)
        if lease is not None and lease.is_active(now) and lease.generation != generation:
            raise Conflict(
                "Another editor tab holds the editing lease for this project",
                code="LEASE_CONFLICT",
            )

    def _drop_confirmed_draft(
        self, project_id: str, path: str, generation: str, version: int
    ) -> None:
        """Remove the draft only when this save covers it (same generation, newer version)."""
        with self._uow(write=True) as uow:
            draft = uow.drafts.get(project_id, path)
            if (
                draft is not None
                and draft.generation == generation
                and draft.buffer_version <= version
            ):
                uow.drafts.delete(project_id, path)
                uow.commit()
