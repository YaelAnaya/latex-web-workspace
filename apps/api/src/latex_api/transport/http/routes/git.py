"""Local Git routes (FR-14): status, diff, log, init, stage/unstage, commit, identity."""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Path, Query, Request
from latexws_contracts import git as dto

from latex_api.application.git_service import DiffView, StatusView
from latex_api.domain.git import CommitInfo, FileChange, GitIdentityValue

from ..deps import Ctx, get_container
from ..problems import problem_responses

router = APIRouter(tags=["git"])

ProjectId = Annotated[uuid.UUID, Path(alias="projectId")]
P = "/projects/{projectId}/git"
_READ_ERRORS = problem_responses(401, 403, 404, 409, 422, 503)
_WRITE_ERRORS = problem_responses(401, 403, 404, 409, 422, 503)


# --- mapping --------------------------------------------------------------------


def _change(c: FileChange) -> dto.GitFileChange:
    return dto.GitFileChange(
        path=c.path,
        orig_path=c.orig_path,
        kind=c.kind,  # type: ignore[arg-type]
        submodule=c.submodule,
    )


def _identity(value: GitIdentityValue | None) -> dto.GitIdentity | None:
    return None if value is None else dto.GitIdentity(name=value.name, email=value.email)


def status_dto(view: StatusView) -> dto.GitStatus:
    base = dto.GitStatus(
        repository=view.repository,
        parent_repository=view.parent_repository,
        dirty_paths=list(view.dirty_paths),
        identity=_identity(view.identity),
    )
    p = view.parsed
    if p is None:
        return base
    return base.model_copy(
        update={
            "branch": p.branch,
            "head": p.head,
            "detached": p.detached,
            "initial": p.initial,
            "operation": view.operation,
            "staged": [_change(c) for c in p.staged],
            "unstaged": [_change(c) for c in p.unstaged],
            "untracked": [_change(c) for c in p.untracked],
            "conflicted": [
                dto.GitConflict(path=c.path, kind=c.kind)  # type: ignore[arg-type]
                for c in p.conflicted
            ],
            "truncated": p.truncated,
            "status_token": p.token(),
            "can_commit": view.can_commit,
            "blocked_reason": view.blocked,
        }
    )


def commit_dto(c: CommitInfo) -> dto.GitCommitSummary:
    return dto.GitCommitSummary(
        hash=c.hash,
        short_hash=c.short_hash,
        author_name=c.author_name,
        author_email=c.author_email,
        authored_at=c.authored_at,
        subject=c.subject,
        parents=list(c.parents),
    )


def diff_dto(view: DiffView) -> dto.GitDiff:
    r = view.result
    return dto.GitDiff(
        path=view.path,
        staged=view.staged,
        untracked=view.untracked,
        binary=r.binary,
        truncated=r.truncated,
        text=r.text,
    )


def _identity_value(identity: dto.GitIdentity | None) -> GitIdentityValue | None:
    return None if identity is None else GitIdentityValue(identity.name, identity.email)


# --- reads ----------------------------------------------------------------------


@router.get(
    f"{P}/status",
    operation_id="getGitStatus",
    response_model=dto.GitStatus,
    responses=_READ_ERRORS,
)
async def get_git_status(project_id: ProjectId, request: Request, ctx: Ctx) -> dto.GitStatus:
    """Branch, HEAD and staged/unstaged/untracked/conflicted entries (`git:read`, trusted).

    `repository: false` when there is no repository at the project root. 409
    `GIT_CONFIG_UNSAFE` (problem member `unsafeKeys`) when the repository configuration
    defines anything Git would execute.
    """
    view = await get_container(request).git.status(ctx, str(project_id))
    return status_dto(view)


@router.get(
    f"{P}/diff",
    operation_id="getGitDiff",
    response_model=dto.GitDiff,
    responses=_READ_ERRORS,
)
async def get_git_diff(
    project_id: ProjectId,
    request: Request,
    ctx: Ctx,
    path: Annotated[str, Query(min_length=1, max_length=1024)],
    staged: Annotated[bool, Query()] = False,
) -> dto.GitDiff:
    """Unified diff of one path: index vs HEAD (`staged=true`) or worktree vs index.
    Untracked files are shown as new. Capped at 512 KiB (`truncated`); binary marked."""
    view = await get_container(request).git.diff(ctx, str(project_id), path, staged=staged)
    return diff_dto(view)


