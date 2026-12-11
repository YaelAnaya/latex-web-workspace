"""Builds, logs, diagnostics, artifacts (PDF) and SyncTeX routes."""

from __future__ import annotations

import re
import uuid
from collections.abc import Iterator, Sequence
from typing import Annotated, BinaryIO, Literal

from fastapi import APIRouter, Body, Header, Path, Query, Request, Response, status
from fastapi.responses import StreamingResponse
from latexws_contracts import builds as dto
from latexws_contracts.lsp import LspDiagnosticsMessage

from latex_api.application.builds_service import (
    BuildView,
    DiagnosticsView,
    ForwardSync,
    InverseSync,
    LatestArtifactView,
    LogView,
    SyncView,
)
from latex_api.domain.builds import ArtifactRecord, WorkerInfo

from ..deps import Ctx, get_container
from ..problems import problem_response, problem_responses

router = APIRouter(tags=["builds"])

ProjectId = Annotated[uuid.UUID, Path(alias="projectId")]
BuildId = Annotated[uuid.UUID, Path(alias="buildId")]
ArtifactId = Annotated[uuid.UUID, Path(alias="artifactId")]
P = "/projects/{projectId}"
CHUNK = 64 * 1024
_RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")


# --- mapping --------------------------------------------------------------------


def build_dto(view: BuildView) -> dto.Build:
    b = view.build
    return dto.Build(
        id=b.id,
        project_id=b.project_id,
        root_tex=b.root_tex,
        engine=b.engine.value,
        status=b.status.value,
        trigger=b.trigger.value,
        source_label="stale" if view.source_label == "stale" else "saved",
        artifact_id=b.artifact_id,
        error_code=b.error_code,
        error_message=view.error_message,
        exit_code=b.exit_code,
        created_at=b.created_at,
        started_at=b.started_at,
        finished_at=b.finished_at,
        log_truncated=b.log_truncated,
        coalesced=view.coalesced,
    )


def worker_dto(info: WorkerInfo) -> dto.WorkerStatus:
    state = info.state if info.state in ("idle", "busy", "stopping") else "unknown"
    return dto.WorkerStatus(
        available=info.available,
        state=state,  # type: ignore[arg-type]
        heartbeat_age_seconds=round(info.age_seconds, 1) if info.age_seconds is not None else None,
        worker_version=info.worker_version,
    )


def artifact_dto(a: ArtifactRecord) -> dto.Artifact:
    return dto.Artifact(
        id=a.id,
        project_id=a.project_id,
        build_id=a.build_id,
        pdf_sha256=a.pdf_sha256,
        byte_length=a.byte_length,
        has_synctex=a.synctex_key is not None,
        server_validated=a.server_validated,
        created_at=a.created_at,
    )


def log_dto(view: LogView) -> dto.LogChunk:
    return dto.LogChunk(
        build_id=view.build_id,
        offset=view.offset,
        next_offset=view.next_offset,
        text=view.text,
        size=view.size,
        eof=view.eof,
        truncated=view.truncated,
    )


def diagnostics_dto(view: DiagnosticsView) -> dto.DiagnosticList:
    items = []
    for item in view.items:
        d = item.diagnostic
        rng = None
        if d.path is not None and d.line is not None:
            pos = dto.Position(line=d.line, character=0)
            rng = dto.Range(start=pos, end=pos)
        severity = d.severity if d.severity in ("error", "warning", "info") else "info"
        items.append(
            dto.Diagnostic(
                source="build",
                message=d.message,
                severity=severity,  # type: ignore[arg-type]
                path=d.path,
                range=rng,
                build_id=item.build_id,
                tool=d.tool,
                raw=d.raw or None,
                stale=item.stale,
            )
        )
    return dto.DiagnosticList(build_id=view.build_id, items=items, stale=view.stale)


