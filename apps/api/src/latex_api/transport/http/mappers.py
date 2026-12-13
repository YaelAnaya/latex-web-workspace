"""Domain → contract DTO mapping."""

from __future__ import annotations

from latexws_contracts import api as dto

from latex_api.application.projects_service import ProjectView
from latex_api.domain.workspaces import Workspace


def project_dto(view: ProjectView) -> dto.Project:
    p = view.project
    s = p.settings
    return dto.Project(
        id=p.id,
        root_relative_path=p.root_relative_path,
        display_name=p.display_name,
        trusted=p.trusted,
        created_at=p.created_at,
        last_opened_at=p.last_opened_at,
        root_available=view.root_available,
        settings=dto.ProjectSettings(
            root_tex=s.root_tex,
            engine=s.engine.value,
            auto_build=s.auto_build,
            auto_save=s.auto_save,
            debounce_ms=s.debounce_ms,
            timeout_seconds=s.timeout_seconds,
        ),
        archived_at=p.archived_at,
        trashed_at=p.trashed_at,
        workspace_ids=list(p.workspace_ids),
    )


def workspace_dto(w: Workspace) -> dto.Workspace:
    return dto.Workspace(
        id=w.id,
        name=w.name,
        created_at=w.created_at,
        updated_at=w.updated_at,
        project_count=w.project_count,
    )
