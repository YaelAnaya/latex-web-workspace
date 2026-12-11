"""Local Git use cases (FR-14, M8-01..03).

Access policy (BACKEND_SCHEMA §2, TRD §7):

* reads (status/diff/log): ``git:read`` (+ project binding) and a **trusted** project;
* writes (init/stage/unstage/commit): ``git:write`` + **human** (MCP never writes) + trusted,
  serialized with every other project mutation by the per-project lock;
* untrusted projects get 409 ``PROJECT_NOT_TRUSTED`` and Git is never started for them.

``commit`` re-reads the status under the lock and compares the stage token with the one the
user reviewed (409 ``GIT_STATUS_CHANGED``); identity comes from the request or the app
setting ``git.identity``, never from the host. Writes publish ``git.changed``; saved document
and file events produce a debounced ``git.changed`` hint so clients refresh their status.
"""

from __future__ import annotations

import asyncio
import logging
import threading
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from latex_api.domain.auth import Requirement, Scope
from latex_api.domain.errors import Conflict, InvalidInput, NotFound
from latex_api.domain.git import (
    CommitInfo,
    DiffResult,
    GitIdentityValue,
    ParsedStatus,
    blocked_reason,
)
from latex_api.domain.ports import Clock, EventPublisher, UnitOfWorkFactory
from latex_api.domain.projects import Project
from latex_api.domain.proposals import ProposalStatus

from .context import CallContext
from .guard import Guard
from .project_locks import ProjectLocks

log = logging.getLogger(__name__)

HINT_EVENTS = frozenset({"document.changed", "file.created", "file.deleted", "file.renamed"})
DEFAULT_HINT_DELAY_S = 1.0
MAX_LOG_LIMIT = 200

_UNRESOLVED_PROPOSALS = (
    ProposalStatus.PENDING,
    ProposalStatus.APPROVED,
    ProposalStatus.APPLYING,
)

_BLOCK_ERRORS = {
    "operationInProgress": (
        "GIT_OPERATION_IN_PROGRESS",
        "A merge, rebase or similar operation is in progress; finish it outside the app",
    ),
    "conflicts": ("GIT_CONFLICTS", "The index has unresolved conflicts"),
    "detachedHead": ("GIT_DETACHED_HEAD", "HEAD is detached; commits are disabled"),
}


class RepoLayoutPort(Protocol):
    exists: bool

    def operation(self) -> str | None: ...
    def has_parent_repository(self) -> bool: ...


class GitPort(Protocol):
    def project_root(self, root_relative_path: str) -> Path: ...
    def normalize(self, path: str) -> str: ...
    def is_regular_file(self, root: Path, path: str) -> bool: ...
    def layout(self, root: Path) -> Any: ...
    def version_sync(self) -> str | None: ...
    async def ensure_safe(self, root: Path) -> Any: ...
    async def status(self, root: Path) -> ParsedStatus: ...
    async def diff(self, root: Path, path: str, *, staged: bool, untracked: bool) -> DiffResult: ...
    async def log(self, root: Path, limit: int, *, initial: bool) -> list[CommitInfo]: ...
    async def detect_enclosing_repository(self, root: Path) -> bool: ...
    async def init(self, root: Path) -> None: ...
    async def stage(self, root: Path, paths: Sequence[str]) -> None: ...
    async def unstage(self, root: Path, paths: Sequence[str], *, initial: bool) -> None: ...
    async def commit(self, root: Path, message: str, identity: GitIdentityValue) -> str: ...
    async def commit_info(self, root: Path) -> CommitInfo: ...


class IdentityStore(Protocol):
    def get(self) -> GitIdentityValue | None: ...
    def set(self, identity: GitIdentityValue | None, now: Any) -> None: ...


@dataclass(frozen=True, slots=True)
class StatusView:
    repository: bool
    parent_repository: bool = False
    parsed: ParsedStatus | None = None
    operation: str | None = None
    blocked: str | None = None
    dirty_paths: tuple[str, ...] = ()
    identity: GitIdentityValue | None = None

    @property
    def can_commit(self) -> bool:
        return (
            self.repository
            and self.parsed is not None
            and self.blocked is None
            and bool(self.parsed.staged)
        )


