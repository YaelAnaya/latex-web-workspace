"""Workspaces: named groups of projects (a project is in at most one). Never moves files."""

from __future__ import annotations

import uuid
from collections.abc import Sequence

from latex_api.domain.errors import Conflict, InvalidInput, NotFound
from latex_api.domain.ports import Clock, EventPublisher, UnitOfWork, UnitOfWorkFactory
from latex_api.domain.workspaces import NAME_MAX, Workspace, normalize_name

from .context import CallContext
from .guard import Guard


class WorkspaceService:
    def __init__(
        self,
        *,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        guard: Guard,
        events: EventPublisher,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._guard = guard
        self._events = events

    # -- queries -----------------------------------------------------------------

    def list_workspaces(self, ctx: CallContext) -> Sequence[Workspace]:
        with self._uow() as uow:
            return list(uow.workspaces.list())

    def get_workspace(self, ctx: CallContext, workspace_id: str) -> Workspace:
        with self._uow() as uow:
            return self._load(uow, workspace_id)

    # -- commands ----------------------------------------------------------------

    def create(self, ctx: CallContext, name: str) -> Workspace:
        self._guard.require_human(ctx, action="workspace.create")
        clean = self._valid_name(name)
        now = self._clock.now()
        workspace = Workspace(id=str(uuid.uuid4()), name=clean, created_at=now, updated_at=now)
        with self._uow(write=True) as uow:
            self._ensure_unique(uow, clean)
            uow.workspaces.add(workspace)
            self._guard.record(uow, ctx, action="workspace.create", metadata={"name": clean})
            uow.commit()
        return workspace

    def rename(self, ctx: CallContext, workspace_id: str, name: str) -> Workspace:
        self._guard.require_human(ctx, action="workspace.rename")
        clean = self._valid_name(name)
        with self._uow(write=True) as uow:
            self._load(uow, workspace_id)
            self._ensure_unique(uow, clean, ignore=workspace_id)
            uow.workspaces.rename(workspace_id, clean, self._clock.now())
            self._guard.record(
                uow, ctx, action="workspace.rename", metadata={"id": workspace_id, "name": clean}
            )
            uow.commit()
            return self._load(uow, workspace_id)

    def delete(self, ctx: CallContext, workspace_id: str) -> None:
        """Deletes the group only; its projects stay registered, with no workspace."""
        self._guard.require_human(ctx, action="workspace.delete")
        with self._uow(write=True) as uow:
            workspace = self._load(uow, workspace_id)
            uow.workspaces.delete(workspace_id)
            self._guard.record(
                uow,
                ctx,
                action="workspace.delete",
                metadata={"id": workspace_id, "name": workspace.name},
            )
            uow.commit()

    def add_project(self, ctx: CallContext, workspace_id: str, project_id: str) -> Workspace:
        """Moves the project into the workspace, replacing its previous one. Idempotent."""
        return self._membership(ctx, workspace_id, project_id, add=True)

    def remove_project(self, ctx: CallContext, workspace_id: str, project_id: str) -> Workspace:
        """Clears the project's workspace only if it is this one. Idempotent."""
        return self._membership(ctx, workspace_id, project_id, add=False)

    # -- helpers -----------------------------------------------------------------

    def _membership(
        self, ctx: CallContext, workspace_id: str, project_id: str, *, add: bool
    ) -> Workspace:
        action = "workspace.add_project" if add else "workspace.remove_project"
        self._guard.require_human(ctx, action=action, project_id=project_id)
        with self._uow(write=True) as uow:
            self._load(uow, workspace_id)
            project = uow.projects.get(project_id)
            if project is None:
                raise NotFound("Project not found", code="PROJECT_NOT_FOUND")
            previous = project.workspace_id
            changed = (
                uow.workspaces.move_project(project_id, workspace_id, self._clock.now())
                if add
                else uow.workspaces.remove_project(workspace_id, project_id)
            )
            if changed:
                self._guard.record(
                    uow,
                    ctx,
                    action=action,
                    project_id=project_id,
                    metadata={"id": workspace_id, "from": previous},
                )
            uow.commit()
            workspace = self._load(uow, workspace_id)
        if changed:
            self._events.publish(project_id, "project.changed", {"change": "workspaces"})
        return workspace

    @staticmethod
    def _valid_name(name: str) -> str:
        clean = normalize_name(name)
        if not 1 <= len(clean) <= NAME_MAX:
            raise InvalidInput(
                f"Workspace name must be 1-{NAME_MAX} characters", code="WORKSPACE_NAME_INVALID"
            )
        return clean

    @staticmethod
    def _ensure_unique(uow: UnitOfWork, name: str, ignore: str | None = None) -> None:
        existing = uow.workspaces.find_by_name(name)
        if existing is not None and existing.id != ignore:
            raise Conflict("A workspace with this name already exists", code="WORKSPACE_EXISTS")

    @staticmethod
    def _load(uow: UnitOfWork, workspace_id: str) -> Workspace:
        workspace = uow.workspaces.get(workspace_id)
        if workspace is None:
            raise NotFound("Workspace not found", code="WORKSPACE_NOT_FOUND")
        return workspace


__all__: Sequence[str] = ["WorkspaceService"]
