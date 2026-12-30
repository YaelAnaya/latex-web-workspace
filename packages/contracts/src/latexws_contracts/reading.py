"""Annotations of a reference's PDF (ADR-0017) and research findings (ADR-0018)."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import Field

from ._base import CamelModel, CamelRequest

AnnotationColor = Literal["yellow", "green", "blue", "red"]
FindingKind = Literal["review", "source", "interpretation", "hypothesis", "gap"]
FindingStatus = Literal["pending", "accepted", "rejected"]
ReviewCoverage = Literal["abstract", "partial", "full_text"]

_Id = Annotated[
    str, Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
]
_Citekey = Annotated[str, Field(min_length=1, max_length=256)]
_Statement = Annotated[str, Field(min_length=1, max_length=2000, pattern=r"\S")]
_Section = Annotated[str, Field(max_length=2000)]
_Dimension = Annotated[
    str,
    Field(
        min_length=1,
        max_length=60,
        pattern=r"\S",
        description="Column of the comparison matrix, e.g. `Latency`; reuse the existing ones",
    ),
]


class AnnotationCreate(CamelRequest):
    page: int = Field(ge=1, le=100_000)
    quote: str = Field(
        default="", max_length=4000, description="The highlighted text; empty marks the page"
    )
    prefix: str = Field(default="", max_length=200, description="Text just before the quote")
    suffix: str = Field(default="", max_length=200, description="Text just after the quote")
    comment: str = Field(default="", max_length=4000)
    color: AnnotationColor = "yellow"


class AnnotationUpdate(CamelRequest):
    """Omitted fields are unchanged. The quote never changes; its page may, in another copy."""

    page: int | None = Field(default=None, ge=1, le=100_000)
    comment: str | None = Field(default=None, max_length=4000)
    color: AnnotationColor | None = None


class Annotation(CamelModel):
    id: str
    reference_id: str
    page: int
    quote: str
    prefix: str
    suffix: str
    comment: str
    color: AnnotationColor
    created_at: datetime
    updated_at: datetime


class AnnotationList(CamelModel):
    items: list[Annotation]


class ReviewSections(CamelRequest):
    """What the paper says, in your own words; leave empty what it does not say."""

    problem: _Section = ""
    method: _Section = ""
    data: _Section = ""
    results: _Section = ""
    limitations: _Section = ""


class PaperReviewProposal(CamelRequest):
    citekey: _Citekey
    coverage: ReviewCoverage = Field(description="How much of the paper was really read")
    summary: _Statement
    sections: ReviewSections = Field(default_factory=ReviewSections)


class EvidenceProposal(CamelRequest):
    citekey: _Citekey
    kind: Literal["source", "interpretation", "hypothesis"] = Field(
        description="`source` is what the paper says and needs `quote` and `locator`"
    )
    dimension: _Dimension
    statement: _Statement
    quote: str = Field(default="", max_length=600, description="A short literal passage")
    locator: str = Field(default="", max_length=100, description="Page, section or table")


class ResearchGapProposal(CamelRequest):
    statement: _Statement
    evidence_ids: list[_Id] = Field(default_factory=list, max_length=50)
    counter_search: str = Field(
        default="",
        max_length=2000,
        description="The search that tried to refute the gap, and what it found",
    )


class FindingDecision(CamelRequest):
    status: FindingStatus = Field(description="`pending` takes the decision back")


class ResearchFinding(CamelModel):
    id: str
    project_id: str
    kind: FindingKind
    status: FindingStatus
    reference_id: str | None = None
    citekey: str | None = None
    statement: str = Field(description="The summary of a review, the claim or the gap")
    dimension: str
    quote: str
    locator: str
    coverage: ReviewCoverage | None = None
    sections: dict[str, str]
    counter_search: str
    evidence_ids: list[str]
    client_label: str | None = None
    created_at: datetime
    decided_at: datetime | None = None


class ResearchFindingList(CamelModel):
    items: list[ResearchFinding]


class ProjectResearchTotals(CamelModel):
    project_id: str
    findings: int
    pending: int = Field(description="Findings that wait for a person")
    sessions: int


class ResearchSummary(CamelModel):
    items: list[ProjectResearchTotals] = Field(description="Only projects with research")
