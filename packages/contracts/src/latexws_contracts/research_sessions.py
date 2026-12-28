"""Research session DTOs (ADR-0013): ``/projects/{projectId}/research``."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import Field

from ._base import CamelModel, CamelRequest
from .reference_proposals import IDEMPOTENCY_KEY_PATTERN

ResearchSessionStatus = Literal["draft", "running", "paused", "completed", "cancelled"]

_Name = Annotated[str, Field(min_length=1, max_length=200)]
_Text = Annotated[str, Field(max_length=4000)]
_Year = Annotated[int, Field(ge=1000, le=9999)]
_Databases = Annotated[
    list[Annotated[str, Field(min_length=1, max_length=100)]], Field(max_length=20)
]
_Count = Annotated[int, Field(ge=0, le=1_000_000_000)]


class ResearchSessionCreate(CamelRequest):
    idempotency_key: str = Field(pattern=IDEMPOTENCY_KEY_PATTERN)
    name: _Name
    objective: _Text = ""
    databases: _Databases = Field(
        default_factory=list, description="The databases the user authorised"
    )
    year_from: _Year | None = None
    year_to: _Year | None = None
    inclusion_criteria: _Text = ""
    exclusion_criteria: _Text = ""
    status: Literal["draft", "running"] = "running"


class ResearchSessionUpdate(CamelRequest):
    """Omitted fields are unchanged."""

    expected_revision: int | None = Field(
        default=None, ge=1, description="Refused with 409 when the session has changed since"
    )
    name: _Name | None = None
    objective: _Text | None = None
    databases: _Databases | None = None
    inclusion_criteria: _Text | None = None
    exclusion_criteria: _Text | None = None
    notes: _Text | None = Field(default=None, description="Incidents and what is left to do")
    status: ResearchSessionStatus | None = None


class ResearchQueryCreate(CamelRequest):
    idempotency_key: str = Field(pattern=IDEMPOTENCY_KEY_PATTERN)
    database: str = Field(min_length=1, max_length=100)
    query: str = Field(min_length=1, max_length=4000, description="Exactly as it was run")
    filters: str = Field(default="", max_length=1000)
    platform_total: _Count | None = Field(default=None, description="Results the platform reported")
    examined: _Count = Field(default=0, description="Records actually looked at")
    note: str = Field(default="", max_length=1000)


class ResearchQuery(CamelModel):
    id: str
    session_id: str
    database: str
    query: str
    filters: str
    platform_total: int | None = None
    examined: int
    note: str
    executed_at: datetime


class ResearchCounts(CamelModel):
    queries: int = 0
    examined: int = Field(default=0, description="Records looked at, over every query")
    candidates: int = Field(default=0, description="Unique articles proposed")
    duplicates: int = Field(default=0, description="Proposed again or already in the library")
    pending: int = 0
    accepted: int = 0
    rejected: int = 0


class ResearchSession(CamelModel):
    id: str
    project_id: str
    name: str
    objective: str
    status: ResearchSessionStatus
    databases: list[str]
    year_from: int | None = None
    year_to: int | None = None
    inclusion_criteria: str
    exclusion_criteria: str
    notes: str
    client_label: str | None = None
    revision: int
    created_at: datetime
    updated_at: datetime
    finished_at: datetime | None = None
    counts: ResearchCounts


class ResearchSessionDetail(ResearchSession):
    queries: list[ResearchQuery] = Field(description="Oldest first")


class ResearchSessionList(CamelModel):
    items: list[ResearchSession] = Field(description="Last updated first")
