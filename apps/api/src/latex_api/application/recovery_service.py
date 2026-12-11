"""Editor lease, recovery drafts and UI session (M2-05, TRD §3, FR-12).

All endpoints are for the browser editor only: MCP is refused (``HUMAN_REQUIRED``) and CLI
tokens are refused (``BROWSER_REQUIRED``). Drafts are never published on the event bus, so
they never reach MCP subscribers.

Lease rules: acquiring while another generation holds an active lease is ``409 LEASE_HELD``
unless ``takeover=true``. Renew/release with a generation that is no longer current is
``409 LEASE_LOST``. An expired lease can still be renewed by its own generation if nobody
acquired it in between.

Draft rules: ``(generation, bufferVersion)`` is monotonic within a generation (older → ``409
DRAFT_VERSION_STALE``); a tab that does not hold the active lease cannot write drafts
(``409 LEASE_CONFLICT``). A draft of another generation (a crashed or taken-over tab) is pending
recovery and is never replaced silently: the write is ``409 DRAFT_RECOVERY_PENDING`` unless its
``supersede`` names exactly that ``(generation, bufferVersion)``, i.e. the user restored it (a
discard deletes it first) (FR-12). Quotas: 5 MiB per draft, 50 MiB and 500 drafts per project.
Delete only succeeds for the same generation and a version at least as new as the stored one.
"""

from __future__ import annotations

import json
import math
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any

from latex_api.domain.auth import Principal, PrincipalKind, Requirement, Scope
from latex_api.domain.editor import (
    LEASE_HEARTBEAT_SECONDS,
    LEASE_TTL,
    MAX_DIRTY_PATHS,
    MAX_DRAFT_BYTES,
    MAX_DRAFTS_PER_PROJECT,
    MAX_PROJECT_DRAFT_BYTES,
    MAX_SESSION_JSON_BYTES,
    MAX_TABS,
    Draft,
    DraftInfo,
    EditorLease,
    SessionState,
    SessionTab,
)
from latex_api.domain.errors import (
    Conflict,
    DomainError,
    Forbidden,
    InvalidInput,
    PayloadTooLarge,
)
from latex_api.domain.files import ChangeTracker, Eol, ProjectFilesystem, is_sha256_hex
from latex_api.domain.ports import Clock, EventPublisher, UnitOfWork, UnitOfWorkFactory

from .context import CallContext
from .guard import Guard
from .pending_edits import load_project

MAX_GENERATION_LEN = 64


@dataclass(frozen=True, slots=True)
class LeaseView:
    lease: EditorLease
    heartbeat_seconds: int = LEASE_HEARTBEAT_SECONDS
    ttl_seconds: int = int(LEASE_TTL.total_seconds())


@dataclass(frozen=True, slots=True)
class LeaseStatusView:
    active: bool
    lease: EditorLease | None


@dataclass(frozen=True, slots=True)
class DraftRef:
    """Identifies one stored draft exactly (used to supersede a foreign-generation draft)."""

    generation: str
    buffer_version: int


@dataclass(frozen=True, slots=True)
class DraftView:
    info: DraftInfo
    disk_hash: str | None
    text: str | None = None


