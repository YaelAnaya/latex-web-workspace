"""Ports implemented by infrastructure adapters."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol, Self

from .auth import Principal
from .builds import BuildRepository
from .editor import DraftRepository, LeaseRepository, SessionRepository
from .projects import Project, ProjectSettings
from .proposals import ActivityRepository, ProposalRepository


class Clock(Protocol):
    def now(self) -> datetime: ...


class ProjectRepository(Protocol):
    def get(self, project_id: str) -> Project | None: ...
    def list(
        self, *, limit: int, after: tuple[datetime, str] | None, only_id: str | None
    ) -> Sequence[Project]: ...
    def all_root_keys(self) -> Mapping[str, str]: ...  # root_key -> project id
    def add(self, project: Project) -> None: ...
    def update_settings(self, project_id: str, settings: ProjectSettings) -> None: ...
    def set_trusted(self, project_id: str, trusted: bool) -> None: ...
    def delete(self, project_id: str) -> bool: ...


class PrincipalRepository(Protocol):
    def get(self, principal_id: str) -> Principal | None: ...
    def get_by_token_hash(self, token_hash: str) -> Principal | None: ...
    def add(self, principal: Principal, token_hash: str) -> None: ...
    def list(self, *, include_revoked: bool, limit: int) -> Sequence[Principal]: ...
    def revoke(self, principal_id: str, at: datetime) -> bool: ...


class LoginCodeRepository(Protocol):
    def add(self, code_hash: str, expires_at: datetime) -> None: ...
    def consume(self, code_hash: str, now: datetime) -> bool: ...
    def purge_expired(self, now: datetime) -> int: ...


class AuditRepository(Protocol):
    def add(
        self,
        *,
        principal_id: str | None,
        project_id: str | None,
        action: str,
        outcome: str,
        request_id: str,
        metadata: Mapping[str, Any],
        at: datetime,
    ) -> None: ...


class UnitOfWork(Protocol):
    projects: ProjectRepository
    principals: PrincipalRepository
    login_codes: LoginCodeRepository
    audit: AuditRepository
    builds: BuildRepository
    leases: LeaseRepository
    drafts: DraftRepository
    sessions: SessionRepository
    proposals: ProposalRepository
    activity: ActivityRepository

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


class WorkspaceFilesystem(Protocol):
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


class FailureLimiter(Protocol):
    def blocked(self, key: str) -> bool: ...
    def record_failure(self, key: str) -> None: ...


class BootstrapSecretSource(Protocol):
    def read(self) -> str | None: ...
