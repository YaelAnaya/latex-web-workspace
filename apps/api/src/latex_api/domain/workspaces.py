"""Workspaces: named groups of projects (many-to-many)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

NAME_MAX = 80


@dataclass(frozen=True, slots=True)
class Workspace:
    id: str
    name: str
    created_at: datetime
    updated_at: datetime
    #: Members that are not in the trash.
    project_count: int = 0


def normalize_name(name: str) -> str:
    """Trim and collapse inner whitespace; the caller validates the length."""
    return " ".join(name.split())
