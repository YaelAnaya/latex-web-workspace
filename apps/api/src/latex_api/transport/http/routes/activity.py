"""Project activity feed (audit metadata) for humans (M10-03)."""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Path, Query, Request
from latexws_contracts import proposals as dto

from ..deps import Ctx, get_container
from ..problems import problem_responses

router = APIRouter(tags=["activity"])

ProjectId = Annotated[uuid.UUID, Path(alias="projectId")]
_KINDS = {"browser", "cli", "mcp"}


@router.get(
    "/projects/{projectId}/activity",
    operation_id="listActivity",
    response_model=dto.ActivityList,
    responses=problem_responses(401, 403, 404, 422),
)
def list_activity(
    project_id: ProjectId,
    request: Request,
    ctx: Ctx,
    cursor: Annotated[str | None, Query(max_length=2048)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> dto.ActivityList:
    """Audit events of the project, newest first (human with `project:read`). Metadata only:
    never tokens, secrets or document/diff content."""
    rows, next_cursor = get_container(request).activity.list_activity(
        ctx, str(project_id), cursor=cursor, limit=limit
    )
    return dto.ActivityList(
        items=[
            dto.ActivityEvent(
                id=r.id,
                action=r.action,
                outcome=r.outcome,
                principal_id=r.principal_id,
                principal_kind=r.principal_kind if r.principal_kind in _KINDS else None,  # type: ignore[arg-type]
                principal_label=r.principal_label,
                request_id=r.request_id,
                metadata=dict(r.metadata),
                created_at=r.created_at,
            )
            for r in rows
        ],
        next_cursor=next_cursor,
    )
