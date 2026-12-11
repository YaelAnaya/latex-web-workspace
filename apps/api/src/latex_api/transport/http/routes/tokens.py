from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Path, Query, Request, Response, status
from latexws_contracts import api as dto

from ..deps import Ctx, get_container
from ..mappers import principal_info
from ..problems import problem_responses

router = APIRouter(prefix="/tokens", tags=["tokens"])
TokenId = Annotated[uuid.UUID, Path(alias="tokenId")]


@router.post(
    "",
    operation_id="createToken",
    status_code=status.HTTP_201_CREATED,
    response_model=dto.TokenCreated,
    responses=problem_responses(401, 403, 404, 422),
)
def create_token(body: dto.TokenCreateRequest, request: Request, ctx: Ctx) -> dto.TokenCreated:
    """Admin human only. The plaintext token is returned once; only its hash is stored."""
    issued = get_container(request).auth.create_token(
        ctx,
        kind=body.kind,
        label=body.label,
        scopes=list(body.scopes),
        project_id=body.project_id,
        ttl_seconds=body.ttl_seconds,
    )
    return dto.TokenCreated(token=issued.token, principal=principal_info(issued.principal))


@router.get(
    "",
    operation_id="listTokens",
    response_model=dto.TokenList,
    responses=problem_responses(401, 403),
)
def list_tokens(
    request: Request,
    ctx: Ctx,
    include_revoked: Annotated[bool, Query(alias="includeRevoked")] = False,
) -> dto.TokenList:
    """Token and session metadata (never the token itself)."""
    items = get_container(request).auth.list_tokens(ctx, include_revoked=include_revoked)
    return dto.TokenList(items=[principal_info(p) for p in items])


@router.delete(
    "/{tokenId}",
    operation_id="revokeToken",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=problem_responses(401, 403, 404),
)
def revoke_token(token_id: TokenId, request: Request, ctx: Ctx) -> Response:
    get_container(request).auth.revoke_token(ctx, str(token_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)
