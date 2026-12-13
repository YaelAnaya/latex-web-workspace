from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Path, Query, Request, Response, status
from latexws_contracts import api as dto

from latex_api.domain.projects import ProjectStatus

from ..deps import Ctx, get_container
from ..mappers import project_dto
from ..problems import problem_responses

router = APIRouter(tags=["projects"])

ProjectId = Annotated[uuid.UUID, Path(alias="projectId")]


@router.get(
    "/workspace/directories",
    operation_id="listWorkspaceDirectories",
    response_model=dto.WorkspaceDirectoryList,
    responses=problem_responses(403, 404, 422, 503),
)
def list_workspace_directories(
    request: Request,
    ctx: Ctx,
    parent: Annotated[str, Query(max_length=1024)] = "",
    cursor: Annotated[str | None, Query(max_length=2048)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
) -> dto.WorkspaceDirectoryList:
    """Subdirectories of the workspace root (no symlinks, no reserved names)."""
    parent_norm, items, next_cursor = get_container(request).projects.list_directories(
        ctx, parent=parent, cursor=cursor, limit=limit
    )
    return dto.WorkspaceDirectoryList(
        parent=parent_norm,
        items=[
            dto.WorkspaceDirectory(
                name=i.name, relative_path=i.relative_path, project_id=i.project_id
            )
            for i in items
        ],
        next_cursor=next_cursor,
    )


@router.get(
    "/projects",
    operation_id="listProjects",
    response_model=dto.ProjectList,
    responses=problem_responses(403, 422),
)
def list_projects(
    request: Request,
    ctx: Ctx,
    cursor: Annotated[str | None, Query(max_length=2048)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    status: Annotated[dto.ProjectStatus, Query()] = "all",
    workspace: Annotated[uuid.UUID | None, Query(description="Only members of a workspace")] = None,
) -> dto.ProjectList:
    """Registered projects. ``status=active`` excludes archived and trashed projects."""
    views, next_cursor = get_container(request).projects.list_projects(
        ctx,
        cursor=cursor,
        limit=limit,
        status=ProjectStatus(status),
        workspace_id=str(workspace) if workspace else None,
    )
    return dto.ProjectList(items=[project_dto(v) for v in views], next_cursor=next_cursor)


@router.post(
    "/projects",
    operation_id="createProject",
    status_code=status.HTTP_201_CREATED,
    response_model=dto.Project,
    responses=problem_responses(403, 404, 409, 422, 503),
)
def create_project(body: dto.ProjectCreateRequest, request: Request, ctx: Ctx) -> dto.Project:
    """Register an existing directory, or create one from a template (new or empty dir)."""
    view = get_container(request).projects.create_project(
        ctx,
        root_relative_path=body.root_relative_path,
        display_name=body.display_name,
        template=body.template,
    )
    return project_dto(view)


@router.get(
    "/projects/{projectId}",
    operation_id="getProject",
    response_model=dto.Project,
    responses=problem_responses(403, 404),
)
def get_project(project_id: ProjectId, request: Request, ctx: Ctx) -> dto.Project:
    return project_dto(get_container(request).projects.get_project(ctx, str(project_id)))


@router.patch(
    "/projects/{projectId}/settings",
    operation_id="updateProjectSettings",
    response_model=dto.Project,
    responses=problem_responses(403, 404, 422),
)
def update_project_settings(
    project_id: ProjectId, body: dto.ProjectSettingsPatch, request: Request, ctx: Ctx
) -> dto.Project:
    """Partial update; only fields present in the body change (``rootTex: null`` clears)."""
    changes = {name: getattr(body, name) for name in body.model_fields_set}
    view = get_container(request).projects.update_settings(ctx, str(project_id), changes)
    return project_dto(view)


@router.put(
    "/projects/{projectId}/trust",
    operation_id="setProjectTrust",
    response_model=dto.Project,
    responses=problem_responses(403, 404, 422),
)
def set_project_trust(
    project_id: ProjectId, body: dto.ProjectTrustRequest, request: Request, ctx: Ctx
) -> dto.Project:
    """Web UI or CLI only (an explicit human action). Trust gates builds, LSP and Git."""
    view = get_container(request).projects.set_trust(ctx, str(project_id), body.trusted)
    return project_dto(view)


@router.put(
    "/projects/{projectId}/archive",
    operation_id="setProjectArchived",
    response_model=dto.Project,
    responses=problem_responses(403, 404, 422),
)
def set_project_archived(
    project_id: ProjectId, body: dto.ProjectArchiveRequest, request: Request, ctx: Ctx
) -> dto.Project:
    """Archive (hide from active lists) or unarchive. The project keeps opening normally."""
    view = get_container(request).projects.set_archived(ctx, str(project_id), body.archived)
    return project_dto(view)


@router.put(
    "/projects/{projectId}/trash",
    operation_id="setProjectTrashed",
    response_model=dto.Project,
    responses=problem_responses(403, 404, 422),
)
def set_project_trashed(
    project_id: ProjectId, body: dto.ProjectTrashRequest, request: Request, ctx: Ctx
) -> dto.Project:
    """Move to the trash or restore. Emptying the trash is ``DELETE`` (unregister only)."""
    view = get_container(request).projects.set_trashed(ctx, str(project_id), body.trashed)
    return project_dto(view)


@router.delete(
    "/projects/{projectId}",
    operation_id="deleteProject",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=problem_responses(403, 404),
)
def delete_project(project_id: ProjectId, request: Request, ctx: Ctx) -> Response:
    """Unregister the project. Files on disk are never deleted."""
    get_container(request).projects.unregister(ctx, str(project_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)
