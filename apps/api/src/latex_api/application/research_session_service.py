"""Research sessions (ADR-0013): the record of what was searched for a project.

Open to agents: a session is a log, and nothing in it reaches the library or a project file. Every
creation takes an idempotency key scoped to the project (or session), not to the client, because an
agent gets a new client id each time its process restarts.
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass, replace
from typing import Any

from latex_api.domain.errors import Conflict, InvalidInput, NotFound
from latex_api.domain.ports import Clock, UnitOfWork, UnitOfWorkFactory
from latex_api.domain.research_sessions import ResearchQuery, ResearchSession, SessionStatus

from .context import CallContext
from .guard import Guard
from .idempotency import check_replay, request_hash
from .pending_edits import load_project


@dataclass(frozen=True, slots=True)
class NewSession:
    name: str
    objective: str = ""
    databases: tuple[str, ...] = ()
    year_from: int | None = None
    year_to: int | None = None
    inclusion_criteria: str = ""
    exclusion_criteria: str = ""
    status: SessionStatus = SessionStatus.RUNNING


@dataclass(frozen=True, slots=True)
class NewQuery:
    database: str
    query: str
    filters: str = ""
    platform_total: int | None = None
    examined: int = 0
    note: str = ""


def load_session(uow: UnitOfWork, project_id: str, session_id: str) -> ResearchSession:
    session = uow.research_sessions.get(project_id, session_id)
    if session is None:
        raise NotFound("Research session not found", code="RESEARCH_SESSION_NOT_FOUND")
    return session


def require_open(session: ResearchSession) -> None:
    if session.status.closed:
        raise Conflict(
            f"The research session is {session.status.value}; set it to running to continue it",
            code="RESEARCH_SESSION_CLOSED",
        )


class ResearchSessionService:
    def __init__(self, *, uow_factory: UnitOfWorkFactory, clock: Clock, guard: Guard) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._guard = guard

    def list(self, ctx: CallContext, project_id: str) -> Sequence[ResearchSession]:
        with self._uow() as uow:
            load_project(uow, project_id)
            return uow.research_sessions.list(project_id)

    def get(
        self, ctx: CallContext, project_id: str, session_id: str
    ) -> tuple[ResearchSession, Sequence[ResearchQuery]]:
        with self._uow() as uow:
            session = load_session(uow, project_id, session_id)
            return session, uow.research_sessions.queries(session_id)

    def create(
        self, ctx: CallContext, project_id: str, key: str, new: NewSession
    ) -> ResearchSession:
        client = self._guard.client(ctx)
        if new.year_from is not None and new.year_to is not None and new.year_from > new.year_to:
            raise InvalidInput("The period ends before it starts", code="RESEARCH_PERIOD_INVALID")
        digest = request_hash(asdict(new))
        now = self._clock.now()
        with self._uow(write=True) as uow:
            load_project(uow, project_id)
            known = uow.research_sessions.find_by_key(project_id, key)
            if known is not None:
                check_replay(known.request_hash, digest)
                return known
            session = ResearchSession(
                id=str(uuid.uuid4()),
                project_id=project_id,
                **{f: getattr(new, f) for f in new.__slots__},
                notes="",
                client_label=client.label,
                idempotency_key=key,
                request_hash=digest,
                revision=1,
                created_at=now,
                updated_at=now,
            )
            uow.research_sessions.add(session)
            self._record(uow, ctx, "research.session.create", session)
            uow.commit()
        return session

    def update(
        self,
        ctx: CallContext,
        project_id: str,
        session_id: str,
        changes: Mapping[str, Any],
        expected_revision: int | None = None,
    ) -> ResearchSession:
        now = self._clock.now()
        with self._uow(write=True) as uow:
            current = load_session(uow, project_id, session_id)
            if expected_revision is not None and expected_revision != current.revision:
                raise Conflict(
                    "The research session has changed since it was read",
                    code="RESEARCH_SESSION_STALE",
                    extensions={"currentRevision": current.revision},
                )
            updated = replace(current, **changes)
            if updated == current:
                return current
            finished = (current.finished_at or now) if updated.status.closed else None
            updated = replace(
                updated, revision=current.revision + 1, updated_at=now, finished_at=finished
            )
            uow.research_sessions.save(updated)
            self._record(uow, ctx, "research.session.update", updated)
            uow.commit()
        return updated

    def record_query(
        self, ctx: CallContext, project_id: str, session_id: str, key: str, new: NewQuery
    ) -> ResearchQuery:
        digest = request_hash(asdict(new))
        now = self._clock.now()
        with self._uow(write=True) as uow:
            session = load_session(uow, project_id, session_id)
            known = uow.research_sessions.find_query_by_key(session_id, key)
            if known is not None:
                check_replay(known.request_hash, digest)
                return known
            require_open(session)
            query = ResearchQuery(
                id=str(uuid.uuid4()),
                session_id=session_id,
                **asdict(new),
                idempotency_key=key,
                request_hash=digest,
                executed_at=now,
            )
            uow.research_sessions.add_query(query)
            uow.research_sessions.save(
                replace(session, revision=session.revision + 1, updated_at=now)
            )
            self._record(uow, ctx, "research.query.record", session)
            uow.commit()
        return query

    def _record(
        self, uow: UnitOfWork, ctx: CallContext, action: str, session: ResearchSession
    ) -> None:
        self._guard.record(
            uow,
            ctx,
            action=action,
            project_id=session.project_id,
            metadata={"sessionId": session.id, "status": session.status.value},
        )
