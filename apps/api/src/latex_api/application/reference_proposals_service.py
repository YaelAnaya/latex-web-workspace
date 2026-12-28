"""Reference proposals (ADR-0011): an agent suggests, a person decides.

Creating a proposal is open to every client because it changes nothing but the tray. Accepting and
rejecting are human-only (``HUMAN_REQUIRED``). An agent sees only the proposals it made.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass, replace

from latex_api.domain.errors import Conflict, InvalidInput, NotFound, RateLimited
from latex_api.domain.library import Reference, ReferenceData
from latex_api.domain.ports import Clock, UnitOfWork, UnitOfWorkFactory
from latex_api.domain.reference_proposals import (
    PENDING_MAX,
    PROPOSAL_BATCH_MAX,
    ProposalOutcome,
    ReferenceProposal,
    ReferenceProposalStatus,
    identity_of,
)

from .context import CallContext
from .guard import Guard
from .library_service import LibraryService

LIST_MAX = 500
_SUFFIXES = ("", *"bcdefghijklmnopqrstuvwxyz")


@dataclass(frozen=True, slots=True)
class ProposalInput:
    bibtex: str
    sources: tuple[str, ...]
    source_url: str | None = None
    note: str | None = None


@dataclass(frozen=True, slots=True)
class ProposalResult:
    outcome: ProposalOutcome
    data: ReferenceData
    proposal: ReferenceProposal | None = None
    reference_id: str | None = None


class ReferenceProposalService:
    def __init__(
        self,
        *,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        guard: Guard,
        library: LibraryService,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._guard = guard
        self._library = library

    def propose(self, ctx: CallContext, items: Sequence[ProposalInput]) -> list[ProposalResult]:
        """All or nothing for malformed entries; a known article is reported, not repeated."""
        client = self._guard.client(ctx)
        if not 1 <= len(items) <= PROPOSAL_BATCH_MAX:
            raise InvalidInput(
                f"Propose between 1 and {PROPOSAL_BATCH_MAX} references", code="BATCH_SIZE_INVALID"
            )
        parsed = [(item, self._library.parse_entry(item.bibtex)) for item in items]
        now = self._clock.now()
        results: list[ProposalResult] = []
        with self._uow(write=True) as uow:
            room = PENDING_MAX - uow.reference_proposals.pending_count()
            for item, data in parsed:
                known = self._known(uow, data)
                if known is not None:
                    results.append(known)
                    continue
                if room <= 0:
                    raise RateLimited(
                        f"The tray already holds {PENDING_MAX} proposals waiting for a person",
                        code="REFERENCE_PROPOSALS_FULL",
                    )
                room -= 1
                proposal = ReferenceProposal(
                    id=str(uuid.uuid4()),
                    identity=identity_of(data),
                    bibtex=item.bibtex,
                    data=data,
                    sources=item.sources,
                    source_url=item.source_url,
                    note=item.note,
                    client_key=client.key,
                    client_label=client.label,
                    status=ReferenceProposalStatus.PENDING,
                    created_at=now,
                )
                uow.reference_proposals.add(proposal)
                results.append(ProposalResult(ProposalOutcome.PROPOSED, data, proposal))
            created = sum(r.outcome is ProposalOutcome.PROPOSED for r in results)
            self._guard.record(
                uow, ctx, action="library.proposal.create", metadata={"created": created}
            )
            uow.commit()
        return results

    def list(
        self, ctx: CallContext, status: ReferenceProposalStatus | None
    ) -> Sequence[ReferenceProposal]:
        client = self._guard.client(ctx)
        with self._uow() as uow:
            return uow.reference_proposals.list(
                status=status, client_key=client.key if client.is_agent else None, limit=LIST_MAX
            )

    def accept(self, ctx: CallContext, proposal_id: str) -> ReferenceProposal:
        """Create the reference under the first free key and close the proposal, atomically."""
        self._guard.require_human(ctx, action="library.proposal.accept")
        now = self._clock.now()
        with self._uow(write=True) as uow:
            proposal = self._pending(uow, proposal_id)
            existing = self._registered(uow, proposal.data)
            if existing is not None:
                raise Conflict(
                    f"The article is already in the library as '{existing.data.citekey}'",
                    code="REFERENCE_ALREADY_REGISTERED",
                    extensions={"existingId": existing.id},
                )
            data = self._with_free_key(uow, proposal.data)
            reference = Reference(str(uuid.uuid4()), data, now, now)
            uow.library.add(reference)
            uow.reference_proposals.decide(
                proposal_id, ReferenceProposalStatus.ACCEPTED, now, reference_id=reference.id
            )
            self._guard.record(
                uow,
                ctx,
                action="library.proposal.accept",
                metadata={"id": proposal_id, "referenceId": reference.id, "citekey": data.citekey},
            )
            uow.commit()
        return replace(
            proposal,
            data=data,
            status=ReferenceProposalStatus.ACCEPTED,
            decided_at=now,
            reference_id=reference.id,
        )

    def reject(self, ctx: CallContext, proposal_id: str) -> ReferenceProposal:
        self._guard.require_human(ctx, action="library.proposal.reject")
        now = self._clock.now()
        with self._uow(write=True) as uow:
            proposal = self._pending(uow, proposal_id)
            uow.reference_proposals.decide(proposal_id, ReferenceProposalStatus.REJECTED, now)
            self._guard.record(
                uow, ctx, action="library.proposal.reject", metadata={"id": proposal_id}
            )
            uow.commit()
        return replace(proposal, status=ReferenceProposalStatus.REJECTED, decided_at=now)

    # -- helpers -------------------------------------------------------------------------------

    def _known(self, uow: UnitOfWork, data: ReferenceData) -> ProposalResult | None:
        existing = self._registered(uow, data)
        if existing is not None:
            return ProposalResult(ProposalOutcome.IN_LIBRARY, data, reference_id=existing.id)
        identity = identity_of(data)
        for status, outcome in (
            (ReferenceProposalStatus.PENDING, ProposalOutcome.ALREADY_PENDING),
            (ReferenceProposalStatus.REJECTED, ProposalOutcome.REJECTED_BEFORE),
        ):
            if uow.reference_proposals.find_by_identity(identity, status) is not None:
                return ProposalResult(outcome, data)
        return None

    @staticmethod
    def _registered(uow: UnitOfWork, data: ReferenceData) -> Reference | None:
        """The library's reference for the same article: same DOI, or same key and title."""
        if data.doi:
            found = uow.library.find_by_dois([data.doi])
            if found:
                return found[0]
        same_key = uow.library.find_by_citekey(data.citekey)
        if same_key is not None and (same_key.data.doi is None or data.doi is None):
            title = identity_of(replace(same_key.data, doi=None))
            if title == identity_of(replace(data, doi=None)):
                return same_key
        return None

    @staticmethod
    def _with_free_key(uow: UnitOfWork, data: ReferenceData) -> ReferenceData:
        for suffix in _SUFFIXES:
            candidate = f"{data.citekey}{suffix}"
            if uow.library.find_by_citekey(candidate) is None:
                return replace(data, citekey=candidate)
        raise Conflict(
            f"Every variant of the key '{data.citekey}' is taken", code="REFERENCE_CITEKEY_TAKEN"
        )

    @staticmethod
    def _pending(uow: UnitOfWork, proposal_id: str) -> ReferenceProposal:
        proposal = uow.reference_proposals.get(proposal_id)
        if proposal is None:
            raise NotFound("Reference proposal not found", code="REFERENCE_PROPOSAL_NOT_FOUND")
        if proposal.status is not ReferenceProposalStatus.PENDING:
            raise Conflict(
                f"The proposal was already {proposal.status.value}",
                code="REFERENCE_PROPOSAL_DECIDED",
            )
        return proposal
