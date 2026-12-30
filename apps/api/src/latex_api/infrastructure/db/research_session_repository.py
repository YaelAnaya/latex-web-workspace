"""SQLAlchemy Core repository of the research sessions (ADR-0013)."""

from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Any

from sqlalchemy import Connection, Select, func, insert, select, update

from latex_api.domain.research_sessions import (
    ResearchQuery,
    ResearchSession,
    SessionCounts,
    SessionStatus,
)

from . import tables as t
from .timefmt import from_db, opt_from_db, to_db

_S = t.research_session
_Q = t.research_query
_P = t.reference_proposal
_I = t.reference_import


def _proposals(status: str | None = None) -> Any:
    q = select(func.count()).select_from(_P).where(_P.c.session_id == _S.c.id)
    if status is not None:
        q = q.where(_P.c.status == status)
    return q.correlate(_S).scalar_subquery()


_QUERIES = select(func.count()).where(_Q.c.session_id == _S.c.id).correlate(_S).scalar_subquery()
_EXAMINED = (
    select(func.coalesce(func.sum(_Q.c.examined), 0))
    .where(_Q.c.session_id == _S.c.id)
    .correlate(_S)
    .scalar_subquery()
)
_DUPLICATES = (
    select(func.coalesce(func.sum(_I.c.duplicates), 0))
    .where(_I.c.session_id == _S.c.id)
    .correlate(_S)
    .scalar_subquery()
)
_SELECT: Select[Any] = select(
    _S,
    _QUERIES.label("n_queries"),
    _EXAMINED.label("n_examined"),
    _DUPLICATES.label("n_duplicates"),
    _proposals().label("n_candidates"),
    _proposals("pending").label("n_pending"),
    _proposals("accepted").label("n_accepted"),
    _proposals("rejected").label("n_rejected"),
)


def _session(row: Any) -> ResearchSession:
    return ResearchSession(
        id=row.id,
        project_id=row.project_id,
        name=row.name,
        objective=row.objective,
        status=SessionStatus(row.status),
        databases=tuple(json.loads(row.databases)),
        year_from=row.year_from,
        year_to=row.year_to,
        inclusion_criteria=row.inclusion_criteria,
        exclusion_criteria=row.exclusion_criteria,
        notes=row.notes,
        client_label=row.client_label,
        idempotency_key=row.idempotency_key,
        request_hash=row.request_hash,
        revision=row.revision,
        created_at=from_db(row.created_at),
        updated_at=from_db(row.updated_at),
        finished_at=opt_from_db(row.finished_at),
        counts=SessionCounts(
            queries=row.n_queries,
            examined=row.n_examined,
            candidates=row.n_candidates,
            duplicates=row.n_duplicates,
            pending=row.n_pending,
            accepted=row.n_accepted,
            rejected=row.n_rejected,
        ),
    )


def _query(row: Any) -> ResearchQuery:
    return ResearchQuery(
        id=row.id,
        session_id=row.session_id,
        database=row.database,
        query=row.query,
        filters=row.filters,
        platform_total=row.platform_total,
        examined=row.examined,
        note=row.note,
        idempotency_key=row.idempotency_key,
        request_hash=row.request_hash,
        executed_at=from_db(row.executed_at),
    )


def _editable(session: ResearchSession) -> dict[str, Any]:
    return {
        "name": session.name,
        "objective": session.objective,
        "status": session.status.value,
        "databases": json.dumps(list(session.databases), ensure_ascii=False),
        "inclusion_criteria": session.inclusion_criteria,
        "exclusion_criteria": session.exclusion_criteria,
        "notes": session.notes,
        "revision": session.revision,
        "updated_at": to_db(session.updated_at),
        "finished_at": None if session.finished_at is None else to_db(session.finished_at),
    }


class SqlResearchSessionRepository:
    def __init__(self, conn: Connection) -> None:
        self._c = conn

    def get(self, project_id: str, session_id: str) -> ResearchSession | None:
        q = _SELECT.where(_S.c.id == session_id, _S.c.project_id == project_id)
        row = self._c.execute(q).first()
        return None if row is None else _session(row)

    def find_by_key(self, project_id: str, key: str) -> ResearchSession | None:
        q = _SELECT.where(_S.c.project_id == project_id, _S.c.idempotency_key == key)
        row = self._c.execute(q).first()
        return None if row is None else _session(row)

    def list(self, project_id: str) -> Sequence[ResearchSession]:
        q = _SELECT.where(_S.c.project_id == project_id)
        return [_session(r) for r in self._c.execute(q.order_by(_S.c.updated_at.desc(), _S.c.id))]

    def add(self, session: ResearchSession) -> None:
        self._c.execute(
            insert(_S).values(
                id=session.id,
                project_id=session.project_id,
                year_from=session.year_from,
                year_to=session.year_to,
                client_label=session.client_label,
                idempotency_key=session.idempotency_key,
                request_hash=session.request_hash,
                created_at=to_db(session.created_at),
                **_editable(session),
            )
        )

    def save(self, session: ResearchSession) -> None:
        self._c.execute(update(_S).where(_S.c.id == session.id).values(**_editable(session)))

    def queries(self, session_id: str) -> Sequence[ResearchQuery]:
        q = select(_Q).where(_Q.c.session_id == session_id)
        return [_query(r) for r in self._c.execute(q.order_by(_Q.c.executed_at, _Q.c.id))]

    def find_query_by_key(self, session_id: str, key: str) -> ResearchQuery | None:
        q = select(_Q).where(_Q.c.session_id == session_id, _Q.c.idempotency_key == key)
        row = self._c.execute(q).first()
        return None if row is None else _query(row)

    def add_query(self, query: ResearchQuery) -> None:
        self._c.execute(
            insert(_Q).values(
                id=query.id,
                session_id=query.session_id,
                database=query.database,
                query=query.query,
                filters=query.filters,
                platform_total=query.platform_total,
                examined=query.examined,
                note=query.note,
                idempotency_key=query.idempotency_key,
                request_hash=query.request_hash,
                executed_at=to_db(query.executed_at),
            )
        )
