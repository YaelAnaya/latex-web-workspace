"""Editor lease, recovery drafts and UI session (TRD §3, FR-12). Pure: no I/O.

* **Lease**: one browser tab edits a project at a time. Generation UUID, heartbeat every 10 s,
  expiry 30 s, known dirty paths. Taking over an active lease needs an explicit flag. The lease
  does not replace CAS on writes.
* **Draft**: non-authoritative copy of an unsaved buffer per (project, path), ordered by
  ``(editor generation, buffer version)``. Deleted only for the same generation and a version
  at least as new.
* **Session**: tabs, active file, layout and viewer state.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Protocol

from .files import Eol

LEASE_TTL = timedelta(seconds=30)
LEASE_HEARTBEAT_SECONDS = 10
MAX_DIRTY_PATHS = 500

MAX_DRAFT_BYTES = 5 * 1024 * 1024
MAX_PROJECT_DRAFT_BYTES = 50 * 1024 * 1024
MAX_DRAFTS_PER_PROJECT = 500

MAX_TABS = 100
MAX_SESSION_JSON_BYTES = 16 * 1024


@dataclass(frozen=True, slots=True)
class EditorLease:
    project_id: str
    generation: str
    principal_id: str
    expires_at: datetime
    dirty_paths: tuple[str, ...] = ()

    def is_active(self, now: datetime) -> bool:
        return now < self.expires_at


@dataclass(frozen=True, slots=True)
class Draft:
    project_id: str
    path: str
    base_hash: str | None
    content: str
    eol: Eol
    bom: bool
    generation: str
    buffer_version: int
    updated_at: datetime


@dataclass(frozen=True, slots=True)
class DraftInfo:
    """Draft metadata without the content."""

    path: str
    base_hash: str | None
    eol: Eol
    bom: bool
    generation: str
    buffer_version: int
    updated_at: datetime
    size_bytes: int


@dataclass(frozen=True, slots=True)
class SessionTab:
    path: str
    cursor_line: int
    cursor_character: int
    scroll_top: float


@dataclass(frozen=True, slots=True)
class SessionState:
    active_path: str | None
    tabs: tuple[SessionTab, ...] = ()
    layout: Mapping[str, Any] = field(default_factory=dict)
    viewer: Mapping[str, Any] = field(default_factory=dict)
    updated_at: datetime | None = None


class LeaseRepository(Protocol):
    def get(self, project_id: str) -> EditorLease | None: ...
    def put(self, lease: EditorLease) -> None: ...
    def delete(self, project_id: str) -> bool: ...
    def active_project_ids(self, now: datetime) -> Sequence[str]: ...


class DraftRepository(Protocol):
    def get(self, project_id: str, path: str) -> Draft | None: ...
    def list(self, project_id: str) -> Sequence[DraftInfo]: ...
    def paths(self, project_id: str) -> Sequence[str]: ...
    def put(self, draft: Draft) -> None: ...
    def delete(self, project_id: str, path: str) -> bool: ...
    def usage(self, project_id: str, *, excluding_path: str) -> tuple[int, int]:
        """``(count, total UTF-8 bytes)`` of the project's drafts except ``excluding_path``."""
        ...


class SessionRepository(Protocol):
    def get(self, project_id: str) -> SessionState | None: ...
    def put(self, project_id: str, state: SessionState) -> None: ...
