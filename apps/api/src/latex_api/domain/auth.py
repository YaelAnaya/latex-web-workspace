"""Principals, scopes and authorization policies."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum

from .errors import Forbidden


class Scope(StrEnum):
    PROJECT_READ = "project:read"
    FILES_WRITE = "files:write"
    BUILDS_READ = "builds:read"
    BUILDS_RUN = "builds:run"
    GIT_READ = "git:read"
    GIT_WRITE = "git:write"
    PATCHES_PROPOSE = "patches:propose"
    PATCHES_APPLY = "patches:apply"
    ADMIN = "admin"


ALL_SCOPES: frozenset[Scope] = frozenset(Scope)


class PrincipalKind(StrEnum):
    BROWSER = "browser"
    CLI = "cli"
    MCP = "mcp"


HUMAN_KINDS: frozenset[PrincipalKind] = frozenset({PrincipalKind.BROWSER, PrincipalKind.CLI})


@dataclass(frozen=True, slots=True)
class Principal:
    id: str
    kind: PrincipalKind
    label: str
    project_id: str | None
    scopes: frozenset[Scope]
    created_at: datetime
    expires_at: datetime
    revoked_at: datetime | None = None

    @property
    def is_human(self) -> bool:
        """Browser sessions and CLI tokens act for a human; MCP tokens never do."""
        return self.kind in HUMAN_KINDS

    @property
    def is_admin(self) -> bool:
        return self.is_human and Scope.ADMIN in self.scopes

    def is_active(self, now: datetime) -> bool:
        return self.revoked_at is None and now < self.expires_at

    def can_access_project(self, project_id: str) -> bool:
        return self.project_id is None or self.project_id == project_id


@dataclass(frozen=True, slots=True)
class Requirement:
    """What a use case needs from the calling principal."""

    scopes: tuple[Scope, ...] = ()
    human: bool = False
    admin: bool = False
    unbound: bool = False  # principal must not be bound to a single project
    project_id: str | None = None


def check(principal: Principal, req: Requirement) -> None:
    """Raise :class:`Forbidden` with a specific code if ``principal`` fails ``req``."""
    if (req.human or req.admin) and not principal.is_human:
        raise Forbidden("This operation requires a human principal", code="HUMAN_REQUIRED")
    if req.admin and not principal.is_admin:
        raise Forbidden("This operation requires the admin scope", code="ADMIN_REQUIRED")
    missing = [s.value for s in req.scopes if s not in principal.scopes]
    if missing:
        raise Forbidden(f"Missing scope: {', '.join(missing)}", code="SCOPE_MISSING")
    if req.unbound and principal.project_id is not None:
        raise Forbidden(
            "A project-bound token cannot perform workspace-wide operations",
            code="PROJECT_OUT_OF_SCOPE",
        )
    if req.project_id is not None and not principal.can_access_project(req.project_id):
        raise Forbidden("Token is not authorized for this project", code="PROJECT_OUT_OF_SCOPE")
