"""Patch proposals and project activity DTOs (FR-18, M10-02/03; CLI_MCP §3 "Patch process").

Flow: an agent (the ``latexws-mcp`` adapter started with ``--allow-propose``) ``POST …/proposals``
(``Idempotency-Key`` required) with a unified diff of one existing UTF-8 text file computed
against its **LF-normalized** text (the ``text`` of ``GET …/document``) and that file's
``diskHash`` as ``baseHash``. A human reviews and approves the exact ``digest``/``baseHash`` in the
web UI or the CLI (``POST …/approve``; callers declaring ``X-Latexws-Client: mcp`` are refused).
The same client that proposed (same ``X-Latexws-Client-Id``) then applies it with the approved
digest (``POST …/apply``). The file keeps its EOL style and BOM. Client identity is
self-declared: these checks keep honest clients on the intended path, they are not a security
boundary (see ADR-0006).

``digest`` = lowercase hex SHA-256 of::

    b"latexws-patch-v1\\0"
    || u64be(len(projectId)) || projectId
    || u64be(len(path))      || path
    || u64be(len(baseHash))  || baseHash
    || u64be(len(diff))      || diff

where each field is UTF-8, ``len`` is its byte length, ``u64be`` is 8-byte big-endian, and
``diff`` is the canonical diff returned as ``unifiedDiff`` (``--- a/<path>``/``+++ b/<path>``
headers, ``@@ -l,n +l,n @@`` hunk headers with explicit counts and no section text, LF line
endings, ``\\ No newline at end of file`` markers kept).

Statuses: ``pending → approved | rejected | expired``; ``approved → applying | expired |
conflict``; ``applying → applied | conflict | interrupted``. TTL 15 minutes from proposal, and
again from approval. ``unifiedDiff`` is ``null`` once purged (rejected/expired proposals).
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import Field

from ._base import CamelModel, CamelRequest
from .api import ClientKind

ProposalStatus = Literal[
    "pending", "approved", "rejected", "expired", "applying", "applied", "conflict", "interrupted"
]
Sha256 = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$", description="SHA-256 hex")]
RelPath = Annotated[str, Field(min_length=1, max_length=1024)]

MAX_PATCH_BYTES = 64 * 1024
MAX_PATCH_LINES = 2000


class ProposalCreateRequest(CamelRequest):
    path: RelPath
    base_hash: Sha256 = Field(description="diskHash of the file the diff was computed against")
    unified_diff: str = Field(
        min_length=1,
        description=(
            "Unified diff of `path` against its LF-normalized text: at most 64 KiB and 2000 "
            "lines, exact hunks (no fuzz), no rename/mode change/binary/create/delete."
        ),
    )


class ProposalApproveRequest(CamelRequest):
    digest: Sha256 = Field(description="The proposal's `digest` the reviewer saw")
    base_hash: Sha256


class ProposalApplyRequest(CamelRequest):
    digest: Sha256 = Field(description="The approved proposal's `digest`")


class ProposalSummary(CamelModel):
    id: str
    project_id: str
    path: str
    base_hash: str
    digest: str
    status: ProposalStatus
    proposer_kind: ClientKind | None = Field(description="Self-declared kind of the proposer")
    proposer_label: str | None
    additions: int | None = Field(description="Added lines; null once the content is purged")
    deletions: int | None
    created_at: datetime
    expires_at: datetime = Field(description="Deadline for approval (pending) or apply (approved)")
    approved_by_kind: ClientKind | None = None
    approved_by_label: str | None = None
    approved_at: datetime | None = None
    applied_at: datetime | None = None
    result_hash: str | None = Field(
        default=None, description="Expected (applying) or actual (applied) diskHash after apply"
    )


class Proposal(ProposalSummary):
    unified_diff: str | None = Field(
        description="Canonical diff (the digest input); null once purged (rejected/expired)"
    )


class ProposalList(CamelModel):
    """Newest first. Callers declaring ``mcp`` see only their own client's proposals."""

    items: list[ProposalSummary]
    next_cursor: str | None = None


# --- activity ----------------------------------------------------------------------------


class ActivityEvent(CamelModel):
    """One audit row (metadata only: never document content)."""

    id: int
    action: str
    outcome: str
    client_kind: ClientKind | None = Field(description="Self-declared caller; null for system")
    client_label: str | None
    request_id: str
    metadata: dict[str, Any]
    created_at: datetime


class ActivityList(CamelModel):
    items: list[ActivityEvent]
    next_cursor: str | None = None


# --- events --------------------------------------------------------------------------


class ProposalChangedData(CamelModel):
    """``proposal.changed`` payload, sent on every transition (never diff content)."""

    id: str
    status: ProposalStatus
    path: str
