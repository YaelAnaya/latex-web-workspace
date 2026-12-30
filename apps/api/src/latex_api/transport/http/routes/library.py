"""Reference library (ADR-0007 §3): ``/library/*``, project usage and the generated file."""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, File, Path, Query, Request, Response, UploadFile, status
from fastapi.responses import FileResponse
from latexws_contracts import library as dto

from latex_api.application.library_bibtex import BibtexWarning
from latex_api.application.library_file_service import LibraryFileStatus
from latex_api.application.library_service import ImportItem, ReferencePage
from latex_api.domain.errors import InvalidInput
from latex_api.domain.library import Reference

from ..deps import Ctx, get_container
from ..problems import problem_responses
from .files import content_disposition

router = APIRouter(tags=["library"])

ReferenceId = Annotated[uuid.UUID, Path(alias="referenceId")]
ProjectId = Annotated[uuid.UUID, Path(alias="projectId")]
QueryText = Annotated[str, Query(max_length=200, description="Case-insensitive AND of terms")]
Cursor = Annotated[str | None, Query(max_length=2048)]
Limit = Annotated[int, Query(ge=1, le=200)]
BIBTEX_MEDIA_TYPE = "text/x-bibtex; charset=utf-8"


def reference_dto(r: Reference) -> dto.Reference:
    d = r.data
    return dto.Reference(
        id=r.id,
        citekey=d.citekey,
        entry_type=d.entry_type,
        fields=[dto.ReferenceField(name=n, value=v) for n, v in d.fields],
        doi=d.doi,
        author=d.author,
        title=d.title,
        year=d.year,
        project_count=len(r.projects),
        projects=[dto.ProjectSummary(id=p.id, display_name=p.display_name) for p in r.projects],
        file=None
        if r.file is None
        else dto.ReferenceFile(
            original_name=r.file.original_name,
            size_bytes=r.file.size_bytes,
            added_at=r.file.added_at,
            expires_at=r.file.expires_at,
        ),
        collections=[dto.CollectionSummary(id=c.id, name=c.name) for c in r.collections],
        tags=[dto.TagSummary(id=t.id, name=t.name, color=t.color) for t in r.tags],
        favorite=r.favorite,
        reading_state=r.reading_state,
        created_at=r.created_at,
        updated_at=r.updated_at,
    )


def _page(page: ReferencePage) -> dto.ReferenceList:
    return dto.ReferenceList(
        items=[reference_dto(r) for r in page.items],
        total=page.total,
        next_cursor=page.next_cursor,
    )


def _warning(w: BibtexWarning) -> dto.ImportWarning:
    return dto.ImportWarning(
        kind=w.kind,  # type: ignore[arg-type]
        message=w.message,
        line=w.line,
        key=w.key,
        reason=w.reason,
    )


def _item(i: ImportItem) -> dto.ImportItem:
    return dto.ImportItem(
        citekey=i.data.citekey,
        entry_type=i.data.entry_type,
        title=i.data.title,
        status=i.status,  # type: ignore[arg-type]
        existing_id=i.existing_id,
        reason=i.reason,  # type: ignore[arg-type]
    )


def file_status_dto(s: LibraryFileStatus) -> dto.LibraryFileStatus:
    return dto.LibraryFileStatus(
        path=s.path,
        state=s.state.value,
        stale=s.stale,
        reference_count=s.reference_count,
        loaded=s.loaded,
        root_tex=s.root_tex,
    )


def parse_uuid(value: str, field: str) -> str:
    try:
        return str(uuid.UUID(value))
    except ValueError as exc:
        raise InvalidInput(f"{field} must be an id", code="ID_INVALID") from exc


# --- library -------------------------------------------------------------------------------


@router.get(
    "/library/references",
    operation_id="listReferences",
    response_model=dto.ReferenceList,
    responses=problem_responses(404, 422),
)
def list_references(
    request: Request,
    ctx: Ctx,
    query: QueryText = "",
    project_id: Annotated[
        uuid.UUID | None,
        Query(alias="projectId", description="Only references this project uses"),
    ] = None,
    cursor: Cursor = None,
    limit: Limit = 50,
) -> dto.ReferenceList:
    """The library, sorted by citekey. ``query`` matches citekey/author/title/year/type/doi."""
    page = get_container(request).library.search(
        ctx,
        query=query,
        project_id=str(project_id) if project_id else None,
        cursor=cursor,
        limit=limit,
    )
    return _page(page)


@router.post(
    "/library/references",
    operation_id="createReference",
    status_code=status.HTTP_201_CREATED,
    response_model=dto.Reference,
    responses=problem_responses(403, 409, 413, 422),
)
def create_reference(body: dto.BibtexRequest, request: Request, ctx: Ctx) -> dto.Reference:
    """Add exactly one BibTeX entry (422 otherwise); 409 ``REFERENCE_CITEKEY_TAKEN`` when the
    citekey exists ignoring case (``existingId`` in the problem)."""
    return reference_dto(get_container(request).library.create(ctx, body.bibtex))


