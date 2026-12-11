"""Shared rules for project file use cases.

``assert_no_pending_edits``: writes by non-browser principals (CLI, MCP patch apply) are
refused while the browser editor reports the path dirty in an active lease, or while a
recovery draft exists for it (TRD §3). The comparison is case/normalization-insensitive to
stay conservative on case-insensitive filesystems.

``assert_lease_holder``: browser writes (saves, creates, renames, deletes) must come from the tab
holding the active editing lease, identified by its ``generation`` (``409 LEASE_CONFLICT``).

``assert_browser_may_restructure``: a browser rename/delete must come from the lease holder (so
another tab's dirty buffers are never moved or removed, ``409 LEASE_CONFLICT``) and must not
touch a path that has a recovery draft of another editor generation (``409
DRAFT_RECOVERY_PENDING``): that draft would become unrecoverable. The lease holder's own dirty
buffers and drafts are resolved by its UI.
"""

from __future__ import annotations

from collections.abc import Iterable
from datetime import datetime

from latex_api.domain.auth import Principal, PrincipalKind
from latex_api.domain.errors import Conflict, NotFound
from latex_api.domain.files import is_within, path_key
from latex_api.domain.ports import UnitOfWork
from latex_api.domain.projects import Project


def load_project(uow: UnitOfWork, project_id: str) -> Project:
    project = uow.projects.get(project_id)
    if project is None:
        raise NotFound("Project not found", code="PROJECT_NOT_FOUND")
    return project


def _affected(pending: Iterable[str], paths: Iterable[str], *, recursive: bool) -> str | None:
    keyed = {path_key(p): p for p in pending}
    if not keyed:
        return None
    for target in paths:
        tk = path_key(target)
        for key, original in keyed.items():
            if key == tk or (recursive and is_within(key, tk)):
                return original
    return None


def find_pending_edit(
    uow: UnitOfWork, project_id: str, paths: Iterable[str], now: datetime, *, recursive: bool
) -> str | None:
    """Return a dirty/drafted path affected by a write to ``paths`` (or below them)."""
    pending: set[str] = set(uow.drafts.paths(project_id))
    lease = uow.leases.get(project_id)
    if lease is not None and lease.is_active(now):
        pending.update(lease.dirty_paths)
    return _affected(pending, paths, recursive=recursive)


def assert_lease_holder(
    uow: UnitOfWork, project_id: str, generation: str | None, now: datetime
) -> None:
    """Browser writes need the active lease's generation (none needed while no lease is active)."""
    lease = uow.leases.get(project_id)
    if lease is not None and lease.is_active(now) and lease.generation != generation:
        raise Conflict(
            "Another editor tab holds the editing lease for this project",
            code="LEASE_CONFLICT",
        )


def assert_browser_may_restructure(
    uow: UnitOfWork,
    project_id: str,
    paths: Iterable[str],
    generation: str | None,
    now: datetime,
) -> None:
    """Rename/delete by the browser: protect other tabs' dirty buffers and pending recovery."""
    targets = list(paths)
    # Only the lease holder gets past this point while a lease is active, so another tab's
    # dirty buffers (``lease.dirty_paths``) can never be renamed or deleted from under it.
    assert_lease_holder(uow, project_id, generation, now)
    foreign = [d.path for d in uow.drafts.list(project_id) if d.generation != generation]
    if _affected(foreign, targets, recursive=True) is not None:
        raise Conflict(
            "Unsaved changes from another editor session are pending recovery here; "
            "restore or discard them first",
            code="DRAFT_RECOVERY_PENDING",
        )


def assert_no_pending_edits(
    uow: UnitOfWork,
    principal: Principal,
    project_id: str,
    paths: Iterable[str],
    now: datetime,
    *,
    recursive: bool = False,
) -> None:
    """Browser writes are governed by the lease; everyone else must not clobber the editor."""
    if principal.kind is PrincipalKind.BROWSER:
        return
    if find_pending_edit(uow, project_id, paths, now, recursive=recursive) is not None:
        raise Conflict(
            "The document has unsaved changes or a recovery draft in the editor",
            code="DIRTY_DOCUMENT",
        )