def lsp_diagnostic_dtos(
    messages: Sequence[LspDiagnosticsMessage], path: str | None
) -> list[dto.Diagnostic]:
    items: list[dto.Diagnostic] = []
    for message in messages:
        for d in message.diagnostics:
            if path is not None and d.path != path:
                continue
            start, end = d.range.start, d.range.end
            items.append(
                dto.Diagnostic(
                    source="lsp",
                    message=d.message,
                    severity=d.severity,
                    path=d.path,
                    range=dto.Range(
                        start=dto.Position(line=start.line, character=start.character),
                        end=dto.Position(line=end.line, character=end.character),
                    ),
                    stale=d.stale,
                )
            )
    return items


def latest_dto(view: LatestArtifactView) -> dto.LatestArtifact:
    return dto.LatestArtifact(
        artifact=artifact_dto(view.artifact),
        build=build_dto(view.build),
        stale=view.stale,
        changed_paths=view.changed_paths,
        dirty_paths=view.dirty_paths,
    )


def sync_dto(view: SyncView) -> dto.SyncBoxesResult | dto.SyncLocationsResult:
    if view.boxes is not None:
        return dto.SyncBoxesResult(
            artifact_id=view.artifact_id,
            boxes=[
                dto.SyncBox(page=p, x=x, y=y, width=w, height=h) for p, x, y, w, h in view.boxes
            ],
        )
    return dto.SyncLocationsResult(
        artifact_id=view.artifact_id,
        locations=[
            dto.SyncLocation(
                path=path, position=dto.Position(line=line, character=ch), disk_hash=digest
            )
            for path, line, ch, digest in view.locations or ()
        ],
    )


# --- builds ---------------------------------------------------------------------


@router.post(
    f"{P}/builds",
    operation_id="createBuild",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=dto.Build,
    responses=problem_responses(401, 403, 404, 409, 422),
)
def create_build(
    project_id: ProjectId,
    request: Request,
    ctx: Ctx,
    body: Annotated[dto.BuildCreateRequest | None, Body()] = None,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key", max_length=128)] = None,
) -> dto.Build:
    """Queue a build of the saved files (trusted projects; `builds:run`).

    Requests coalesce into the project's queued build. Repeating a request with the same
    `Idempotency-Key` returns the same build; a different payload with that key is a 409.
    CLI/MCP get 409 `DIRTY_DOCUMENT` while the editor has unsaved changes unless `savedOnly`.
    """
    body = body or dto.BuildCreateRequest()
    view = get_container(request).builds.request_build(
        ctx,
        str(project_id),
        root_tex=body.root_tex,
        engine=body.engine,
        saved_only=body.saved_only,
        idempotency_key=idempotency_key,
    )
    return build_dto(view)


@router.get(
    f"{P}/builds",
    operation_id="listBuilds",
    response_model=dto.BuildList,
    responses=problem_responses(401, 403, 404, 422),
)
def list_builds(
    project_id: ProjectId,
    request: Request,
    ctx: Ctx,
    cursor: Annotated[str | None, Query(max_length=2048)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 20,
) -> dto.BuildList:
    """Builds of the project, newest first, plus the worker availability."""
    views, next_cursor, worker = get_container(request).builds.list_builds(
        ctx, str(project_id), cursor=cursor, limit=limit
    )
    return dto.BuildList(
        items=[build_dto(v) for v in views], next_cursor=next_cursor, worker=worker_dto(worker)
    )


@router.get(
    f"{P}/builds/{{buildId}}",
    operation_id="getBuild",
    response_model=dto.Build,
    responses=problem_responses(401, 403, 404),
)
def get_build(project_id: ProjectId, build_id: BuildId, request: Request, ctx: Ctx) -> dto.Build:
    return build_dto(get_container(request).builds.get_build(ctx, str(project_id), str(build_id)))


@router.post(
    f"{P}/builds/{{buildId}}/cancel",
    operation_id="cancelBuild",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=dto.Build,
    responses=problem_responses(401, 403, 404),
)
def cancel_build(project_id: ProjectId, build_id: BuildId, request: Request, ctx: Ctx) -> dto.Build:
    """Cancel a queued or running build (idempotent; finished builds are returned as is)."""
    view = get_container(request).builds.cancel(ctx, str(project_id), str(build_id))
    return build_dto(view)


@router.get(
    f"{P}/builds/{{buildId}}/logs",
    operation_id="getBuildLogs",
    response_model=dto.LogChunk,
    responses=problem_responses(401, 403, 404, 422),
)
def get_build_logs(
    project_id: ProjectId,
    build_id: BuildId,
    request: Request,
    ctx: Ctx,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=1024 * 1024)] = 64 * 1024,
) -> dto.LogChunk:
    """Incremental log by byte offset (live while running, cached afterwards)."""
    view = get_container(request).builds.read_log(
        ctx, str(project_id), str(build_id), offset=offset, limit=limit
    )
    return log_dto(view)


