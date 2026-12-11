"""Git adapter: the only module that knows git argv/output formats (TRD §7, M8).

Every operation:

1. resolves the project root without following symlinks (:class:`SafeRoot`);
2. checks the repository layout (``.git`` must be a real directory: no gitfile, symlink or
   linked-worktree ``commondir``);
3. reads the repository's own config **without includes** and refuses (409
   ``GIT_CONFIG_UNSAFE``) if it configures anything executable
   (:func:`latex_api.domain.git.unsafe_config_keys`);
4. runs one allowlisted command through :class:`GitRunner`.
"""

from __future__ import annotations

import logging
import os
import re
import stat
import subprocess
from collections.abc import Sequence
from datetime import datetime
from pathlib import Path

from latex_api.domain.errors import Conflict, InvalidInput, ServiceUnavailable
from latex_api.domain.git import (
    OPERATION_MARKERS,
    CommitInfo,
    DiffResult,
    GitIdentityValue,
    ParsedStatus,
    StatusParseError,
    parse_porcelain_v2,
    unsafe_config_keys,
)
from latex_api.infrastructure.fs.safe_paths import SafeRoot, validate_relative_path

from .runner import GitResult, GitRunner, GitTimeout, GitUnavailable, RuntimeDirs, build_env

log = logging.getLogger(__name__)

MAX_DIFF_BYTES = 512 * 1024
MAX_STATUS_BYTES = 8 * 1024 * 1024
MAX_STATUS_ENTRIES = 5000
MAX_CONFIG_BYTES = 1024 * 1024
_LOG_FIELDS = 7
_LOG_FORMAT = "--format=%H%x00%h%x00%an%x00%ae%x00%aI%x00%P%x00%s"
_BINARY_RE = re.compile(rb"^(Binary files .* differ|GIT binary patch)$", re.MULTILINE)
_VERSION_RE = re.compile(r"git version (\d+\.\d+(?:\.\d+)?)")


class GitConfigUnsafe(Conflict):
    def __init__(self, keys: Sequence[str]) -> None:
        shown = list(keys)[:50]
        super().__init__(
            "The repository configuration defines programs Git would run "
            f"({', '.join(shown)}); Git operations are disabled for this project",
            code="GIT_CONFIG_UNSAFE",
            extensions={"unsafeKeys": shown},
        )


