"""Project registry use cases (M2-01)."""

from __future__ import annotations

import base64
import json
import threading
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from typing import Any

from latex_api.domain.errors import Conflict, DomainError, InvalidInput, NotFound
from latex_api.domain.ports import (
    Clock,
    EventPublisher,
    ProjectsRootFilesystem,
    UnitOfWork,
    UnitOfWorkFactory,
)
from latex_api.domain.projects import (
    DEBOUNCE_RANGE,
    NO_WORKSPACE,
    TIMEOUT_RANGE,
    Engine,
    Project,
    ProjectSettings,
    ProjectStatus,
    root_key_for,
    roots_overlap,
)

from .context import CallContext
from .guard import Guard

MINIMAL_TEMPLATE = b"""\\documentclass{article}

\\begin{document}

Hello, \\LaTeX!

\\end{document}
"""
TEMPLATES: Mapping[str, Mapping[str, bytes]] = {"minimal": {"main.tex": MINIMAL_TEMPLATE}}
MAX_PAGE = 200
MAX_BATCH = 500


@dataclass(frozen=True, slots=True)
class ProjectView:
    project: Project
    root_available: bool


@dataclass(frozen=True, slots=True)
class DirectoryView:
    name: str
    relative_path: str
    project_id: str | None


def _encode_cursor(payload: Any) -> str:
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _decode_cursor(cursor: str) -> Any:
    try:
        pad = "=" * (-len(cursor) % 4)
        return json.loads(base64.urlsafe_b64decode(cursor + pad).decode("utf-8"))
    except (ValueError, UnicodeDecodeError) as exc:
        raise InvalidInput("Invalid cursor", code="CURSOR_INVALID") from exc