@router.get(
    f"{P}/diagnostics",
    operation_id="listDiagnostics",
    response_model=dto.DiagnosticList,
    responses=problem_responses(401, 403, 404, 422),
)
def list_diagnostics(
    project_id: ProjectId,
    request: Request,
    ctx: Ctx,
    source: Literal["all", "build", "lsp"] = "all",
    build_id: Annotated[uuid.UUID | None, Query(alias="buildId")] = None,
    path: Annotated[str | None, Query(max_length=1024)] = None,
) -> dto.DiagnosticList:
    """Diagnostics of the project, merged from both sources by default (`source=all`).

    `build` items come from `buildId` (default: the latest finished build) and carry `stale`
    when the file changed since that build's snapshot. `lsp` items are the language server's
    current diagnostics per file (live, so `buildId` does not apply to them; empty when the
    server has published none). `source=build` or `source=lsp` selects one of them.
    """
    container = get_container(request)
    view = container.builds.diagnostics(
        ctx,
        str(project_id),
        source=source,
        build_id=str(build_id) if build_id else None,
        path=path,
    )
    result = diagnostics_dto(view)
    lsp = getattr(container, "lsp", None)
    if source in ("all", "lsp") and lsp is not None:
        result.items.extend(lsp_diagnostic_dtos(lsp.current_diagnostics(str(project_id)), path))
    return result


# --- artifacts ------------------------------------------------------------------


@router.get(
    f"{P}/artifacts/latest",
    operation_id="getLatestArtifact",
    response_model=dto.LatestArtifact,
    responses=problem_responses(401, 403, 404),
)
def get_latest_artifact(project_id: ProjectId, request: Request, ctx: Ctx) -> dto.LatestArtifact:
    """The last valid PDF of the project and whether sources changed since its build."""
    return latest_dto(get_container(request).builds.latest_artifact(ctx, str(project_id)))


def _parse_range(header: str | None, size: int) -> tuple[int, int] | None | Literal["invalid"]:
    """Single byte range → (start, end inclusive); None = whole file; "invalid" = 416."""
    if header is None:
        return None
    match = _RANGE_RE.match(header.strip())
    if match is None:
        return None  # multiple or malformed ranges: ignore and send everything
    first, last = match.groups()
    if first == "" and last == "":
        return None
    if first == "":
        length = int(last)
        if length == 0:
            return "invalid"
        return max(0, size - length), size - 1
    start = int(first)
    end = int(last) if last else size - 1
    if start >= size or end < start:
        return "invalid"
    return start, min(end, size - 1)


def _iter_file(handle: BinaryIO, start: int, length: int) -> Iterator[bytes]:
    try:
        handle.seek(start)
        remaining = length
        while remaining > 0:
            data = handle.read(min(CHUNK, remaining))
            if not data:
                break
            remaining -= len(data)
            yield data
    finally:
        handle.close()


@router.get(
    f"{P}/artifacts/{{artifactId}}/pdf",
    operation_id="getArtifactPdf",
    response_class=Response,
    responses={
        200: {"content": {"application/pdf": {}}, "description": "The PDF"},
        206: {"content": {"application/pdf": {}}, "description": "Requested byte range"},
        304: {"description": "Not modified (ETag matches)"},
        **problem_responses(401, 403, 404, 416),
    },
)
def get_artifact_pdf(
    project_id: ProjectId,
    artifact_id: ArtifactId,
    request: Request,
    ctx: Ctx,
    download: Annotated[bool, Query()] = False,
) -> Response:
    """Authenticated PDF with `Range`/206 and a strong immutable ETag (the PDF sha256)."""
    return _pdf_response(request, ctx, project_id, artifact_id, download, head=False)


