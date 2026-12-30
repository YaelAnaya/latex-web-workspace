"""Reference proposals (ADR-0011, ADR-0013): an agent suggests, a person decides.

Creating a proposal is open to every client because it changes nothing but the tray. Correcting,
accepting and rejecting are human-only (``HUMAN_REQUIRED``). In the tray an agent sees only the
proposals it made; the candidates of a project are open to whoever works on that project, so that
a search can be resumed by another process.

Whether an article is already in the library is asked again when it is accepted: the preview may
be old by then.
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass, replace
from datetime import datetime
from typing import Any

from latex_api.domain.errors import Conflict, DomainError, InvalidInput, NotFound, RateLimited
from latex_api.domain.library import Reference, ReferenceData
from latex_api.domain.organisation import OrganiseChanges
from latex_api.domain.ports import Clock, UnitOfWork, UnitOfWorkFactory
from latex_api.domain.reference_proposals import (
    DECISION_BATCH_MAX,
    PENDING_MAX,
    PROPOSAL_BATCH_MAX,
    AcceptResolution,
    Candidate,
    LibraryIndex,
    Match,
    ProposalOutcome,
    ReferenceImport,
    ReferenceProposal,
    ReferenceProposalStatus,
    check_source_url,
    identity_of,
)

from .context import CallContext
from .guard import Guard
from .idempotency import check_replay, request_hash
from .library_service import LibraryService
from .pending_edits import load_project
from .research_session_service import load_session, require_open

LIST_MAX = 500
_SUFFIXES = ("", *"bcdefghijklmnopqrstuvwxyz")
_KNOWN = (
    ProposalOutcome.ALREADY_PENDING,
    ProposalOutcome.IN_LIBRARY,
    ProposalOutcome.REJECTED_BEFORE,
)


@dataclass(frozen=True, slots=True)
class ProposalInput:
    bibtex: str
    sources: tuple[str, ...]
    source_url: str | None = None
    note: str | None = None
    candidate: Candidate = Candidate()


@dataclass(frozen=True, slots=True)
class ProposalResult:
    outcome: ProposalOutcome
    data: ReferenceData
    proposal: ReferenceProposal | None = None
    reference_id: str | None = None


@dataclass(frozen=True, slots=True)
class ReviewedProposal:
    proposal: ReferenceProposal
    match: Match | None


@dataclass(frozen=True, slots=True)
class Decision:
    proposal_id: str
    status: ReferenceProposalStatus | None = None
    reference_id: str | None = None
    code: str | None = None


@dataclass(frozen=True, slots=True)
class ImportState:
    batch: ReferenceImport
    #: What a person has decided, by proposal id.
    statuses: Mapping[str, ReferenceProposalStatus]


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

    # -- agents ----------------------------------------------------------------------------------

    def propose(self, ctx: CallContext, items: Sequence[ProposalInput]) -> list[ProposalResult]:
        """All or nothing for malformed entries; a known article is reported, not repeated."""
        self._check_batch(items)
        parsed = [(item, self._parse(item)) for item in items]
        now = self._clock.now()
        with self._uow(write=True) as uow:
            index = LibraryIndex(uow.library.all())
            results = [self._propose_one(uow, ctx, index, i, d, now) for i, d in parsed]
            created = sum(r.outcome is ProposalOutcome.PROPOSED for r in results)
            self._guard.record(
                uow, ctx, action="library.proposal.create", metadata={"created": created}
            )
            uow.commit()
        return results

    def propose_import(
        self,
        ctx: CallContext,
        project_id: str,
        key: str,
        items: Sequence[ProposalInput],
        *,
        session_id: str | None = None,
        query_id: str | None = None,
    ) -> ImportState:
        """Propose what was found for a project. An invalid item is reported and the others go
        on; repeating the call with the same key returns the first result."""
        self._check_batch(items)
        client = self._guard.client(ctx)
        digest = request_hash([session_id, query_id, [asdict(i) for i in items]])
        now = self._clock.now()
        with self._uow(write=True) as uow:
            load_project(uow, project_id)
            known = uow.reference_proposals.find_import_by_key(project_id, key)
            if known is not None:
                check_replay(known.request_hash, digest)
                return self._state(uow, known)
            self._check_origin(uow, project_id, session_id, query_id)
            batch = ReferenceImport(
                id=str(uuid.uuid4()),
                project_id=project_id,
                session_id=session_id,
                query_id=query_id,
                idempotency_key=key,
                request_hash=digest,
                results=(),
                duplicates=0,
                client_label=client.label,
                created_at=now,
            )
            # First, because the proposals name it.
            uow.reference_proposals.add_import(batch)
            index = LibraryIndex(uow.library.all())
            collections = {None, *(c.id for c in uow.organisation.collections())}
            results: list[dict[str, Any]] = []
            for item in items:
                origin = replace(
                    item.candidate,
                    project_id=project_id,
                    session_id=session_id,
                    query_id=query_id,
                    import_id=batch.id,
                )
                try:
                    data = self._parse(item)
                    if item.candidate.collection_id not in collections:
                        raise NotFound("Collection not found", code="COLLECTION_NOT_FOUND")
                except DomainError as exc:
                    results.append({"outcome": ProposalOutcome.INVALID.value, "error": exc.detail})
                    continue
                item = replace(item, candidate=origin)
                result = self._propose_one(uow, ctx, index, item, data, now)
                results.append(self._describe(index, result))
            duplicates = sum(r["outcome"] in _KNOWN for r in results)
            uow.reference_proposals.set_import_results(batch.id, results, duplicates)
            self._guard.record(
                uow,
                ctx,
                action="library.proposal.create",
                project_id=project_id,
                metadata={
                    "importId": batch.id,
                    "created": sum(r["outcome"] == ProposalOutcome.PROPOSED for r in results),
                },
            )
            uow.commit()
            return self._state(uow, replace(batch, results=tuple(results), duplicates=duplicates))

    def get_import(self, ctx: CallContext, project_id: str, import_id: str) -> ImportState:
        with self._uow() as uow:
            batch = uow.reference_proposals.get_import(project_id, import_id)
            if batch is None:
                raise NotFound("Reference import not found", code="REFERENCE_IMPORT_NOT_FOUND")
            return self._state(uow, batch)

    # -- reading ---------------------------------------------------------------------------------

    def list(
        self, ctx: CallContext, status: ReferenceProposalStatus | None
    ) -> Sequence[ReviewedProposal]:
        client = self._guard.client(ctx)
        with self._uow() as uow:
            found = uow.reference_proposals.list(
                status=status, client_key=client.key if client.is_agent else None, limit=LIST_MAX
            )
            return self._review(uow, found)

    def candidates(
        self,
        ctx: CallContext,
        project_id: str,
        *,
        session_id: str | None = None,
        status: ReferenceProposalStatus | None = None,
    ) -> Sequence[ReviewedProposal]:
        with self._uow() as uow:
            load_project(uow, project_id)
            found = uow.reference_proposals.list(
                status=status, project_id=project_id, session_id=session_id, limit=LIST_MAX
            )
            return self._review(uow, found)

    # -- people ----------------------------------------------------------------------------------

    def correct(self, ctx: CallContext, proposal_id: str, bibtex: str) -> ReviewedProposal:
        """Change the entry before deciding. What the agent sent is kept."""
        self._guard.require_human(ctx, action="library.proposal.update")
        data = self._library.parse_entry(bibtex)
        identity = identity_of(data)
        with self._uow(write=True) as uow:
            proposal = self._pending(uow, proposal_id)
            other = uow.reference_proposals.find_by_identity(
                identity, ReferenceProposalStatus.PENDING
            )
            if other is not None and other.id != proposal_id:
                raise Conflict(
                    "Another pending proposal is already that article",
                    code="REFERENCE_PROPOSAL_DUPLICATE",
                )
            uow.reference_proposals.correct(
                proposal_id,
                identity=identity,
                bibtex=bibtex,
                data=data,
                original=proposal.original_bibtex or proposal.bibtex,
            )
            self._guard.record(
                uow, ctx, action="library.proposal.update", metadata={"id": proposal_id}
            )
            uow.commit()
            return self._review(uow, [self._pending(uow, proposal_id)])[0]

    def accept(
        self,
        ctx: CallContext,
        proposal_id: str,
        *,
        resolution: AcceptResolution = AcceptResolution.CREATE,
        reference_id: str | None = None,
        use_in_project: bool = False,
        use_collection: bool = False,
    ) -> ReferenceProposal:
        """Bring the reference to the library and close the proposal, atomically."""
        self._guard.require_human(ctx, action="library.proposal.accept")
        with self._uow(write=True) as uow:
            index = LibraryIndex(uow.library.all())
            affected = self._accept(
                uow,
                ctx,
                index,
                proposal_id,
                resolution,
                reference_id,
                use_in_project,
                use_collection,
            )
            uow.commit()
            decided = self._get(uow, proposal_id)
            reference = uow.library.get(decided.reference_id or "")
        self._library.regenerate(ctx, affected)
        # The key the library gave it may not be the proposed one.
        return decided if reference is None else replace(decided, data=reference.data)

    def reject(
        self, ctx: CallContext, proposal_id: str, reason: str | None = None
    ) -> ReferenceProposal:
        self._guard.require_human(ctx, action="library.proposal.reject")
        with self._uow(write=True) as uow:
            self._reject(uow, ctx, proposal_id, reason)
            uow.commit()
            return self._get(uow, proposal_id)

    def decide(
        self,
        ctx: CallContext,
        proposal_ids: Sequence[str],
        *,
        accept: bool,
        reason: str | None = None,
        use_in_project: bool = False,
        use_collection: bool = False,
    ) -> list[Decision]:
        """Decide several. One that needs its own review (already in the library, or decided
        elsewhere) is left as it is and says why; the rest are decided."""
        action = "library.proposal.accept" if accept else "library.proposal.reject"
        self._guard.require_human(ctx, action=action)
        if not 1 <= len(proposal_ids) <= DECISION_BATCH_MAX:
            raise InvalidInput(
                f"Decide between 1 and {DECISION_BATCH_MAX} proposals", code="BATCH_SIZE_INVALID"
            )
        if len(set(proposal_ids)) != len(proposal_ids):
            raise InvalidInput("proposalIds must be unique", code="BATCH_DUPLICATE_IDS")
        decisions: list[Decision] = []
        affected: list[str] = []
        with self._uow(write=True) as uow:
            index = LibraryIndex(uow.library.all()) if accept else LibraryIndex(())
            for proposal_id in proposal_ids:
                try:
                    if accept:
                        affected += self._accept(
                            uow,
                            ctx,
                            index,
                            proposal_id,
                            AcceptResolution.CREATE,
                            None,
                            use_in_project,
                            use_collection,
                            refuse_similar=True,
                        )
                    else:
                        self._reject(uow, ctx, proposal_id, reason)
                except (Conflict, NotFound) as exc:  # raised before anything is written
                    decisions.append(Decision(proposal_id, code=exc.code))
                    continue
                decided = self._get(uow, proposal_id)
                decisions.append(Decision(proposal_id, decided.status, decided.reference_id))
            uow.commit()
        self._library.regenerate(ctx, affected)
        return decisions

    # -- helpers -------------------------------------------------------------------------------

    @staticmethod
    def _check_batch(items: Sequence[ProposalInput]) -> None:
        if not 1 <= len(items) <= PROPOSAL_BATCH_MAX:
            raise InvalidInput(
                f"Propose between 1 and {PROPOSAL_BATCH_MAX} references", code="BATCH_SIZE_INVALID"
            )

    @staticmethod
    def _check_origin(
        uow: UnitOfWork, project_id: str, session_id: str | None, query_id: str | None
    ) -> None:
        if session_id is not None:
            require_open(load_session(uow, project_id, session_id))
        if query_id is not None:
            queries = uow.research_sessions.queries(session_id) if session_id else ()
            if all(q.id != query_id for q in queries):
                raise NotFound(
                    "The query is not one of this research session", code="RESEARCH_QUERY_NOT_FOUND"
                )

    def _parse(self, item: ProposalInput) -> ReferenceData:
        check_source_url(item.source_url)
        return self._library.parse_entry(item.bibtex)

    def _propose_one(
        self,
        uow: UnitOfWork,
        ctx: CallContext,
        index: LibraryIndex,
        item: ProposalInput,
        data: ReferenceData,
        now: datetime,
    ) -> ProposalResult:
        match = index.match(data)
        if match is not None and match.kind == "same":
            return ProposalResult(ProposalOutcome.IN_LIBRARY, data, reference_id=match.reference.id)
        identity = identity_of(data)
        for status, outcome in (
            (ReferenceProposalStatus.PENDING, ProposalOutcome.ALREADY_PENDING),
            (ReferenceProposalStatus.REJECTED, ProposalOutcome.REJECTED_BEFORE),
        ):
            if uow.reference_proposals.find_by_identity(identity, status) is not None:
                return ProposalResult(outcome, data)
        if uow.reference_proposals.pending_count() >= PENDING_MAX:
            raise RateLimited(
                f"The tray already holds {PENDING_MAX} proposals waiting for a person",
                code="REFERENCE_PROPOSALS_FULL",
            )
        client = self._guard.client(ctx)
        proposal = ReferenceProposal(
            id=str(uuid.uuid4()),
            identity=identity,
            bibtex=item.bibtex,
            data=data,
            sources=item.sources,
            source_url=item.source_url,
            note=item.note,
            client_key=client.key,
            client_label=client.label,
            status=ReferenceProposalStatus.PENDING,
            created_at=now,
            candidate=item.candidate,
        )
        uow.reference_proposals.add(proposal)
        return ProposalResult(ProposalOutcome.PROPOSED, data, proposal)

    @staticmethod
    def _describe(index: LibraryIndex, result: ProposalResult) -> dict[str, Any]:
        d = result.data
        proposal = result.proposal
        match = index.match(d) if proposal is not None else None
        described = {
            "outcome": result.outcome.value,
            "citekey": d.citekey,
            "title": d.title,
            "doi": d.doi,
            "proposalId": proposal.id if proposal else None,
            "referenceId": result.reference_id,
            "similarTo": match.reference.data.citekey if match else None,
        }
        return {k: v for k, v in described.items() if v is not None}

    @staticmethod
    def _state(uow: UnitOfWork, batch: ReferenceImport) -> ImportState:
        made = uow.reference_proposals.list(status=None, import_id=batch.id, limit=LIST_MAX)
        return ImportState(batch, {p.id: p.status for p in made})

    @staticmethod
    def _review(uow: UnitOfWork, proposals: Sequence[ReferenceProposal]) -> list[ReviewedProposal]:
        pending = any(p.status is ReferenceProposalStatus.PENDING for p in proposals)
        index = LibraryIndex(uow.library.all() if pending else ())
        return [
            ReviewedProposal(
                p, index.match(p.data) if p.status is ReferenceProposalStatus.PENDING else None
            )
            for p in proposals
        ]

    def _accept(
        self,
        uow: UnitOfWork,
        ctx: CallContext,
        index: LibraryIndex,
        proposal_id: str,
        resolution: AcceptResolution,
        reference_id: str | None,
        use_in_project: bool,
        use_collection: bool,
        *,
        refuse_similar: bool = False,
    ) -> list[str]:
        """Everything that can fail is checked before the first write. Returns the projects whose
        ``pliego.bib`` has to be regenerated."""
        proposal = self._pending(uow, proposal_id)
        match = index.match(proposal.data)
        now = self._clock.now()
        affected: list[str] = []
        if resolution is AcceptResolution.CREATE:
            if match is not None and (match.kind == "same" or refuse_similar):
                code = "ALREADY_REGISTERED" if match.kind == "same" else "SIMILAR_REGISTERED"
                raise Conflict(
                    f"The article is already in the library as '{match.reference.data.citekey}'",
                    code=f"REFERENCE_{code}",
                    extensions={"existingId": match.reference.id},
                )
            data = self._with_free_key(index, proposal.data)
            reference = Reference(str(uuid.uuid4()), data, now, now)
            uow.library.add(reference)
        else:
            if match is None or match.reference.id != reference_id:
                raise Conflict(
                    "The library has changed since this match was shown; review it again",
                    code="REFERENCE_MATCH_CHANGED",
                )
            reference = match.reference
            if resolution is AcceptResolution.REPLACE:
                # Projects cite the key the library has.
                data = replace(proposal.data, citekey=reference.data.citekey)
                uow.library.replace(reference.id, data, now)
                reference = replace(reference, data=data, updated_at=now)
                affected += uow.library.projects_using([reference.id])
        index.add(reference)
        project_id = proposal.candidate.project_id
        if (
            use_in_project
            and project_id is not None
            and self._library.apply_usage(uow, ctx, project_id, reference, used=True)
        ):
            affected.append(project_id)
        if use_collection and proposal.candidate.collection_id is not None:
            changes = OrganiseChanges(add_collections=(proposal.candidate.collection_id,))
            uow.organisation.organise([reference.id], changes)
        uow.reference_proposals.decide(
            proposal_id, ReferenceProposalStatus.ACCEPTED, now, reference_id=reference.id
        )
        self._guard.record(
            uow,
            ctx,
            action="library.proposal.accept",
            metadata={
                "id": proposal_id,
                "referenceId": reference.id,
                "citekey": reference.data.citekey,
                "resolution": resolution.value,
            },
        )
        return affected

    def _reject(
        self, uow: UnitOfWork, ctx: CallContext, proposal_id: str, reason: str | None
    ) -> None:
        self._pending(uow, proposal_id)
        uow.reference_proposals.decide(
            proposal_id,
            ReferenceProposalStatus.REJECTED,
            self._clock.now(),
            reason=(reason or "").strip() or None,
        )
        self._guard.record(uow, ctx, action="library.proposal.reject", metadata={"id": proposal_id})

    @staticmethod
    def _with_free_key(index: LibraryIndex, data: ReferenceData) -> ReferenceData:
        for suffix in _SUFFIXES:
            candidate = f"{data.citekey}{suffix}"
            if not index.has_key(candidate):
                return replace(data, citekey=candidate)
        raise Conflict(
            f"Every variant of the key '{data.citekey}' is taken", code="REFERENCE_CITEKEY_TAKEN"
        )

    @staticmethod
    def _get(uow: UnitOfWork, proposal_id: str) -> ReferenceProposal:
        proposal = uow.reference_proposals.get(proposal_id)
        if proposal is None:
            raise NotFound("Reference proposal not found", code="REFERENCE_PROPOSAL_NOT_FOUND")
        return proposal

    @classmethod
    def _pending(cls, uow: UnitOfWork, proposal_id: str) -> ReferenceProposal:
        proposal = cls._get(uow, proposal_id)
        if proposal.status is not ReferenceProposalStatus.PENDING:
            raise Conflict(
                f"The proposal was already {proposal.status.value}",
                code="REFERENCE_PROPOSAL_DECIDED",
            )
        return proposal
