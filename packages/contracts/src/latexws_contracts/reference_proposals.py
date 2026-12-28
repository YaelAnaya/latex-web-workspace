"""Reference proposal DTOs (ADR-0011): ``/library/proposals``."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import Field

from ._base import CamelModel, CamelRequest

PROPOSAL_BATCH_MAX = 25
PROPOSAL_BIBTEX_MAX = 20_000
PROPOSAL_NOTE_MAX = 500

ReferenceProposalStatus = Literal["pending", "accepted", "rejected"]
ReferenceProposalOutcome = Literal["proposed", "already_pending", "in_library", "rejected_before"]


class ReferenceProposalInput(CamelRequest):
    bibtex: str = Field(
        min_length=1, max_length=PROPOSAL_BIBTEX_MAX, description="Exactly one BibTeX entry"
    )
    sources: list[str] = Field(
        min_length=1, max_length=5, description="Where the metadata comes from, e.g. `scopus`"
    )
    source_url: str | None = Field(
        default=None, max_length=2000, pattern=r"^https://", description="The article's page"
    )
    note: str | None = Field(
        default=None, max_length=PROPOSAL_NOTE_MAX, description="Why the agent suggests it"
    )


class ReferenceProposalsRequest(CamelRequest):
    items: list[ReferenceProposalInput] = Field(min_length=1, max_length=PROPOSAL_BATCH_MAX)


class ReferenceProposal(CamelModel):
    id: str
    citekey: str
    entry_type: str
    doi: str | None = None
    title: str | None = None
    author: str | None = None
    year: str | None = None
    bibtex: str
    sources: list[str]
    source_url: str | None = None
    note: str | None = None
    client_label: str | None = None
    status: ReferenceProposalStatus
    created_at: datetime
    decided_at: datetime | None = None
    reference_id: str | None = Field(
        default=None, description="The library reference an accepted proposal created"
    )


class ReferenceProposalList(CamelModel):
    items: list[ReferenceProposal] = Field(description="Newest first")


class ReferenceProposalResult(CamelModel):
    outcome: ReferenceProposalOutcome = Field(
        description=(
            "`proposed`: waiting for a person; `already_pending`: the article is waiting already; "
            "`in_library`: it is registered (`referenceId`); `rejected_before`: a person said no"
        )
    )
    citekey: str
    doi: str | None = None
    title: str | None = None
    proposal_id: str | None = None
    reference_id: str | None = None


class ReferenceProposalResults(CamelModel):
    items: list[ReferenceProposalResult] = Field(description="In request order")
