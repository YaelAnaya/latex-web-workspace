"""Reference proposal DTOs (ADR-0011, ADR-0013): ``/library/proposals`` and the research inbox."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import AwareDatetime, Field

from ._base import CamelModel, CamelRequest

PROPOSAL_BATCH_MAX = 25
PROPOSAL_BIBTEX_MAX = 20_000
PROPOSAL_NOTE_MAX = 500
PROPOSAL_SUMMARY_MAX = 2_000
PROPOSAL_REASON_MAX = 500
DECISION_BATCH_MAX = 200
IDEMPOTENCY_KEY_PATTERN = r"^[A-Za-z0-9._:~-]{8,128}$"

ReferenceProposalStatus = Literal["pending", "accepted", "rejected"]
ReferenceProposalOutcome = Literal["proposed", "already_pending", "in_library", "rejected_before"]
ReferenceImportOutcome = Literal[
    "proposed", "already_pending", "in_library", "rejected_before", "invalid"
]
AnalysisLevel = Literal["title", "abstract", "full-text"]
FullTextAvailability = Literal["open", "subscription", "unavailable", "unknown"]
VerificationStatus = Literal["pending", "verified"]
ReferenceMatchKind = Literal["same", "similar"]
AcceptResolution = Literal["create", "link", "replace"]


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


class ReferenceMatch(CamelModel):
    """The library reference a proposal collides with, computed when it is read."""

    kind: ReferenceMatchKind = Field(
        description=(
            "`same`: the article is registered (same DOI, or same key and title); `similar`: only "
            "the title matches, e.g. a preprint and its published version. A person decides"
        )
    )
    reference_id: str
    citekey: str
    title: str | None = None
    year: str | None = None
    doi: str | None = None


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
        default=None, description="The library reference an accepted proposal created or updated"
    )
    project_id: str | None = Field(default=None, description="The project it was found for")
    project_name: str | None = None
    session_id: str | None = None
    session_name: str | None = None
    query_id: str | None = None
    import_id: str | None = None
    classification: str | None = None
    analysis_level: AnalysisLevel | None = None
    summary: str | None = None
    keywords: list[str] = Field(default_factory=list)
    full_text: FullTextAvailability | None = None
    verification: VerificationStatus | None = Field(
        default=None, description="Whether the agent says it checked the metadata at the source"
    )
    retrieved_at: datetime | None = None
    original_bibtex: str | None = Field(
        default=None, description="What the agent sent, when a person corrected it"
    )
    decision_reason: str | None = None
    collection_id: str | None = Field(
        default=None, description="The collection the agent suggests for it"
    )
    collection_name: str | None = None
    match: ReferenceMatch | None = Field(default=None, description="Only while it is pending")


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


# -- decisions (human only) ------------------------------------------------------------------


class ReferenceProposalUpdate(CamelRequest):
    bibtex: str = Field(
        min_length=1, max_length=PROPOSAL_BIBTEX_MAX, description="Exactly one BibTeX entry"
    )


class ReferenceProposalAccept(CamelRequest):
    resolution: AcceptResolution = Field(
        default="create",
        description=(
            "`create`: a new reference (refused when the article is registered); `link`: keep the "
            "library's reference as it is; `replace`: update it, keeping its citation key"
        ),
    )
    reference_id: str | None = Field(
        default=None, description="The reviewed match; required by `link` and `replace`"
    )
    use_in_project: bool = Field(
        default=False, description="Also use it in the project it was found for"
    )
    use_collection: bool = Field(default=False, description="Also file it where it was suggested")


class ReferenceProposalReject(CamelRequest):
    reason: str | None = Field(default=None, max_length=PROPOSAL_REASON_MAX)


class ReferenceProposalDecisions(CamelRequest):
    decision: Literal["accept", "reject"]
    proposal_ids: list[str] = Field(min_length=1, max_length=DECISION_BATCH_MAX)
    reason: str | None = Field(default=None, max_length=PROPOSAL_REASON_MAX)
    use_in_project: bool = False
    use_collection: bool = False


class ReferenceProposalDecision(CamelModel):
    proposal_id: str
    status: ReferenceProposalStatus | None = Field(
        default=None, description="Omitted when nothing was decided"
    )
    reference_id: str | None = None
    code: str | None = Field(default=None, description="Why it was left as it was")


class ReferenceProposalDecisionList(CamelModel):
    items: list[ReferenceProposalDecision] = Field(description="In request order")


# -- imports proposed from a project ---------------------------------------------------------


class ReferenceSource(CamelRequest):
    database: str = Field(min_length=1, max_length=100, description="e.g. `IEEE Xplore`")
    url: str | None = Field(
        default=None,
        max_length=2000,
        pattern=r"^https://",
        description="The article's public page: no credentials and no session parameters",
    )
    retrieved_at: AwareDatetime | None = None


class ReferenceCandidateInput(CamelRequest):
    bibtex: str = Field(
        min_length=1, max_length=PROPOSAL_BIBTEX_MAX, description="Exactly one BibTeX entry"
    )
    source: ReferenceSource
    classification: str | None = Field(default=None, max_length=100)
    relevance_reason: str | None = Field(default=None, max_length=PROPOSAL_NOTE_MAX)
    analysis_level: AnalysisLevel | None = None
    verification_status: VerificationStatus = "pending"
    summary: str | None = Field(
        default=None,
        max_length=PROPOSAL_SUMMARY_MAX,
        description="In the agent's own words, not the publisher's abstract",
    )
    keywords: list[Annotated[str, Field(min_length=1, max_length=100)]] = Field(
        default_factory=list, max_length=20
    )
    full_text: FullTextAvailability = "unknown"
    collection_id: str | None = Field(
        default=None, description="An existing collection to suggest for it"
    )


class ReferenceImportRequest(CamelRequest):
    session_id: str | None = None
    query_id: str | None = Field(default=None, description="A query of that session")
    idempotency_key: str = Field(pattern=IDEMPOTENCY_KEY_PATTERN)
    items: list[ReferenceCandidateInput] = Field(min_length=1, max_length=PROPOSAL_BATCH_MAX)


class ReferenceImportItem(CamelModel):
    outcome: ReferenceImportOutcome
    citekey: str | None = None
    title: str | None = None
    doi: str | None = None
    proposal_id: str | None = None
    reference_id: str | None = None
    similar_to: str | None = Field(
        default=None, description="Citation key of a library reference with the same title"
    )
    error: str | None = Field(default=None, description="Why an `invalid` item was refused")
    status: ReferenceProposalStatus | None = Field(
        default=None, description="What a person has decided so far"
    )


class ReferenceImport(CamelModel):
    id: str
    project_id: str
    session_id: str | None = None
    query_id: str | None = None
    created_at: datetime
    status: Literal["pending", "resolved"] = Field(
        description="`pending` while a person has candidates of this import to decide"
    )
    candidates: int = Field(description="Items waiting for a person when it was created")
    known: int = Field(description="Already pending, in the library or rejected before")
    conflicts: int = Field(description="Candidates whose title is already in the library")
    invalid: int
    items: list[ReferenceImportItem] = Field(description="In request order")
