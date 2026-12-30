"""What was learnt from the literature of a project (ADR-0018).

A review of a paper, evidence taken from it, or a gap. An agent proposes them and a person decides.
What the source says, what somebody makes of it and what is only a hypothesis are different kinds
and never change into each other.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from enum import StrEnum
from typing import Protocol

from .errors import Conflict, InvalidInput

FINDINGS_MAX = 5000


class FindingKind(StrEnum):
    REVIEW = "review"
    #: Words of the source, with the place where they are.
    SOURCE = "source"
    INTERPRETATION = "interpretation"
    HYPOTHESIS = "hypothesis"
    GAP = "gap"

    @property
    def is_evidence(self) -> bool:
        return self not in (FindingKind.REVIEW, FindingKind.GAP)


class FindingStatus(StrEnum):
    PENDING = "pending"
    #: A person checked it against the source.
    ACCEPTED = "accepted"
    REJECTED = "rejected"


@dataclass(frozen=True, slots=True)
class Finding:
    id: str
    project_id: str
    kind: FindingKind
    statement: str
    content_hash: str
    created_at: datetime
    status: FindingStatus = FindingStatus.PENDING
    reference_id: str | None = None
    #: Column of the comparison matrix.
    dimension: str = ""
    quote: str = ""
    locator: str = ""
    #: How much of the paper a review read.
    coverage: str | None = None
    sections: Mapping[str, str] = field(default_factory=dict)
    #: The search that tried to refute a gap.
    counter_search: str = ""
    evidence_ids: tuple[str, ...] = ()
    client_label: str | None = None
    decided_at: datetime | None = None
    #: Filled by queries.
    citekey: str | None = None


def check_finding(finding: Finding) -> None:
    if finding.kind is FindingKind.SOURCE and not (finding.quote and finding.locator):
        raise InvalidInput(
            "Evidence from the source needs its words and where they are",
            code="EVIDENCE_WITHOUT_SOURCE",
        )


def check_acceptable(finding: Finding, evidence: Sequence[Finding]) -> None:
    """A gap is accepted only when somebody tried to refute it, over evidence already checked."""
    if finding.kind is not FindingKind.GAP:
        return
    if not finding.counter_search:
        raise Conflict("No search tried to refute this gap", code="GAP_UNTESTED")
    if not evidence or any(e.status is not FindingStatus.ACCEPTED for e in evidence):
        raise Conflict("Its evidence has not been checked yet", code="GAP_EVIDENCE_PENDING")


@dataclass(frozen=True, slots=True)
class ResearchTotals:
    """How much research a project has, without reading it."""

    project_id: str
    findings: int
    pending: int
    sessions: int


class FindingRepository(Protocol):
    def list(self, project_id: str) -> Sequence[Finding]: ...
    def get(self, project_id: str, finding_id: str) -> Finding | None: ...
    def find_by_hash(self, project_id: str, content_hash: str) -> Finding | None: ...
    def count(self, project_id: str) -> int: ...
    def totals(self) -> Sequence[ResearchTotals]: ...
    def add(self, finding: Finding) -> None: ...
    def decide(self, finding_id: str, status: FindingStatus, at: datetime | None) -> None: ...
