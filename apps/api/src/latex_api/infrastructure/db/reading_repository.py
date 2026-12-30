"""SQLAlchemy Core repositories of annotations (ADR-0017) and findings (ADR-0018)."""

from __future__ import annotations

import json
from collections.abc import Sequence
from datetime import datetime
from typing import Any

from sqlalchemy import Connection, delete, func, insert, select, update

from latex_api.domain.annotations import Annotation
from latex_api.domain.findings import Finding, FindingKind, FindingStatus, ResearchTotals

from . import tables as t
from .timefmt import from_db, to_db

_A = t.reference_annotation
_F = t.research_finding
_E = t.gap_evidence
_S = t.research_session


def _annotation(row: Any) -> Annotation:
    values = dict(row._mapping)
    values["created_at"] = from_db(row.created_at)
    values["updated_at"] = from_db(row.updated_at)
    return Annotation(**values)


def _annotation_values(a: Annotation) -> dict[str, Any]:
    values = {f: getattr(a, f) for f in a.__slots__}
    return {**values, "created_at": to_db(a.created_at), "updated_at": to_db(a.updated_at)}


class SqlAnnotationRepository:
    def __init__(self, conn: Connection) -> None:
        self._c = conn

    def list(self, reference_id: str) -> Sequence[Annotation]:
        rows = self._c.execute(
            select(_A)
            .where(_A.c.reference_id == reference_id)
            .order_by(_A.c.page, _A.c.created_at, _A.c.id)
        )
        return [_annotation(r) for r in rows]

    def get(self, annotation_id: str) -> Annotation | None:
        row = self._c.execute(select(_A).where(_A.c.id == annotation_id)).one_or_none()
        return _annotation(row) if row else None

    def add(self, annotation: Annotation) -> None:
        self._c.execute(insert(_A).values(_annotation_values(annotation)))

    def save(self, annotation: Annotation) -> None:
        self._c.execute(
            update(_A).where(_A.c.id == annotation.id).values(_annotation_values(annotation))
        )

    def delete(self, annotation_id: str) -> None:
        self._c.execute(delete(_A).where(_A.c.id == annotation_id))


class SqlFindingRepository:
    def __init__(self, conn: Connection) -> None:
        self._c = conn

    def _find(self, *where: Any) -> list[Finding]:
        rows = self._c.execute(
            select(_F, t.reference.c.citekey)
            .select_from(_F.outerjoin(t.reference, t.reference.c.id == _F.c.reference_id))
            .where(*where)
            .order_by(_F.c.created_at, _F.c.id)
        ).all()
        # By project and not by id: a long list would exceed SQLite's bound parameters.
        projects = {r.project_id for r in rows}
        links: dict[str, list[str]] = {}
        for link in self._c.execute(
            select(_E)
            .join(_F, _F.c.id == _E.c.gap_id)
            .where(_F.c.project_id.in_(projects))
            .order_by(_E.c.evidence_id)
        ):
            links.setdefault(link.gap_id, []).append(link.evidence_id)
        return [
            Finding(
                id=r.id,
                project_id=r.project_id,
                kind=FindingKind(r.kind),
                statement=r.statement,
                content_hash=r.content_hash,
                created_at=from_db(r.created_at),
                status=FindingStatus(r.status),
                reference_id=r.reference_id,
                dimension=r.dimension,
                quote=r.quote,
                locator=r.locator,
                coverage=r.coverage,
                sections=json.loads(r.sections),
                counter_search=r.counter_search,
                evidence_ids=tuple(links.get(r.id, ())),
                client_label=r.client_label,
                decided_at=from_db(r.decided_at) if r.decided_at else None,
                citekey=r.citekey,
            )
            for r in rows
        ]

    def list(self, project_id: str) -> Sequence[Finding]:
        return self._find(_F.c.project_id == project_id)

    def get(self, project_id: str, finding_id: str) -> Finding | None:
        return next(iter(self._find(_F.c.project_id == project_id, _F.c.id == finding_id)), None)

    def find_by_hash(self, project_id: str, content_hash: str) -> Finding | None:
        found = self._find(_F.c.project_id == project_id, _F.c.content_hash == content_hash)
        return next(iter(found), None)

    def count(self, project_id: str) -> int:
        q = select(func.count()).select_from(_F).where(_F.c.project_id == project_id)
        return int(self._c.execute(q).scalar_one())

    def totals(self) -> Sequence[ResearchTotals]:
        findings = {
            r.project_id: (int(r.total), int(r.pending))
            for r in self._c.execute(
                select(
                    _F.c.project_id,
                    func.count().label("total"),
                    func.count()
                    .filter(_F.c.status == FindingStatus.PENDING.value)
                    .label("pending"),
                ).group_by(_F.c.project_id)
            )
        }
        sessions = {
            r.project_id: int(r.total)
            for r in self._c.execute(
                select(_S.c.project_id, func.count().label("total")).group_by(_S.c.project_id)
            )
        }
        return [
            ResearchTotals(p, *findings.get(p, (0, 0)), sessions.get(p, 0))
            for p in sorted(findings.keys() | sessions.keys())
        ]

    def add(self, finding: Finding) -> None:
        self._c.execute(
            insert(_F).values(
                id=finding.id,
                project_id=finding.project_id,
                reference_id=finding.reference_id,
                kind=finding.kind.value,
                dimension=finding.dimension,
                statement=finding.statement,
                quote=finding.quote,
                locator=finding.locator,
                coverage=finding.coverage,
                sections=json.dumps(dict(finding.sections), ensure_ascii=False),
                counter_search=finding.counter_search,
                status=finding.status.value,
                client_label=finding.client_label,
                content_hash=finding.content_hash,
                created_at=to_db(finding.created_at),
            )
        )
        if finding.evidence_ids:
            self._c.execute(
                insert(_E), [{"gap_id": finding.id, "evidence_id": e} for e in finding.evidence_ids]
            )

    def decide(self, finding_id: str, status: FindingStatus, at: datetime | None) -> None:
        self._c.execute(
            update(_F)
            .where(_F.c.id == finding_id)
            .values(status=status.value, decided_at=to_db(at) if at else None)
        )
