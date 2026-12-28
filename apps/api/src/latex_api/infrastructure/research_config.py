"""Provider keys in one private file (0600) of the state directory.

Not in the database on purpose: its backups are copied around, and keys must not go with them.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import asdict
from pathlib import Path

from latex_api.domain.errors import ServiceUnavailable
from latex_api.domain.research import PROVIDERS, ProviderConfig

from .artifacts import atomic_write


class FileResearchConfigStore:
    def __init__(self, path: Path) -> None:
        self._path = path

    def load(self) -> Mapping[str, ProviderConfig]:
        try:
            raw = json.loads(self._path.read_text(encoding="utf-8"))
            return {p: ProviderConfig(**raw[p]) for p in PROVIDERS if p in raw}
        except FileNotFoundError:
            return {}
        except (OSError, ValueError, TypeError):
            # Never the cause: it could quote the file.
            raise ServiceUnavailable(
                "The provider settings file cannot be read", code="RESEARCH_CONFIG_UNREADABLE"
            ) from None

    def save(self, configs: Mapping[str, ProviderConfig]) -> None:
        data = json.dumps({p: asdict(c) for p, c in configs.items()}, indent=2)
        atomic_write(self._path, data.encode("utf-8"), mode=0o600)