class RecoveryService:
    def __init__(
        self,
        *,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        guard: Guard,
        fs: ProjectFilesystem,
        events: EventPublisher,
        tracker: ChangeTracker,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._guard = guard
        self._fs = fs
        self._events = events
        self._tracker = tracker

    # -- authorization ----------------------------------------------------------------

    def _browser(self, ctx: CallContext, project_id: str, scope: Scope, action: str) -> Principal:
        principal = self._guard.require(
            ctx,
            Requirement(scopes=(scope,), human=True, project_id=project_id),
            action=action,
        )
        if principal.kind is not PrincipalKind.BROWSER:
            self._guard.record_separately(
                ctx,
                action=action,
                outcome="denied",
                project_id=project_id,
                metadata={"code": "BROWSER_REQUIRED"},
            )
            raise Forbidden(
                "This operation is only available to the browser editor", code="BROWSER_REQUIRED"
            )
        return principal

    def _paths(self, paths: Sequence[str], limit: int) -> tuple[str, ...]:
        if len(paths) > limit:
            raise InvalidInput(f"At most {limit} paths are allowed")
        out: list[str] = []
        for p in paths:
            rel = self._fs.normalize(p)
            if rel not in out:
                out.append(rel)
        return tuple(out)

    @staticmethod
    def _generation(value: str) -> str:
        if not value or len(value) > MAX_GENERATION_LEN or not value.isprintable():
            raise InvalidInput("Invalid editor generation", code="GENERATION_INVALID")
        return value

    # -- lease ------------------------------------------------------------------------

    def lease_status(self, ctx: CallContext, project_id: str) -> LeaseStatusView:
        self._browser(ctx, project_id, Scope.PROJECT_READ, "lease.read")
        with self._uow() as uow:
            load_project(uow, project_id)
            lease = uow.leases.get(project_id)
        active = lease is not None and lease.is_active(self._clock.now())
        return LeaseStatusView(active, lease if active else None)

    def acquire_lease(
        self, ctx: CallContext, project_id: str, *, takeover: bool, dirty_paths: Sequence[str]
    ) -> LeaseView:
        principal = self._browser(ctx, project_id, Scope.FILES_WRITE, "lease.acquire")
        dirty = self._paths(dirty_paths, MAX_DIRTY_PATHS)
        with self._uow(write=True) as uow:
            load_project(uow, project_id)
            now = self._clock.now()
            current = uow.leases.get(project_id)
            held = current is not None and current.is_active(now)
            if held and not takeover:
                raise Conflict("Another editor tab is editing this project", code="LEASE_HELD")
            lease = EditorLease(project_id, str(uuid.uuid4()), principal.id, now + LEASE_TTL, dirty)
            uow.leases.put(lease)
            if held:
                self._guard.record(uow, ctx, action="lease.takeover", project_id=project_id)
            uow.commit()
        self._publish_lease(lease, "taken_over" if held else "acquired")
        self._tracker.activate(project_id)
        return LeaseView(lease)

    def renew_lease(
        self, ctx: CallContext, project_id: str, *, generation: str, dirty_paths: Sequence[str]
    ) -> LeaseView:
        principal = self._browser(ctx, project_id, Scope.FILES_WRITE, "lease.renew")
        generation = self._generation(generation)
        dirty = self._paths(dirty_paths, MAX_DIRTY_PATHS)
        with self._uow(write=True) as uow:
            load_project(uow, project_id)
            now = self._clock.now()
            current = self._own_lease(uow, project_id, generation)
            lease = replace(
                current, principal_id=principal.id, expires_at=now + LEASE_TTL, dirty_paths=dirty
            )
            uow.leases.put(lease)
            uow.commit()
        if dirty != current.dirty_paths or not current.is_active(now):
            self._publish_lease(lease, "updated")
        return LeaseView(lease)

    def release_lease(self, ctx: CallContext, project_id: str, *, generation: str) -> None:
        self._browser(ctx, project_id, Scope.FILES_WRITE, "lease.release")
        generation = self._generation(generation)
        with self._uow(write=True) as uow:
            load_project(uow, project_id)
            if uow.leases.get(project_id) is None:
                return  # idempotent
            self._own_lease(uow, project_id, generation)
            uow.leases.delete(project_id)
            uow.commit()
        self._events.publish(
            project_id,
            "lease.changed",
            {"change": "released", "active": False, "generation": generation, "dirtyPaths": []},
        )

    @staticmethod
    def _own_lease(uow: UnitOfWork, project_id: str, generation: str) -> EditorLease:
        current = uow.leases.get(project_id)
        if current is None or current.generation != generation:
            raise Conflict("This tab no longer holds the editing lease", code="LEASE_LOST")
        return current

    def _publish_lease(self, lease: EditorLease, change: str) -> None:
        self._events.publish(
            lease.project_id,
            "lease.changed",
            {
                "change": change,
                "active": True,
                "generation": lease.generation,
                "expiresAt": lease.expires_at.isoformat().replace("+00:00", "Z"),
                "dirtyPaths": list(lease.dirty_paths),
            },
        )

    # -- drafts -----------------------------------------------------------------------

    def _disk_hash(self, root: str, path: str) -> str | None:
        try:
            return self._fs.hash_file(root, path)
        except DomainError:
            return None

    def list_drafts(
        self, ctx: CallContext, project_id: str, *, path: str | None = None
    ) -> list[DraftView]:
        self._browser(ctx, project_id, Scope.PROJECT_READ, "drafts.read")
        rel = self._fs.normalize(path) if path is not None else None
        with self._uow() as uow:
            root = load_project(uow, project_id).root_relative_path
            if rel is None:
                infos = list(uow.drafts.list(project_id))
                texts: dict[str, str] = {}
            else:
                draft = uow.drafts.get(project_id, rel)
                infos = [_info(draft)] if draft else []
                texts = {draft.path: draft.content} if draft else {}
        return [DraftView(i, self._disk_hash(root, i.path), texts.get(i.path)) for i in infos]

    def put_draft(
        self,
        ctx: CallContext,
        project_id: str,
        *,
        path: str,
        text: str,
        base_hash: str | None,
        eol: Eol,
        bom: bool,
        generation: str,
        buffer_version: int,
        supersede: DraftRef | None = None,
    ) -> DraftView:
        self._browser(ctx, project_id, Scope.FILES_WRITE, "drafts.write")
        rel = self._fs.normalize(path)
        generation = self._generation(generation)
        if buffer_version < 0:
            raise InvalidInput("bufferVersion must be >= 0")
        if base_hash is not None and not is_sha256_hex(base_hash):
            raise InvalidInput("baseHash must be a SHA-256 hex digest")
        try:
            size = len(text.encode("utf-8"))
        except UnicodeEncodeError as exc:
            raise InvalidInput("Text is not valid Unicode", code="TEXT_INVALID") from exc
        if size > MAX_DRAFT_BYTES:
            raise PayloadTooLarge("The draft exceeds the size limit", code="DRAFT_TOO_LARGE")
        with self._uow(write=True) as uow:
            root = load_project(uow, project_id).root_relative_path
            now = self._clock.now()
            lease = uow.leases.get(project_id)
            if lease is not None and lease.is_active(now) and lease.generation != generation:
                raise Conflict("Another editor tab holds the editing lease", code="LEASE_CONFLICT")
            existing = uow.drafts.get(project_id, rel)
            if existing is not None and existing.generation != generation:
                if supersede != DraftRef(existing.generation, existing.buffer_version):
                    raise Conflict(
                        "Unsaved changes from another editor session are pending recovery",
                        code="DRAFT_RECOVERY_PENDING",
                        extensions={"pendingDraft": _pending(existing)},
                    )
            elif existing is not None:
                if buffer_version < existing.buffer_version or (
                    buffer_version == existing.buffer_version
                    and (existing.content, existing.base_hash, existing.eol, existing.bom)
                    != (text, base_hash, eol, bom)
                ):
                    raise Conflict(
                        "A newer draft version is already stored", code="DRAFT_VERSION_STALE"
                    )
                if buffer_version == existing.buffer_version:  # idempotent retry
                    return DraftView(_info(existing), self._disk_hash(root, rel))
            count, total = uow.drafts.usage(project_id, excluding_path=rel)
            if count + 1 > MAX_DRAFTS_PER_PROJECT or total + size > MAX_PROJECT_DRAFT_BYTES:
                raise Conflict(
                    "The project's draft quota is exhausted", code="DRAFT_QUOTA_EXCEEDED"
                )
            draft = Draft(
                project_id, rel, base_hash, text, eol, bom, generation, buffer_version, now
            )
            uow.drafts.put(draft)
            uow.commit()
        return DraftView(_info(draft), self._disk_hash(root, rel))

    def delete_draft(
        self,
        ctx: CallContext,
        project_id: str,
        *,
        path: str,
        generation: str,
        buffer_version: int,
    ) -> None:
        self._browser(ctx, project_id, Scope.FILES_WRITE, "drafts.delete")
        rel = self._fs.normalize(path)
        generation = self._generation(generation)
        with self._uow(write=True) as uow:
            load_project(uow, project_id)
            existing = uow.drafts.get(project_id, rel)
            if existing is None:
                return  # idempotent
            if existing.generation != generation or existing.buffer_version > buffer_version:
                raise Conflict(
                    "The stored draft is newer than this request", code="DRAFT_VERSION_MISMATCH"
                )
            uow.drafts.delete(project_id, rel)
            uow.commit()

    # -- session ----------------------------------------------------------------------

    def get_session(self, ctx: CallContext, project_id: str) -> SessionState:
        self._browser(ctx, project_id, Scope.PROJECT_READ, "session.read")
        with self._uow() as uow:
            load_project(uow, project_id)
            state = uow.sessions.get(project_id)
        return state or SessionState(active_path=None)

    def put_session(
        self,
        ctx: CallContext,
        project_id: str,
        *,
        active_path: str | None,
        tabs: Sequence[SessionTab],
        layout: Mapping[str, Any],
        viewer: Mapping[str, Any],
    ) -> SessionState:
        self._browser(ctx, project_id, Scope.PROJECT_READ, "session.write")
        if len(tabs) > MAX_TABS:
            raise InvalidInput(f"At most {MAX_TABS} tabs are allowed")
        clean_tabs: list[SessionTab] = []
        seen: set[str] = set()
        for tab in tabs:
            rel = self._fs.normalize(tab.path)
            if rel in seen:
                raise InvalidInput("Duplicate tab path", code="SESSION_INVALID")
            if (
                tab.cursor_line < 0
                or tab.cursor_character < 0
                or not (math.isfinite(tab.scroll_top) and tab.scroll_top >= 0)
            ):
                raise InvalidInput("Invalid cursor or scroll position", code="SESSION_INVALID")
            seen.add(rel)
            clean_tabs.append(replace(tab, path=rel))
        active = self._fs.normalize(active_path) if active_path is not None else None
        for name, blob in (("layout", layout), ("viewer", viewer)):
            try:
                encoded = json.dumps(dict(blob), ensure_ascii=False, allow_nan=False)
            except (TypeError, ValueError) as exc:
                raise InvalidInput(f"{name} must be a JSON object", code="SESSION_INVALID") from exc
            if len(encoded.encode("utf-8")) > MAX_SESSION_JSON_BYTES:
                raise PayloadTooLarge(f"{name} is too large", code="SESSION_TOO_LARGE")
        state = SessionState(active, tuple(clean_tabs), dict(layout), dict(viewer))
        with self._uow(write=True) as uow:
            load_project(uow, project_id)
            state = replace(state, updated_at=self._clock.now())
            uow.sessions.put(project_id, state)
            uow.commit()
        return state


def _pending(draft: Draft) -> dict[str, Any]:
    """Problem extension describing the foreign draft (needed to restore/supersede it)."""
    return {
        "path": draft.path,
        "generation": draft.generation,
        "bufferVersion": draft.buffer_version,
        "updatedAt": draft.updated_at.isoformat().replace("+00:00", "Z"),
        "baseHash": draft.base_hash,
    }


def _info(draft: Draft) -> DraftInfo:
    return DraftInfo(
        path=draft.path,
        base_hash=draft.base_hash,
        eol=draft.eol,
        bom=draft.bom,
        generation=draft.generation,
        buffer_version=draft.buffer_version,
        updated_at=draft.updated_at,
        size_bytes=len(draft.content.encode("utf-8")),
    )
