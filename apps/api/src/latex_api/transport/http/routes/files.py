"""Project tree, file operations and asset download (M2-02).

Paths travel in the query string or body, never in the URL path.
"""

from __future__ import annotations

import uuid
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import APIRouter, File, Form, Path, Query, Request, Response, UploadFile, status
from latexws_contracts import files as dto

from latex_api.domain.errors import InvalidInput
from latex_api.domain.files import NodeInfo

from ..deps import Ctx, get_container
from ..problems import problem_responses

router = APIRouter(tags=["files"])

ProjectId = Annotated[uuid.UUID, Path(alias="projectId")]
PathQuery = Annotated[str, Query(min_length=1, max_length=1024)]


def file_entry(node: NodeInfo) -> dto.FileEntry:
    return dto.FileEntry(
        name=node.name,
        path=node.path,
        kind=node.kind.value,
        size=node.size,
        modified_at=node.modified_at,
        textual=node.textual,
    )


@router.get(
    "/projects/{projectId}/files",
    operation_id="listFiles",
    response_model=dto.FileList,
    responses=problem_responses(401, 403, 404, 422, 503),
)
def list_files(
    project_id: ProjectId,
    request: Request,
    ctx: Ctx,
    parent: Annotated[str, Query(max_length=1024)] = "",
    cursor: Annotated[str | None, Query(max_length=2048)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 200,
    include_aux: Annotated[bool, Query(alias="includeAux")] = False,
) -> dto.FileList:
    """One directory level: directories first, natural order; symlinks and ``.git``/``.latexws``
    are never listed, LaTeX auxiliary outputs only with ``includeAux=true``."""
    parent_norm, nodes, next_cursor = get_container(request).files.list_files(
        ctx,
        str(project_id),
        parent=parent,
        cursor=cursor,
        limit=limit,
        include_aux=include_aux,
    )
    return dto.FileList(
        parent=parent_norm, items=[file_entry(n) for n in nodes], next_cursor=next_cursor
    )


@router.get(
    "/projects/{projectId}/files/manifest",
    operation_id="getFileManifest",
    response_model=dto.FileManifest,
    responses=problem_responses(401, 403, 404, 422, 503),
)
def get_file_manifest(
    project_id: ProjectId,
    request: Request,
    ctx: Ctx,
    path: Annotated[str, Query(max_length=1024)] = "",
) -> dto.FileManifest:
    """Precondition hash for rename/delete: ``diskHash`` of a file, or the manifest hash of a
    directory (every entry below it, including hidden ones, with file hashes)."""
    view = get_container(request).files.get_manifest(ctx, str(project_id), path)
    return dto.FileManifest(
        path=view.path,
        kind="dir" if view.kind.value == "dir" else "file",
        hash=view.hash,
        entry_count=view.entry_count,
    )


@router.post(
    "/projects/{projectId}/files",
    operation_id="createFile",
    status_code=status.HTTP_201_CREATED,
    response_model=dto.FileEntry,
    responses=problem_responses(401, 403, 404, 409, 413, 422, 503),
)
def create_file(
    project_id: ProjectId,
    request: Request,
    ctx: Ctx,
    path: Annotated[str, Form(min_length=1, max_length=1024)],
    kind: Annotated[Literal["directory", "asset"], Form()],
    file: Annotated[UploadFile | None, File(description="Asset bytes (kind=asset)")] = None,
    generation: Annotated[
        str | None,
        Form(min_length=1, max_length=64, description="Editor lease generation (browser)"),
    ] = None,
) -> dto.FileEntry:
    """Create a directory or upload an asset (multipart). Never overwrites an existing entry.
    Text files are created with ``PUT …/document`` and ``If-None-Match: *``. The browser editor
    sends its lease ``generation`` (``409 LEASE_CONFLICT`` while another tab holds the lease)."""
    files = get_container(request).files
    if kind == "directory":
        if file is not None:
            raise InvalidInput("Directories do not take a file part")
        node = files.create_directory(ctx, str(project_id), path, generation=generation)
    else:
        if file is None:
            raise InvalidInput("Asset upload requires a file part", code="FILE_PART_REQUIRED")
        node = files.upload_asset(ctx, str(project_id), path, file.file, generation=generation)
    return file_entry(node)


@router.post(
    "/projects/{projectId}/files/rename",
    operation_id="renameFile",
    response_model=dto.FileEntry,
    responses=problem_responses(401, 403, 404, 409, 412, 422, 428, 503),
)
def rename_file(
    project_id: ProjectId, body: dto.FileRenameRequest, request: Request, ctx: Ctx
) -> dto.FileEntry:
    """Rename/move without overwriting. Files need ``baseHash``, directories ``manifestHash``.
    Browser: ``generation`` of the lease holder; ``409 DRAFT_RECOVERY_PENDING`` while a path
    below holds another session's recovery draft."""
    node = get_container(request).files.rename(
        ctx,
        str(project_id),
        source=body.source,
        target=body.to,
        base_hash=body.base_hash,
        manifest=body.manifest_hash,
        generation=body.generation,
    )
    return file_entry(node)


@router.delete(
    "/projects/{projectId}/files",
    operation_id="deleteFile",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=problem_responses(401, 403, 404, 409, 412, 422, 428, 503),
)
def delete_file(
    project_id: ProjectId,
    request: Request,
    ctx: Ctx,
    path: PathQuery,
    expected_hash: Annotated[
        str | None, Query(alias="expectedHash", pattern=r"^[0-9a-f]{64}$")
    ] = None,
    confirm: bool = False,
    generation: Annotated[str | None, Query(min_length=1, max_length=64)] = None,
) -> Response:
    """Delete a file (``expectedHash`` = diskHash) or a directory tree (``expectedHash`` =
    manifest hash). Requires ``confirm=true``. Browser: ``generation`` of the lease holder;
    ``409 DRAFT_RECOVERY_PENDING`` while a path below holds another session's recovery draft."""
    get_container(request).files.delete(
        ctx,
        str(project_id),
        path=path,
        expected_hash=expected_hash,
        confirm=confirm,
        generation=generation,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _content_disposition(inline: bool, filename: str) -> str:
    fallback = "".join(c if 0x20 < ord(c) < 0x7F and c not in '"\\;' else "_" for c in filename)
    disposition = "inline" if inline else "attachment"
    return f"{disposition}; filename=\"{fallback}\"; filename*=UTF-8''{quote(filename, safe='')}"


@router.get(
    "/projects/{projectId}/assets",
    operation_id="getAsset",
    response_class=Response,
    responses={
        200: {
            "description": "Asset bytes (images/PDF inline, anything else as an attachment)",
            "content": {
                "application/octet-stream": {"schema": {"type": "string", "format": "binary"}},
                "image/png": {"schema": {"type": "string", "format": "binary"}},
                "image/jpeg": {"schema": {"type": "string", "format": "binary"}},
                "application/pdf": {"schema": {"type": "string", "format": "binary"}},
            },
        },
        304: {"description": "Not modified (If-None-Match)"},
        **problem_responses(401, 403, 404, 413, 422, 503),
    },
)
def get_asset(project_id: ProjectId, path: PathQuery, request: Request, ctx: Ctx) -> Response:
    """Bounded download with a safe content type allowlist, ``nosniff`` and a strong ETag."""
    asset = get_container(request).files.read_asset(ctx, str(project_id), path)
    etag = f'"{asset.disk_hash}"'
    headers = {
        "ETag": etag,
        "Cache-Control": "private, no-cache",
        "Content-Disposition": _content_disposition(asset.inline, asset.filename),
        "Content-Security-Policy": "default-src 'none'"
        + ("" if asset.media_type == "application/pdf" else "; sandbox"),
        "X-Content-Type-Options": "nosniff",
    }
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
    return Response(content=asset.data, media_type=asset.media_type, headers=headers)