class ProjectService:
    def __init__(
        self,
        *,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        guard: Guard,
        fs: ProjectsRootFilesystem,
        events: EventPublisher,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._guard = guard
        self._fs = fs
        self._events = events
        self._registry_lock = threading.Lock()

    # -- queries -----------------------------------------------------------------

    def list_directories(
        self, ctx: CallContext, *, parent: str, cursor: str | None, limit: int
    ) -> tuple[str, list[DirectoryView], str | None]:
        self._guard.require_human(ctx, action="projects_root.list_directories")
        self._fs.ensure_available()
        parent = self._fs.normalize(parent, allow_empty=True)
        after = None
        if cursor:
            after = _decode_cursor(cursor)
            if not isinstance(after, str):
                raise InvalidInput("Invalid cursor", code="CURSOR_INVALID")
        limit = max(1, min(limit, MAX_PAGE))
        entries, has_more = self._fs.list_directories(parent, after=after, limit=limit)
        with self._uow() as uow:
            keys = uow.projects.all_root_keys()
        items = [
            DirectoryView(e.name, e.relative_path, keys.get(root_key_for(e.relative_path)))
            for e in entries
        ]
        next_cursor = _encode_cursor(entries[-1].name) if has_more and entries else None
        return parent, items, next_cursor

    def list_projects(
        self,
        ctx: CallContext,
        *,
        cursor: str | None,
        limit: int,
        status: ProjectStatus = ProjectStatus.ALL,
        workspace_id: str | None = None,
    ) -> tuple[list[ProjectView], str | None]:
        """``workspace_id`` is a workspace id or :data:`NO_WORKSPACE` (projects in none)."""
        after: tuple[datetime, str] | None = None
        if cursor:
            decoded = _decode_cursor(cursor)
            try:
                after = (datetime.fromisoformat(decoded[0]), str(decoded[1]))
            except (TypeError, ValueError, IndexError, KeyError) as exc:
                raise InvalidInput("Invalid cursor", code="CURSOR_INVALID") from exc
        limit = max(1, min(limit, MAX_PAGE))
        unassigned = workspace_id == NO_WORKSPACE
        if unassigned:
            workspace_id = None
        with self._uow() as uow:
            if workspace_id is not None:
                self._require_workspace(uow, workspace_id)
            rows = list(
                uow.projects.list(
                    limit=limit + 1,
                    after=after,
                    status=status,
                    workspace_id=workspace_id,
                    unassigned=unassigned,
                )
            )
        has_more = len(rows) > limit
        rows = rows[:limit]
        next_cursor = None
        if has_more and rows:
            last = rows[-1]
            next_cursor = _encode_cursor([last.created_at.isoformat(), last.id])
        return [self._view(p) for p in rows], next_cursor

    def get_project(self, ctx: CallContext, project_id: str) -> ProjectView:
        return self._view(self._load(project_id))

    def ensure_exists(self, project_id: str) -> None:
        """``404 PROJECT_NOT_FOUND`` unless registered (events WebSocket handshake/heartbeat)."""
        self._load(project_id)

    # -- commands ----------------------------------------------------------------

    def create_project(
        self,
        ctx: CallContext,
        *,
        root_relative_path: str,
        display_name: str | None,
        template: str | None,
        workspace_id: str | None = None,
    ) -> ProjectView:
        """Create or register a project; with ``workspace_id`` it joins that workspace in the
        same unit of work (an unknown workspace means the project is not created)."""
        self._guard.require_human(ctx, action="project.create")
        if template is not None and template not in TEMPLATES:
            raise InvalidInput("Unknown template", code="TEMPLATE_UNKNOWN")
        self._fs.ensure_available()
        rel = self._fs.normalize(root_relative_path)
        key = root_key_for(rel)
        name = (display_name or rel.rsplit("/", 1)[-1]).strip()
        if not name:
            raise InvalidInput("displayName must not be blank")

        with self._registry_lock:
            with self._uow() as uow:
                if workspace_id is not None:
                    self._require_workspace(uow, workspace_id)  # before touching the disk
                self._check_overlap(key, uow.projects.all_root_keys())

            created_dir = False
            template_files: Mapping[str, bytes] = {}
            if template is not None:
                template_files = TEMPLATES[template]
                created_dir = self._fs.create_project_from_template(rel, template_files)
                root_tex: str | None = "main.tex"
            else:
                info = self._fs.inspect_root(rel)
                if not info.exists:
                    raise NotFound("Directory does not exist", code="DIRECTORY_NOT_FOUND")
                root_tex = "main.tex" if info.has_main_tex else None

            now = self._clock.now()
            project = Project(
                id=str(uuid.uuid4()),
                root_relative_path=rel,
                root_key=key,
                display_name=name,
                trusted=False,
                created_at=now,
                last_opened_at=now,
                settings=ProjectSettings(root_tex=root_tex),
            )
            change = "created" if template else "registered"
            try:
                with self._uow(write=True) as uow:
                    if workspace_id is not None:
                        self._require_workspace(uow, workspace_id)
                    self._check_overlap(key, uow.projects.all_root_keys())
                    uow.projects.add(project)
                    metadata: dict[str, Any] = {"rootRelativePath": rel, "template": template}
                    if workspace_id is not None:
                        uow.workspaces.move_project(project.id, workspace_id, now)
                        metadata["workspaceId"] = workspace_id
                        project = replace(project, workspace_id=workspace_id)
                    self._guard.record(
                        uow,
                        ctx,
                        action=f"project.{change}",
                        project_id=project.id,
                        metadata=metadata,
                    )
                    uow.commit()
            except BaseException:
                if template is not None:
                    self._fs.remove_created_project(
                        rel, list(template_files), remove_dir=created_dir
                    )
                raise
        self._events.publish(project.id, "project.changed", {"change": change})
        return self._view(project)

    def update_settings(
        self, ctx: CallContext, project_id: str, changes: Mapping[str, Any]
    ) -> ProjectView:
        self._guard.require_human(ctx, action="project.settings.update", project_id=project_id)
        project = self._load(project_id)
        updates = self._validate_settings(project, changes)
        with self._uow(write=True) as uow:
            current = uow.projects.get(project_id)
            if current is None:
                raise NotFound("Project not found", code="PROJECT_NOT_FOUND")
            new_settings = current.settings.with_changes(**updates)
            uow.projects.update_settings(project_id, new_settings)
            self._guard.record(
                uow,
                ctx,
                action="project.settings.update",
                project_id=project_id,
                metadata={"fields": sorted(updates)},
            )
            uow.commit()
        self._events.publish(project_id, "project.changed", {"change": "settings"})
        return self._view(self._load(project_id))

    def set_trust(self, ctx: CallContext, project_id: str, trusted: bool) -> ProjectView:
        self._guard.require_human(ctx, action="project.trust", project_id=project_id)
        with self._uow(write=True) as uow:
            if uow.projects.get(project_id) is None:
                raise NotFound("Project not found", code="PROJECT_NOT_FOUND")
            uow.projects.set_trusted(project_id, trusted)
            self._guard.record(
                uow,
                ctx,
                action="project.trust",
                project_id=project_id,
                metadata={"trusted": trusted},
            )
            uow.commit()
        self._events.publish(project_id, "project.changed", {"change": "trust"})
        return self._view(self._load(project_id))

    def set_archived(self, ctx: CallContext, project_id: str, archived: bool) -> ProjectView:
        """Archive hides the project from the active lists; it still opens normally."""
        return self._set_lifecycle(ctx, project_id, archived=archived)

    def set_trashed(self, ctx: CallContext, project_id: str, trashed: bool) -> ProjectView:
        """Trash is reversible; deleting from the trash only unregisters (files stay on disk)."""
        return self._set_lifecycle(ctx, project_id, trashed=trashed)

    def _set_lifecycle(
        self,
        ctx: CallContext,
        project_id: str,
        *,
        archived: bool | None = None,
        trashed: bool | None = None,
    ) -> ProjectView:
        action = "project.archive" if archived is not None else "project.trash"
        self._guard.require_human(ctx, action=action, project_id=project_id)
        now = self._clock.now()
        with self._uow(write=True) as uow:
            current = uow.projects.get(project_id)
            if current is None:
                raise NotFound("Project not found", code="PROJECT_NOT_FOUND")
            self._apply_lifecycle(
                uow, ctx, current, action, now, archived=archived, trashed=trashed
            )
            uow.commit()
        self._events.publish(project_id, "project.changed", {"change": "lifecycle"})
        return self._view(self._load(project_id))

    def _apply_lifecycle(
        self,
        uow: UnitOfWork,
        ctx: CallContext,
        current: Project,
        action: str,
        now: datetime,
        *,
        archived: bool | None,
        trashed: bool | None,
    ) -> None:
        archived_at = current.archived_at
        trashed_at = current.trashed_at
        if archived is not None:
            archived_at = (archived_at or now) if archived else None
        if trashed is not None:
            trashed_at = (trashed_at or now) if trashed else None
        uow.projects.set_lifecycle(current.id, archived_at=archived_at, trashed_at=trashed_at)
        self._guard.record(
            uow,
            ctx,
            action=action,
            project_id=current.id,
            metadata={"archived": archived_at is not None, "trashed": trashed_at is not None},
        )

    # -- batch commands (one unit of work, all or nothing) -----------------------------

    def set_workspace_batch(
        self,
        ctx: CallContext,
        project_ids: Sequence[str],
        workspace_id: str | None,
    ) -> list[ProjectView]:
        """Move every project into ``workspace_id`` (replacing its workspace), or clear their
        workspace with ``None``. An unknown project or workspace changes nothing."""
        self._guard.require_human(
            ctx,
            action="workspace.add_project" if workspace_id else "workspace.remove_project",
        )
        ids = self._valid_batch(project_ids)
        now = self._clock.now()
        changed: list[str] = []
        with self._uow(write=True) as uow:
            if workspace_id is not None:
                self._require_workspace(uow, workspace_id)
            for current in self._load_all(uow, ids):
                previous = current.workspace_id
                if not uow.workspaces.move_project(current.id, workspace_id, now):
                    continue
                changed.append(current.id)
                self._guard.record(
                    uow,
                    ctx,
                    action="workspace.add_project" if workspace_id else "workspace.remove_project",
                    project_id=current.id,
                    metadata={"id": workspace_id or previous, "from": previous},
                )
            uow.commit()
        for project_id in changed:
            self._events.publish(project_id, "project.changed", {"change": "workspaces"})
        return self._views(ids)

    def set_lifecycle_batch(
        self, ctx: CallContext, project_ids: Sequence[str], *, change: str, value: bool
    ) -> list[ProjectView]:
        """Archive/unarchive or trash/restore every project; same semantics as the single-item
        operations, all or nothing."""
        if change not in ("archive", "trash"):
            raise InvalidInput("change must be 'archive' or 'trash'", code="INVALID_INPUT")
        action = f"project.{change}"
        self._guard.require_human(ctx, action=action)
        ids = self._valid_batch(project_ids)
        now = self._clock.now()
        with self._uow(write=True) as uow:
            for current in self._load_all(uow, ids):
                self._apply_lifecycle(
                    uow,
                    ctx,
                    current,
                    action,
                    now,
                    archived=value if change == "archive" else None,
                    trashed=value if change == "trash" else None,
                )
            uow.commit()
        for project_id in ids:
            self._events.publish(project_id, "project.changed", {"change": "lifecycle"})
        return self._views(ids)

    def unregister(self, ctx: CallContext, project_id: str) -> None:
        """Remove the project from the registry. Never deletes files on disk."""
        self._guard.require_human(ctx, action="project.unregister", project_id=project_id)
        with self._registry_lock, self._uow(write=True) as uow:
            project = uow.projects.get(project_id)
            if project is None:
                raise NotFound("Project not found", code="PROJECT_NOT_FOUND")
            # Audit first: the FK is SET NULL on delete, metadata keeps the id.
            self._guard.record(
                uow,
                ctx,
                action="project.unregister",
                project_id=project_id,
                metadata={"projectId": project_id, "rootRelativePath": project.root_relative_path},
            )
            uow.projects.delete(project_id)
            uow.commit()
        self._events.publish(project_id, "project.changed", {"change": "unregistered"})

    # -- helpers -----------------------------------------------------------------

    def _load(self, project_id: str) -> Project:
        with self._uow() as uow:
            project = uow.projects.get(project_id)
        if project is None:
            raise NotFound("Project not found", code="PROJECT_NOT_FOUND")
        return project

    @staticmethod
    def _require_workspace(uow: UnitOfWork, workspace_id: str) -> None:
        if uow.workspaces.get(workspace_id) is None:
            raise NotFound("Workspace not found", code="WORKSPACE_NOT_FOUND")

    @staticmethod
    def _valid_batch(project_ids: Sequence[str]) -> list[str]:
        ids = list(project_ids)
        if not 1 <= len(ids) <= MAX_BATCH:
            raise InvalidInput(
                f"projectIds must have between 1 and {MAX_BATCH} items", code="BATCH_SIZE_INVALID"
            )
        if len(set(ids)) != len(ids):
            raise InvalidInput("projectIds must be unique", code="BATCH_DUPLICATE_IDS")
        return ids

    @staticmethod
    def _load_all(uow: UnitOfWork, ids: Sequence[str]) -> list[Project]:
        """The projects in request order; ``404 PROJECT_NOT_FOUND`` if any is unknown."""
        found = {p.id: p for p in uow.projects.get_many(ids)}
        if len(found) != len(ids):
            raise NotFound("Project not found", code="PROJECT_NOT_FOUND")
        return [found[i] for i in ids]

    def _views(self, ids: Sequence[str]) -> list[ProjectView]:
        with self._uow() as uow:
            found = {p.id: p for p in uow.projects.get_many(ids)}
        return [self._view(found[i]) for i in ids if i in found]

    def _view(self, project: Project) -> ProjectView:
        return ProjectView(project, self._fs.root_available(project.root_relative_path))

    @staticmethod
    def _check_overlap(key: str, existing: Mapping[str, str]) -> None:
        for other_key in existing:
            if other_key == key:
                raise Conflict(
                    "Directory is already a registered project", code="PROJECT_ALREADY_REGISTERED"
                )
            if roots_overlap(key, other_key):
                raise Conflict("Project roots must not be nested", code="PROJECT_ROOT_NESTED")

    def _validate_settings(self, project: Project, changes: Mapping[str, Any]) -> dict[str, Any]:
        updates: dict[str, Any] = {}
        for field, value in changes.items():
            if field == "root_tex":
                if value is None:
                    updates[field] = None
                    continue
                rel = self._fs.normalize(str(value))
                if not rel.casefold().endswith(".tex"):
                    raise InvalidInput("rootTex must be a .tex file", code="ROOT_TEX_INVALID")
                try:
                    ok = self._fs.is_regular_file(project.root_relative_path, rel)
                except DomainError:
                    ok = False
                if not ok:
                    raise InvalidInput(
                        "rootTex does not exist in the project", code="ROOT_TEX_NOT_FOUND"
                    )
                updates[field] = rel
            elif value is None:
                raise InvalidInput(f"{field} cannot be null", code="INVALID_INPUT")
            elif field == "engine":
                try:
                    updates[field] = Engine(value)
                except ValueError as exc:
                    raise InvalidInput("Unknown engine", code="ENGINE_INVALID") from exc
            elif field in ("auto_build", "auto_save"):
                updates[field] = bool(value)
            elif field == "debounce_ms":
                _check_range(field, int(value), DEBOUNCE_RANGE)
                updates[field] = int(value)
            elif field == "timeout_seconds":
                _check_range(field, int(value), TIMEOUT_RANGE)
                updates[field] = int(value)
            else:
                raise InvalidInput(f"Unknown setting {field}")
        return updates


def _check_range(field: str, value: int, bounds: tuple[int, int]) -> None:
    if not bounds[0] <= value <= bounds[1]:
        raise InvalidInput(f"{field} must be between {bounds[0]} and {bounds[1]}")


__all__: Sequence[str] = ["ProjectService", "ProjectView", "DirectoryView"]
