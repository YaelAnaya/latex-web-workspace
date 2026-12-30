"""SQLAlchemy Core repository of collections, tags and marks (ADR-0016)."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from sqlalchemy import Connection, Table, delete, func, insert, select, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from latex_api.domain.organisation import (
    Collection,
    OrganiseChanges,
    ReadingState,
    Tag,
    TagColor,
)

from . import tables as t
from .timefmt import from_db, to_db

_C = t.collection
_T = t.tag
_M = t.reference_mark


def _count(link: Table, column: str, owner: Any) -> Any:
    return (
        select(func.count()).where(link.c[column] == owner).correlate(owner.table).scalar_subquery()
    ).label("reference_count")


class SqlOrganisationRepository:
    def __init__(self, conn: Connection) -> None:
        self._c = conn

    # -- collections -----------------------------------------------------------------------------

    def collections(self) -> Sequence[Collection]:
        count = _count(t.reference_collection, "collection_id", _C.c.id)
        rows = self._c.execute(select(_C, count).order_by(_C.c.name_folded, _C.c.id))
        return [
            Collection(
                id=r.id,
                name=r.name,
                parent_id=r.parent_id,
                created_at=from_db(r.created_at),
                updated_at=from_db(r.updated_at),
                reference_count=int(r.reference_count),
            )
            for r in rows
        ]

    def add_collection(self, collection: Collection) -> None:
        self._c.execute(
            insert(_C).values(
                id=collection.id,
                parent_id=collection.parent_id,
                name=collection.name,
                name_folded=collection.folded,
                created_at=to_db(collection.created_at),
                updated_at=to_db(collection.updated_at),
            )
        )

    def update_collection(self, collection: Collection) -> None:
        self._c.execute(
            update(_C)
            .where(_C.c.id == collection.id)
            .values(
                parent_id=collection.parent_id,
                name=collection.name,
                name_folded=collection.folded,
                updated_at=to_db(collection.updated_at),
            )
        )

    def delete_collection(self, collection_id: str) -> None:
        self._c.execute(delete(_C).where(_C.c.id == collection_id))

    # -- tags ------------------------------------------------------------------------------------

    def tags(self) -> Sequence[Tag]:
        count = _count(t.reference_tag, "tag_id", _T.c.id)
        rows = self._c.execute(select(_T, count).order_by(_T.c.name_folded))
        return [
            Tag(
                id=r.id,
                name=r.name,
                color=TagColor(r.color),
                created_at=from_db(r.created_at),
                updated_at=from_db(r.updated_at),
                reference_count=int(r.reference_count),
            )
            for r in rows
        ]

    def add_tag(self, tag: Tag) -> None:
        self._c.execute(
            insert(_T).values(
                id=tag.id,
                name=tag.name,
                name_folded=tag.folded,
                color=tag.color.value,
                created_at=to_db(tag.created_at),
                updated_at=to_db(tag.updated_at),
            )
        )

    def update_tag(self, tag: Tag) -> None:
        self._c.execute(
            update(_T)
            .where(_T.c.id == tag.id)
            .values(
                name=tag.name,
                name_folded=tag.folded,
                color=tag.color.value,
                updated_at=to_db(tag.updated_at),
            )
        )

    def delete_tag(self, tag_id: str) -> None:
        self._c.execute(delete(_T).where(_T.c.id == tag_id))

    # -- references ------------------------------------------------------------------------------

    def organise(self, reference_ids: Sequence[str], changes: OrganiseChanges) -> None:
        for link, column, add, remove in (
            (
                t.reference_collection,
                "collection_id",
                changes.add_collections,
                changes.remove_collections,
            ),
            (t.reference_tag, "tag_id", changes.add_tags, changes.remove_tags),
        ):
            for value in remove:
                self._c.execute(
                    delete(link).where(
                        link.c[column] == value, link.c.reference_id.in_(list(reference_ids))
                    )
                )
            rows = [{"reference_id": r, column: value} for value in add for r in reference_ids]
            if rows:
                self._c.execute(sqlite_insert(link).on_conflict_do_nothing(), rows)
        marks: dict[str, Any] = {}
        if changes.favorite is not None:
            marks["favorite"] = int(changes.favorite)
        if changes.reading_state is not None:
            marks["reading_state"] = changes.reading_state.value
        if marks:
            blank = {"favorite": 0, "reading_state": ReadingState.UNREAD.value}
            statement = sqlite_insert(_M).on_conflict_do_update(
                index_elements=["reference_id"], set_=marks
            )
            self._c.execute(
                statement, [{"reference_id": r, **blank, **marks} for r in reference_ids]
            )
