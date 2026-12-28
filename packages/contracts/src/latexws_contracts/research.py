"""Scholarly provider settings (ADR-0011): ``/research``."""

from __future__ import annotations

from typing import Literal

from pydantic import Field

from ._base import CamelModel, CamelRequest

ResearchProviderName = Literal["ieee", "scopus", "springer"]


class ResearchProvider(CamelModel):
    provider: ResearchProviderName
    enabled: bool = Field(
        description="A person stated that they may use this provider with an AI assistant"
    )
    has_key: bool
    has_institution_token: bool = Field(description="Scopus only")


class ResearchProviderList(CamelModel):
    items: list[ResearchProvider]


class ResearchProviderUpdate(CamelRequest):
    enabled: bool
    api_key: str | None = Field(
        default=None, max_length=200, description="Omitted: unchanged; `null`: removed"
    )
    institution_token: str | None = Field(
        default=None, max_length=200, description="Scopus only. Omitted: unchanged; `null`: removed"
    )


class ResearchCredential(CamelModel):
    provider: ResearchProviderName
    enabled: bool
    has_key: bool
    api_key: str | None = Field(default=None, repr=False, description="Only when enabled")
    institution_token: str | None = Field(default=None, repr=False)


class ResearchCredentials(CamelModel):
    items: list[ResearchCredential]
