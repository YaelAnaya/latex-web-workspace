"""REST DTOs for ``/api/v1`` (camelCase on the wire)."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import Field

from ._base import CamelModel, CamelRequest

Scope = Literal[
    "project:read",
    "files:write",
    "builds:read",
    "builds:run",
    "git:read",
    "git:write",
    "patches:propose",
    "patches:apply",
    "admin",
]
PrincipalKind = Literal["browser", "cli", "mcp"]
TokenKind = Literal["cli", "mcp"]
Engine = Literal["pdflatex", "xelatex", "lualatex"]
CheckStatus = Literal["ok", "warn", "error", "unknown"]

MAX_TOKEN_TTL_SECONDS = 365 * 24 * 3600


# --- health -----------------------------------------------------------------


class HealthResponse(CamelModel):
    status: Literal["ok", "unavailable"]
    version: str
    ready: bool


class DoctorCheck(CamelModel):
    name: str
    status: CheckStatus
    detail: str


class DoctorResponse(CamelModel):
    status: CheckStatus
    version: str
    checks: list[DoctorCheck]


# --- auth -------------------------------------------------------------------


class PrincipalInfo(CamelModel):
    id: str
    kind: PrincipalKind
    label: str
    project_id: str | None
    scopes: list[Scope]
    created_at: datetime
    expires_at: datetime
    revoked_at: datetime | None = None


class BootstrapRequest(CamelRequest):
    secret: str = Field(min_length=1, max_length=4096, description="Installation secret")
    label: str = Field(default="bootstrap admin", min_length=1, max_length=100)


class TokenCreated(CamelModel):
    """The plaintext ``token`` is returned exactly once and never stored."""

    token: str
    principal: PrincipalInfo


class BrowserCodeRequest(CamelRequest):
    ttl_seconds: int = Field(default=60, ge=5, le=60)


class BrowserCodeResponse(CamelModel):
    code: str
    expires_at: datetime


class SessionCreateRequest(CamelRequest):
    code: str = Field(min_length=1, max_length=256)


class SessionResponse(CamelModel):
    principal: PrincipalInfo
    csrf_token: str | None = Field(
        default=None,
        description="Send as X-CSRF-Token on cookie-authenticated mutations; null for bearer",
    )


class TokenCreateRequest(CamelRequest):
    kind: TokenKind
    label: str = Field(min_length=1, max_length=100)
    scopes: list[Scope] = Field(min_length=1)
    project_id: str | None = None
    ttl_seconds: int = Field(default=30 * 24 * 3600, ge=60, le=MAX_TOKEN_TTL_SECONDS)


class TokenList(CamelModel):
    items: list[PrincipalInfo]


# --- workspace & projects ---------------------------------------------------


class WorkspaceDirectory(CamelModel):
    name: str
    relative_path: str
    project_id: str | None = Field(description="Set when this directory is a registered root")


class WorkspaceDirectoryList(CamelModel):
    parent: str
    items: list[WorkspaceDirectory]
    next_cursor: str | None = None


class ProjectSettings(CamelModel):
    root_tex: str | None
    engine: Engine
    auto_build: bool
    auto_save: bool
    debounce_ms: int
    timeout_seconds: int


class Project(CamelModel):
    id: str
    root_relative_path: str
    display_name: str
    trusted: bool
    created_at: datetime
    last_opened_at: datetime
    root_available: bool = Field(description="Root directory currently present on disk")
    settings: ProjectSettings


class ProjectList(CamelModel):
    items: list[Project]
    next_cursor: str | None = None


class ProjectCreateRequest(CamelRequest):
    root_relative_path: str = Field(min_length=1, max_length=1024)
    display_name: str | None = Field(default=None, min_length=1, max_length=200)
    template: Literal["minimal"] | None = Field(
        default=None,
        description="Create from template in a new or empty directory; omit to register",
    )


class ProjectSettingsPatch(CamelRequest):
    root_tex: str | None = Field(default=None, max_length=1024)
    engine: Engine | None = None
    auto_build: bool | None = None
    auto_save: bool | None = None
    debounce_ms: int | None = Field(default=None, ge=300, le=3000)
    timeout_seconds: int | None = Field(default=None, ge=30, le=600)


class ProjectTrustRequest(CamelRequest):
    trusted: bool
