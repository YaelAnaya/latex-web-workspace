"""Bibliography index of the saved ``.bib`` files (M6-01)."""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Path, Query, Request
from latexws_contracts import bibliography as dto

from latex_api.application.bibliography_service import IndexedEntry, IndexWarning
from latex_api.infrastructure.bibliography.parser import Span

from ..deps import Ctx, get_container
from ..problems import problem_responses

router = APIRouter(tags=["bibliography"])

ProjectId = Annotated[uuid.UUID, Path(alias="projectId")]


def _range(span: Span) -> dto.BibRange:
    return dto.BibRange(start=span.start, end=span.end)


def _entry(e: IndexedEntry) -> dto.BibEntry:
    return dto.BibEntry(
        key=e.key,
        type=e.type,
        author=e.author,
        title=e.title,
        year=e.year,
        path=e.path,
        source=e.source,  # type: ignore[arg-type]
        range=_range(e.range),
        key_range=_range(e.key_range),
    )


def _warning(w: IndexWarning) -> dto.BibWarning:
    return dto.BibWarning(
        kind=w.kind,  # type: ignore[arg-type]
        message=w.message,
        path=w.path,
        range=_range(w.range) if w.range is not None else None,
        line=w.line,
        key=w.key,
        reason=w.reason,
    )


@router.get(
    "/projects/{projectId}/bibliography",
    operation_id="getBibliography",
    response_model=dto.BibliographyIndex,
    responses=problem_responses(403, 404, 422, 503),
)
def get_bibliography(
    project_id: ProjectId,
    request: Request,
    ctx: Ctx,
    query: Annotated[str, Query(max_length=200)] = "",
    cursor: Annotated[str | None, Query(max_length=2048)] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
) -> dto.BibliographyIndex:
    """Entries of every saved ``.bib`` file in the project (cached by file hash), sorted by key.
    ``query`` is a case-insensitive AND of terms over key/author/title/year/type. Warnings cover
    malformed entries, duplicate keys across the whole ``.bib`` set and unreadable files."""
    page = get_container(request).bibliography.index(
        ctx, str(project_id), query=query, cursor=cursor, limit=limit
    )
    return dto.BibliographyIndex(
        entries=[_entry(e) for e in page.entries],
        warnings=[_warning(w) for w in page.warnings],
        files=[
            dto.BibFile(
                path=f.path,
                source=f.source,  # type: ignore[arg-type]
                entry_count=f.entry_count,
                disk_hash=f.disk_hash,
            )
            for f in page.files
        ],
        total=page.total,
        next_cursor=page.next_cursor,
    )