class RepoLayout:
    """Filesystem facts about ``<root>/.git`` (no Git process involved)."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.git_dir = root / ".git"
        try:
            st = os.lstat(self.git_dir)
        except FileNotFoundError:
            st = None
        self.exists = st is not None
        self.is_dir = st is not None and stat.S_ISDIR(st.st_mode)

    def require_supported(self) -> None:
        if not self.exists:
            raise Conflict("The project is not a Git repository", code="GIT_NOT_REPOSITORY")
        if not self.is_dir or (self.git_dir / "commondir").exists():
            raise Conflict(
                "Only a plain .git directory at the project root is supported "
                "(no gitfile, symlink, worktree or submodule checkout)",
                code="GIT_UNSUPPORTED_LAYOUT",
            )
        config = self.git_dir / "config"
        if config.is_symlink() or (config.exists() and not config.is_file()):
            raise Conflict(
                "The repository config must be a regular file", code="GIT_UNSUPPORTED_LAYOUT"
            )

    def operation(self) -> str | None:
        for marker, name in OPERATION_MARKERS:
            if os.path.lexists(self.git_dir / marker):
                return name
        return None

    def has_parent_repository(self) -> bool:
        """An ancestor directory contains ``.git`` (initializing here would nest repos)."""
        current = self.root.parent
        while True:
            if os.path.lexists(current / ".git"):
                return True
            if current.parent == current:
                return False
            current = current.parent


def _sanitize(text: str, *secrets: Path) -> str:
    for secret in secrets:
        text = text.replace(str(secret), "<path>")
    line = next((ln.strip() for ln in text.splitlines() if ln.strip()), "git failed")
    line = re.sub(r"[\x00-\x1f\x7f]", " ", line)
    return line[:300]


def _same_dir(a: str | Path, b: str | Path) -> bool:
    return os.path.realpath(a) == os.path.realpath(b)


class GitCli:
    def __init__(
        self,
        *,
        workspace_dir: Path,
        executable: Path | None,
        runtime_dir: Path,
        timeout: float = 20.0,
    ) -> None:
        self._safe = SafeRoot(workspace_dir)
        self.runner = GitRunner(executable, RuntimeDirs(runtime_dir), timeout=timeout)

    # -- helpers ---------------------------------------------------------------------

    def project_root(self, root_relative_path: str) -> Path:
        return self._safe.resolve_dir(validate_relative_path(root_relative_path))

    @staticmethod
    def normalize(path: str) -> str:
        return "/".join(validate_relative_path(path))

    @staticmethod
    def is_regular_file(root: Path, path: str) -> bool:
        """Regular file reached without following any symlink."""
        try:
            return SafeRoot(root).kind_of(validate_relative_path(path)) == "file"
        except Exception:
            return False

    def layout(self, root: Path) -> RepoLayout:
        return RepoLayout(root)

    async def _run(
        self, root: Path, args: Sequence[str], *, pinned: bool = True, **kw: object
    ) -> GitResult:
        try:
            return await self.runner.run(
                args,
                cwd=root,
                root=root if pinned else None,
                **kw,  # type: ignore[arg-type]
            )
        except GitUnavailable as exc:
            raise ServiceUnavailable(
                "Git is not available in the backend", code="GIT_UNAVAILABLE"
            ) from exc
        except GitTimeout as exc:
            raise ServiceUnavailable("Git did not answer in time", code="GIT_TIMEOUT") from exc

    def _fail(self, result: GitResult, root: Path) -> Conflict | InvalidInput:
        err = result.stderr_text()
        lowered = err.lower()
        if "index.lock" in lowered:
            exc = Conflict(
                "Another Git process is using the repository (index.lock)",
                code="GIT_INDEX_LOCKED",
                retryable=True,
            )
            return exc
        if "did not match any file" in lowered or "pathspec" in lowered:
            return InvalidInput(
                "A path does not match any file known to Git", code="GIT_PATHSPEC_NO_MATCH"
            )
        if "dubious ownership" in lowered:
            return Conflict(
                "Git refused the repository because of its ownership", code="GIT_UNSAFE_OWNERSHIP"
            )
        if result.truncated:
            return Conflict("Git produced too much output", code="GIT_OUTPUT_TOO_LARGE")
        return Conflict(
            f"Git failed: {_sanitize(err, root, self.runner.dirs.base)}", code="GIT_FAILED"
        )

    # -- doctor ----------------------------------------------------------------------

    def version_sync(self) -> str | None:
        """``git version`` for doctor (runs in a worker thread; same argv/env policy)."""
        runner = self.runner
        try:
            argv = runner.argv(["version"], root=None)
            completed = subprocess.run(  # noqa: S603 - fixed allowlisted argv, no shell
                argv,
                cwd=runner.dirs.base,
                env=build_env(runner.dirs, None),
                stdin=subprocess.DEVNULL,
                capture_output=True,
                timeout=5.0,
                start_new_session=True,
                check=False,
            )
        except (GitUnavailable, OSError, subprocess.SubprocessError):
            return None
        match = _VERSION_RE.search(completed.stdout[:4096].decode("ascii", "replace"))
        return match.group(1) if completed.returncode == 0 and match else None

    # -- policy ----------------------------------------------------------------------

    async def read_repo_config(self, root: Path) -> list[tuple[str, str]]:
        config = root / ".git" / "config"
        if not config.exists():
            return []
        result = await self._run(
            root,
            ["config", f"--file={config}", "--no-includes", "--null", "--list"],
            max_stdout=MAX_CONFIG_BYTES,
        )
        if not result.ok:
            raise GitConfigUnsafe(["<unparseable config>"])
        entries: list[tuple[str, str]] = []
        for record in result.stdout.split(b"\0"):
            if not record:
                continue
            key, _, value = record.decode("utf-8", "replace").partition("\n")
            entries.append((key, value))
        return entries

    async def ensure_safe(self, root: Path) -> RepoLayout:
        layout = self.layout(root)
        layout.require_supported()
        bad = unsafe_config_keys(await self.read_repo_config(root))
        if bad:
            raise GitConfigUnsafe(bad)
        return layout

    # -- read operations -------------------------------------------------------------

    async def status(self, root: Path) -> ParsedStatus:
        result = await self._run(
            root,
            [
                "status",
                "--porcelain=v2",
                "-z",
                "--branch",
                "--untracked-files=all",
                "--ignore-submodules=all",
                "--find-renames",
                "--no-ahead-behind",
            ],
            max_stdout=MAX_STATUS_BYTES,
        )
        if result.returncode != 0:
            raise self._fail(result, root)
        try:
            parsed = parse_porcelain_v2(result.stdout, max_entries=MAX_STATUS_ENTRIES)
        except StatusParseError as exc:
            raise Conflict("Unexpected git status output", code="GIT_FAILED") from exc
        parsed.truncated = parsed.truncated or result.truncated
        return parsed

    async def diff(self, root: Path, path: str, *, staged: bool, untracked: bool) -> DiffResult:
        if untracked:
            args = [
                "diff",
                "--no-index",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--",
                os.devnull,
                path,
            ]
        else:
            args = [
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--no-renames",
                "--ignore-submodules=all",
            ]
            if staged:
                args.append("--cached")
            args += ["--", path]
        result = await self._run(root, args, max_stdout=MAX_DIFF_BYTES)
        # ``--no-index`` exits 1 when the files differ.
        if result.returncode not in (0, 1) and not result.truncated:
            raise self._fail(result, root)
        if result.returncode == 1 and not untracked:
            raise self._fail(result, root)
        text = result.stdout.decode("utf-8", "replace")
        binary = bool(_BINARY_RE.search(result.stdout))
        return DiffResult(text=text, binary=binary, truncated=result.truncated)

    async def log(self, root: Path, limit: int, *, initial: bool) -> list[CommitInfo]:
        if initial:
            return []
        result = await self._run(
            root,
            [
                "log",
                f"--max-count={int(limit)}",
                "--no-color",
                "--no-show-signature",
                "--no-mailmap",
                "-z",
                _LOG_FORMAT,
            ],
            max_stdout=4 * 1024 * 1024,
        )
        if not result.ok:
            raise self._fail(result, root)
        fields = result.stdout.split(b"\0")
        if fields and fields[-1] in (b"", b"\n"):
            fields.pop()
        if len(fields) % _LOG_FIELDS:
            raise Conflict("Unexpected git log output", code="GIT_FAILED")
        items: list[CommitInfo] = []
        for i in range(0, len(fields), _LOG_FIELDS):
            full, short, name, email, date, parents, subject = (
                f.decode("utf-8", "replace") for f in fields[i : i + _LOG_FIELDS]
            )
            items.append(
                CommitInfo(
                    hash=full.strip(),
                    short_hash=short,
                    author_name=name,
                    author_email=email,
                    authored_at=datetime.fromisoformat(date),
                    subject=subject,
                    parents=tuple(parents.split()),
                )
            )
        return items

    # -- write operations ------------------------------------------------------------

    async def detect_enclosing_repository(self, root: Path) -> bool:
        """True if ``root`` lies inside another repository (filesystem walk + rev-parse)."""
        if RepoLayout(root).has_parent_repository():
            return True
        result = await self._run(
            root, ["rev-parse", "--show-toplevel"], pinned=False, max_stdout=64 * 1024
        )
        if result.returncode == 0:
            top = result.stdout.decode("utf-8", "replace").strip()
            return bool(top) and _same_dir(top, root) is False
        return "dubious ownership" in result.stderr_text().lower()

    async def init(self, root: Path) -> None:
        result = await self._run(
            root,
            [
                "init",
                "--quiet",
                f"--template={self.runner.dirs.templates}",
                "--initial-branch=main",
            ],
            pinned=False,
            extra_env={"GIT_CEILING_DIRECTORIES": str(root.parent)},
        )
        if not result.ok:
            raise self._fail(result, root)

    async def stage(self, root: Path, paths: Sequence[str]) -> None:
        result = await self._run(root, ["add", "--", *paths])
        if not result.ok:
            raise self._fail(result, root)

    async def unstage(self, root: Path, paths: Sequence[str], *, initial: bool) -> None:
        if initial:
            args = ["rm", "--cached", "--quiet", "-f", "--", *paths]
        else:
            args = ["restore", "--staged", "--quiet", "--", *paths]
        result = await self._run(root, args)
        if not result.ok:
            raise self._fail(result, root)

    async def commit(self, root: Path, message: str, identity: GitIdentityValue) -> str:
        env = {
            "GIT_AUTHOR_NAME": identity.name,
            "GIT_AUTHOR_EMAIL": identity.email,
            "GIT_COMMITTER_NAME": identity.name,
            "GIT_COMMITTER_EMAIL": identity.email,
        }
        result = await self._run(
            root,
            [
                "commit",
                "--no-verify",
                "--no-gpg-sign",
                "--quiet",
                "--cleanup=strip",
                "--no-status",
                "--file=-",
            ],
            stdin=message.encode("utf-8"),
            extra_env=env,
        )
        if not result.ok:
            lowered = (result.stdout + result.stderr).decode("utf-8", "replace").lower()
            if "nothing to commit" in lowered or "no changes added" in lowered:
                raise Conflict("Nothing is staged", code="GIT_NOTHING_STAGED")
            if "empty commit message" in lowered or "aborting commit due to empty" in lowered:
                raise InvalidInput("The commit message is empty", code="GIT_MESSAGE_EMPTY")
            raise self._fail(result, root)
        head = await self._run(root, ["rev-parse", "--verify", "--quiet", "HEAD"], max_stdout=1024)
        if not head.ok:
            raise self._fail(head, root)
        return head.stdout.decode("ascii", "replace").strip()

    async def commit_info(self, root: Path) -> CommitInfo:
        items = await self.log(root, 1, initial=False)
        if not items:
            raise Conflict("HEAD has no commit", code="GIT_FAILED")
        return items[0]
