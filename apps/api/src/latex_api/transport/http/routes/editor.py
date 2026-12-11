"""Editor lease, recovery drafts and UI session (M2-05). Browser editor only."""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Path, Query, Request, Response, status
from latexws_contracts import files as dto

from latex_api.application.recovery_service import DraftRef, DraftView, LeaseView
from latex_api.domain.editor import SessionState, SessionTab
from latex_api.domain.files import Eol

from ..deps import Ctx, get_container
from ..problems import problem_responses

router = APIRouter(tags=["editor"])

ProjectId = Annotated[uuid.UUID, Path(alias="projectId")]
Generation = Annotated[str, Query(min_length=1, max_length=64)]


def _lease(view: LeaseView) -> dto.Lease:
    return dto.Lease(
        generation=view.lease.generation,
        expires_at=view.lease.expires_at,
        heartbeat_seconds=view.heartbeat_seconds,
        ttl_seconds=view.ttl_seconds,
        dirty_paths=list(view.lease.dirty_paths),
    )


def _draft(view: DraftView) -> dto.Draft:
    i = view.info
    return dto.Draft(
        path=i.path,
        base_hash=i.base_hash,
        eol=i.eol.value,
        bom=i.bom,
        generation=i.generation,
        buffer_version=i.buffer_version,
        updated_at=i.updated_at,
        size_bytes=i.size_bytes,
        disk_hash=view.disk_hash,
        text=view.text,
    )


def _session(state: SessionState) -> dto.SessionState:
    return dto.SessionState(
        active_path=state.active_path,
        tabs=[
            dto.SessionTab(
                path=t.path,
                cursor=dto.CursorPosition(line=t.cursor_line, character=t.cursor_character),
                scroll_top=t.scroll_top,
            )
            for t in state.tabs
        ],
        layout=dict(state.layout),
        viewer=dict(state.viewer),
        updated_at=state.updated_at,
    )


# --- lease ---------------------------------------------------------------------------


@router.get(
    "/projects/{projectId}/lease",
    operation_id="getLease",
    response_model=dto.LeaseStatus,
    responses=problem_responses(401, 403, 404),
)
def get_lease(project_id: ProjectId, request: Request, ctx: Ctx) -> dto.LeaseStatus:
    """Whether some tab currently holds the editing lease (the generation is not disclosed)."""
    view = get_container(request).recovery.lease_status(ctx, str(project_id))
    lease = view.lease
    return dto.LeaseStatus(
        active=view.active,
        expires_at=lease.expires_at if lease else None,
        dirty_paths=list(lease.dirty_paths) if lease else [],
    )


@router.post(
    "/projects/{projectId}/lease",
    operation_id="acquireLease",
    response_model=dto.Lease,
    responses=problem_responses(401, 403, 404, 409, 422),
)
def acquire_lease(
    project_id: ProjectId, body: dto.LeaseAcquireRequest, request: Request, ctx: Ctx
) -> dto.Lease:
    """Acquire the per-project editing lease (new generation). ``409 LEASE_HELD`` while another
    tab holds it, unless ``takeover=true``. Renew every ``heartbeatSeconds``; it expires after
    ``ttlSeconds``."""
    view = get_container(request).recovery.acquire_lease(
        ctx, str(project_id), takeover=body.takeover, dirty_paths=body.dirty_paths
    )
    return _lease(view)


@router.put(
    "/projects/{projectId}/lease",
    operation_id="renewLease",
    response_model=dto.Lease,
    responses=problem_responses(401, 403, 404, 409, 422),
)
def renew_lease(
    project_id: ProjectId, body: dto.LeaseRenewRequest, request: Request, ctx: Ctx
) -> dto.Lease:
    """Heartbeat: extend the lease and report dirty paths. ``409 LEASE_LOST`` if taken over."""
    view = get_container(request).recovery.renew_lease(
        ctx, str(project_id), generation=body.generation, dirty_paths=body.dirty_paths
    )
    return _lease(view)


