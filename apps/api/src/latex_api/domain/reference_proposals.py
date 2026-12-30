"""Reference proposals (ADR-0011): references an agent suggests for the library.

A proposal is a complete BibTeX entry waiting for a person. Creating one never touches the
library; only a person can accept it (which creates the reference) or reject it. ``identity`` says
which article it is (its DOI, else its folded title), so the same article is pending at most once
and one that was rejected is not suggested again.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from enum import StrEnum
from typing import Any, Protocol
from urllib.parse import parse_qsl, urlsplit

from .errors import InvalidInput
from .library import Reference, ReferenceData, fold

PROPOSAL_BATCH_MAX = 25
PROPOSAL_BIBTEX_MAX = 20_000
PROPOSAL_NOTE_MAX = 500
DECISION_BATCH_MAX = 200
#: Pending proposals the tray holds; an agent cannot flood it past this.
PENDING_MAX = 200

_NOT_WORD = re.compile(r"[\W_]+")
#: Query parameters that carry a session or a credential, never part of an article's address.
_SESSION_PARAM = re.compile(
    r"token|session|^sid$|auth|ticket|api_?key|password|passwd|secret|signature|^sig$|credential",
    re.IGNORECASE,
)


class ReferenceProposalStatus(StrEnum):
    PENDING = "pending"
    ACCEPTED = "accepted"
    REJECTED = "rejected"


class ProposalOutcome(StrEnum):
    PROPOSED = "proposed"
    ALREADY_PENDING = "already_pending"
    IN_LIBRARY = "in_library"
    REJECTED_BEFORE = "rejected_before"
    INVALID = "invalid"


class AcceptResolution(StrEnum):
    CREATE = "create"
    LINK = "link"
    REPLACE = "replace"


def _title_key(data: ReferenceData) -> str:
    return _NOT_WORD.sub("", fold(data.title or ""))


def identity_of(data: ReferenceData) -> str:
    if data.doi:
        return f"doi:{data.doi}"
    title = _title_key(data)
    return f"title:{title}" if title else f"key:{data.folded}"


def check_source_url(url: str | None) -> None:
    """Refuse an address that carries credentials or a session: it is stored and shown."""
    if url is None:
        return
    try:
        parts = urlsplit(url)
        has_user = parts.username is not None or parts.password is not None
        valid = parts.scheme == "https" and bool(parts.hostname)
    except ValueError:
        has_user, valid = False, False
    if not valid:
        raise InvalidInput("The source URL is not a valid https address", code="SOURCE_URL_INVALID")
    params = [name for name, _ in parse_qsl(parts.query, keep_blank_values=True)]
    if has_user or "jsessionid" in url.lower() or any(map(_SESSION_PARAM.search, params)):
        raise InvalidInput(
            "The source URL carries session or credential data; send the article's public address",
            code="SOURCE_URL_SENSITIVE",
        )


@dataclass(frozen=True, slots=True)
class Match:
    kind: str  # same | similar
    reference: Reference


class LibraryIndex:
    """The library by DOI, key and title, to place many proposals with one read."""

    def __init__(self, references: Iterable[Reference]) -> None:
        self._doi: dict[str, Reference] = {}
        self._key: dict[str, Reference] = {}
        self._title: dict[str, Reference] = {}
        for reference in references:
            self.add(reference)

    def add(self, reference: Reference) -> None:
        data = reference.data
        self._key[data.folded] = reference
        if data.doi:
            self._doi.setdefault(data.doi, reference)
        if title := _title_key(data):
            self._title.setdefault(title, reference)

    def has_key(self, citekey: str) -> bool:
        return fold(citekey) in self._key

    def match(self, data: ReferenceData) -> Match | None:
        """``same``: same DOI, or same key and title when one has no DOI. ``similar``: only the
        title is the same, as in a preprint and its published version."""
        if data.doi and (found := self._doi.get(data.doi)):
            return Match("same", found)
        title = _title_key(data)
        same_key = self._key.get(data.folded)
        if same_key is not None and (same_key.data.doi is None or data.doi is None):
            bare = identity_of(replace(same_key.data, doi=None))
            if bare == identity_of(replace(data, doi=None)):
                return Match("same", same_key)
        if title and (found := self._title.get(title)):
            return Match("similar", found)
        return None


@dataclass(frozen=True, slots=True)
class Candidate:
    """Where a proposal comes from and what the agent says about it."""

    project_id: str | None = None
    session_id: str | None = None
    query_id: str | None = None
    import_id: str | None = None
    classification: str | None = None
    analysis_level: str | None = None
    summary: str | None = None
    keywords: tuple[str, ...] = ()
    full_text: str | None = None
    verification: str | None = None
    retrieved_at: datetime | None = None
    collection_id: str | None = None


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
    candidate: Candidate = Candidate()
    original_bibtex: str | None = None
    decision_reason: str | None = None
    #: Filled by queries.
    project_name: str | None = None
    session_name: str | None = None
    collection_name: str | None = None


@dataclass(frozen=True, slots=True)
class ReferenceImport:
    """One call of an agent with its result per item, so that repeating it adds nothing."""

    id: str
    project_id: str
    session_id: str | None
    query_id: str | None
    idempotency_key: str
    request_hash: str
    results: tuple[Mapping[str, Any], ...]
    duplicates: int
    client_label: str | None
    created_at: datetime


class ReferenceProposalRepository(Protocol):
    def get(self, proposal_id: str) -> ReferenceProposal | None: ...
    def list(
        self,
        *,
        status: ReferenceProposalStatus | None,
        client_key: str | None = None,
        project_id: str | None = None,
        session_id: str | None = None,
        import_id: str | None = None,
        limit: int,
    ) -> Sequence[ReferenceProposal]:
        """Newest first."""
        ...

    def find_by_identity(
        self, identity: str, status: ReferenceProposalStatus
    ) -> ReferenceProposal | None: ...
    def pending_count(self) -> int: ...
    def add(self, proposal: ReferenceProposal) -> None: ...
    def correct(
        self, proposal_id: str, *, identity: str, bibtex: str, data: ReferenceData, original: str
    ) -> None: ...
    def decide(
        self,
        proposal_id: str,
        status: ReferenceProposalStatus,
        at: datetime,
        *,
        reference_id: str | None = None,
        reason: str | None = None,
    ) -> None: ...
    def get_import(self, project_id: str, import_id: str) -> ReferenceImport | None: ...
    def find_import_by_key(self, project_id: str, key: str) -> ReferenceImport | None: ...
    def add_import(self, batch: ReferenceImport) -> None: ...
    def set_import_results(
        self, import_id: str, results: Sequence[Mapping[str, Any]], duplicates: int
    ) -> None: ...
