"""REST DTOs for local Git (FR-14, M8): status, diff, log, init, stage/unstage, commit.

Routes (``P`` = ``/api/v1/projects/{projectId}``, ``A`` = ``/api/v1``):

* ``GET P/git/status`` → :class:`GitStatus` (``git:read`` + trusted project)
* ``GET P/git/diff?path=&staged=`` → :class:`GitDiff`
* ``GET P/git/log?limit=`` → :class:`GitLog`
* ``POST P/git/init`` → :class:`GitStatus` (``git:write`` human + trusted)
* ``POST P/git/stage`` / ``P/git/unstage`` :class:`GitPathsRequest` → :class:`GitStatus`
* ``POST P/git/commit`` :class:`GitCommitRequest` → :class:`GitCommitResult`
* ``GET/PUT A/git/identity`` → :class:`GitIdentitySetting` (app setting ``git.identity``)

Every Git process runs with a fixed argv, a private environment and neutralized hooks,
external diff/textconv, fsmonitor and filters; a repository whose own configuration defines
anything executable is refused with 409 ``GIT_CONFIG_UNSAFE`` (problem member
``unsafeKeys``). ``statusToken`` hashes ``HEAD`` plus the staged set: ``commit`` requires the
token of the status the user reviewed and fails with 409 ``GIT_STATUS_CHANGED`` (problem
member ``currentStatusToken``) if the stage changed since then.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import Field, field_validator

from ._base import CamelModel, CamelRequest

GitChangeKind = Literal[
    "added", "modified", "deleted", "renamed", "copied", "typeChanged", "untracked"
]
GitConflictKind = Literal[
    "bothModified",
    "bothAdded",
    "bothDeleted",
    "addedByUs",
    "addedByThem",
    "deletedByUs",
    "deletedByThem",
]
GitOperation = Literal["merge", "rebase", "cherryPick", "revert", "bisect"]
GitBlockedReason = Literal["detachedHead", "operationInProgress", "conflicts"]
GitChangeReason = Literal["init", "stage", "unstage", "commit", "files"]
StatusToken = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
RelativePath = Annotated[str, Field(min_length=1, max_length=1024)]

MAX_PATHS_PER_REQUEST = 500
MAX_COMMIT_MESSAGE_CHARS = 10_000
MAX_LOG_LIMIT = 200


# --- identity -------------------------------------------------------------------


def _check_identity_part(value: str) -> str:
    value = value.strip()
    if not value:
        raise ValueError("must not be empty")
    if any(ch in value for ch in "<>\n\r\0") or any(ord(ch) < 0x20 for ch in value):
        raise ValueError("must not contain '<', '>' or control characters")
    return value


class GitIdentity(CamelModel):
    """Author/committer identity. Never read from the host's Git configuration."""

    name: str = Field(min_length=1, max_length=200)
    email: str = Field(min_length=3, max_length=254)

    @field_validator("name", "email")
    @classmethod
    def _valid(cls, value: str) -> str:
        return _check_identity_part(value)

    @field_validator("email")
    @classmethod
    def _email(cls, value: str) -> str:
        if "@" not in value or any(ch.isspace() for ch in value):
            raise ValueError("must look like an email address")
        return value


class GitIdentitySetting(CamelModel):
    identity: GitIdentity | None = Field(
        description="Configured app-wide identity (`git.identity`), or null"
    )


class GitIdentityUpdate(CamelRequest):
    identity: GitIdentity | None = Field(description="New identity; null clears the setting")


# --- status ---------------------------------------------------------------------


class GitFileChange(CamelModel):
    path: str
    orig_path: str | None = Field(default=None, description="Source path of a rename/copy")
    kind: GitChangeKind
    submodule: bool = False


class GitConflict(CamelModel):
    path: str
    kind: GitConflictKind


class GitStatus(CamelModel):
    repository: bool = Field(description="A Git repository exists at the project root")
    parent_repository: bool = Field(
        default=False,
        description="No repository at the root, but an enclosing directory is one: "
        "initialization is refused",
    )
    branch: str | None = Field(default=None, description="Current branch (null when detached)")
    head: str | None = Field(default=None, description="HEAD commit id (null before 1st commit)")
    detached: bool = False
    initial: bool = Field(default=False, description="No commit yet on the current branch")
    operation: GitOperation | None = Field(
        default=None, description="Merge/rebase/... in progress (read-only state)"
    )
    staged: list[GitFileChange] = Field(default_factory=list)
    unstaged: list[GitFileChange] = Field(default_factory=list)
    untracked: list[GitFileChange] = Field(default_factory=list)
    conflicted: list[GitConflict] = Field(default_factory=list)
    truncated: bool = Field(default=False, description="Too many entries; lists are partial")
    status_token: StatusToken | None = Field(
        default=None, description="Hash of HEAD + staged set; pass it to commit"
    )
    can_commit: bool = False
    blocked_reason: GitBlockedReason | None = Field(
        default=None, description="Why stage/unstage/commit are disabled"
    )
    dirty_paths: list[str] = Field(
        default_factory=list,
        description="Files with unsaved editor changes: Git only sees what is on disk",
    )
    identity: GitIdentity | None = Field(
        default=None, description="Configured app identity used by commit when none is sent"
    )


# --- diff / log -----------------------------------------------------------------


class GitDiff(CamelModel):
    path: str
    staged: bool
    untracked: bool = False
    binary: bool = False
    truncated: bool = False
    text: str = Field(description="Unified diff (no color, no textconv/external diff)")


class GitCommitSummary(CamelModel):
    hash: str
    short_hash: str
    author_name: str
    author_email: str
    authored_at: datetime
    subject: str
    parents: list[str] = Field(default_factory=list)


class GitLog(CamelModel):
    items: list[GitCommitSummary]


# --- mutations ------------------------------------------------------------------


class GitPathsRequest(CamelRequest):
    paths: list[RelativePath] = Field(min_length=1, max_length=MAX_PATHS_PER_REQUEST)
    expected_status_token: StatusToken | None = Field(
        default=None, description="If set, fail with 409 GIT_STATUS_CHANGED on mismatch"
    )


class GitCommitRequest(CamelRequest):
    message: str = Field(min_length=1, max_length=MAX_COMMIT_MESSAGE_CHARS)
    expected_status_token: StatusToken = Field(
        description="statusToken of the status the user reviewed (required)"
    )
    identity: GitIdentity | None = Field(
        default=None, description="Defaults to the configured `git.identity` setting"
    )
    remember_identity: bool = Field(
        default=False, description="Also store `identity` as the app-wide `git.identity`"
    )

    @field_validator("message")
    @classmethod
    def _message(cls, value: str) -> str:
        if "\0" in value:
            raise ValueError("must not contain NUL")
        if not value.strip():
            raise ValueError("must not be blank")
        return value


class GitCommitResult(CamelModel):
    commit: GitCommitSummary
    status: GitStatus


# --- events ---------------------------------------------------------------------


class GitChangedEventData(CamelModel):
    """``git.changed``: refetch ``GET P/git/status`` (a hint, not authoritative)."""

    reason: GitChangeReason
    head: str | None = None
