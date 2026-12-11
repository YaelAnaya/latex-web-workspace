"""Patch proposals: entity, state machine, digest and repository ports (FR-18, M10-02).

Pure: no I/O. Must not import FastAPI, Starlette, SQLAlchemy, HTTPX or subprocess.

State machine (every transition is a compare-and-swap on ``status``)::

    pending  ──approve──▶ approved ──apply (CAS)──▶ applying ──▶ applied
       │                     │                          ├──────▶ conflict
       ├──reject──▶ rejected │                          └──────▶ interrupted (restart, ambiguous)
       └──TTL────▶ expired ◀─┘ TTL
                             └──disk hash ≠ baseHash──▶ conflict

Terminal: ``rejected``, ``expired``, ``applied``, ``conflict``, ``interrupted``. Nothing is ever
re-run automatically. ``rejected``/``expired`` proposals have their patch text purged at the
transition (``patch_text = ''``); the digest, hashes and metadata are kept.

**Digest** (``patchDigest``): lowercase hex SHA-256 over the canonical byte string::

    b"latexws-patch-v1\\0"
    || u64be(len(projectId)) || projectId    (lowercase UUID, UTF-8)
    || u64be(len(path))      || path         (validated project-relative path, UTF-8)
    || u64be(len(baseHash))  || baseHash     (64 lowercase hex chars, ASCII)
    || u64be(len(diff))      || diff         (canonical unified diff, UTF-8)

``len`` is the byte length of the UTF-8 encoding, ``u64be`` an 8-byte big-endian unsigned
integer, and ``diff`` the canonical form of :mod:`latex_api.domain.proposals_diff` (LF line
endings, explicit hunk counts, no section headings). Length prefixes make the encoding
injective, so no two different ``(project, path, base, diff)`` tuples share a digest preimage.
"""

from __future__ import annotations

import hashlib
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from enum import StrEnum
from typing import Any, Protocol

PROPOSAL_TTL = timedelta(minutes=15)
DIGEST_DOMAIN = b"latexws-patch-v1\x00"


class ProposalStatus(StrEnum):
    PENDING = "pending"
    APPROVED = "approved"
    REJECTED = "rejected"
    EXPIRED = "expired"
    APPLYING = "applying"
    APPLIED = "applied"
    CONFLICT = "conflict"
    INTERRUPTED = "interrupted"


S = ProposalStatus
TRANSITIONS: Mapping[ProposalStatus, frozenset[ProposalStatus]] = {
    S.PENDING: frozenset({S.APPROVED, S.REJECTED, S.EXPIRED}),
    S.APPROVED: frozenset({S.APPLYING, S.EXPIRED, S.CONFLICT}),
    S.APPLYING: frozenset({S.APPLIED, S.CONFLICT, S.INTERRUPTED}),
}
PURGED_ON: frozenset[ProposalStatus] = frozenset({S.REJECTED, S.EXPIRED})
EXPIRABLE: frozenset[ProposalStatus] = frozenset({S.PENDING, S.APPROVED})


def can_transition(source: ProposalStatus, target: ProposalStatus) -> bool:
    return target in TRANSITIONS.get(source, frozenset())


def proposal_digest(project_id: str, path: str, base_hash: str, canonical_diff: str) -> str:
    """See the module docstring for the exact canonical encoding."""
    h = hashlib.sha256(DIGEST_DOMAIN)
    for field in (project_id, path, base_hash, canonical_diff):
        raw = field.encode("utf-8")
        h.update(len(raw).to_bytes(8, "big"))
        h.update(raw)
    return h.hexdigest()


@dataclass(frozen=True, slots=True)
class PatchProposal:
    id: str
    project_id: str
    proposer_client_id: str  # client key of the proposer (see domain.clients)
    path: str
    base_hash: str
    patch_text: str  # canonical diff; "" once purged
    patch_digest: str
    idempotency_key: str
    status: ProposalStatus
    created_at: datetime
    expires_at: datetime
    proposer_kind: str | None = None  # self-declared, for display only
    proposer_label: str | None = None
    approved_by_kind: str | None = None
    approved_by_label: str | None = None
    approved_at: datetime | None = None
    applied_at: datetime | None = None
    result_hash: str | None = None

    @property
    def purged(self) -> bool:
        return self.patch_text == ""

    def is_overdue(self, now: datetime) -> bool:
        return self.status in EXPIRABLE and now >= self.expires_at


class ProposalRepository(Protocol):
    def get(self, project_id: str, proposal_id: str) -> PatchProposal | None: ...
    def find_idempotent(
        self, project_id: str, client_id: str, key: str
    ) -> PatchProposal | None: ...
    def add(self, proposal: PatchProposal) -> None: ...
    def list(
        self,
        project_id: str,
        *,
        client_id: str | None,
        statuses: Sequence[ProposalStatus] | None,
        limit: int,
        after: tuple[datetime, str] | None,
    ) -> Sequence[PatchProposal]:
        """Newest first; ``after`` is the ``(created_at, id)`` of the previous page's last row."""
        ...

    def transition(
        self,
        proposal_id: str,
        *,
        source: ProposalStatus,
        target: ProposalStatus,
        fields: Mapping[str, Any] | None = None,
    ) -> bool:
        """CAS ``source → target`` (purging content for rejected/expired). True if applied."""
        ...

    def overdue(self, project_id: str | None, now: datetime) -> Sequence[PatchProposal]: ...
    def with_status(self, status: ProposalStatus) -> Sequence[PatchProposal]: ...


# --- activity (audit metadata, GET …/activity) -------------------------------------


@dataclass(frozen=True, slots=True)
class ActivityRecord:
    id: int
    action: str
    outcome: str
    client_kind: str | None
    client_label: str | None
    request_id: str
    metadata: Mapping[str, Any]
    created_at: datetime


class ActivityRepository(Protocol):
    def list(
        self, project_id: str, *, limit: int, before_id: int | None
    ) -> Sequence[ActivityRecord]:
        """Audit rows of a project, newest first (``id < before_id`` when given)."""
        ...
