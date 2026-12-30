"""Collections, tags and marks of the library (ADR-0016)."""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Path, Request, Response, status
from latexws_contracts import library as dto

from latex_api.domain.organisation import Collection, OrganiseChanges, ReadingState, Tag, TagColor

from ..deps import Ctx, get_container
from ..problems import problem_responses
from .library import parse_uuid, reference_dto

router = APIRouter(tags=["library"])

CollectionId = Annotated[uuid.UUID, Path(alias="collectionId")]
TagId = Annotated[uuid.UUID, Path(alias="tagId")]


def _collection(c: Collection) -> dto.Collection:
    return dto.Collection(
        id=c.id, name=c.name, parent_id=c.parent_id, reference_count=c.reference_count
    )


def _tag(t: Tag) -> dto.Tag:
    return dto.Tag(id=t.id, name=t.name, color=t.color.value, reference_count=t.reference_count)


@router.get(
    "/library/collections",
    operation_id="listCollections",
    response_model=dto.CollectionList,
)
def list_collections(request: Request, ctx: Ctx) -> dto.CollectionList:
    """Every collection by name; `parentId` makes the tree."""
    items = get_container(request).organisation.collections(ctx)
    return dto.CollectionList(items=[_collection(c) for c in items])


@router.post(
    "/library/collections",
    operation_id="createCollection",
    status_code=status.HTTP_201_CREATED,
    response_model=dto.Collection,
    responses=problem_responses(403, 404, 409, 422),
)
def create_collection(
    body: dto.CollectionCreateRequest, request: Request, ctx: Ctx
) -> dto.Collection:
    parent = parse_uuid(body.parent_id, "parentId") if body.parent_id else None
    return _collection(
        get_container(request).organisation.create_collection(ctx, body.name, parent)
    )


@router.patch(
    "/library/collections/{collectionId}",
    operation_id="updateCollection",
    response_model=dto.Collection,
    responses=problem_responses(403, 404, 409, 422),
)
def update_collection(
    collection_id: CollectionId, body: dto.CollectionUpdateRequest, request: Request, ctx: Ctx
) -> dto.Collection:
    """Rename it or move it: `parentId: null` moves it to the top, leaving it out does not move
    it. `409 COLLECTION_CYCLE` inside itself."""
    return _collection(
        get_container(request).organisation.update_collection(
            ctx,
            str(collection_id),
            name=body.name,
            parent_id=parse_uuid(body.parent_id, "parentId") if body.parent_id else None,
            move="parent_id" in body.model_fields_set,
        )
    )


@router.delete(
    "/library/collections/{collectionId}",
    operation_id="deleteCollection",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=problem_responses(403, 404),
)
def delete_collection(collection_id: CollectionId, request: Request, ctx: Ctx) -> Response:
    """Delete it with its subcollections. Their references stay in the library."""
    get_container(request).organisation.delete_collection(ctx, str(collection_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/library/tags", operation_id="listTags", response_model=dto.TagList)
def list_tags(request: Request, ctx: Ctx) -> dto.TagList:
    return dto.TagList(items=[_tag(t) for t in get_container(request).organisation.tags(ctx)])


@router.post(
    "/library/tags",
    operation_id="createTag",
    status_code=status.HTTP_201_CREATED,
    response_model=dto.Tag,
    responses=problem_responses(403, 409, 422),
)
def create_tag(body: dto.TagCreateRequest, request: Request, ctx: Ctx) -> dto.Tag:
    """`409 TAG_EXISTS` (with `existingId`) when only the case or the spaces differ."""
    return _tag(
        get_container(request).organisation.create_tag(ctx, body.name, TagColor(body.color))
    )


@router.patch(
    "/library/tags/{tagId}",
    operation_id="updateTag",
    response_model=dto.Tag,
    responses=problem_responses(403, 404, 409, 422),
)
def update_tag(tag_id: TagId, body: dto.TagUpdateRequest, request: Request, ctx: Ctx) -> dto.Tag:
    return _tag(
        get_container(request).organisation.update_tag(
            ctx,
            str(tag_id),
            name=body.name,
            color=TagColor(body.color) if body.color else None,
        )
    )


@router.delete(
    "/library/tags/{tagId}",
    operation_id="deleteTag",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=problem_responses(403, 404),
)
def delete_tag(tag_id: TagId, request: Request, ctx: Ctx) -> Response:
    """Delete the tag; its references stay in the library."""
    get_container(request).organisation.delete_tag(ctx, str(tag_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/library/references/batch/organize",
    operation_id="organizeReferences",
    response_model=dto.ReferenceBatchResult,
    responses=problem_responses(403, 404, 422),
)
def organize_references(
    body: dto.ReferenceOrganizeRequest, request: Request, ctx: Ctx
) -> dto.ReferenceBatchResult:
    """File, tag and mark several references; all or nothing. What is left out stays as it is."""

    def ids(values: list[str], field: str) -> tuple[str, ...]:
        return tuple(parse_uuid(v, field) for v in values)

    items = get_container(request).organisation.organise(
        ctx,
        ids(body.reference_ids, "referenceIds"),
        OrganiseChanges(
            add_collections=ids(body.add_collection_ids, "addCollectionIds"),
            remove_collections=ids(body.remove_collection_ids, "removeCollectionIds"),
            add_tags=ids(body.add_tag_ids, "addTagIds"),
            remove_tags=ids(body.remove_tag_ids, "removeTagIds"),
            favorite=body.favorite,
            reading_state=ReadingState(body.reading_state) if body.reading_state else None,
        ),
    )
    return dto.ReferenceBatchResult(items=[reference_dto(r) for r in items])
