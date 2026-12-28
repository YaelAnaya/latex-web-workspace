"""SQLAlchemy Core repository of the reference proposals (ADR-0011)."""

from __future__ import annotations

import json
from collections.abc import Sequence
from datetime import datetime
from typing import Any

from sqlalchemy import Connection, func, insert, select, update

from latex_api.domain.library import ReferenceData
from latex_api.domain.reference_proposals import ReferenceProposal, ReferenceProposalStatus

from . import tables as t
from .timefmt import from_db, opt_from_db, to_db

_P = t.reference_proposal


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
    )


class SqlReferenceProposalRepository:
    def __init__(self, conn: Connection) -> None:
        self._c = conn

    def get(self, proposal_id: str) -> ReferenceProposal | None:
        row = self._c.execute(select(_P).where(_P.c.id == proposal_id)).first()
        return None if row is None else _to_entity(row)

    def list(
        self, *, status: ReferenceProposalStatus | None, client_key: str | None, limit: int
    ) -> Sequence[ReferenceProposal]:
        q = select(_P)
        if status is not None:
            q = q.where(_P.c.status == status.value)
        if client_key is not None:
            q = q.where(_P.c.client_key == client_key)
        rows = self._c.execute(q.order_by(_P.c.created_at.desc(), _P.c.id).limit(limit))
        return [_to_entity(r) for r in rows]

    def find_by_identity(
        self, identity: str, status: ReferenceProposalStatus
    ) -> ReferenceProposal | None:
        q = select(_P).where(_P.c.identity == identity, _P.c.status == status.value).limit(1)
        row = self._c.execute(q).first()
        return None if row is None else _to_entity(row)

    def pending_count(self) -> int:
        q = select(func.count()).select_from(_P).where(_P.c.status == "pending")
        return int(self._c.execute(q).scalar_one())

    def add(self, proposal: ReferenceProposal) -> None:
        d = proposal.data
        self._c.execute(
            insert(_P).values(
                id=proposal.id,
                identity=proposal.identity,
                bibtex=proposal.bibtex,
                citekey=d.citekey,
                entry_type=d.entry_type,
                fields=json.dumps([list(f) for f in d.fields], ensure_ascii=False),
                doi=d.doi,
                title=d.title,
                author=d.author,
                year=d.year,
                sources=json.dumps(list(proposal.sources)),
                source_url=proposal.source_url,
                note=proposal.note,
                client_key=proposal.client_key,
                client_label=proposal.client_label,
                status=proposal.status.value,
                created_at=to_db(proposal.created_at),
            )
        )

    def decide(
        self,
        proposal_id: str,
        status: ReferenceProposalStatus,
        at: datetime,
        *,
        reference_id: str | None = None,
    ) -> None:
        self._c.execute(
            update(_P)
            .where(_P.c.id == proposal_id)
            .values(status=status.value, decided_at=to_db(at), reference_id=reference_id)
        )
