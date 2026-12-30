"""Reviews, evidence and gaps of a project (ADR-0018).

Open to agents to read and to propose; deciding is human-only. The same content proposed again is
the same finding, with whatever was decided about it.
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass, field

from latex_api.domain.errors import Conflict, InvalidInput, NotFound
from latex_api.domain.findings import (
    FINDINGS_MAX,
    Finding,
    FindingKind,
    FindingStatus,
    ResearchTotals,
    check_acceptable,
    check_finding,
)
from latex_api.domain.ports import Clock, UnitOfWork, UnitOfWorkFactory

from .context import CallContext
from .guard import Guard
from .idempotency import request_hash
from .pending_edits import load_project


@dataclass(frozen=True, slots=True)
class NewFinding:
    kind: FindingKind
    statement: str
    citekey: str | None = None
    dimension: str = ""
    quote: str = ""
    locator: str = ""
    coverage: str | None = None
    sections: Mapping[str, str] = field(default_factory=dict)
    counter_search: str = ""
    evidence_ids: tuple[str, ...] = ()


class FindingService:
    def __init__(self, *, uow_factory: UnitOfWorkFactory, clock: Clock, guard: Guard) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._guard = guard

    def totals(self, ctx: CallContext) -> Sequence[ResearchTotals]:
        with self._uow() as uow:
            return uow.findings.totals()

    def list(self, ctx: CallContext, project_id: str) -> Sequence[Finding]:
        with self._uow() as uow:
            load_project(uow, project_id)
            return uow.findings.list(project_id)

    def propose(self, ctx: CallContext, project_id: str, new: NewFinding) -> Finding:
        client = self._guard.client(ctx)
        with self._uow(write=True) as uow:
            load_project(uow, project_id)
            reference = None
            if new.citekey is not None:
                reference = uow.library.find_by_citekey(new.citekey)
                if reference is None:
                    raise NotFound(
                        f"'{new.citekey}' is not in the library", code="REFERENCE_NOT_FOUND"
                    )
            content = asdict(new) | {
                "citekey": reference.id if reference else None,
                "evidence_ids": sorted(set(new.evidence_ids)),
            }
            digest = request_hash(content)
            known = uow.findings.find_by_hash(project_id, digest)
            if known is not None:
                return known
            if uow.findings.count(project_id) >= FINDINGS_MAX:
                raise Conflict(
                    f"The project already has {FINDINGS_MAX} findings", code="FINDINGS_FULL"
                )
            for evidence_id in new.evidence_ids:
                if not self._load(uow, project_id, evidence_id).kind.is_evidence:
                    raise InvalidInput("A gap rests on evidence", code="GAP_EVIDENCE_INVALID")
            finding = Finding(
                id=str(uuid.uuid4()),
                project_id=project_id,
                kind=new.kind,
                statement=new.statement,
                content_hash=digest,
                created_at=self._clock.now(),
                reference_id=reference.id if reference else None,
                dimension=new.dimension,
                quote=new.quote,
                locator=new.locator,
                coverage=new.coverage,
                sections=dict(new.sections),
                counter_search=new.counter_search,
                evidence_ids=tuple(content["evidence_ids"]),
                client_label=client.label,
                citekey=reference.data.citekey if reference else None,
            )
            check_finding(finding)
            uow.findings.add(finding)
            self._record(uow, ctx, "research.finding.propose", finding)
            uow.commit()
        return finding

    def decide(
        self, ctx: CallContext, project_id: str, finding_id: str, status: FindingStatus
    ) -> Finding:
        """Accept, reject, or put back as pending."""
        self._guard.require_human(ctx, action="research.finding.decide", project_id=project_id)
        with self._uow(write=True) as uow:
            finding = self._load(uow, project_id, finding_id)
            if finding.status is status:
                return finding
            if status is FindingStatus.ACCEPTED:
                evidence = [self._load(uow, project_id, e) for e in finding.evidence_ids]
                check_acceptable(finding, evidence)
            at = None if status is FindingStatus.PENDING else self._clock.now()
            uow.findings.decide(finding_id, status, at)
            self._record(uow, ctx, "research.finding.decide", finding, status=status.value)
            uow.commit()
            return self._load(uow, project_id, finding_id)

    @staticmethod
    def _load(uow: UnitOfWork, project_id: str, finding_id: str) -> Finding:
        finding = uow.findings.get(project_id, finding_id)
        if finding is None:
            raise NotFound("Finding not found", code="FINDING_NOT_FOUND")
        return finding

    def _record(
        self, uow: UnitOfWork, ctx: CallContext, action: str, finding: Finding, **extra: str
    ) -> None:
        self._guard.record(
            uow,
            ctx,
            action=action,
            project_id=finding.project_id,
            metadata={"id": finding.id, "kind": finding.kind.value, **extra},
        )
