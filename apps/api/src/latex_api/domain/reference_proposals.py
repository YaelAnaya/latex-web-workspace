"""Reference proposals (ADR-0011): references an agent suggests for the library.

A proposal is a complete BibTeX entry waiting for a person. Creating one never touches the
library; only a person can accept it (which creates the reference) or reject it. ``identity`` says
which article it is (its DOI, else its folded title), so the same article is pending at most once
and one that was rejected is not suggested again.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Protocol

from .library import ReferenceData, fold

PROPOSAL_BATCH_MAX = 25
PROPOSAL_BIBTEX_MAX = 20_000
PROPOSAL_NOTE_MAX = 500
#: Pending proposals the tray holds; an agent cannot flood it past this.
PENDING_MAX = 200

_NOT_WORD = re.compile(r"[\W_]+")


class ReferenceProposalStatus(StrEnum):
    PENDING = "pending"
    ACCEPTED = "accepted"
    REJECTED = "rejected"


class ProposalOutcome(StrEnum):
    PROPOSED = "proposed"
    ALREADY_PENDING = "already_pending"
    IN_LIBRARY = "in_library"
    REJECTED_BEFORE = "rejected_before"


def identity_of(data: ReferenceData) -> str:
    if data.doi:
        return f"doi:{data.doi}"
    title = _NOT_WORD.sub("", fold(data.title or ""))
    return f"title:{title}" if title else f"key:{data.folded}"


@dataclass(frozen=True, slots=True)
class ReferenceProposal:
    id: str
    identity: str
    bibtex: str
    data: ReferenceData
    sources: tuple[str, ...]
    source_url: str | None
    note: str | None
    client_key: str
    client_label: str | None
    status: ReferenceProposalStatus
    created_at: datetime
    decided_at: datetime | None = None
    reference_id: str | None = None


class ReferenceProposalRepository(Protocol):
    def get(self, proposal_id: str) -> ReferenceProposal | None: ...
    def list(
        self, *, status: ReferenceProposalStatus | None, client_key: str | None, limit: int
    ) -> Sequence[ReferenceProposal]:
        """Newest first."""
        ...

    def find_by_identity(
        self, identity: str, status: ReferenceProposalStatus
    ) -> ReferenceProposal | None: ...
    def pending_count(self) -> int: ...
    def add(self, proposal: ReferenceProposal) -> None: ...
    def decide(
        self,
        proposal_id: str,
        status: ReferenceProposalStatus,
        at: datetime,
        *,
        reference_id: str | None = None,
    ) -> None: ...
