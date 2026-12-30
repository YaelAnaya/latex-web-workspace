"""Reference proposals (ADR-0011, ADR-0013): ``/library/proposals``."""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Path, Query, Request, status
from latexws_contracts import reference_proposals as dto

from latex_api.application.reference_proposals_service import ProposalInput, ReviewedProposal
from latex_api.domain.reference_proposals import (
    AcceptResolution,
    ReferenceProposal,
    ReferenceProposalStatus,
)

from ..deps import Ctx, get_container
from ..problems import problem_responses

router = APIRouter(tags=["library"])

ProposalId = Annotated[uuid.UUID, Path(alias="proposalId")]


def _dto(p: ReferenceProposal) -> dto.ReferenceProposal:
    d, c = p.data, p.candidate
    return dto.ReferenceProposal(
        id=p.id,
        citekey=d.citekey,
        entry_type=d.entry_type,
        doi=d.doi,
        title=d.title,
        author=d.author,
        year=d.year,
        bibtex=p.bibtex,
        sources=list(p.sources),
        source_url=p.source_url,
        note=p.note,
        client_label=p.client_label,
        status=p.status.value,
        created_at=p.created_at,
        decided_at=p.decided_at,
        reference_id=p.reference_id,
        project_id=c.project_id,
        project_name=p.project_name,
        session_id=c.session_id,
        session_name=p.session_name,
        query_id=c.query_id,
        import_id=c.import_id,
        classification=c.classification,
        analysis_level=c.analysis_level,
        summary=c.summary,
        keywords=list(c.keywords),
        full_text=c.full_text,
        verification=c.verification,
        retrieved_at=c.retrieved_at,
        original_bibtex=p.original_bibtex,
        decision_reason=p.decision_reason,
        collection_id=c.collection_id,
        collection_name=p.collection_name,
    )


def reviewed_dto(reviewed: ReviewedProposal) -> dto.ReferenceProposal:
    result = _dto(reviewed.proposal)
    if (match := reviewed.match) is not None:
        d = match.reference.data
        result.match = dto.ReferenceMatch(
            kind=match.kind,
            reference_id=match.reference.id,
            citekey=d.citekey,
            title=d.title,
            year=d.year,
            doi=d.doi,
        )
    return result


@router.get(
    "/library/proposals",
    operation_id="listReferenceProposals",
    response_model=dto.ReferenceProposalList,
    responses=problem_responses(422),
)
def list_reference_proposals(
    request: Request,
    ctx: Ctx,
    proposal_status: Annotated[
        dto.ReferenceProposalStatus | None, Query(alias="status", description="All when omitted")
    ] = None,
) -> dto.ReferenceProposalList:
    """References suggested by agents. An agent sees only its own."""
    wanted = ReferenceProposalStatus(proposal_status) if proposal_status else None
    items = get_container(request).reference_proposals.list(ctx, wanted)
    return dto.ReferenceProposalList(items=[reviewed_dto(p) for p in items])


@router.post(
    "/library/proposals",
    operation_id="proposeReferences",
    status_code=status.HTTP_201_CREATED,
    response_model=dto.ReferenceProposalResults,
    responses=problem_responses(413, 422, 429),
)
def propose_references(
    body: dto.ReferenceProposalsRequest, request: Request, ctx: Ctx
) -> dto.ReferenceProposalResults:
    """Suggest references. The library does not change until a person accepts each one."""
    results = get_container(request).reference_proposals.propose(
        ctx,
        [ProposalInput(i.bibtex, tuple(i.sources), i.source_url, i.note) for i in body.items],
    )
    return dto.ReferenceProposalResults(
        items=[
            dto.ReferenceProposalResult(
                outcome=r.outcome.value,
                citekey=r.data.citekey,
                doi=r.data.doi,
                title=r.data.title,
                proposal_id=r.proposal.id if r.proposal else None,
                reference_id=r.reference_id,
            )
            for r in results
        ]
    )


@router.post(
    "/library/proposals/{proposalId}/accept",
    operation_id="acceptReferenceProposal",
    response_model=dto.ReferenceProposal,
    responses=problem_responses(403, 404, 409, 422),
)
def accept_reference_proposal(
    proposal_id: ProposalId,
    request: Request,
    ctx: Ctx,
    body: dto.ReferenceProposalAccept | None = None,
) -> dto.ReferenceProposal:
    """Human only: create the reference in the library under a free key, or resolve the match
    with an existing one. `409` when the library changed since it was reviewed."""
    choice = body or dto.ReferenceProposalAccept()
    return _dto(
        get_container(request).reference_proposals.accept(
            ctx,
            str(proposal_id),
            resolution=AcceptResolution(choice.resolution),
            reference_id=choice.reference_id,
            use_in_project=choice.use_in_project,
            use_collection=choice.use_collection,
        )
    )


@router.post(
    "/library/proposals/{proposalId}/reject",
    operation_id="rejectReferenceProposal",
    response_model=dto.ReferenceProposal,
    responses=problem_responses(403, 404, 409, 422),
)
def reject_reference_proposal(
    proposal_id: ProposalId,
    request: Request,
    ctx: Ctx,
    body: dto.ReferenceProposalReject | None = None,
) -> dto.ReferenceProposal:
    """Human only: dismiss it. The same article is not suggested again."""
    reason = body.reason if body else None
    return _dto(get_container(request).reference_proposals.reject(ctx, str(proposal_id), reason))


@router.put(
    "/library/proposals/{proposalId}",
    operation_id="updateReferenceProposal",
    response_model=dto.ReferenceProposal,
    responses=problem_responses(403, 404, 409, 422),
)
def update_reference_proposal(
    proposal_id: ProposalId, body: dto.ReferenceProposalUpdate, request: Request, ctx: Ctx
) -> dto.ReferenceProposal:
    """Human only: correct a pending entry. What the agent sent stays in `originalBibtex`."""
    service = get_container(request).reference_proposals
    return reviewed_dto(service.correct(ctx, str(proposal_id), body.bibtex))


@router.post(
    "/library/proposals/decisions",
    operation_id="decideReferenceProposals",
    response_model=dto.ReferenceProposalDecisionList,
    responses=problem_responses(403, 422),
)
def decide_reference_proposals(
    body: dto.ReferenceProposalDecisions, request: Request, ctx: Ctx
) -> dto.ReferenceProposalDecisionList:
    """Human only: decide several. Those that match a library reference, or were decided
    elsewhere, are left as they are with a `code`."""
    decisions = get_container(request).reference_proposals.decide(
        ctx,
        body.proposal_ids,
        accept=body.decision == "accept",
        reason=body.reason,
        use_in_project=body.use_in_project,
        use_collection=body.use_collection,
    )
    return dto.ReferenceProposalDecisionList(
        items=[
            dto.ReferenceProposalDecision(
                proposal_id=d.proposal_id,
                status=d.status.value if d.status else None,
                reference_id=d.reference_id,
                code=d.code,
            )
            for d in decisions
        ]
    )
