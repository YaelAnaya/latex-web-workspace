"""How a person organises the library (ADR-0016): collections, tags, favourites, reading state.

None of it is part of the BibTeX entry: replacing or importing a reference keeps it, and it never
reaches ``pliego.bib``.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Protocol

from .errors import Conflict, InvalidInput
from .library import fold

NAME_MAX = 80
COLLECTIONS_MAX = 500
TAGS_MAX = 500


class ReadingState(StrEnum):
    UNREAD = "unread"
    READING = "reading"
    READ = "read"


class TagColor(StrEnum):
    GRAY = "gray"
    RED = "red"
    ORANGE = "orange"
    YELLOW = "yellow"
    GREEN = "green"
    TEAL = "teal"
    BLUE = "blue"
    PURPLE = "purple"


@dataclass(frozen=True, slots=True)
class Collection:
    id: str
    name: str
    parent_id: str | None
    created_at: datetime
    updated_at: datetime
    #: Filed in it directly, not in its subcollections (filled by queries).
    reference_count: int = 0

    @property
    def folded(self) -> str:
        return fold(self.name)


@dataclass(frozen=True, slots=True)
class Tag:
    id: str
    name: str
    color: TagColor
    created_at: datetime
    updated_at: datetime
    reference_count: int = 0

    @property
    def folded(self) -> str:
        return fold(self.name)


@dataclass(frozen=True, slots=True)
class OrganiseChanges:
    """What to change on every reference of a batch; what is left out stays as it is."""

    add_collections: tuple[str, ...] = ()
    remove_collections: tuple[str, ...] = ()
    add_tags: tuple[str, ...] = ()
    remove_tags: tuple[str, ...] = ()
    favorite: bool | None = None
    reading_state: ReadingState | None = None


def clean_name(name: str) -> str:
    clean = " ".join(name.split())
    if not 1 <= len(clean) <= NAME_MAX:
        raise InvalidInput(f"The name must be 1-{NAME_MAX} characters", code="NAME_INVALID")
    return clean


def check_parent(
    collections: Mapping[str, Collection], collection_id: str, parent_id: str | None
) -> None:
    """Refuse to put a collection inside itself or one of its subcollections."""
    at = parent_id
    while at is not None:
        if at == collection_id:
            raise Conflict(
                "A collection cannot be inside itself or its subcollections",
                code="COLLECTION_CYCLE",
            )
        parent = collections.get(at)
        at = parent.parent_id if parent else None


class OrganisationRepository(Protocol):
    def collections(self) -> Sequence[Collection]: ...
    def add_collection(self, collection: Collection) -> None: ...
    def update_collection(self, collection: Collection) -> None: ...
    def delete_collection(self, collection_id: str) -> None: ...
    def tags(self) -> Sequence[Tag]: ...
    def add_tag(self, tag: Tag) -> None: ...
    def update_tag(self, tag: Tag) -> None: ...
    def delete_tag(self, tag_id: str) -> None: ...
    def organise(self, reference_ids: Sequence[str], changes: OrganiseChanges) -> None: ...