@router.delete(
    "/projects/{projectId}/lease",
    operation_id="releaseLease",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=problem_responses(401, 403, 404, 409, 422),
)
def release_lease(
    project_id: ProjectId, generation: Generation, request: Request, ctx: Ctx
) -> Response:
    get_container(request).recovery.release_lease(ctx, str(project_id), generation=generation)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- drafts ----------------------------------------------------------------------------


@router.get(
    "/projects/{projectId}/drafts",
    operation_id="listDrafts",
    response_model=dto.DraftList,
    responses=problem_responses(401, 403, 404, 422),
)
def list_drafts(
    project_id: ProjectId,
    request: Request,
    ctx: Ctx,
    path: Annotated[str | None, Query(min_length=1, max_length=1024)] = None,
) -> dto.DraftList:
    """Recovery drafts with the current ``diskHash`` for comparison. ``text`` is included only
    when ``path`` selects a single draft."""
    views = get_container(request).recovery.list_drafts(ctx, str(project_id), path=path)
    return dto.DraftList(items=[_draft(v) for v in views])


@router.put(
    "/projects/{projectId}/drafts",
    operation_id="putDraft",
    response_model=dto.Draft,
    responses=problem_responses(401, 403, 404, 409, 413, 422),
)
def put_draft(
    project_id: ProjectId, body: dto.DraftWriteRequest, request: Request, ctx: Ctx
) -> dto.Draft:
    """Store an unsaved buffer. ``409 DRAFT_VERSION_STALE`` for an older ``bufferVersion`` of
    the same generation; ``409 DRAFT_RECOVERY_PENDING`` (with ``pendingDraft``) while a draft of
    another generation exists for the path and ``supersede`` does not name it exactly;
    ``409 DRAFT_QUOTA_EXCEEDED`` beyond the project quota."""
    supersede = body.supersede
    view = get_container(request).recovery.put_draft(
        ctx,
        str(project_id),
        path=body.path,
        text=body.text,
        base_hash=body.base_hash,
        eol=Eol(body.eol),
        bom=body.bom,
        generation=body.generation,
        buffer_version=body.buffer_version,
        supersede=DraftRef(supersede.generation, supersede.version) if supersede else None,
    )
    return _draft(view)


@router.delete(
    "/projects/{projectId}/drafts",
    operation_id="deleteDraft",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=problem_responses(401, 403, 404, 409, 422),
)
def delete_draft(
    project_id: ProjectId,
    request: Request,
    ctx: Ctx,
    path: Annotated[str, Query(min_length=1, max_length=1024)],
    generation: Generation,
    buffer_version: Annotated[int, Query(alias="bufferVersion", ge=0)],
) -> Response:
    """Delete only if the stored draft has this generation and a version ``<= bufferVersion``
    (``409 DRAFT_VERSION_MISMATCH`` otherwise)."""
    get_container(request).recovery.delete_draft(
        ctx, str(project_id), path=path, generation=generation, buffer_version=buffer_version
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- session ---------------------------------------------------------------------------


@router.get(
    "/projects/{projectId}/session",
    operation_id="getEditorSession",
    response_model=dto.SessionState,
    responses=problem_responses(401, 403, 404),
)
def get_session(project_id: ProjectId, request: Request, ctx: Ctx) -> dto.SessionState:
    return _session(get_container(request).recovery.get_session(ctx, str(project_id)))


@router.put(
    "/projects/{projectId}/session",
    operation_id="putEditorSession",
    response_model=dto.SessionState,
    responses=problem_responses(401, 403, 404, 413, 422),
)
def put_session(
    project_id: ProjectId, body: dto.SessionUpdateRequest, request: Request, ctx: Ctx
) -> dto.SessionState:
    """Replace tabs (array order), active file, layout and viewer state."""
    state = get_container(request).recovery.put_session(
        ctx,
        str(project_id),
        active_path=body.active_path,
        tabs=[
            SessionTab(t.path, t.cursor.line, t.cursor.character, t.scroll_top) for t in body.tabs
        ],
        layout=body.layout,
        viewer=body.viewer,
    )
    return _session(state)
