from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Path, Query, Request, Response, status
from latexws_contracts import api as dto

from latex_api.domain.errors import InvalidInput
from latex_api.domain.projects import NO_WORKSPACE, ProjectStatus

from ..deps import Ctx, get_container
from ..mappers import project_dto
from ..problems import problem_responses

router = APIRouter(tags=["projects"])

ProjectId = Annotated[uuid.UUID, Path(alias="projectId")]

WORKSPACE_FILTER_PATTERN = r"^(none|[0-9a-fA-F-]{32,36})$"


def _workspace_id(value: str | None) -> str | None:
    """Normalize a workspace id from a body like the path ids (lowercase UUID)."""
    if value is None:
        return None
    try:
        return str(uuid.UUID(value))
    except ValueError as exc:
        raise InvalidInput(
            "workspaceId must be a workspace id", code="WORKSPACE_ID_INVALID"
        ) from exc


def _workspace_filter(value: str | None) -> str | None:
    """``none`` stays as is; anything else must be a workspace id."""
    return value if value in (None, NO_WORKSPACE) else _workspace_id(value)


@router.get(
    "/projects-root/directories",
    operation_id="listProjectsRootDirectories",
    response_model=dto.ProjectsRootDirectoryList,
    responses=problem_responses(403, 404, 422, 503),
)
def list_projects_root_directories(
    request: Request,
    ctx: Ctx,
    parent: Annotated[str, Query(max_length=1024)] = "",
    cursor: Annotated[str | None, Query(max_length=2048)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
) -> dto.ProjectsRootDirectoryList:
    """Subdirectories of the projects root (no symlinks, no reserved names)."""
    parent_norm, items, next_cursor = get_container(request).projects.list_directories(
        ctx, parent=parent, cursor=cursor, limit=limit
    )
    return dto.ProjectsRootDirectoryList(
        parent=parent_norm,
        items=[
            dto.ProjectsRootDirectory(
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
    workspace: Annotated[
        str | None,
        Query(
            pattern=WORKSPACE_FILTER_PATTERN,
            description=(
                "Only members of this workspace (id), or `none` for projects that are in no "
                "workspace. Omit for all projects."
            ),
        ),
    ] = None,
) -> dto.ProjectList:
    """Registered projects. ``status=active`` excludes archived and trashed projects.

    ``workspace=<id>`` lists one workspace's members (404 ``WORKSPACE_NOT_FOUND`` if unknown);
    ``workspace=none`` lists the projects that are in no workspace.
    """
    views, next_cursor = get_container(request).projects.list_projects(
        ctx,
        cursor=cursor,
        limit=limit,
        status=ProjectStatus(status),
        workspace_id=_workspace_filter(workspace),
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
        workspace_id=_workspace_id(body.workspace_id),
    )
    return project_dto(view)


@router.post(
    "/projects/batch/workspace",
    operation_id="setProjectsWorkspace",
    response_model=dto.ProjectBatchResult,
    responses=problem_responses(403, 404, 422),
)
def set_projects_workspace(
    body: dto.ProjectBatchWorkspaceRequest, request: Request, ctx: Ctx
) -> dto.ProjectBatchResult:
    """Move every listed project into a workspace (replacing its current one), or clear their
    workspace with ``workspaceId: null``. One unit of work: an unknown project
    (404 ``PROJECT_NOT_FOUND``) or workspace (404 ``WORKSPACE_NOT_FOUND``) changes nothing."""
    views = get_container(request).projects.set_workspace_batch(
        ctx, body.project_ids, _workspace_id(body.workspace_id)
    )
    return dto.ProjectBatchResult(items=[project_dto(v) for v in views])


@router.post(
    "/projects/batch/lifecycle",
    operation_id="setProjectsLifecycle",
    response_model=dto.ProjectBatchResult,
    responses=problem_responses(403, 404, 422),
)
def set_projects_lifecycle(
    body: dto.ProjectBatchLifecycleRequest, request: Request, ctx: Ctx
) -> dto.ProjectBatchResult:
    """Archive/unarchive (``change: archive``) or trash/restore (``change: trash``) every listed
    project, like ``PUT /projects/{id}/archive|trash``. All or nothing: an unknown project
    (404 ``PROJECT_NOT_FOUND``) changes nothing."""
    views = get_container(request).projects.set_lifecycle_batch(
        ctx, body.project_ids, change=body.change, value=body.value
    )
    return dto.ProjectBatchResult(items=[project_dto(v) for v in views])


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
