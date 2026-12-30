"""SQLAlchemy Core repository of the reference proposals (ADR-0011, ADR-0013)."""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any

from sqlalchemy import Connection, func, insert, select, update

from latex_api.domain.library import ReferenceData
from latex_api.domain.reference_proposals import (
    Candidate,
    ReferenceImport,
    ReferenceProposal,
    ReferenceProposalStatus,
)

from . import tables as t
from .timefmt import from_db, opt_from_db, to_db

_P = t.reference_proposal
_I = t.reference_import
_SELECT = (
    select(
        _P,
        t.project.c.display_name.label("project_name"),
        t.research_session.c.name.label("session_name"),
        t.collection.c.id.label("collection_id"),
        t.collection.c.name.label("collection_name"),
    )
    .outerjoin(t.project, t.project.c.id == _P.c.project_id)
    .outerjoin(t.research_session, t.research_session.c.id == _P.c.session_id)
    .outerjoin(t.proposal_collection, t.proposal_collection.c.proposal_id == _P.c.id)
    .outerjoin(t.collection, t.collection.c.id == t.proposal_collection.c.collection_id)
)


def _to_entity(row: Any) -> ReferenceProposal:
    return ReferenceProposal(
        id=row.id,
        identity=row.identity,
        bibtex=row.bibtex,
        data=ReferenceData(
            citekey=row.citekey,
            entry_type=row.entry_type,
            fields=tuple((str(n), str(v)) for n, v in json.loads(row.fields)),
            doi=row.doi,
            author=row.author,
            title=row.title,
            year=row.year,
        ),
        sources=tuple(json.loads(row.sources)),
        source_url=row.source_url,
        note=row.note,
        client_key=row.client_key,
        client_label=row.client_label,
        status=ReferenceProposalStatus(row.status),
        created_at=from_db(row.created_at),
        decided_at=opt_from_db(row.decided_at),
        reference_id=row.reference_id,
        candidate=Candidate(
            project_id=row.project_id,
            session_id=row.session_id,
            query_id=row.query_id,
            import_id=row.import_id,
            classification=row.classification,
            analysis_level=row.analysis_level,
            summary=row.summary,
            keywords=tuple(json.loads(row.keywords)) if row.keywords else (),
            full_text=row.full_text,
            verification=row.verification,
            retrieved_at=opt_from_db(row.retrieved_at),
            collection_id=row.collection_id,
        ),
        original_bibtex=row.original_bibtex,
        decision_reason=row.decision_reason,
        project_name=row.project_name,
        session_name=row.session_name,
        collection_name=row.collection_name,
    )


def _data_values(data: ReferenceData) -> dict[str, Any]:
    return {
        "citekey": data.citekey,
        "entry_type": data.entry_type,
        "fields": json.dumps([list(f) for f in data.fields], ensure_ascii=False),
        "doi": data.doi,
        "title": data.title,
        "author": data.author,
        "year": data.year,
    }


def _import(row: Any) -> ReferenceImport:
    return ReferenceImport(
        id=row.id,
        project_id=row.project_id,
        session_id=row.session_id,
        query_id=row.query_id,
        idempotency_key=row.idempotency_key,
        request_hash=row.request_hash,
        results=tuple(json.loads(row.results)),
        duplicates=row.duplicates,
        client_label=row.client_label,
        created_at=from_db(row.created_at),
    )


