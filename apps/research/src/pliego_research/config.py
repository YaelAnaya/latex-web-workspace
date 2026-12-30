"""What this process may use. The providers and their keys are set by the user in Pliego
(Settings > Research) and read from its local API before each use, so a change there applies at
once and a provider that is switched off stops being asked. Keys are kept in memory only."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field

PROVIDERS = ("ieee", "scopus", "springer")
DEFAULT_LABEL = "pliego-research"


@dataclass(frozen=True)
class Settings:
    allow_propose: bool = False
    base_url: str | None = None
    label: str = DEFAULT_LABEL


@dataclass(frozen=True)
class Credential:
    enabled: bool = False
    has_key: bool = False
    api_key: str | None = field(default=None, repr=False)
    institution_token: str | None = field(default=None, repr=False)

    @property
    def why_inactive(self) -> str | None:
        if not self.has_key:
            return "missing_key"
        return None if self.enabled and self.api_key else "not_enabled"


Credentials = Mapping[str, Credential]