@dataclass(frozen=True, slots=True)
class DiffView:
    path: str
    staged: bool
    untracked: bool
    result: DiffResult


class GitService:
    def __init__(
        self,
        *,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        guard: Guard,
        git: GitPort,
        identities: IdentityStore,
        events: EventPublisher,
        locks: ProjectLocks,
        hint_delay_s: float = DEFAULT_HINT_DELAY_S,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._guard = guard
        self._git = git
        self._identities = identities
        self._events = events
        self._locks = locks
        self._hint_delay = hint_delay_s
        self._timers: dict[str, threading.Timer] = {}
        self._timers_lock = threading.Lock()
        self._closed = False

    # -- access policy ---------------------------------------------------------------

    def _authorize(self, ctx: CallContext, project_id: str, *, write: bool) -> Path:
        action = "git.write" if write else "git.read"
        req = (
            Requirement(scopes=(Scope.GIT_WRITE,), human=True, project_id=project_id)
            if write
            else Requirement(scopes=(Scope.GIT_READ,), project_id=project_id)
        )
        self._guard.require(ctx, req, action=action)
        with self._uow() as uow:
            project = uow.projects.get(project_id)
        if project is None:
            raise NotFound("Project not found", code="PROJECT_NOT_FOUND")
        if not project.trusted:
            self._guard.record_separately(
                ctx,
                action=action,
                outcome="denied",
                project_id=project_id,
                metadata={"code": "PROJECT_NOT_TRUSTED"},
            )
            raise Conflict(
                "Git runs only in projects an administrator marked as trusted",
                code="PROJECT_NOT_TRUSTED",
            )
        return self._git.project_root(project.root_relative_path)

    async def _access(self, ctx: CallContext, project_id: str, *, write: bool) -> Path:
        return await asyncio.to_thread(self._authorize, ctx, project_id, write=write)

    def _audit(
        self, ctx: CallContext, project_id: str, action: str, metadata: dict[str, Any]
    ) -> None:
        with self._uow(write=True) as uow:
            self._guard.record(uow, ctx, action=action, project_id=project_id, metadata=metadata)
            uow.commit()

    def _context(self, project_id: str) -> tuple[tuple[str, ...], GitIdentityValue | None]:
        with self._uow() as uow:
            dirty = uow.builds.lease_dirty_paths(project_id, self._clock.now())
        return tuple(sorted(dirty)), self._identities.get()

    def _unresolved_proposal_paths(self, project_id: str, paths: set[str]) -> list[str]:
        """Staged paths that a pending/approved/applying patch proposal targets (APP_FLOW §6:
        no commit while a proposal touching the same files is unresolved)."""
        now = self._clock.now()
        with self._uow() as uow:
            proposals = uow.proposals.list(
                project_id,
                proposer_id=None,
                statuses=_UNRESOLVED_PROPOSALS,
                limit=200,
                after=None,
            )
        return sorted({p.path for p in proposals if p.path in paths and not p.is_overdue(now)})

    # -- status ----------------------------------------------------------------------

    async def _status_view(self, project_id: str, root: Path) -> StatusView:
        dirty, identity = await asyncio.to_thread(self._context, project_id)
        layout = self._git.layout(root)
        if not layout.exists:
            parent = await self._git.detect_enclosing_repository(root)
            return StatusView(
                repository=False, parent_repository=parent, dirty_paths=dirty, identity=identity
            )
        await self._git.ensure_safe(root)
        parsed = await self._git.status(root)
        operation = layout.operation()
        return StatusView(
            repository=True,
            parsed=parsed,
            operation=operation,
            blocked=blocked_reason(parsed, operation),
            dirty_paths=dirty,
            identity=identity,
        )

    async def status(self, ctx: CallContext, project_id: str) -> StatusView:
        root = await self._access(ctx, project_id, write=False)
        return await self._status_view(project_id, root)

    async def diff(self, ctx: CallContext, project_id: str, path: str, *, staged: bool) -> DiffView:
        root = await self._access(ctx, project_id, write=False)
        clean = self._git.normalize(path)
        await self._git.ensure_safe(root)
        untracked = False
        if not staged:
            parsed = await self._git.status(root)
            untracked = any(c.path == clean for c in parsed.untracked)
            if untracked and not self._git.is_regular_file(root, clean):
                raise InvalidInput(
                    "Only regular files can be compared", code="GIT_DIFF_UNSUPPORTED"
                )
        result = await self._git.diff(root, clean, staged=staged, untracked=untracked)
        return DiffView(clean, staged, untracked, result)

    async def log(self, ctx: CallContext, project_id: str, limit: int) -> list[CommitInfo]:
        root = await self._access(ctx, project_id, write=False)
        await self._git.ensure_safe(root)
        parsed = await self._git.status(root)
        return await self._git.log(root, max(1, min(limit, MAX_LOG_LIMIT)), initial=parsed.initial)

    # -- writes ----------------------------------------------------------------------

    async def init(self, ctx: CallContext, project_id: str) -> StatusView:
        root = await self._access(ctx, project_id, write=True)
        async with self._locks.ahold(project_id):
            if self._git.layout(root).exists:
                raise Conflict(
                    "The project is already a Git repository", code="GIT_REPOSITORY_EXISTS"
                )
            if await self._git.detect_enclosing_repository(root):
                raise Conflict(
                    "The project is inside another Git repository; initialization refused",
                    code="GIT_PARENT_REPOSITORY",
                )
            await self._git.init(root)
            await asyncio.to_thread(self._audit, ctx, project_id, "git.init", {})
            view = await self._status_view(project_id, root)
        self._publish(project_id, "init", view)
        return view

    async def stage(
        self, ctx: CallContext, project_id: str, paths: Sequence[str], expected: str | None
    ) -> StatusView:
        return await self._index_op(ctx, project_id, paths, expected, unstage=False)

    async def unstage(
        self, ctx: CallContext, project_id: str, paths: Sequence[str], expected: str | None
    ) -> StatusView:
        return await self._index_op(ctx, project_id, paths, expected, unstage=True)

    async def _index_op(
        self,
        ctx: CallContext,
        project_id: str,
        paths: Sequence[str],
        expected: str | None,
        *,
        unstage: bool,
    ) -> StatusView:
        root = await self._access(ctx, project_id, write=True)
        clean = list(dict.fromkeys(self._git.normalize(p) for p in paths))
        async with self._locks.ahold(project_id):
            before = await self._require_repo(project_id, root, expected)
            if before.blocked in ("operationInProgress", "conflicts"):
                _raise_blocked(before.blocked)
            assert before.parsed is not None
            if unstage:
                await self._git.unstage(root, clean, initial=before.parsed.initial)
            else:
                await self._git.stage(root, clean)
            action = "git.unstage" if unstage else "git.stage"
            await asyncio.to_thread(self._audit, ctx, project_id, action, {"paths": len(clean)})
            view = await self._status_view(project_id, root)
        self._publish(project_id, "unstage" if unstage else "stage", view)
        return view

    async def _require_repo(self, project_id: str, root: Path, expected: str | None) -> StatusView:
        view = await self._status_view(project_id, root)
        if not view.repository or view.parsed is None:
            raise Conflict("The project is not a Git repository", code="GIT_NOT_REPOSITORY")
        current = view.parsed.token()
        if expected is not None and expected != current:
            raise Conflict(
                "The staged changes differ from the status you reviewed; refresh and retry",
                code="GIT_STATUS_CHANGED",
                extensions={"currentStatusToken": current},
            )
        return view

    async def commit(
        self,
        ctx: CallContext,
        project_id: str,
        *,
        message: str,
        expected: str,
        identity: GitIdentityValue | None,
        remember_identity: bool,
    ) -> tuple[CommitInfo, StatusView]:
        root = await self._access(ctx, project_id, write=True)
        if not message.strip():
            raise InvalidInput("The commit message is empty", code="GIT_MESSAGE_EMPTY")
        async with self._locks.ahold(project_id):
            before = await self._require_repo(project_id, root, expected)
            if before.blocked is not None:
                _raise_blocked(before.blocked)
            assert before.parsed is not None
            if not before.parsed.staged:
                raise Conflict("Nothing is staged", code="GIT_NOTHING_STAGED")
            staged_paths = {c.path for c in before.parsed.staged}
            staged_paths |= {c.orig_path for c in before.parsed.staged if c.orig_path}
            blocked_by = await asyncio.to_thread(
                self._unresolved_proposal_paths, project_id, staged_paths
            )
            if blocked_by:
                raise Conflict(
                    "A patch proposal for a staged file is awaiting review; resolve it first",
                    code="GIT_PROPOSAL_PENDING",
                    extensions={"paths": blocked_by},
                )
            effective = identity or before.identity
            if effective is None:
                raise Conflict(
                    "Set a Git identity (name and email) before committing",
                    code="GIT_IDENTITY_REQUIRED",
                )
            if identity is not None and remember_identity:
                await asyncio.to_thread(self._identities.set, identity, self._clock.now())
            head = await self._git.commit(root, message, effective)
            info = await self._git.commit_info(root)
            await asyncio.to_thread(
                self._audit,
                ctx,
                project_id,
                "git.commit",
                {"commit": head, "paths": len(before.parsed.staged)},
            )
            view = await self._status_view(project_id, root)
        self._publish(project_id, "commit", view)
        return info, view

    # -- identity setting ------------------------------------------------------------

    def get_identity(self, ctx: CallContext) -> GitIdentityValue | None:
        self._guard.require(ctx, Requirement(scopes=(Scope.GIT_READ,)), action="git.identity")
        return self._identities.get()

    def set_identity(
        self, ctx: CallContext, identity: GitIdentityValue | None
    ) -> GitIdentityValue | None:
        self._guard.require(
            ctx,
            Requirement(scopes=(Scope.GIT_WRITE,), human=True, unbound=True),
            action="git.identity",
        )
        self._identities.set(identity, self._clock.now())
        with self._uow(write=True) as uow:
            self._guard.record(uow, ctx, action="git.identity", metadata={"set": bool(identity)})
            uow.commit()
        return identity

    def doctor_check(self) -> tuple[str, str, str]:
        version = self._git.version_sync()
        if version is None:
            return ("git", "warn", "git executable not available; Git features are disabled")
        return ("git", "ok", f"git {version}")

    # -- events ----------------------------------------------------------------------

    def _publish(self, project_id: str, reason: str, view: StatusView) -> None:
        head = view.parsed.head if view.parsed is not None else None
        self._events.publish(project_id, "git.changed", {"reason": reason, "head": head})

    def on_event(self, event: Any) -> None:
        """Bus listener (any thread): saved files may change ``git status``."""
        if self._closed or getattr(event, "type", None) not in HINT_EVENTS:
            return
        project_id = event.project_id
        with self._timers_lock:
            previous = self._timers.pop(project_id, None)
            if previous is not None:
                previous.cancel()
            timer = threading.Timer(self._hint_delay, self._fire_hint, args=(project_id,))
            timer.daemon = True
            self._timers[project_id] = timer
            timer.start()

    def _fire_hint(self, project_id: str) -> None:
        with self._timers_lock:
            self._timers.pop(project_id, None)
        if self._closed:
            return
        try:
            with self._uow() as uow:
                project: Project | None = uow.projects.get(project_id)
            if project is None or not project.trusted:
                return
            root = self._git.project_root(project.root_relative_path)
            if not self._git.layout(root).exists:
                return
            self._events.publish(project_id, "git.changed", {"reason": "files", "head": None})
        except Exception:  # a hint must never fail loudly
            log.debug("git.changed hint skipped", exc_info=True)

    def close(self) -> None:
        self._closed = True
        with self._timers_lock:
            for timer in self._timers.values():
                timer.cancel()
            self._timers.clear()


def _raise_blocked(reason: str) -> None:
    code, detail = _BLOCK_ERRORS[reason]
    raise Conflict(detail, code=code)
