"""Scholarly providers a person configures in Settings (ADR-0011)."""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Protocol

PROVIDERS = ("ieee", "scopus", "springer")
#: Printable ASCII without spaces: the secrets travel in HTTP headers and query strings.
SECRET_RE = re.compile(r"^[\x21-\x7e]{8,200}$")


@dataclass(frozen=True, slots=True)
class ProviderConfig:
    #: The person stated that they may use this provider with an AI assistant.
    enabled: bool = False
    api_key: str | None = field(default=None, repr=False)
    #: Scopus only: lets the key work outside the institution's network.
    institution_token: str | None = field(default=None, repr=False)


class ResearchConfigStore(Protocol):
    def load(self) -> Mapping[str, ProviderConfig]: ...
    def save(self, configs: Mapping[str, ProviderConfig]) -> None: ...
