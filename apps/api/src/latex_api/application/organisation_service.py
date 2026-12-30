"""Organise the library (ADR-0016): collections, tags, favourites and reading state.

Reading is open to every client, so that an agent can suggest a collection; writing is human-only
and audited. Nothing here changes an entry, so no ``pliego.bib`` is regenerated.
"""

from __future__ import annotations

import uuid
from collections.abc import Collection as Ids
from collections.abc import Sequence
from dataclasses import replace

from latex_api.domain.errors import Conflict, InvalidInput, NotFound
from latex_api.domain.library import BATCH_MAX, Reference
from latex_api.domain.organisation import (
    COLLECTIONS_MAX,
    TAGS_MAX,
    Collection,
    OrganiseChanges,
    Tag,
    TagColor,
    check_parent,
    clean_name,
)
from latex_api.domain.ports import Clock, UnitOfWork, UnitOfWorkFactory

from .context import CallContext
from .guard import Guard


class OrganisationService:
    def __init__(self, *, uow_factory: UnitOfWorkFactory, clock: Clock, guard: Guard) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._guard = guard

    # -- collections -----------------------------------------------------------------------------

    def collections(self, ctx: CallContext) -> Sequence[Collection]:
        with self._uow() as uow:
            return list(uow.organisation.collections())

    def create_collection(
        self, ctx: CallContext, name: str, parent_id: str | None = None
    ) -> Collection:
        self._guard.require_human(ctx, action="library.collection.create")
        now = self._clock.now()
        collection = Collection(str(uuid.uuid4()), clean_name(name), parent_id, now, now)
        with self._uow(write=True) as uow:
            known = self._collections(uow)
            if len(known) >= COLLECTIONS_MAX:
                raise Conflict(
                    f"The library already has {COLLECTIONS_MAX} collections",
                    code="COLLECTIONS_FULL",
                )
            self._check_place(known, collection)
            uow.organisation.add_collection(collection)
            self._record(uow, ctx, "library.collection.create", collection.id, collection.name)
            uow.commit()
        return collection

    def update_collection(
        self,
        ctx: CallContext,
        collection_id: str,
        *,
        name: str | None = None,
        parent_id: str | None = None,
        move: bool = False,
    ) -> Collection:
        """Rename and, with ``move``, put it under ``parent_id`` (``None``: at the top)."""
        self._guard.require_human(ctx, action="library.collection.update")
        with self._uow(write=True) as uow:
            known = self._collections(uow)
            current = self._pick(known, collection_id)
            changed = replace(
                current,
                name=current.name if name is None else clean_name(name),
                parent_id=parent_id if move else current.parent_id,
                updated_at=self._clock.now(),
            )
            self._check_place(known, changed)
            uow.organisation.update_collection(changed)
            self._record(uow, ctx, "library.collection.update", collection_id, changed.name)
            uow.commit()
        return changed

    def delete_collection(self, ctx: CallContext, collection_id: str) -> None:
        """Delete it with its subcollections; their references stay in the library."""
        self._guard.require_human(ctx, action="library.collection.delete")
        with self._uow(write=True) as uow:
            current = self._pick(self._collections(uow), collection_id)
            uow.organisation.delete_collection(collection_id)
            self._record(uow, ctx, "library.collection.delete", collection_id, current.name)
            uow.commit()

    # -- tags ------------------------------------------------------------------------------------

    def tags(self, ctx: CallContext) -> Sequence[Tag]:
        with self._uow() as uow:
            return list(uow.organisation.tags())

    def create_tag(self, ctx: CallContext, name: str, color: TagColor = TagColor.GRAY) -> Tag:
        self._guard.require_human(ctx, action="library.tag.create")
        now = self._clock.now()
        tag = Tag(str(uuid.uuid4()), clean_name(name), color, now, now)
        with self._uow(write=True) as uow:
            known = uow.organisation.tags()
            if len(known) >= TAGS_MAX:
                raise Conflict(f"The library already has {TAGS_MAX} tags", code="TAGS_FULL")
            self._check_tag(known, tag)
            uow.organisation.add_tag(tag)
            self._record(uow, ctx, "library.tag.create", tag.id, tag.name)
            uow.commit()
        return tag

    def update_tag(
        self,
        ctx: CallContext,
        tag_id: str,
        *,
        name: str | None = None,
        color: TagColor | None = None,
    ) -> Tag:
        self._guard.require_human(ctx, action="library.tag.update")
        with self._uow(write=True) as uow:
            known = uow.organisation.tags()
            current = self._pick_tag(known, tag_id)
            changed = replace(
                current,
                name=current.name if name is None else clean_name(name),
                color=color or current.color,
                updated_at=self._clock.now(),
            )
            self._check_tag(known, changed)
            uow.organisation.update_tag(changed)
            self._record(uow, ctx, "library.tag.update", tag_id, changed.name)
            uow.commit()
        return changed

    def delete_tag(self, ctx: CallContext, tag_id: str) -> None:
        self._guard.require_human(ctx, action="library.tag.delete")
        with self._uow(write=True) as uow:
            current = self._pick_tag(uow.organisation.tags(), tag_id)
            uow.organisation.delete_tag(tag_id)
            self._record(uow, ctx, "library.tag.delete", tag_id, current.name)
            uow.commit()

    # -- references ------------------------------------------------------------------------------

    def organise(
        self, ctx: CallContext, reference_ids: Sequence[str], changes: OrganiseChanges
    ) -> list[Reference]:
        """All or nothing: an unknown reference, collection or tag changes nothing."""
        self._guard.require_human(ctx, action="library.reference.organise")
        ids = list(reference_ids)
        if not 1 <= len(ids) <= BATCH_MAX:
            raise InvalidInput(
                f"referenceIds must have between 1 and {BATCH_MAX} items", code="BATCH_SIZE_INVALID"
            )
        if len(set(ids)) != len(ids):
            raise InvalidInput("referenceIds must be unique", code="BATCH_DUPLICATE_IDS")
        with self._uow(write=True) as uow:
            if len(uow.library.get_many(ids)) != len(ids):
                raise NotFound("Reference not found", code="REFERENCE_NOT_FOUND")
            self._require(
                {*changes.add_collections, *changes.remove_collections},
                self._collections(uow),
                "Collection",
            )
            self._require(
                {*changes.add_tags, *changes.remove_tags},
                {t.id for t in uow.organisation.tags()},
                "Tag",
            )
            uow.organisation.organise(ids, changes)
            self._guard.record(
                uow, ctx, action="library.reference.organise", metadata={"references": len(ids)}
            )
            uow.commit()
            fresh = {r.id: r for r in uow.library.get_many(ids)}
        return [fresh[i] for i in ids]

    # -- helpers ---------------------------------------------------------------------------------

    @staticmethod
    def _collections(uow: UnitOfWork) -> dict[str, Collection]:
        return {c.id: c for c in uow.organisation.collections()}

    @staticmethod
    def _pick(known: dict[str, Collection], collection_id: str) -> Collection:
        if collection_id not in known:
            raise NotFound("Collection not found", code="COLLECTION_NOT_FOUND")
        return known[collection_id]

    @staticmethod
    def _pick_tag(known: Sequence[Tag], tag_id: str) -> Tag:
        for tag in known:
            if tag.id == tag_id:
                return tag
        raise NotFound("Tag not found", code="TAG_NOT_FOUND")

    @classmethod
    def _check_place(cls, known: dict[str, Collection], collection: Collection) -> None:
        if collection.parent_id is not None:
            cls._pick(known, collection.parent_id)
        check_parent(known, collection.id, collection.parent_id)
        for other in known.values():
            if (
                other.id != collection.id
                and other.parent_id == collection.parent_id
                and other.folded == collection.folded
            ):
                raise Conflict(
                    "There is already a collection with this name here", code="COLLECTION_EXISTS"
                )

    @staticmethod
    def _check_tag(known: Sequence[Tag], tag: Tag) -> None:
        for other in known:
            if other.id != tag.id and other.folded == tag.folded:
                raise Conflict(
                    f"The tag '{other.name}' already exists",
                    code="TAG_EXISTS",
                    extensions={"existingId": other.id},
                )

    @staticmethod
    def _require(wanted: set[str], known: Ids[str], kind: str) -> None:
        if not all(w in known for w in wanted):
            raise NotFound(f"{kind} not found", code=f"{kind.upper()}_NOT_FOUND")

    def _record(self, uow: UnitOfWork, ctx: CallContext, action: str, id_: str, name: str) -> None:
        self._guard.record(uow, ctx, action=action, metadata={"id": id_, "name": name})
