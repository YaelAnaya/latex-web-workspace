"""The generated ``pliego.bib`` of each project (ADR-0007 §3): generation and ownership.

Pliego writes the references a project uses to ``pliego.bib`` at the project root and records
the SHA-256 of every successful write (``project_library_file``). Rules:

* **Never overwrite edits silently.** Before writing, the file on disk must be absent, equal to
  Pliego's last generation, or already identical to the new content; otherwise (changed on disk,
  or a file Pliego never wrote) it is left alone and its state is ``modified`` until the user
  restores it or adopts its edits into the library.
* Created on first usage. When usage drops to zero a file Pliego owns is rewritten header-only
  (never deleted: the ``.tex`` may still load it). A file Pliego generated and the user removed
  is re-created on the next change while the project uses references.
* Writes go through the symlink-safe filesystem with the project lock held (temp file, fsync,
  hash re-check, atomic rename) and tell the watcher the expected hash; afterwards the same
  ``file.created``/``document.changed`` events as any other write are published, so an open
  editor tab reloads or shows its conflict banner.
* Skipped (state ``unavailable``) for trashed projects and unavailable project roots. Trust does
  not matter: like document saves, writing project files never runs TeX or Git.
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from latex_api.domain.errors import (
    Conflict,
    DomainError,
    InvalidInput,
    NotFound,
    PreconditionFailed,
    ServiceUnavailable,
)
from latex_api.domain.files import (
    ChangeTracker,
    FileKind,
    ProjectFilesystem,
    origin_for,
    sha256_hex,
)
from latex_api.domain.library import (
    LIBRARY_FILE,
    LibraryFileRecord,
    LibraryFileState,
    Reference,
    ReferenceData,
    loads_library_file,
)
from latex_api.domain.ports import Clock, EventPublisher, UnitOfWork, UnitOfWorkFactory
from latex_api.domain.projects import Project

from .context import CallContext
from .guard import Guard
from .library_bibtex import Parse, Serialize, clean_text, parse_references, render_library_file
from .pending_edits import load_project
from .project_locks import ProjectLocks

log = logging.getLogger(__name__)

Event = tuple[str, dict[str, Any]]


@dataclass(frozen=True, slots=True)
class LibraryFileStatus:
    path: str
    state: LibraryFileState
    stale: bool
    reference_count: int
    loaded: bool
    root_tex: str | None


@dataclass(frozen=True, slots=True)
class AdoptSummary:
    created: list[str]
    updated: list[str]
    unchanged: int
    removed: list[str]
    file: LibraryFileStatus


class LibraryFileService:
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
        parse: Parse,
        serialize: Serialize,
        max_source_bytes: int,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._guard = guard
        self._fs = fs
        self._events = events
        self._locks = locks
        self._tracker = tracker
        self._parse = parse
        self._serialize = serialize
        self._max = max_source_bytes

    # -- queries ---------------------------------------------------------------------------

    def status(self, ctx: CallContext, project_id: str) -> LibraryFileStatus:
        with self._uow() as uow:
            project = load_project(uow, project_id)
            refs = list(uow.library.all(project_id=project_id))
            record = uow.library.file_record(project_id)
        path = record.path if record else LIBRARY_FILE
        root = project.root_relative_path
        expected = sha256_hex(self._render(refs))
        stale = False
        if project.trashed_at is not None:
            state = LibraryFileState.UNAVAILABLE
        else:
            try:
                disk = self._fs.hash_file(root, path)
            except ServiceUnavailable:
                state = LibraryFileState.UNAVAILABLE
            except DomainError:  # a directory, a symlink...: not a file Pliego can own
                state = LibraryFileState.MODIFIED
            else:
                if disk is None:
                    owned = record is not None and record.generated_hash is not None
                    state = LibraryFileState.MISSING if owned else LibraryFileState.ABSENT
                elif disk == expected or (record is not None and record.generated_hash == disk):
                    state = LibraryFileState.SYNCED
                    stale = disk != expected
                else:
                    state = LibraryFileState.MODIFIED
        root_tex = project.settings.root_tex
        return LibraryFileStatus(
            path=path,
            state=state,
            stale=stale,
            reference_count=len(refs),
            loaded=self._loads(root, root_tex, path),
            root_tex=root_tex,
        )

    def _loads(self, root: str, root_tex: str | None, path: str) -> bool:
        if not root_tex:
            return False
        try:
            data = self._fs.read_file(root, root_tex, max_bytes=self._max)
        except DomainError:
            return False
        if data is None:
            return False
        return loads_library_file(data.decode("utf-8", errors="replace"), path)

    # -- generation (called after library/usage commits) -------------------------------------

    def sync(self, ctx: CallContext, project_ids: Iterable[str]) -> None:
        """Regenerate the file of each project; never raises (the DB change is committed and
        the state stays visible through :meth:`status`)."""
        for project_id in dict.fromkeys(project_ids):
            try:
                self._sync_one(ctx, project_id)
            except Exception:
                log.exception("pliego.bib generation failed", extra={"projectId": project_id})

    def _sync_one(self, ctx: CallContext, project_id: str) -> LibraryFileState:
        with self._uow() as uow:
            project = uow.projects.get(project_id)
        if project is None:
            return LibraryFileState.UNAVAILABLE
        if project.trashed_at is not None:
            return LibraryFileState.UNAVAILABLE
        with self._locks.hold(project_id):
            state, event = self._generate_locked(ctx, project, force=False)
        self._publish(project_id, event)
        return state

    def _generate_locked(
        self, ctx: CallContext, project: Project, *, force: bool
    ) -> tuple[LibraryFileState, Event | None]:
        """Write the file if Pliego may (``force``: overwrite whatever is there). Caller holds
        the project lock, so the references read here are the ones written."""
        with self._uow() as uow:
            refs = list(uow.library.all(project_id=project.id))
            record = uow.library.file_record(project.id)
        path = record.path if record else LIBRARY_FILE
        root = project.root_relative_path
        try:
            current = self._fs.hash_file(root, path)
        except ServiceUnavailable:
            if force:
                raise
            return LibraryFileState.UNAVAILABLE, None
        except DomainError:
            if force:
                raise
            return LibraryFileState.MODIFIED, None
        owned = record is not None and record.generated_hash is not None
        if not force and current is None and not refs:
            # Nothing used and no file: nothing to create (also after the user removed ours).
            return (LibraryFileState.MISSING if owned else LibraryFileState.ABSENT), None
        data = self._render(refs)
        new_hash = sha256_hex(data)
        if current == new_hash:
            if record is None or record.generated_hash != new_hash:
                self._save_record(project.id, path, new_hash)
            return LibraryFileState.SYNCED, None
        if (
            current is not None
            and not force
            and (record is None or record.generated_hash != current)
        ):
            return LibraryFileState.MODIFIED, None
        try:
            if current is None:
                self._fs.create_file(root, path, data)
            else:
                self._fs.replace_file(root, path, data, expected_hash=current)
        except (Conflict, PreconditionFailed):
            if force:
                raise
            return LibraryFileState.MODIFIED, None  # changed between the check and the rename
        self._tracker.note_written(project.id, path, new_hash)
        self._save_record(project.id, path, new_hash)
        origin = origin_for(ctx.client).value if ctx.client is not None else "external"
        if current is None:
            data_ = {"path": path, "kind": FileKind.FILE.value, "diskHash": new_hash}
            return LibraryFileState.SYNCED, ("file.created", {**data_, "origin": origin})
        changed = {"path": path, "diskHash": new_hash, "origin": origin}
        return LibraryFileState.SYNCED, ("document.changed", changed)

    def _save_record(self, project_id: str, path: str, digest: str) -> None:
        with self._uow(write=True) as uow:
            uow.library.save_file_record(
                LibraryFileRecord(project_id, path, digest, self._clock.now())
            )
            uow.commit()

    def _render(self, refs: Sequence[Reference]) -> bytes:
        return render_library_file((r.data for r in refs), self._serialize)

    def _publish(self, project_id: str, event: Event | None) -> None:
        if event is not None:
            self._events.publish(project_id, event[0], event[1])

    # -- commands ----------------------------------------------------------------------------

    def restore(self, ctx: CallContext, project_id: str) -> LibraryFileStatus:
        """Overwrite the file with the generated version (whatever is on disk)."""
        self._guard.require_human(ctx, action="library.file.restore", project_id=project_id)
        project = self._writable_project(project_id)
        with self._locks.hold(project_id):
            _, event = self._generate_locked(ctx, project, force=True)
        with self._uow(write=True) as uow:
            self._guard.record(uow, ctx, action="library.file.restore", project_id=project_id)
            uow.commit()
        self._publish(project_id, event)
        return self.status(ctx, project_id)

    def adopt_edits(self, ctx: CallContext, project_id: str) -> AdoptSummary:
        """Import the on-disk file into the library: each entry updates the reference with its
        citekey (or creates it) and is used by the project; references the project used but the
        file no longer lists stop being used. Then the file is regenerated."""
        action = "library.file.adopt_edits"
        self._guard.require_human(ctx, action=action, project_id=project_id)
        project = self._writable_project(project_id)
        created: list[str] = []
        updated: list[str] = []
        removed: list[str] = []
        unchanged = 0
        with self._locks.hold(project_id):
            with self._uow() as uow:
                record = uow.library.file_record(project_id)
            path = record.path if record else LIBRARY_FILE
            raw = self._fs.read_file(project.root_relative_path, path, max_bytes=self._max)
            if raw is None:
                raise NotFound("The project has no library file", code="LIBRARY_FILE_NOT_FOUND")
            try:
                text = clean_text(raw.decode("utf-8"))
            except UnicodeDecodeError as exc:
                raise InvalidInput(
                    "The library file is not valid UTF-8", code="LIBRARY_FILE_UNREADABLE"
                ) from exc
            parsed = parse_references(text, self._parse)
            invalid = next((w for w in parsed.warnings if w.kind == "invalid"), None)
            if invalid is not None:
                raise InvalidInput(f"{invalid.key}: {invalid.message}", code="REFERENCE_INVALID")
            entries: dict[str, ReferenceData] = {}
            for data in parsed.references:  # a key repeated in the file: the first one wins
                entries.setdefault(data.folded, data)
            now = self._clock.now()
            with self._uow(write=True) as uow:
                used = list(uow.library.all(project_id=project_id))
                existing = {
                    r.data.folded: r
                    for r in uow.library.find_by_citekeys([d.citekey for d in entries.values()])
                }
                changed_ids: list[str] = []
                for folded, data in entries.items():
                    ref = existing.get(folded)
                    if ref is None:
                        ref_id = _new_reference(uow, data, now)
                        created.append(data.citekey)
                    else:
                        ref_id = ref.id
                        if ref.data != data:
                            uow.library.replace(ref.id, data, now)
                            updated.append(data.citekey)
                            changed_ids.append(ref.id)
                        else:
                            unchanged += 1
                    uow.library.add_usage(project_id, ref_id, now)
                for ref in used:
                    if ref.data.folded not in entries:
                        uow.library.remove_usage(project_id, ref.id)
                        removed.append(ref.data.citekey)
                others = [p for p in uow.library.projects_using(changed_ids) if p != project_id]
                self._guard.record(
                    uow,
                    ctx,
                    action=action,
                    project_id=project_id,
                    metadata={
                        "created": len(created),
                        "updated": len(updated),
                        "removed": len(removed),
                    },
                )
                uow.commit()
            _, event = self._generate_locked(ctx, project, force=True)
        self._publish(project_id, event)
        self._events.publish(project_id, "project.changed", {"change": "library"})
        self.sync(ctx, others)
        for other in others:
            self._events.publish(other, "project.changed", {"change": "library"})
        return AdoptSummary(created, updated, unchanged, removed, self.status(ctx, project_id))

    def _writable_project(self, project_id: str) -> Project:
        with self._uow() as uow:
            project = load_project(uow, project_id)
        if project.trashed_at is not None:
            raise Conflict("The project is in the trash", code="PROJECT_TRASHED")
        return project


def _new_reference(uow: UnitOfWork, data: ReferenceData, now: datetime) -> str:
    ref_id = str(uuid.uuid4())
    uow.library.add(Reference(id=ref_id, data=data, created_at=now, updated_at=now))
    return ref_id