class SqlReferenceProposalRepository:
    def __init__(self, conn: Connection) -> None:
        self._c = conn

    def get(self, proposal_id: str) -> ReferenceProposal | None:
        row = self._c.execute(_SELECT.where(_P.c.id == proposal_id)).first()
        return None if row is None else _to_entity(row)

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
        q = _SELECT
        if status is not None:
            q = q.where(_P.c.status == status.value)
        for column, value in (
            (_P.c.client_key, client_key),
            (_P.c.project_id, project_id),
            (_P.c.session_id, session_id),
            (_P.c.import_id, import_id),
        ):
            if value is not None:
                q = q.where(column == value)
        rows = self._c.execute(q.order_by(_P.c.created_at.desc(), _P.c.id).limit(limit))
        return [_to_entity(r) for r in rows]

    def find_by_identity(
        self, identity: str, status: ReferenceProposalStatus
    ) -> ReferenceProposal | None:
        q = _SELECT.where(_P.c.identity == identity, _P.c.status == status.value).limit(1)
        row = self._c.execute(q).first()
        return None if row is None else _to_entity(row)

    def pending_count(self) -> int:
        q = select(func.count()).select_from(_P).where(_P.c.status == "pending")
        return int(self._c.execute(q).scalar_one())

    def add(self, proposal: ReferenceProposal) -> None:
        c = proposal.candidate
        self._c.execute(
            insert(_P).values(
                id=proposal.id,
                identity=proposal.identity,
                bibtex=proposal.bibtex,
                **_data_values(proposal.data),
                sources=json.dumps(list(proposal.sources)),
                source_url=proposal.source_url,
                note=proposal.note,
                client_key=proposal.client_key,
                client_label=proposal.client_label,
                status=proposal.status.value,
                created_at=to_db(proposal.created_at),
                project_id=c.project_id,
                session_id=c.session_id,
                query_id=c.query_id,
                import_id=c.import_id,
                classification=c.classification,
                analysis_level=c.analysis_level,
                summary=c.summary,
                keywords=json.dumps(list(c.keywords), ensure_ascii=False) if c.keywords else None,
                full_text=c.full_text,
                verification=c.verification,
                retrieved_at=None if c.retrieved_at is None else to_db(c.retrieved_at),
            )
        )
        if c.collection_id is not None:
            self._c.execute(
                insert(t.proposal_collection).values(
                    proposal_id=proposal.id, collection_id=c.collection_id
                )
            )

    def correct(
        self, proposal_id: str, *, identity: str, bibtex: str, data: ReferenceData, original: str
    ) -> None:
        self._c.execute(
            update(_P)
            .where(_P.c.id == proposal_id)
            .values(
                identity=identity, bibtex=bibtex, original_bibtex=original, **_data_values(data)
            )
        )

    def decide(
        self,
        proposal_id: str,
        status: ReferenceProposalStatus,
        at: datetime,
        *,
        reference_id: str | None = None,
        reason: str | None = None,
    ) -> None:
        self._c.execute(
            update(_P)
            .where(_P.c.id == proposal_id)
            .values(
                status=status.value,
                decided_at=to_db(at),
                reference_id=reference_id,
                decision_reason=reason,
            )
        )

    # -- imports ---------------------------------------------------------------------------------

    def get_import(self, project_id: str, import_id: str) -> ReferenceImport | None:
        q = select(_I).where(_I.c.id == import_id, _I.c.project_id == project_id)
        row = self._c.execute(q).first()
        return None if row is None else _import(row)

    def find_import_by_key(self, project_id: str, key: str) -> ReferenceImport | None:
        q = select(_I).where(_I.c.project_id == project_id, _I.c.idempotency_key == key)
        row = self._c.execute(q).first()
        return None if row is None else _import(row)

    def add_import(self, batch: ReferenceImport) -> None:
        self._c.execute(
            insert(_I).values(
                id=batch.id,
                project_id=batch.project_id,
                session_id=batch.session_id,
                query_id=batch.query_id,
                idempotency_key=batch.idempotency_key,
                request_hash=batch.request_hash,
                results=json.dumps(list(batch.results), ensure_ascii=False),
                duplicates=batch.duplicates,
                client_label=batch.client_label,
                created_at=to_db(batch.created_at),
            )
        )

    def set_import_results(
        self, import_id: str, results: Sequence[Mapping[str, Any]], duplicates: int
    ) -> None:
        self._c.execute(
            update(_I)
            .where(_I.c.id == import_id)
            .values(results=json.dumps(list(results), ensure_ascii=False), duplicates=duplicates)
        )
