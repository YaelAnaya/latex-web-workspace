"""Annotations on the PDF of a reference (ADR-0017).

They belong to the reference, not to its temporary PDF: they outlive it. The place is the page and
the text itself, so that another copy of the article finds it again or says that it cannot.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

ANNOTATIONS_MAX = 2000


@dataclass(frozen=True, slots=True)
class Annotation:
    id: str
    reference_id: str
    page: int
    #: The highlighted text; empty when the annotation marks the whole page.
    quote: str
    #: The text around it, to tell apart two equal passages of a page.
    prefix: str
    suffix: str
    comment: str
    color: str
    created_at: datetime
    updated_at: datetime


class AnnotationRepository(Protocol):
    def list(self, reference_id: str) -> Sequence[Annotation]: ...
    def get(self, annotation_id: str) -> Annotation | None: ...
    def add(self, annotation: Annotation) -> None: ...
    def save(self, annotation: Annotation) -> None: ...
    def delete(self, annotation_id: str) -> None: ...
