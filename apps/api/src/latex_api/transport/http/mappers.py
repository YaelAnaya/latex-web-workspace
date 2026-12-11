"""Domain → contract DTO mapping."""

from __future__ import annotations

from latexws_contracts import api as dto

from latex_api.application.projects_service import ProjectView
from latex_api.domain.auth import Principal


def principal_info(p: Principal) -> dto.PrincipalInfo:
    return dto.PrincipalInfo(
        id=p.id,
        kind=p.kind.value,
        label=p.label,
        project_id=p.project_id,
        scopes=sorted(s.value for s in p.scopes),  # type: ignore[misc]
        created_at=p.created_at,
        expires_at=p.expires_at,
        revoked_at=p.revoked_at,
    )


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
    )
