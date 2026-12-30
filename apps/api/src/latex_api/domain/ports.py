"""Ports implemented by infrastructure adapters."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol, Self

from .annotations import AnnotationRepository
from .builds import BuildRepository
from .editor import DraftRepository, LeaseRepository, SessionRepository
from .findings import FindingRepository
from .library import LibraryRepository
from .organisation import OrganisationRepository
from .projects import Project, ProjectSettings, ProjectStatus
from .proposals import ActivityRepository, ProposalRepository
from .reference_proposals import ReferenceProposalRepository
from .research_sessions import ResearchSessionRepository
from .spaces import Space


class Clock(Protocol):
    def now(self) -> datetime: ...


class ProjectRepository(Protocol):
    def get(self, project_id: str) -> Project | None: ...
    def list(
        self,
        *,
        limit: int,
        after: tuple[datetime, str] | None,
        status: ProjectStatus = ProjectStatus.ALL,
        space_id: str | None = None,
        unassigned: bool = False,
    ) -> Sequence[Project]: ...
    def get_many(self, project_ids: Sequence[str]) -> Sequence[Project]: ...
    def all_root_keys(self) -> Mapping[str, str]: ...  # root_key -> project id
    def add(self, project: Project) -> None: ...
    def update_settings(self, project_id: str, settings: ProjectSettings) -> None: ...
    def set_trusted(self, project_id: str, trusted: bool) -> None: ...
    def delete(self, project_id: str) -> bool: ...
    def set_lifecycle(
        self, project_id: str, *, archived_at: datetime | None, trashed_at: datetime | None
    ) -> None: ...


class SpaceRepository(Protocol):
    def list(self) -> Sequence[Space]: ...
    def get(self, space_id: str) -> Space | None: ...
    def find_by_name(self, name: str) -> Space | None: ...
    def add(self, space: Space) -> None: ...
    def rename(self, space_id: str, name: str, at: datetime) -> None: ...
    def delete(self, space_id: str) -> bool: ...
    def move_project(self, project_id: str, space_id: str | None, at: datetime) -> bool:
        """Put the project in ``space_id`` (replacing any membership) or, with ``None``, in
        no space. Returns False when nothing changed (idempotent)."""
        ...

    def remove_project(self, space_id: str, project_id: str) -> bool:
        """Clear the membership only if the project is in ``space_id``."""
        ...


class AuditRepository(Protocol):
    def add(
        self,
        *,
        client_kind: str | None,
        client_label: str | None,
        project_id: str | None,
        action: str,
        outcome: str,
        request_id: str,
        metadata: Mapping[str, Any],
        at: datetime,
    ) -> None: ...


class UnitOfWork(Protocol):
    projects: ProjectRepository
    spaces: SpaceRepository
    audit: AuditRepository
    builds: BuildRepository
    leases: LeaseRepository
    drafts: DraftRepository
    sessions: SessionRepository
    proposals: ProposalRepository
    activity: ActivityRepository
    library: LibraryRepository
    organisation: OrganisationRepository
    reference_proposals: ReferenceProposalRepository
    research_sessions: ResearchSessionRepository
    annotations: AnnotationRepository
    findings: FindingRepository

    def __enter__(self) -> Self: ...
    def __exit__(self, *exc: object) -> None: ...
    def commit(self) -> None: ...


class UnitOfWorkFactory(Protocol):
    def __call__(self, *, write: bool = False) -> UnitOfWork: ...


class EventPublisher(Protocol):
    def publish(self, project_id: str, event_type: str, data: Mapping[str, Any]) -> object: ...


@dataclass(frozen=True, slots=True)
class RootInspection:
    exists: bool
    is_empty: bool
    has_main_tex: bool


@dataclass(frozen=True, slots=True)
class DirectoryEntry:
    name: str
    relative_path: str


class ProjectsRootFilesystem(Protocol):
    def ensure_available(self) -> None: ...
    def normalize(self, relative_path: str, *, allow_empty: bool = False) -> str: ...
    def inspect_root(self, relative_path: str) -> RootInspection: ...
    def create_project_from_template(self, relative_path: str, files: Mapping[str, bytes]) -> bool:
        """Create files in a new or empty dir. Returns True if the directory was created."""
        ...

    def remove_created_project(
        self, relative_path: str, files: Sequence[str], *, remove_dir: bool
    ) -> None: ...
    def root_available(self, relative_path: str) -> bool: ...
    def is_regular_file(self, root_relative_path: str, file_path: str) -> bool: ...
    def list_directories(
        self, parent: str, *, after: str | None, limit: int
    ) -> tuple[list[DirectoryEntry], bool]: ...
