"""Hardened ``git`` process runner (TRD §7, M8-01).

Policy:

* ``asyncio.create_subprocess_exec`` with a **fixed argv** (never a shell). Every token before
  ``--`` must come from :data:`ALLOWED_OPTIONS` for the subcommand (or an allowlisted
  ``--opt=`` prefix whose value the adapter computes itself); client data only ever appears
  after ``--`` (relative pathspecs, made literal by ``--literal-pathspecs``) or on stdin.
* ``cwd`` = project root, ``GIT_DIR``/``GIT_WORK_TREE`` pinned to it (no discovery of parent
  repositories, ``core.worktree``/gitfiles cannot redirect us).
* Environment built from scratch (nothing inherited): no system/global config, private empty
  ``HOME``/``XDG_CONFIG_HOME``, ``PATH`` = empty private directory, no terminal prompts,
  credentials, askpass, ssh or pager; ``GIT_OPTIONAL_LOCKS=0``; ``LC_ALL=C``.
* Per-invocation ``-c`` overrides (command-line scope beats repository config and is
  inherited by any child Git process): hooks path = empty controlled directory, config hooks
  disabled per event, fsmonitor/untracked cache off, no external diff, editor/pager/ssh/gpg
  programs set to ``false``, protocols never allowed, submodules not recursed, gc/maintenance
  never auto-run.
* Timeout, stdout/stderr byte limits, own process group killed with SIGKILL on timeout,
  overflow or cancellation.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import signal
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

DEFAULT_TIMEOUT_S = 20.0
DEFAULT_MAX_STDOUT = 8 * 1024 * 1024
MAX_STDERR = 64 * 1024
MAX_CONCURRENT = 4

# Hook events that may fire for the commands we run; disabled even though hooksPath points
# to an empty directory (config-based hooks, Git >= 2.5x, do not live in hooksPath).
_HOOK_EVENTS = (
    "pre-commit",
    "pre-merge-commit",
    "prepare-commit-msg",
    "commit-msg",
    "post-commit",
    "post-index-change",
    "post-checkout",
    "pre-auto-gc",
    "reference-transaction",
    "fsmonitor-watchman",
)

ALLOWED_SUBCOMMANDS = frozenset(
    {
        "version",
        "status",
        "diff",
        "log",
        "init",
        "add",
        "restore",
        "rm",
        "commit",
        "config",
        "rev-parse",
    }
)
# Exact option tokens allowed before ``--`` per subcommand.
ALLOWED_OPTIONS: Mapping[str, frozenset[str]] = {
    "version": frozenset(),
    "status": frozenset(
        {
            "--porcelain=v2",
            "-z",
            "--branch",
            "--untracked-files=all",
            "--ignore-submodules=all",
            "--find-renames",
            "--no-ahead-behind",
            "--no-renames",
        }
    ),
    "diff": frozenset(
        {
            "--cached",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--no-renames",
            "--patch",
            "--ignore-submodules=all",
            "--no-index",
            "--submodule=short",
            "--full-index",
        }
    ),
    "log": frozenset({"--no-color", "--no-show-signature", "--no-mailmap", "-z", "--no-walk"}),
    "init": frozenset({"--quiet"}),
    "add": frozenset({"--ignore-errors", "--no-all", "-A", "--"}),
    "restore": frozenset({"--staged", "--quiet"}),
    "rm": frozenset({"--cached", "--quiet", "-f", "-r"}),
    "commit": frozenset(
        {
            "--no-verify",
            "--no-gpg-sign",
            "--quiet",
            "--no-edit",
            "--file=-",
            "--cleanup=strip",
            "--no-status",
        }
    ),
    "config": frozenset({"--list", "--null", "--no-includes"}),
    "rev-parse": frozenset({"--show-toplevel", "--verify", "--quiet", "HEAD"}),
}
# ``--opt=`` prefixes whose values the adapter computes (never client data).
ALLOWED_PREFIXES: Mapping[str, tuple[str, ...]] = {
    "log": ("--max-count=", "--format="),
    "init": ("--template=", "--initial-branch="),
    "config": ("--file=",),
}


class GitUnavailable(Exception):
    """The git executable is missing or cannot be started."""


class GitTimeout(Exception):
    pass


class GitArgvRejected(ValueError):
    """A programming error: the adapter built an argv outside the allowlist."""


@dataclass(frozen=True, slots=True)
class GitResult:
    returncode: int
    stdout: bytes
    stderr: bytes
    truncated: bool  # stdout hit the byte limit and the process was killed

    @property
    def ok(self) -> bool:
        return self.returncode == 0 and not self.truncated

    def stderr_text(self) -> str:
        return self.stderr.decode("utf-8", "replace")


@dataclass(frozen=True, slots=True)
class RuntimeDirs:
    """Private, controlled directories for the Git environment."""

    base: Path

    @property
    def home(self) -> Path:
        return self.base / "home"

    @property
    def hooks(self) -> Path:
        return self.base / "hooks"

    @property
    def templates(self) -> Path:
        return self.base / "templates"

    @property
    def empty_bin(self) -> Path:
        return self.base / "empty-bin"

    @property
    def tmp(self) -> Path:
        return self.base / "tmp"

    def prepare(self) -> None:
        for directory in (
            self.base,
            self.home,
            self.hooks,
            self.templates,
            self.empty_bin,
            self.tmp,
        ):
            directory.mkdir(parents=True, exist_ok=True, mode=0o700)
            st = directory.lstat()
            if directory.is_symlink() or not directory.is_dir() or st.st_uid != os.getuid():
                raise GitUnavailable("git runtime directory is invalid")
        for directory in (self.hooks, self.templates, self.empty_bin):
            os.chmod(directory, 0o500)
            if any(directory.iterdir()):
                raise GitUnavailable("git runtime directory must be empty")


def check_argv(args: Sequence[str]) -> None:
    """Every token before ``--`` is allowlisted for the subcommand."""
    if not args or args[0] not in ALLOWED_SUBCOMMANDS:
        raise GitArgvRejected("subcommand not allowed")
    sub = args[0]
    exact = ALLOWED_OPTIONS[sub]
    prefixes = ALLOWED_PREFIXES.get(sub, ())
    for arg in args[1:]:
        if arg == "--":
            return
        if arg in exact or any(arg.startswith(p) for p in prefixes):
            continue
        raise GitArgvRejected(f"option not allowed for git {sub}")


def config_overrides(dirs: RuntimeDirs, root: Path | None) -> list[str]:
    pairs = [
        f"core.hooksPath={dirs.hooks}",
        "core.fsmonitor=false",
        "core.untrackedCache=false",
        "core.pager=cat",
        "core.editor=false",
        "sequence.editor=false",
        "core.sshCommand=false",
        "core.askPass=",
        "core.quotePath=false",
        "core.precomposeUnicode=true",
        "diff.external=",
        "diff.ignoreSubmodules=all",
        "credential.helper=",
        "protocol.allow=never",
        "submodule.recurse=false",
        "status.submoduleSummary=false",
        "gpg.program=false",
        "gpg.ssh.program=false",
        "gpg.x509.program=false",
        "commit.gpgSign=false",
        "log.showSignature=false",
        "log.mailmap=false",
        "gc.auto=0",
        "maintenance.auto=false",
        "fetch.recurseSubmodules=false",
        "user.useConfigOnly=true",
        "advice.detachedHead=false",
        "init.defaultBranch=main",
        "init.templateDir=" + str(dirs.templates),
    ]
    pairs += [f"hook.{event}.enabled=false" for event in _HOOK_EVENTS]
    if root is not None:
        # Repos owned by the host user are expected inside the container; the repository's
        # config is vetted separately (``GIT_CONFIG_UNSAFE``), and this key is honored only
        # from protected (command-line) scope.
        pairs.append(f"safe.directory={root}")
    argv: list[str] = []
    for pair in pairs:
        argv += ["-c", pair]
    return argv


def build_env(
    dirs: RuntimeDirs, root: Path | None, extra: Mapping[str, str] | None = None
) -> dict[str, str]:
    env = {
        "PATH": str(dirs.empty_bin),
        "HOME": str(dirs.home),
        "XDG_CONFIG_HOME": str(dirs.home / ".config"),
        "TMPDIR": str(dirs.tmp),
        "LC_ALL": "C",
        "LANG": "C",
        "TZ": "UTC",
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_SYSTEM": os.devnull,
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_ATTR_NOSYSTEM": "1",
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_OPTIONAL_LOCKS": "0",
        "GIT_LITERAL_PATHSPECS": "1",
        "GIT_NO_REPLACE_OBJECTS": "1",
        "GIT_NO_LAZY_FETCH": "1",
        "GIT_PROTOCOL_FROM_USER": "0",
        "GIT_ALLOW_PROTOCOL": "",
        "GIT_PAGER": "cat",
        "PAGER": "cat",
        "GIT_EDITOR": "false",
        "GIT_SEQUENCE_EDITOR": "false",
        "GIT_SSH_COMMAND": "false",
        "GIT_ADVICE": "0",
    }
    if root is not None:
        env["GIT_DIR"] = str(root / ".git")
        env["GIT_WORK_TREE"] = str(root)
        env["GIT_CEILING_DIRECTORIES"] = str(root.parent)
    if extra:
        env.update(extra)
    return env


class GitRunner:
    def __init__(
        self,
        executable: Path | None,
        dirs: RuntimeDirs,
        *,
        timeout: float = DEFAULT_TIMEOUT_S,
        max_concurrent: int = MAX_CONCURRENT,
    ) -> None:
        self.executable = executable
        self.dirs = dirs
        self.timeout = timeout
        self._slots = asyncio.Semaphore(max_concurrent)
        self._prepared = False

    def _ensure_ready(self) -> Path:
        if self.executable is None or not os.access(self.executable, os.X_OK):
            raise GitUnavailable("git executable not found")
        if not self._prepared:
            self.dirs.prepare()
            self._prepared = True
        return self.executable

    def argv(self, args: Sequence[str], *, root: Path | None) -> list[str]:
        check_argv(args)
        executable = self._ensure_ready()
        return [
            str(executable),
            "--no-pager",
            "--no-replace-objects",
            "--literal-pathspecs",
            *config_overrides(self.dirs, root),
            *args,
        ]

    async def run(
        self,
        args: Sequence[str],
        *,
        cwd: Path,
        root: Path | None,
        stdin: bytes | None = None,
        max_stdout: int = DEFAULT_MAX_STDOUT,
        time_limit: float | None = None,
        extra_env: Mapping[str, str] | None = None,
    ) -> GitResult:
        """Run one allowlisted git command. ``root`` pins GIT_DIR/GIT_WORK_TREE (``None``
        only for ``version``/``init``/discovery)."""
        argv = self.argv(args, root=root)
        env = build_env(self.dirs, root, extra_env)
        async with self._slots:
            try:
                proc = await asyncio.create_subprocess_exec(
                    *argv,
                    stdin=asyncio.subprocess.PIPE
                    if stdin is not None
                    else asyncio.subprocess.DEVNULL,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.PIPE,
                    cwd=str(cwd),
                    env=env,
                    start_new_session=True,
                    close_fds=True,
                )
            except OSError as exc:
                raise GitUnavailable(f"cannot start git ({type(exc).__name__})") from exc
            try:
                return await asyncio.wait_for(
                    self._communicate(proc, stdin, max_stdout), time_limit or self.timeout
                )
            except TimeoutError as exc:
                _kill(proc)
                await _reap(proc)
                raise GitTimeout("git timed out") from exc
            except BaseException:
                _kill(proc)
                await _reap(proc)
                raise

    @staticmethod
    async def _communicate(
        proc: asyncio.subprocess.Process, stdin: bytes | None, max_stdout: int
    ) -> GitResult:
        assert proc.stdout is not None and proc.stderr is not None

        async def feed() -> None:
            if proc.stdin is None:
                return
            with contextlib.suppress(BrokenPipeError, ConnectionResetError):
                if stdin:
                    proc.stdin.write(stdin)
                    await proc.stdin.drain()
                proc.stdin.close()

        async def read_err() -> bytes:
            assert proc.stderr is not None
            buf = bytearray()
            while chunk := await proc.stderr.read(8192):
                if len(buf) < MAX_STDERR:
                    buf += chunk[: MAX_STDERR - len(buf)]
            return bytes(buf)

        feeder = asyncio.create_task(feed())
        err_task = asyncio.create_task(read_err())
        out = bytearray()
        truncated = False
        try:
            while chunk := await proc.stdout.read(65536):
                room = max_stdout - len(out)
                if len(chunk) > room:
                    out += chunk[:room]
                    truncated = True
                    _kill(proc)
                    break
                out += chunk
            returncode = await proc.wait()
            stderr = await err_task
            await feeder
        finally:
            for task in (feeder, err_task):
                if not task.done():
                    task.cancel()
        return GitResult(returncode, bytes(out), stderr, truncated)


def _kill(proc: asyncio.subprocess.Process) -> None:
    if proc.returncode is not None:
        return
    with contextlib.suppress(ProcessLookupError, PermissionError):
        os.killpg(proc.pid, signal.SIGKILL)


async def _reap(proc: asyncio.subprocess.Process) -> None:
    with contextlib.suppress(Exception):
        await asyncio.wait_for(proc.wait(), 5.0)