@router.post(
    "/library/references/batch/usage",
    operation_id="setReferencesUsage",
    response_model=dto.ReferenceBatchResult,
    responses=problem_responses(403, 404, 422),
)
def set_references_usage(
    body: dto.ReferenceBatchUsageRequest, request: Request, ctx: Ctx
) -> dto.ReferenceBatchResult:
    """Use (or stop using) several references in one project; all or nothing. Regenerates the
    project's ``pliego.bib``."""
    items = get_container(request).library.set_usage_batch(
        ctx,
        [parse_uuid(i, "referenceIds") for i in body.reference_ids],
        parse_uuid(body.project_id, "projectId"),
        used=body.used,
    )
    return dto.ReferenceBatchResult(items=[reference_dto(r) for r in items])


@router.get(
    "/library/references/{referenceId}",
    operation_id="getReference",
    response_model=dto.Reference,
    responses=problem_responses(404),
)
def get_reference(reference_id: ReferenceId, request: Request, ctx: Ctx) -> dto.Reference:
    return reference_dto(get_container(request).library.get(ctx, str(reference_id)))


@router.put(
    "/library/references/{referenceId}",
    operation_id="replaceReference",
    response_model=dto.Reference,
    responses=problem_responses(403, 404, 409, 413, 422),
)
def replace_reference(
    reference_id: ReferenceId, body: dto.BibtexRequest, request: Request, ctx: Ctx
) -> dto.Reference:
    """Replace the entry with exactly one BibTeX entry; the citekey may change if it is free.
    Regenerates ``pliego.bib`` of every project that uses it."""
    view = get_container(request).library.replace(ctx, str(reference_id), body.bibtex)
    return reference_dto(view)


