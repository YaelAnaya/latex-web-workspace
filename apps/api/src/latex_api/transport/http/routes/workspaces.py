from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Path, Request, Response, status
from latexws_contracts import api as dto

from ..deps import Ctx, get_container
from ..mappers import workspace_dto
from ..problems import problem_responses

router = APIRouter(tags=["workspaces"])

WorkspaceId = Annotated[uuid.UUID, Path(alias="workspaceId")]
ProjectId = Annotated[uuid.UUID, Path(alias="projectId")]


@router.get(
    "/workspaces",
    operation_id="listWorkspaces",
    response_model=dto.WorkspaceList,
    responses=problem_responses(403),
)
def list_workspaces(request: Request, ctx: Ctx) -> dto.WorkspaceList:
    """Every workspace, sorted by name (case-insensitive)."""
    items = get_container(request).workspaces.list_workspaces(ctx)
    return dto.WorkspaceList(items=[workspace_dto(w) for w in items])


@router.post(
    "/workspaces",
    operation_id="createWorkspace",
    status_code=status.HTTP_201_CREATED,
    response_model=dto.Workspace,
    responses=problem_responses(403, 409, 422),
)
def create_workspace(body: dto.WorkspaceCreateRequest, request: Request, ctx: Ctx) -> dto.Workspace:
    return workspace_dto(get_container(request).workspaces.create(ctx, body.name))


@router.get(
    "/workspaces/{workspaceId}",
    operation_id="getWorkspace",
    response_model=dto.Workspace,
    responses=problem_responses(403, 404),
)
def get_workspace(workspace_id: WorkspaceId, request: Request, ctx: Ctx) -> dto.Workspace:
    return workspace_dto(get_container(request).workspaces.get_workspace(ctx, str(workspace_id)))


@router.patch(
    "/workspaces/{workspaceId}",
    operation_id="renameWorkspace",
    response_model=dto.Workspace,
    responses=problem_responses(403, 404, 409, 422),
)
def rename_workspace(
    workspace_id: WorkspaceId, body: dto.WorkspaceUpdateRequest, request: Request, ctx: Ctx
) -> dto.Workspace:
    view = get_container(request).workspaces.rename(ctx, str(workspace_id), body.name)
    return workspace_dto(view)


@router.delete(
    "/workspaces/{workspaceId}",
    operation_id="deleteWorkspace",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=problem_responses(403, 404),
)
def delete_workspace(workspace_id: WorkspaceId, request: Request, ctx: Ctx) -> Response:
    """Delete the group only; its projects stay registered and on disk."""
    get_container(request).workspaces.delete(ctx, str(workspace_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put(
    "/workspaces/{workspaceId}/projects/{projectId}",
    operation_id="addProjectToWorkspace",
    response_model=dto.Workspace,
    responses=problem_responses(403, 404),
)
def add_project(
    workspace_id: WorkspaceId, project_id: ProjectId, request: Request, ctx: Ctx
) -> dto.Workspace:
    """Moves the project into this workspace (replacing its current one). Idempotent."""
    view = get_container(request).workspaces.add_project(ctx, str(workspace_id), str(project_id))
    return workspace_dto(view)


@router.delete(
    "/workspaces/{workspaceId}/projects/{projectId}",
    operation_id="removeProjectFromWorkspace",
    response_model=dto.Workspace,
    responses=problem_responses(403, 404),
)
def remove_project(
    workspace_id: WorkspaceId, project_id: ProjectId, request: Request, ctx: Ctx
) -> dto.Workspace:
    """Clears the project's workspace only if it is this one. Idempotent: otherwise a no-op."""
    view = get_container(request).workspaces.remove_project(ctx, str(workspace_id), str(project_id))
    return workspace_dto(view)
