"""Project registry entities and invariants."""

from __future__ import annotations

import unicodedata
from dataclasses import dataclass, replace
from datetime import datetime
from enum import StrEnum

DEBOUNCE_RANGE = (300, 3000)
#: ``GET /projects?space=none``: projects that are in no space.
NO_SPACE = "none"
TIMEOUT_RANGE = (30, 600)


class ProjectStatus(StrEnum):
    """List filter. ``active`` = neither archived nor trashed; ``trashed`` wins over archived."""

    ALL = "all"
    ACTIVE = "active"
    ARCHIVED = "archived"
    TRASHED = "trashed"


class Engine(StrEnum):
    PDFLATEX = "pdflatex"
    XELATEX = "xelatex"
    LUALATEX = "lualatex"


@dataclass(frozen=True, slots=True)
class ProjectSettings:
    """Defaults apply to newly registered projects; stored ones keep their saved values."""

    root_tex: str | None = None
    engine: Engine = Engine.PDFLATEX
    auto_build: bool = False
    auto_save: bool = True
    debounce_ms: int = 800
    timeout_seconds: int = 120

    def with_changes(self, **changes: object) -> ProjectSettings:
        return replace(self, **changes)  # type: ignore[arg-type]


@dataclass(frozen=True, slots=True)
class Project:
    id: str
    root_relative_path: str
    root_key: str
    display_name: str
    trusted: bool
    created_at: datetime
    last_opened_at: datetime
    settings: ProjectSettings
    archived_at: datetime | None = None
    trashed_at: datetime | None = None
    #: The space (group) it belongs to; a project is in at most one.
    space_id: str | None = None


def root_key_for(relative_path: str) -> str:
    """Uniqueness key for a project root: NFC-normalized then casefolded.

    Case-insensitive/normalization-insensitive filesystems (macOS, Windows) would otherwise
    allow the same directory to be registered twice under different spellings.
    """
    return unicodedata.normalize("NFC", relative_path).casefold()


def roots_overlap(key_a: str, key_b: str) -> bool:
    """True if two root keys are equal or one is nested inside the other."""
    if key_a == key_b:
        return True
    return key_a.startswith(key_b + "/") or key_b.startswith(key_a + "/")