@router.delete(
    "/library/references/{referenceId}",
    operation_id="deleteReference",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=problem_responses(403, 404),
)
def delete_reference(reference_id: ReferenceId, request: Request, ctx: Ctx) -> Response:
    """Delete the reference, its usages and its PDF; the projects that used it are regenerated."""
    get_container(request).library.delete(ctx, str(reference_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- temporary PDFs (ADR-0014) ---------------------------------------------------------------


@router.put(
    "/library/references/{referenceId}/file",
    operation_id="saveReferenceFile",
    response_model=dto.Reference,
    responses=problem_responses(403, 404, 413, 422),
)
def save_reference_file(
    reference_id: ReferenceId,
    request: Request,
    ctx: Ctx,
    file: Annotated[UploadFile, File(description="The PDF")],
) -> dto.Reference:
    """Attach a PDF (multipart), replacing the one it had. It is a temporary copy: it is deleted
    30 days after it was last opened."""
    view = get_container(request).reference_files.save(
        ctx, str(reference_id), name=file.filename, source=file.file
    )
    return reference_dto(view)


@router.get(
    "/library/references/{referenceId}/file",
    operation_id="getReferenceFile",
    response_class=Response,
    responses={
        200: {
            "description": "The PDF, inline; supports byte ranges",
            "content": {"application/pdf": {"schema": {"type": "string", "format": "binary"}}},
        },
        **problem_responses(404),
    },
)
def get_reference_file(reference_id: ReferenceId, request: Request, ctx: Ctx) -> Response:
    """Opening the PDF postpones its expiry. 404 ``REFERENCE_FILE_NOT_FOUND`` without one."""
    pdf = get_container(request).reference_files.open(ctx, str(reference_id))
    return FileResponse(
        pdf.path,
        media_type="application/pdf",
        headers={
            "Cache-Control": "private, no-cache",
            "Content-Disposition": content_disposition(True, pdf.filename),
            "Content-Security-Policy": "default-src 'none'",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.delete(
    "/library/references/{referenceId}/file",
    operation_id="deleteReferenceFile",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=problem_responses(403, 404),
)
def delete_reference_file(reference_id: ReferenceId, request: Request, ctx: Ctx) -> Response:
    """Delete the PDF and keep the reference (idempotent)."""
    get_container(request).reference_files.remove(ctx, str(reference_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete(
    "/library/files",
    operation_id="deleteReferenceFiles",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=problem_responses(403),
)
def delete_reference_files(request: Request, ctx: Ctx) -> Response:
    """Delete every temporary PDF of the library; the references stay."""
    get_container(request).reference_files.remove_all(ctx)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/library/import/preview",
    operation_id="previewLibraryImport",
    response_model=dto.ImportPreview,
    responses=problem_responses(413, 422),
)
def preview_import(body: dto.BibtexRequest, request: Request, ctx: Ctx) -> dto.ImportPreview:
    """Classify each entry as ``new``, ``identical`` or ``conflict`` (by citekey or DOI). Writes
    nothing."""
    preview = get_container(request).library.preview_import(ctx, body.bibtex)
    return dto.ImportPreview(
        items=[_item(i) for i in preview.items],
        warnings=[_warning(w) for w in preview.warnings],
    )


@router.post(
    "/library/import",
    operation_id="importLibrary",
    response_model=dto.ImportResult,
    responses=problem_responses(403, 413, 422),
)
def import_library(body: dto.ImportRequest, request: Request, ctx: Ctx) -> dto.ImportResult:
    """Import a ``.bib`` in one transaction (all or nothing); conflicts are skipped unless
    resolved with ``replace``."""
    result = get_container(request).library.import_bibtex(ctx, body.bibtex, body.resolutions)
    return dto.ImportResult(
        created=result.created, replaced=result.replaced, skipped=result.skipped
    )


@router.get(
    "/library/export",
    operation_id="exportLibrary",
    response_class=Response,
    responses={
        200: {
            "description": "BibTeX",
            "content": {"text/x-bibtex": {"schema": {"type": "string"}}},
        },
        **problem_responses(404, 422),
    },
)
def export_library(
    request: Request,
    ctx: Ctx,
    project_id: Annotated[
        uuid.UUID | None,
        Query(alias="projectId", description="Only the references this project uses"),
    ] = None,
    ids: Annotated[
        str | None,
        Query(max_length=20_000, description="Comma-separated reference ids (unknown ignored)"),
    ] = None,
) -> Response:
    """BibTeX of the library (or a subset), sorted by citekey."""
    reference_ids = (
        [parse_uuid(i.strip(), "ids") for i in ids.split(",") if i.strip()] if ids else None
    )
    text = get_container(request).library.export(
        ctx,
        project_id=str(project_id) if project_id else None,
        reference_ids=reference_ids,
    )
    return Response(
        content=text.encode("utf-8"),
        media_type=BIBTEX_MEDIA_TYPE,
        headers={"Content-Disposition": 'attachment; filename="library.bib"'},
    )


# --- project usage and the generated file ------------------------------------------------------


@router.get(
    "/projects/{projectId}/references",
    operation_id="listProjectReferences",
    response_model=dto.ReferenceList,
    responses=problem_responses(404, 422),
)
def list_project_references(
    project_id: ProjectId,
    request: Request,
    ctx: Ctx,
    query: QueryText = "",
    cursor: Cursor = None,
    limit: Limit = 50,
) -> dto.ReferenceList:
    """The library references this project uses (same shape as ``GET /library/references``)."""
    page = get_container(request).library.search(
        ctx, query=query, project_id=str(project_id), cursor=cursor, limit=limit
    )
    return _page(page)


@router.put(
    "/projects/{projectId}/references/{referenceId}",
    operation_id="useReference",
    response_model=dto.Reference,
    responses=problem_responses(403, 404),
)
def use_reference(
    project_id: ProjectId, reference_id: ReferenceId, request: Request, ctx: Ctx
) -> dto.Reference:
    """Use the reference in the project (idempotent); regenerates ``pliego.bib``."""
    view = get_container(request).library.set_usage(
        ctx, str(project_id), str(reference_id), used=True
    )
    return reference_dto(view)


@router.delete(
    "/projects/{projectId}/references/{referenceId}",
    operation_id="unuseReference",
    response_model=dto.Reference,
    responses=problem_responses(403, 404),
)
def unuse_reference(
    project_id: ProjectId, reference_id: ReferenceId, request: Request, ctx: Ctx
) -> dto.Reference:
    """Stop using the reference in the project (idempotent); regenerates ``pliego.bib``."""
    view = get_container(request).library.set_usage(
        ctx, str(project_id), str(reference_id), used=False
    )
    return reference_dto(view)


@router.get(
    "/projects/{projectId}/library-file",
    operation_id="getLibraryFile",
    response_model=dto.LibraryFileStatus,
    responses=problem_responses(404),
)
def get_library_file(project_id: ProjectId, request: Request, ctx: Ctx) -> dto.LibraryFileStatus:
    """State of the generated ``pliego.bib`` and whether the root ``.tex`` loads it."""
    return file_status_dto(get_container(request).library_file.status(ctx, str(project_id)))


@router.post(
    "/projects/{projectId}/library-file/restore",
    operation_id="restoreLibraryFile",
    response_model=dto.LibraryFileStatus,
    responses=problem_responses(403, 404, 409, 503),
)
def restore_library_file(
    project_id: ProjectId, request: Request, ctx: Ctx
) -> dto.LibraryFileStatus:
    """Overwrite ``pliego.bib`` with the generated version (discarding edits made on disk)."""
    view = get_container(request).library_file.restore(ctx, str(project_id))
    return file_status_dto(view)


@router.post(
    "/projects/{projectId}/library-file/adopt-edits",
    operation_id="adoptLibraryFileEdits",
    response_model=dto.AdoptEditsResult,
    responses=problem_responses(403, 404, 409, 413, 422, 503),
)
def adopt_library_file_edits(
    project_id: ProjectId, request: Request, ctx: Ctx
) -> dto.AdoptEditsResult:
    """Import the edited ``pliego.bib`` into the library (update or create each entry and use
    it; drop usages the file no longer lists), then regenerate it."""
    summary = get_container(request).library_file.adopt_edits(ctx, str(project_id))
    return dto.AdoptEditsResult(
        created=summary.created,
        updated=summary.updated,
        unchanged=summary.unchanged,
        removed=summary.removed,
        file=file_status_dto(summary.file),
    )
