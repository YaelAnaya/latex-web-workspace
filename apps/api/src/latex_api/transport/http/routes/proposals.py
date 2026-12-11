"""Patch proposals: propose, review (approve/reject) and apply (M10-02, CLI_MCP §3)."""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Header, Path, Query, Request, Response, status
from latexws_contracts import proposals as dto

from latex_api.application.proposals_service import ProposalView

from ..deps import Ctx, get_container
from ..problems import problem_responses

router = APIRouter(tags=["proposals"])

ProjectId = Annotated[uuid.UUID, Path(alias="projectId")]
ProposalId = Annotated[uuid.UUID, Path(alias="proposalId")]
P = "/projects/{projectId}"


_KINDS = {"web", "cli", "mcp"}


def _kind(value: str | None) -> str | None:
    return value if value in _KINDS else None


def _summary_fields(view: ProposalView) -> dict:
    p = view.proposal
    return {
        "id": p.id,
        "project_id": p.project_id,
        "path": p.path,
        "base_hash": p.base_hash,
        "digest": p.patch_digest,
        "status": p.status.value,
        "proposer_kind": _kind(p.proposer_kind),
        "proposer_label": p.proposer_label,
        "additions": view.additions,
        "deletions": view.deletions,
        "created_at": p.created_at,
        "expires_at": p.expires_at,
        "approved_by_kind": _kind(p.approved_by_kind),
        "approved_by_label": p.approved_by_label,
        "approved_at": p.approved_at,
        "applied_at": p.applied_at,
        "result_hash": p.result_hash,
    }


def summary_dto(view: ProposalView) -> dto.ProposalSummary:
    return dto.ProposalSummary(**_summary_fields(view))


def proposal_dto(view: ProposalView) -> dto.Proposal:
    text = view.proposal.patch_text
    return dto.Proposal(**_summary_fields(view), unified_diff=text or None)


@router.get(
    f"{P}/proposals",
    operation_id="listProposals",
    response_model=dto.ProposalList,
    responses=problem_responses(403, 404, 422),
)
def list_proposals(
    project_id: ProjectId,
    request: Request,
    ctx: Ctx,
    status_filter: Annotated[list[str] | None, Query(alias="status", max_length=8)] = None,
    cursor: Annotated[str | None, Query(max_length=2048)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> dto.ProposalList:
    """Newest first (without diff text). Callers declaring `mcp` see only the proposals of
    their own client (`X-Latexws-Client-Id`); the web UI and CLI see all."""
    views, next_cursor = get_container(request).proposals.list_proposals(
        ctx, str(project_id), statuses=status_filter, cursor=cursor, limit=limit
    )
    return dto.ProposalList(items=[summary_dto(v) for v in views], next_cursor=next_cursor)


@router.post(
    f"{P}/proposals",
    operation_id="createProposal",
    status_code=status.HTTP_201_CREATED,
    response_model=dto.Proposal,
    responses={
        200: {"model": dto.Proposal, "description": "Idempotent replay (same key and payload)"},
        **problem_responses(403, 404, 409, 412, 413, 422),
    },
)
def create_proposal(
    project_id: ProjectId,
    body: dto.ProposalCreateRequest,
    request: Request,
    response: Response,
    ctx: Ctx,
    idempotency_key: Annotated[
        str | None,
        Header(alias="Idempotency-Key", max_length=128, description="Required"),
    ] = None,
) -> dto.Proposal:
    """Store a patch proposal for one existing text file; nothing is written to disk.

    Requires an `Idempotency-Key`, scoped to the calling client (same key + payload → the same
    proposal with 200; a different payload → 409 `IDEMPOTENCY_KEY_REUSED`). `412
    BASE_HASH_STALE` (with `currentHash`) when the file changed; `413 PATCH_TOO_LARGE`; `422
    PATCH_*` for malformed or disallowed diffs and hunks that do not apply exactly.
    """
    view, created = get_container(request).proposals.propose(
        ctx,
        str(project_id),
        path=body.path,
        base_hash=body.base_hash,
        unified_diff=body.unified_diff,
        idempotency_key=idempotency_key,
    )
    if not created:
        response.status_code = status.HTTP_200_OK
    return proposal_dto(view)


@router.get(
    f"{P}/proposals/{{proposalId}}",
    operation_id="getProposal",
    response_model=dto.Proposal,
    responses=problem_responses(403, 404),
)
def get_proposal(
    project_id: ProjectId, proposal_id: ProposalId, request: Request, ctx: Ctx
) -> dto.Proposal:
    """Diff, digest and status. Callers declaring `mcp` only see their own client's proposals."""
    view = get_container(request).proposals.get_proposal(ctx, str(project_id), str(proposal_id))
    return proposal_dto(view)


@router.post(
    f"{P}/proposals/{{proposalId}}/approve",
    operation_id="approveProposal",
    response_model=dto.Proposal,
    responses=problem_responses(403, 404, 409, 422),
)
def approve_proposal(
    project_id: ProjectId,
    proposal_id: ProposalId,
    body: dto.ProposalApproveRequest,
    request: Request,
    ctx: Ctx,
) -> dto.Proposal:
    """Web UI or CLI only (a caller declaring `mcp` gets 403 `HUMAN_REQUIRED`). The reviewed
    `digest`/`baseHash` must match; the proposing client cannot approve its own proposal
    (`SELF_APPROVAL_FORBIDDEN`). Starts a new 15-minute window for the apply step. These
    checks rely on self-declared client identity (ADR-0006): guard rails, not a boundary."""
    view = get_container(request).proposals.approve(
        ctx, str(project_id), str(proposal_id), digest=body.digest, base_hash=body.base_hash
    )
    return proposal_dto(view)


@router.post(
    f"{P}/proposals/{{proposalId}}/reject",
    operation_id="rejectProposal",
    response_model=dto.Proposal,
    responses=problem_responses(403, 404, 409),
)
def reject_proposal(
    project_id: ProjectId, proposal_id: ProposalId, request: Request, ctx: Ctx
) -> dto.Proposal:
    """Web UI or CLI only. Rejects a pending proposal and purges its diff text."""
    view = get_container(request).proposals.reject(ctx, str(project_id), str(proposal_id))
    return proposal_dto(view)


@router.post(
    f"{P}/proposals/{{proposalId}}/apply",
    operation_id="applyProposal",
    response_model=dto.Proposal,
    responses=problem_responses(403, 404, 409, 422, 503),
)
def apply_proposal(
    project_id: ProjectId,
    proposal_id: ProposalId,
    body: dto.ProposalApplyRequest,
    request: Request,
    ctx: Ctx,
) -> dto.Proposal:
    """Apply an approved proposal: same client as the proposer (`X-Latexws-Client-Id`, else
    403 `PROPOSAL_CLIENT_MISMATCH`) and the approved digest. 409 `DIRTY_DOCUMENT` while the
    editor has unsaved changes/drafts for the file (retry later), 409 `PROPOSAL_CONFLICT` if
    the file no longer has `baseHash`. Returns the proposal with `status: applied` and
    `resultHash`; retrying after success returns it again."""
    view = get_container(request).proposals.apply(
        ctx, str(project_id), str(proposal_id), digest=body.digest
    )
    return proposal_dto(view)
