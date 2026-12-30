"""Annotate the PDF of a reference (ADR-0017). Writing is human-only and audited."""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any

from latex_api.domain.annotations import ANNOTATIONS_MAX, Annotation
from latex_api.domain.errors import Conflict, NotFound
from latex_api.domain.ports import Clock, UnitOfWork, UnitOfWorkFactory

from .context import CallContext
from .guard import Guard


@dataclass(frozen=True, slots=True)
class NewAnnotation:
    page: int
    quote: str
    prefix: str
    suffix: str
    comment: str
    color: str


class AnnotationService:
    def __init__(self, *, uow_factory: UnitOfWorkFactory, clock: Clock, guard: Guard) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._guard = guard

    def list(self, ctx: CallContext, reference_id: str) -> Sequence[Annotation]:
        with self._uow() as uow:
            self._require_reference(uow, reference_id)
            return uow.annotations.list(reference_id)

    def create(self, ctx: CallContext, reference_id: str, new: NewAnnotation) -> Annotation:
        self._guard.require_human(ctx, action="library.annotation.create")
        now = self._clock.now()
        annotation = Annotation(
            id=str(uuid.uuid4()),
            reference_id=reference_id,
            **{f: getattr(new, f) for f in new.__slots__},
            created_at=now,
            updated_at=now,
        )
        with self._uow(write=True) as uow:
            self._require_reference(uow, reference_id)
            if len(uow.annotations.list(reference_id)) >= ANNOTATIONS_MAX:
                raise Conflict(
                    f"The reference already has {ANNOTATIONS_MAX} annotations",
                    code="ANNOTATIONS_FULL",
                )
            uow.annotations.add(annotation)
            self._record(uow, ctx, "create", annotation)
            uow.commit()
        return annotation

    def update(
        self, ctx: CallContext, annotation_id: str, changes: Mapping[str, Any]
    ) -> Annotation:
        self._guard.require_human(ctx, action="library.annotation.update")
        with self._uow(write=True) as uow:
            current = self._load(uow, annotation_id)
            changed = replace(current, **changes, updated_at=self._clock.now())
            uow.annotations.save(changed)
            self._record(uow, ctx, "update", changed)
            uow.commit()
        return changed

    def delete(self, ctx: CallContext, annotation_id: str) -> None:
        self._guard.require_human(ctx, action="library.annotation.delete")
        with self._uow(write=True) as uow:
            current = self._load(uow, annotation_id)
            uow.annotations.delete(annotation_id)
            self._record(uow, ctx, "delete", current)
            uow.commit()

    @staticmethod
    def _require_reference(uow: UnitOfWork, reference_id: str) -> None:
        if uow.library.get(reference_id) is None:
            raise NotFound("Reference not found", code="REFERENCE_NOT_FOUND")

    @staticmethod
    def _load(uow: UnitOfWork, annotation_id: str) -> Annotation:
        annotation = uow.annotations.get(annotation_id)
        if annotation is None:
            raise NotFound("Annotation not found", code="ANNOTATION_NOT_FOUND")
        return annotation

    def _record(self, uow: UnitOfWork, ctx: CallContext, verb: str, a: Annotation) -> None:
        self._guard.record(
            uow,
            ctx,
            action=f"library.annotation.{verb}",
            metadata={"id": a.id, "referenceId": a.reference_id, "page": a.page},
        )
