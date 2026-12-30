"""Research sessions (ADR-0013): what was searched for a project, where and with what result.

A session keeps the queries exactly as they were run, so a search can be resumed without repeating
it and described in a methodology. It holds no reference: candidates are reference proposals that
name the session they came from.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime
from enum import StrEnum
from typing import Protocol


class SessionStatus(StrEnum):
    DRAFT = "draft"
    RUNNING = "running"
    PAUSED = "paused"
    COMPLETED = "completed"
    CANCELLED = "cancelled"

    @property
    def closed(self) -> bool:
        return self in (SessionStatus.COMPLETED, SessionStatus.CANCELLED)


@dataclass(frozen=True, slots=True)
class SessionCounts:
    queries: int = 0
    examined: int = 0
    candidates: int = 0
    duplicates: int = 0
    pending: int = 0
    accepted: int = 0
    rejected: int = 0


@dataclass(frozen=True, slots=True)
class ResearchSession:
    id: str
    project_id: str
    name: str
    objective: str
    status: SessionStatus
    databases: tuple[str, ...]
    year_from: int | None
    year_to: int | None
    inclusion_criteria: str
    exclusion_criteria: str
    notes: str
    client_label: str | None
    idempotency_key: str
    request_hash: str
    revision: int
    created_at: datetime
    updated_at: datetime
    finished_at: datetime | None = None
    counts: SessionCounts = field(default_factory=SessionCounts)


@dataclass(frozen=True, slots=True)
class ResearchQuery:
    id: str
    session_id: str
    database: str
    query: str
    filters: str
    platform_total: int | None
    examined: int
    note: str
    idempotency_key: str
    request_hash: str
    executed_at: datetime


class ResearchSessionRepository(Protocol):
    def get(self, project_id: str, session_id: str) -> ResearchSession | None: ...
    def find_by_key(self, project_id: str, key: str) -> ResearchSession | None: ...
    def list(self, project_id: str) -> Sequence[ResearchSession]:
        """Last updated first."""
        ...

    def add(self, session: ResearchSession) -> None: ...
    def save(self, session: ResearchSession) -> None: ...
    def queries(self, session_id: str) -> Sequence[ResearchQuery]:
        """Oldest first."""
        ...

    def find_query_by_key(self, session_id: str, key: str) -> ResearchQuery | None: ...
    def add_query(self, query: ResearchQuery) -> None: ...