@router.head(
    f"{P}/artifacts/{{artifactId}}/pdf",
    operation_id="headArtifactPdf",
    response_class=Response,
    responses={
        200: {"description": "Headers of the PDF (no body)"},
        206: {"description": "Headers of the requested byte range (no body)"},
        304: {"description": "Not modified (ETag matches)"},
        **problem_responses(401, 403, 404, 416),
    },
)
def head_artifact_pdf(
    project_id: ProjectId,
    artifact_id: ArtifactId,
    request: Request,
    ctx: Ctx,
    download: Annotated[bool, Query()] = False,
) -> Response:
    """Same status and headers as the GET (ETag, Content-Length, Accept-Ranges), no body."""
    return _pdf_response(request, ctx, project_id, artifact_id, download, head=True)


def _pdf_response(
    request: Request,
    ctx: Ctx,
    project_id: uuid.UUID,
    artifact_id: uuid.UUID,
    download: bool,
    *,
    head: bool,
) -> Response:
    view = get_container(request).builds.open_pdf(ctx, str(project_id), str(artifact_id))
    etag = f'"{view.artifact.pdf_sha256}"'
    disposition = "attachment" if download else "inline"
    headers = {
        "ETag": etag,
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": f'{disposition}; filename="{view.filename}"',
    }
    if_none_match = request.headers.get("if-none-match")
    if if_none_match and etag in [v.strip() for v in if_none_match.split(",")]:
        return Response(status_code=304, headers=headers)
    handle, size = view.open()
    wanted = _parse_range(request.headers.get("range"), size)
    if_range = request.headers.get("if-range")
    if if_range is not None and if_range.strip() != etag:
        wanted = None  # the client's copy is a different version: send the whole file
    if wanted == "invalid":
        handle.close()
        response = problem_response(
            status=416,
            code="RANGE_NOT_SATISFIABLE",
            detail="Requested range is outside the file",
            request_id=ctx.request_id,
            headers={**headers, "Content-Range": f"bytes */{size}"},
        )
        return response
    if wanted is None:
        start, length, code = 0, size, 200
    else:
        start, end = wanted
        length, code = end - start + 1, 206
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
    headers["Content-Length"] = str(length)
    if head:
        handle.close()
        return Response(status_code=code, headers=headers, media_type="application/pdf")
    return StreamingResponse(
        _iter_file(handle, start, length),
        status_code=code,
        media_type="application/pdf",
        headers=headers,
    )


@router.post(
    f"{P}/artifacts/{{artifactId}}/sync",
    operation_id="syncArtifact",
    response_model=dto.SyncResult,
    responses=problem_responses(401, 403, 404, 409, 422, 503),
)
async def sync_artifact(
    project_id: ProjectId,
    artifact_id: ArtifactId,
    request: Request,
    ctx: Ctx,
    body: Annotated[dto.SyncRequest, Body()],
) -> dto.SyncBoxesResult | dto.SyncLocationsResult:
    """SyncTeX forward (source position → PDF boxes) or inverse (PDF point → sources).

    Forward requires `diskHash` to equal the hash recorded for that file in the build
    (409 `SYNC_STALE` otherwise). Inverse locations carry the snapshot `diskHash` so the
    client can tell whether its buffer still matches before jumping.
    """
    query: ForwardSync | InverseSync
    if isinstance(body, dto.ForwardSyncRequest):
        query = ForwardSync(body.path, body.position.line, body.position.character, body.disk_hash)
    else:
        query = InverseSync(body.page, body.x, body.y)
    view = await get_container(request).builds.sync(ctx, str(project_id), str(artifact_id), query)
    return sync_dto(view)
