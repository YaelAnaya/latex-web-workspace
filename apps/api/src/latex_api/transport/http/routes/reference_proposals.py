"""Reference proposals (ADR-0011): ``/library/proposals``."""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Path, Query, Request, status
from latexws_contracts import reference_proposals as dto

from latex_api.application.reference_proposals_service import ProposalInput
from latex_api.domain.reference_proposals import ReferenceProposal, ReferenceProposalStatus

from ..deps import Ctx, get_container
from ..problems import problem_responses

router = APIRouter(tags=["library"])

ProposalId = Annotated[uuid.UUID, Path(alias="proposalId")]


def _dto(p: ReferenceProposal) -> dto.ReferenceProposal:
    d = p.data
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
    )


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
    return dto.ReferenceProposalList(items=[_dto(p) for p in items])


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
    proposal_id: ProposalId, request: Request, ctx: Ctx
) -> dto.ReferenceProposal:
    """Human only: create the reference in the library, under a free key."""
    return _dto(get_container(request).reference_proposals.accept(ctx, str(proposal_id)))


@router.post(
    "/library/proposals/{proposalId}/reject",
    operation_id="rejectReferenceProposal",
    response_model=dto.ReferenceProposal,
    responses=problem_responses(403, 404, 409, 422),
)
def reject_reference_proposal(
    proposal_id: ProposalId, request: Request, ctx: Ctx
) -> dto.ReferenceProposal:
    """Human only: dismiss it. The same article is not suggested again."""
    return _dto(get_container(request).reference_proposals.reject(ctx, str(proposal_id)))
