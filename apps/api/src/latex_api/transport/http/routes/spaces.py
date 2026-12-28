from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Path, Request, Response, status
from latexws_contracts import api as dto

from ..deps import Ctx, get_container
from ..mappers import space_dto
from ..problems import problem_responses

router = APIRouter(tags=["spaces"])

SpaceId = Annotated[uuid.UUID, Path(alias="spaceId")]
ProjectId = Annotated[uuid.UUID, Path(alias="projectId")]


@router.get(
    "/spaces",
    operation_id="listSpaces",
    response_model=dto.SpaceList,
    responses=problem_responses(403),
)
def list_spaces(request: Request, ctx: Ctx) -> dto.SpaceList:
    """Every space, sorted by name (case-insensitive)."""
    items = get_container(request).spaces.list_spaces(ctx)
    return dto.SpaceList(items=[space_dto(w) for w in items])


@router.post(
    "/spaces",
    operation_id="createSpace",
    status_code=status.HTTP_201_CREATED,
    response_model=dto.Space,
    responses=problem_responses(403, 409, 422),
)
def create_space(body: dto.SpaceCreateRequest, request: Request, ctx: Ctx) -> dto.Space:
    return space_dto(get_container(request).spaces.create(ctx, body.name))


@router.get(
    "/spaces/{spaceId}",
    operation_id="getSpace",
    response_model=dto.Space,
    responses=problem_responses(403, 404),
)
def get_space(space_id: SpaceId, request: Request, ctx: Ctx) -> dto.Space:
    return space_dto(get_container(request).spaces.get_space(ctx, str(space_id)))


@router.patch(
    "/spaces/{spaceId}",
    operation_id="renameSpace",
    response_model=dto.Space,
    responses=problem_responses(403, 404, 409, 422),
)
def rename_space(
    space_id: SpaceId, body: dto.SpaceUpdateRequest, request: Request, ctx: Ctx
) -> dto.Space:
    view = get_container(request).spaces.rename(ctx, str(space_id), body.name)
    return space_dto(view)


@router.delete(
    "/spaces/{spaceId}",
    operation_id="deleteSpace",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=problem_responses(403, 404),
)
def delete_space(space_id: SpaceId, request: Request, ctx: Ctx) -> Response:
    """Delete the group only; its projects stay registered and on disk."""
    get_container(request).spaces.delete(ctx, str(space_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put(
    "/spaces/{spaceId}/projects/{projectId}",
    operation_id="addProjectToSpace",
    response_model=dto.Space,
    responses=problem_responses(403, 404),
)
def add_project(space_id: SpaceId, project_id: ProjectId, request: Request, ctx: Ctx) -> dto.Space:
    """Moves the project into this space (replacing its current one). Idempotent."""
    view = get_container(request).spaces.add_project(ctx, str(space_id), str(project_id))
    return space_dto(view)


@router.delete(
    "/spaces/{spaceId}/projects/{projectId}",
    operation_id="removeProjectFromSpace",
    response_model=dto.Space,
    responses=problem_responses(403, 404),
)
def remove_project(
    space_id: SpaceId, project_id: ProjectId, request: Request, ctx: Ctx
) -> dto.Space:
    """Clears the project's space only if it is this one. Idempotent: otherwise a no-op."""
    view = get_container(request).spaces.remove_project(ctx, str(space_id), str(project_id))
    return space_dto(view)