@router.get(
    f"{P}/log",
    operation_id="getGitLog",
    response_model=dto.GitLog,
    responses=_READ_ERRORS,
)
async def get_git_log(
    project_id: ProjectId,
    request: Request,
    ctx: Ctx,
    limit: Annotated[int, Query(ge=1, le=dto.MAX_LOG_LIMIT)] = 50,
) -> dto.GitLog:
    """Most recent commits reachable from HEAD (empty before the first commit)."""
    items = await get_container(request).git.log(ctx, str(project_id), limit)
    return dto.GitLog(items=[commit_dto(c) for c in items])


# --- writes ---------------------------------------------------------------------


@router.post(
    f"{P}/init",
    operation_id="initGitRepository",
    response_model=dto.GitStatus,
    responses=_WRITE_ERRORS,
)
async def init_git_repository(project_id: ProjectId, request: Request, ctx: Ctx) -> dto.GitStatus:
    """Create a repository at the project root (`git:write` human, trusted). 409
    `GIT_REPOSITORY_EXISTS` / `GIT_PARENT_REPOSITORY` (inside another repository)."""
    view = await get_container(request).git.init(ctx, str(project_id))
    return status_dto(view)


@router.post(
    f"{P}/stage",
    operation_id="stageGitPaths",
    response_model=dto.GitStatus,
    responses=_WRITE_ERRORS,
)
async def stage_git_paths(
    project_id: ProjectId, body: dto.GitPathsRequest, request: Request, ctx: Ctx
) -> dto.GitStatus:
    """`git add -- <paths>` (literal paths). Stages what is on disk, not unsaved buffers."""
    view = await get_container(request).git.stage(
        ctx, str(project_id), body.paths, body.expected_status_token
    )
    return status_dto(view)


@router.post(
    f"{P}/unstage",
    operation_id="unstageGitPaths",
    response_model=dto.GitStatus,
    responses=_WRITE_ERRORS,
)
async def unstage_git_paths(
    project_id: ProjectId, body: dto.GitPathsRequest, request: Request, ctx: Ctx
) -> dto.GitStatus:
    """`git restore --staged -- <paths>` (`rm --cached` before the first commit); the
    working tree is never touched."""
    view = await get_container(request).git.unstage(
        ctx, str(project_id), body.paths, body.expected_status_token
    )
    return status_dto(view)


@router.post(
    f"{P}/commit",
    operation_id="commitGit",
    response_model=dto.GitCommitResult,
    responses=_WRITE_ERRORS,
)
async def commit_git(
    project_id: ProjectId, body: dto.GitCommitRequest, request: Request, ctx: Ctx
) -> dto.GitCommitResult:
    """Commit the index (no amend, hooks neutralized). 409 `GIT_STATUS_CHANGED` (problem
    member `currentStatusToken`) if the stage changed since `expectedStatusToken`;
    `GIT_IDENTITY_REQUIRED`, `GIT_NOTHING_STAGED`, `GIT_DETACHED_HEAD`, `GIT_CONFLICTS`,
    `GIT_OPERATION_IN_PROGRESS`, `GIT_PROPOSAL_PENDING` (problem member `paths`: staged files
    with an unresolved patch proposal)."""
    info, view = await get_container(request).git.commit(
        ctx,
        str(project_id),
        message=body.message,
        expected=body.expected_status_token,
        identity=_identity_value(body.identity),
        remember_identity=body.remember_identity,
    )
    return dto.GitCommitResult(commit=commit_dto(info), status=status_dto(view))


# --- identity -------------------------------------------------------------------


@router.get(
    "/git/identity",
    operation_id="getGitIdentity",
    response_model=dto.GitIdentitySetting,
    responses=problem_responses(401, 403),
)
def get_git_identity(request: Request, ctx: Ctx) -> dto.GitIdentitySetting:
    """The app-wide commit identity (`git.identity`); never read from the host config."""
    value = get_container(request).git.get_identity(ctx)
    return dto.GitIdentitySetting(identity=_identity(value))


@router.put(
    "/git/identity",
    operation_id="setGitIdentity",
    response_model=dto.GitIdentitySetting,
    responses=problem_responses(401, 403, 422),
)
def set_git_identity(
    body: dto.GitIdentityUpdate, request: Request, ctx: Ctx
) -> dto.GitIdentitySetting:
    """Set or clear (`identity: null`) the app-wide commit identity (`git:write` human)."""
    value = get_container(request).git.set_identity(ctx, _identity_value(body.identity))
    return dto.GitIdentitySetting(identity=_identity(value))
