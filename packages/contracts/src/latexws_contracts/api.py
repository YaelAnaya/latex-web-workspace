"""REST DTOs for ``/api/v1`` (camelCase on the wire)."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import Field

from ._base import CamelModel, CamelRequest

ClientKind = Literal["web", "cli", "mcp"]
"""Self-declared caller kind (``X-Latexws-Client``): audit/UX only, never a security control."""
Engine = Literal["pdflatex", "xelatex", "lualatex"]
CheckStatus = Literal["ok", "warn", "error", "unknown"]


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
    archived_at: datetime | None = Field(default=None, description="Hidden from active lists")
    trashed_at: datetime | None = Field(
        default=None, description="In the trash (reversible); deleting only unregisters"
    )
    workspace_ids: list[str] = Field(default_factory=list, description="Workspaces it belongs to")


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


ProjectStatus = Literal["all", "active", "archived", "trashed"]


class ProjectArchiveRequest(CamelRequest):
    archived: bool


class ProjectTrashRequest(CamelRequest):
    trashed: bool


# --- workspaces ------------------------------------------------------------------


class Workspace(CamelModel):
    id: str
    name: str
    created_at: datetime
    updated_at: datetime
    project_count: int = Field(ge=0, description="Member projects that are not in the trash")


class WorkspaceList(CamelModel):
    items: list[Workspace]


class WorkspaceCreateRequest(CamelRequest):
    name: str = Field(min_length=1, max_length=200)


class WorkspaceUpdateRequest(CamelRequest):
    name: str = Field(min_length=1, max_length=200)
