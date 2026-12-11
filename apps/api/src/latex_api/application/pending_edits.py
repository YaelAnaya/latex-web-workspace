"""Shared rules for project file use cases.

``assert_no_pending_edits``: writes by non-browser principals (CLI, MCP patch apply) are
refused while the browser editor reports the path dirty in an active lease, or while a
recovery draft exists for it (TRD §3). The comparison is case/normalization-insensitive to
stay conservative on case-insensitive filesystems.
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


def find_pending_edit(
    uow: UnitOfWork, project_id: str, paths: Iterable[str], now: datetime, *, recursive: bool
) -> str | None:
    """Return a dirty/drafted path affected by a write to ``paths`` (or below them)."""
    pending: set[str] = set(uow.drafts.paths(project_id))
    lease = uow.leases.get(project_id)
    if lease is not None and lease.is_active(now):
        pending.update(lease.dirty_paths)
    if not pending:
        return None
    keyed = {path_key(p): p for p in pending}
    for target in paths:
        tk = path_key(target)
        for key, original in keyed.items():
            if key == tk or (recursive and is_within(key, tk)):
                return original
    return None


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
