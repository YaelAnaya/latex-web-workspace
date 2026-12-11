"""Text documents with strong ETags and compare-and-swap writes (M2-02, TRD §3)."""

from __future__ import annotations

import re
import uuid
from typing import Annotated

from fastapi import APIRouter, Header, Path, Query, Request, Response, status
from latexws_contracts import files as dto

from latex_api.application.documents_service import WriteCondition
from latex_api.domain.errors import InvalidInput
from latex_api.domain.files import Eol

from ..deps import Ctx, get_container
from ..problems import problem_responses

router = APIRouter(tags=["documents"])

ProjectId = Annotated[uuid.UUID, Path(alias="projectId")]
_STRONG_ETAG = re.compile(r'^"([0-9a-f]{64})"$')


def etag(disk_hash: str) -> str:
    return f'"{disk_hash}"'


def parse_condition(if_match: str | None, if_none_match: str | None) -> WriteCondition:
    """``If-Match: "<sha256>"`` (overwrite) or ``If-None-Match: *`` (create)."""
    if if_match is not None and if_none_match is not None:
        raise InvalidInput(
            "Send either If-Match or If-None-Match, not both", code="PRECONDITION_INVALID"
        )
    if if_none_match is not None:
        if if_none_match.strip() != "*":
            raise InvalidInput("If-None-Match must be '*'", code="PRECONDITION_INVALID")
        return WriteCondition(create_only=True)
    if if_match is not None:
        match = _STRONG_ETAG.match(if_match.strip())
        if match is None:
            raise InvalidInput(
                'If-Match must be one strong ETag: "<diskHash>"', code="PRECONDITION_INVALID"
            )
        return WriteCondition(if_match=match.group(1))
    return WriteCondition()


@router.get(
    "/projects/{projectId}/document",
    operation_id="getDocument",
    response_model=dto.DocumentSnapshot,
    responses={
        304: {"description": "Not modified (If-None-Match)"},
        **problem_responses(401, 403, 404, 413, 422, 503),
    },
)
def get_document(
    project_id: ProjectId,
    request: Request,
    response: Response,
    ctx: Ctx,
    path: Annotated[str, Query(min_length=1, max_length=1024)],
) -> dto.DocumentSnapshot | Response:
    """UTF-8 text with ``\\n`` line endings plus the original ``eol``/``bom``. The strong
    ``ETag`` is the SHA-256 of the exact bytes on disk. Binary or non-UTF-8 files return
    ``422 UNSUPPORTED_ENCODING`` and are never rewritten."""
    doc = get_container(request).documents.get_document(ctx, str(project_id), path)
    tag = etag(doc.disk_hash)
    if request.headers.get("if-none-match") == tag:
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers={"ETag": tag})
    response.headers["ETag"] = tag
    return dto.DocumentSnapshot(
        path=doc.path, text=doc.text, disk_hash=doc.disk_hash, eol=doc.eol.value, bom=doc.bom
    )


@router.put(
    "/projects/{projectId}/document",
    operation_id="putDocument",
    response_model=dto.DocumentWriteResult,
    responses={
        201: {"model": dto.DocumentWriteResult, "description": "Created (If-None-Match: *)"},
        **problem_responses(401, 403, 404, 409, 412, 413, 422, 428, 503),
    },
)
def put_document(
    project_id: ProjectId,
    body: dto.DocumentWriteRequest,
    request: Request,
    response: Response,
    ctx: Ctx,
    if_match: Annotated[
        str | None, Header(alias="If-Match", description='"<diskHash>" to overwrite')
    ] = None,
    if_none_match: Annotated[
        str | None, Header(alias="If-None-Match", description="* to create")
    ] = None,
) -> dto.DocumentWriteResult:
    """Atomic compare-and-swap save. ``428`` without a precondition, ``412`` (with
    ``currentHash``) when the file changed, ``409 DIRTY_DOCUMENT`` for CLI writes while the
    editor has unsaved changes or a draft, ``409 LEASE_CONFLICT`` for a tab without the lease."""
    condition = parse_condition(if_match, if_none_match)
    result = get_container(request).documents.save_document(
        ctx,
        str(project_id),
        path=body.path,
        text=body.text,
        condition=condition,
        eol=Eol(body.eol) if body.eol else None,
        bom=body.bom,
        generation=body.generation,
        version=body.version,
    )
    response.headers["ETag"] = etag(result.disk_hash)
    if result.created:
        response.status_code = status.HTTP_201_CREATED
    return dto.DocumentWriteResult(
        path=result.path,
        disk_hash=result.disk_hash,
        eol=result.eol.value,
        bom=result.bom,
        created=result.created,
        generation=result.generation,
        version=result.version,
    )
