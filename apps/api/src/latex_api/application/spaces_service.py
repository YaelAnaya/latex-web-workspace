"""Spaces: named groups of projects (a project is in at most one). Never moves files."""

from __future__ import annotations

import uuid
from collections.abc import Sequence

from latex_api.domain.errors import Conflict, InvalidInput, NotFound
from latex_api.domain.ports import Clock, EventPublisher, UnitOfWork, UnitOfWorkFactory
from latex_api.domain.spaces import NAME_MAX, Space, normalize_name

from .context import CallContext
from .guard import Guard


class SpaceService:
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

    def list_spaces(self, ctx: CallContext) -> Sequence[Space]:
        with self._uow() as uow:
            return list(uow.spaces.list())

    def get_space(self, ctx: CallContext, space_id: str) -> Space:
        with self._uow() as uow:
            return self._load(uow, space_id)

    # -- commands ----------------------------------------------------------------

    def create(self, ctx: CallContext, name: str) -> Space:
        self._guard.require_human(ctx, action="space.create")
        clean = self._valid_name(name)
        now = self._clock.now()
        space = Space(id=str(uuid.uuid4()), name=clean, created_at=now, updated_at=now)
        with self._uow(write=True) as uow:
            self._ensure_unique(uow, clean)
            uow.spaces.add(space)
            self._guard.record(uow, ctx, action="space.create", metadata={"name": clean})
            uow.commit()
        return space

    def rename(self, ctx: CallContext, space_id: str, name: str) -> Space:
        self._guard.require_human(ctx, action="space.rename")
        clean = self._valid_name(name)
        with self._uow(write=True) as uow:
            self._load(uow, space_id)
            self._ensure_unique(uow, clean, ignore=space_id)
            uow.spaces.rename(space_id, clean, self._clock.now())
            self._guard.record(
                uow, ctx, action="space.rename", metadata={"id": space_id, "name": clean}
            )
            uow.commit()
            return self._load(uow, space_id)

    def delete(self, ctx: CallContext, space_id: str) -> None:
        """Deletes the group only; its projects stay registered, with no space."""
        self._guard.require_human(ctx, action="space.delete")
        with self._uow(write=True) as uow:
            space = self._load(uow, space_id)
            uow.spaces.delete(space_id)
            self._guard.record(
                uow,
                ctx,
                action="space.delete",
                metadata={"id": space_id, "name": space.name},
            )
            uow.commit()

    def add_project(self, ctx: CallContext, space_id: str, project_id: str) -> Space:
        """Moves the project into the space, replacing its previous one. Idempotent."""
        return self._membership(ctx, space_id, project_id, add=True)

    def remove_project(self, ctx: CallContext, space_id: str, project_id: str) -> Space:
        """Clears the project's space only if it is this one. Idempotent."""
        return self._membership(ctx, space_id, project_id, add=False)

    # -- helpers -----------------------------------------------------------------

    def _membership(self, ctx: CallContext, space_id: str, project_id: str, *, add: bool) -> Space:
        action = "space.add_project" if add else "space.remove_project"
        self._guard.require_human(ctx, action=action, project_id=project_id)
        with self._uow(write=True) as uow:
            self._load(uow, space_id)
            project = uow.projects.get(project_id)
            if project is None:
                raise NotFound("Project not found", code="PROJECT_NOT_FOUND")
            previous = project.space_id
            changed = (
                uow.spaces.move_project(project_id, space_id, self._clock.now())
                if add
                else uow.spaces.remove_project(space_id, project_id)
            )
            if changed:
                self._guard.record(
                    uow,
                    ctx,
                    action=action,
                    project_id=project_id,
                    metadata={"id": space_id, "from": previous},
                )
            uow.commit()
            space = self._load(uow, space_id)
        if changed:
            self._events.publish(project_id, "project.changed", {"change": "spaces"})
        return space

    @staticmethod
    def _valid_name(name: str) -> str:
        clean = normalize_name(name)
        if not 1 <= len(clean) <= NAME_MAX:
            raise InvalidInput(
                f"Space name must be 1-{NAME_MAX} characters", code="SPACE_NAME_INVALID"
            )
        return clean

    @staticmethod
    def _ensure_unique(uow: UnitOfWork, name: str, ignore: str | None = None) -> None:
        existing = uow.spaces.find_by_name(name)
        if existing is not None and existing.id != ignore:
            raise Conflict("A space with this name already exists", code="SPACE_EXISTS")

    @staticmethod
    def _load(uow: UnitOfWork, space_id: str) -> Space:
        space = uow.spaces.get(space_id)
        if space is None:
            raise NotFound("Space not found", code="SPACE_NOT_FOUND")
        return space


__all__: Sequence[str] = ["SpaceService"]
