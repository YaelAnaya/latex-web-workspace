"""Project snapshot for build requests, and the matching "current state" scanner (TRD §5).

The snapshot copies the *saved* project tree into ``<requests>/<jobId>/files``:

* only regular files; symlinks, devices, sockets and FIFOs are skipped and never followed
  (every component is opened relative to its parent directory fd with ``O_NOFOLLOW``);
* hidden names (``.git``, ``.latexws``, ``.latexmkrc``, editor caches, ...), ``latexmkrc``,
  cache directories and LaTeX auxiliary outputs are excluded;
* quotas: 250 MiB and 10 000 entries by default (``LATEXWS_SNAPSHOT_MAX_BYTES`` and
  ``LATEXWS_SNAPSHOT_MAX_ENTRIES``; the worker enforces its own limits as well);
* each file is hashed before the copy, the bytes written are hashed during the copy and the
  file's identity (inode, size, mtime, ctime) is checked again after the copy and once more
  after the whole tree was copied. Any difference means a concurrent writer: the attempt is
  discarded and retried, then ``SNAPSHOT_CONFLICT``. This detects, but cannot prevent, races
  with external writers (TRD §5: "do not promise atomic snapshot").
"""

from __future__ import annotations

import contextlib
import hashlib
import os
import re
import shutil
import stat
import threading
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

from latexws_contracts import spool

from latex_api.domain.builds import Snapshot, SnapshotError, SnapshotFile
from latex_api.domain.errors import DomainError

from .fs.safe_paths import SafeRoot, validate_relative_path

CHUNK = 1024 * 1024
MAX_ATTEMPTS = 3

EXCLUDED_DIRS = frozenset({"__pycache__", "node_modules", "_minted", "svg-inkscape"})
EXCLUDED_DIR_PREFIXES = ("_minted-",)
EXCLUDED_FILES = frozenset({"latexmkrc", "thumbs.db", "desktop.ini"})
AUX_SUFFIXES = (
    ".aux",
    ".log",
    ".out",
    ".toc",
    ".lof",
    ".lot",
    ".lol",
    ".loa",
    ".fls",
    ".fdb_latexmk",
    ".synctex.gz",
    ".synctex",
    ".synctex(busy)",
    ".synctex.gz(busy)",
    ".blg",
    ".bcf",
    ".run.xml",
    ".nav",
    ".snm",
    ".vrb",
    ".xdv",
    ".dvi",
    ".ilg",
    ".ind",
    ".idx",
    ".glg",
    ".glo",
    ".gls",
    ".acn",
    ".acr",
    ".alg",
    ".thm",
    ".auxlock",
    ".pytxcode",
    "~",
)
_BAD_NAME_RE = re.compile(r"[\x00-\x1f\x7f\\]")
_FILE_FLAGS = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
_DIR_FLAGS = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
_CLOEXEC = getattr(os, "O_CLOEXEC", 0)


class _Changed(Exception):
    pass


Signature = tuple[int, int, int, int]  # inode, size, mtime_ns, ctime_ns


def _signature(st: os.stat_result) -> Signature:
    return (st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)


def is_excluded(name: str, *, is_dir: bool, root_pdf: str | None = None) -> bool:
    """Exclusion rule shared by the snapshot and the staleness scanner."""
    if name.startswith(".") or _BAD_NAME_RE.search(name):
        return True
    try:
        if len(name.encode("utf-8")) > 255:
            return True
    except UnicodeEncodeError:  # undecodable name (surrogate escapes)
        return True
    lowered = name.casefold()
    if is_dir:
        return lowered in EXCLUDED_DIRS or lowered.startswith(EXCLUDED_DIR_PREFIXES)
    if lowered in EXCLUDED_FILES or lowered.endswith(AUX_SUFFIXES):
        return True
    return root_pdf is not None and name == root_pdf


@dataclass(frozen=True, slots=True)
class _Entry:
    path: str
    parts: tuple[str, ...]
    signature: Signature


class HashCache:
    """sha256 by (path, inode, size, mtime, ctime); avoids re-hashing unchanged files."""

    def __init__(self, max_entries: int = 50_000) -> None:
        self._lock = threading.Lock()
        self._max = max_entries
        self._data: dict[tuple[str, Signature], str] = {}

    def get(self, key: str, sig: Signature) -> str | None:
        with self._lock:
            return self._data.get((key, sig))

    def put(self, key: str, sig: Signature, digest: str) -> None:
        with self._lock:
            if len(self._data) >= self._max:
                self._data.clear()
            self._data[(key, sig)] = digest


def _open_dir_child(parent_fd: int, name: str) -> int:
    return os.open(name, _DIR_FLAGS | _CLOEXEC, dir_fd=parent_fd)


def _open_file(root_fd: int, parts: tuple[str, ...]) -> int:
    current = os.dup(root_fd)
    try:
        for name in parts[:-1]:
            nxt = _open_dir_child(current, name)
            os.close(current)
            current = nxt
        return os.open(parts[-1], _FILE_FLAGS | _CLOEXEC, dir_fd=current)
    finally:
        os.close(current)


def _walk(root_fd: int, *, root_pdf: tuple[str, ...] | None, max_entries: int) -> Iterator[_Entry]:
    """Yield regular files below ``root_fd`` (sorted, never following symlinks)."""
    stack: list[tuple[int, tuple[str, ...]]] = [(os.dup(root_fd), ())]
    seen = 0
    try:
        while stack:
            fd, prefix = stack.pop()
            try:
                with os.scandir(fd) as it:
                    entries = sorted(it, key=lambda e: e.name)
                subdirs: list[tuple[str, ...]] = []
                for entry in entries:
                    try:
                        st = entry.stat(follow_symlinks=False)
                    except OSError:
                        continue
                    if stat.S_ISDIR(st.st_mode):
                        if not is_excluded(entry.name, is_dir=True):
                            subdirs.append((*prefix, entry.name))
                        continue
                    if not stat.S_ISREG(st.st_mode):
                        continue  # symlinks, sockets, devices: never part of a snapshot
                    pdf = root_pdf[-1] if root_pdf and root_pdf[:-1] == prefix else None
                    if is_excluded(entry.name, is_dir=False, root_pdf=pdf):
                        continue
                    parts = (*prefix, entry.name)
                    path = "/".join(parts)
                    if len(path.encode("utf-8")) > spool.MAX_PATH_BYTES:
                        continue
                    seen += 1
                    if seen > max_entries:
                        raise SnapshotError(
                            "SNAPSHOT_TOO_LARGE",
                            f"The project has more than {max_entries} files",
                        )
                    yield _Entry(path, parts, _signature(st))
                for sub in reversed(subdirs):
                    try:
                        child = _open_dir_child(fd, sub[-1])
                    except OSError:
                        continue  # swapped for a symlink or vanished: skip
                    stack.append((child, sub))
            finally:
                os.close(fd)
    finally:
        for fd, _ in stack:
            with contextlib.suppress(OSError):
                os.close(fd)


def _hash_fd(fd: int) -> str:
    digest = hashlib.sha256()
    while True:
        chunk = os.read(fd, CHUNK)
        if not chunk:
            return digest.hexdigest()
        digest.update(chunk)


class ProjectScanner:
    """Reads the saved project tree with the snapshot's rules (for staleness checks)."""

    def __init__(
        self,
        projects_root: Path,
        cache: HashCache | None = None,
        *,
        max_entries: int = spool.MAX_SNAPSHOT_ENTRIES,
    ) -> None:
        self._root = SafeRoot(projects_root)
        self._cache = cache or HashCache()
        self._max_entries = max_entries

    @property
    def cache(self) -> HashCache:
        return self._cache

    def open_root(self, parts: tuple[str, ...]) -> contextlib.AbstractContextManager[int]:
        return self._root.open_dir(parts)

    def hash_entry(self, root_fd: int, project_key: str, entry: _Entry) -> str | None:
        key = f"{project_key}\0{entry.path}"
        cached = self._cache.get(key, entry.signature)
        if cached is not None:
            return cached
        try:
            fd = _open_file(root_fd, entry.parts)
        except OSError:
            return None
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                return None
            digest = _hash_fd(fd)
            after = os.fstat(fd)
        finally:
            os.close(fd)
        if _signature(after) == _signature(st):
            self._cache.put(key, _signature(st), digest)
        return digest

    def current_hashes(self, project_root: str) -> dict[str, str]:
        parts = validate_relative_path(project_root)
        out: dict[str, str] = {}
        with self._root.open_dir(parts) as root_fd:
            for entry in _walk(root_fd, root_pdf=None, max_entries=self._max_entries):
                digest = self.hash_entry(root_fd, project_root, entry)
                if digest is not None:
                    out[entry.path] = digest
        return out

    def file_hash(self, project_root: str, path: str) -> str | None:
        try:
            root_parts = validate_relative_path(project_root)
            parts = validate_relative_path(path)
        except DomainError:
            return None
        try:
            with self._root.open_dir(root_parts) as root_fd:
                fd = _open_file(root_fd, parts)
                try:
                    st = os.fstat(fd)
                    if not stat.S_ISREG(st.st_mode):
                        return None
                    key = f"{project_root}\0{path}"
                    cached = self._cache.get(key, _signature(st))
                    if cached is not None:
                        return cached
                    digest = _hash_fd(fd)
                    self._cache.put(key, _signature(st), digest)
                    return digest
                finally:
                    os.close(fd)
        except (OSError, DomainError):
            return None


@dataclass(frozen=True, slots=True)
class SnapshotLimits:
    max_bytes: int = spool.MAX_SNAPSHOT_BYTES
    max_entries: int = spool.MAX_SNAPSHOT_ENTRIES


def take_snapshot(
    scanner: ProjectScanner,
    project_root: str,
    root_tex: str,
    dest: Path,
    limits: SnapshotLimits = SnapshotLimits(),  # noqa: B008 - frozen dataclass
) -> Snapshot:
    """Copy the saved tree into ``dest`` (created here) and return the verified manifest."""
    for _attempt in range(MAX_ATTEMPTS):
        try:
            return _attempt_snapshot(scanner, project_root, root_tex, dest, limits)
        except _Changed:
            shutil.rmtree(dest, ignore_errors=True)
    raise SnapshotError(
        "SNAPSHOT_CONFLICT", "Files changed on disk while the snapshot was being taken"
    )


def _attempt_snapshot(
    scanner: ProjectScanner,
    project_root: str,
    root_tex: str,
    dest: Path,
    limits: SnapshotLimits,
) -> Snapshot:
    try:
        root_parts = validate_relative_path(project_root)
    except DomainError as exc:
        raise SnapshotError("PROJECT_ROOT_INVALID", "Project root is not a valid path") from exc
    tex_parts = tuple(root_tex.split("/"))
    stem = tex_parts[-1][:-4] if tex_parts[-1].lower().endswith(".tex") else tex_parts[-1]
    root_pdf = (*tex_parts[:-1], f"{stem}.pdf")
    dest.mkdir(parents=True, exist_ok=False, mode=0o755)
    try:
        with scanner.open_root(root_parts) as root_fd:
            return _copy_tree(scanner, root_fd, project_root, root_tex, root_pdf, dest, limits)
    except DomainError as exc:
        raise SnapshotError("PROJECT_FOLDER_UNAVAILABLE", "Project root is not available") from exc


def _copy_tree(
    scanner: ProjectScanner,
    root_fd: int,
    project_root: str,
    root_tex: str,
    root_pdf: tuple[str, ...],
    dest: Path,
    limits: SnapshotLimits,
) -> Snapshot:
    entries = list(_walk(root_fd, root_pdf=root_pdf, max_entries=limits.max_entries))
    total = sum(e.signature[1] for e in entries)
    if total > limits.max_bytes:
        raise SnapshotError(
            "SNAPSHOT_TOO_LARGE",
            f"The project is larger than {limits.max_bytes // (1024 * 1024)} MiB",
        )
    if root_tex not in {e.path for e in entries}:
        raise SnapshotError("ROOT_TEX_NOT_FOUND", "The root .tex file does not exist")
    # "before" hashes (cached by file identity, so unchanged files are not re-read)
    before: dict[str, str] = {}
    for entry in entries:
        digest = scanner.hash_entry(root_fd, project_root, entry)
        if digest is None:
            raise _Changed
        before[entry.path] = digest
    files: list[SnapshotFile] = []
    copied = 0
    for entry in entries:
        size, digest = _copy_entry(root_fd, entry, dest)
        if digest != before[entry.path]:
            raise _Changed
        copied += size
        if copied > limits.max_bytes:
            raise SnapshotError("SNAPSHOT_TOO_LARGE", "The project grew past the quota")
        files.append(SnapshotFile(entry.path, digest, size))
    # "after": nothing may have changed while the rest of the tree was copied
    for entry in entries:
        try:
            fd = _open_file(root_fd, entry.parts)
        except OSError as exc:
            raise _Changed from exc
        try:
            if _signature(os.fstat(fd)) != entry.signature:
                raise _Changed
        finally:
            os.close(fd)
    return Snapshot(tuple(files))


def _copy_entry(root_fd: int, entry: _Entry, dest: Path) -> tuple[int, str]:
    try:
        fd = _open_file(root_fd, entry.parts)
    except OSError as exc:
        raise _Changed from exc
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or _signature(st) != entry.signature:
            raise _Changed
        target = dest.joinpath(*entry.parts)
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
        out_fd = os.open(
            target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o644
        )
        digest = hashlib.sha256()
        size = 0
        with os.fdopen(out_fd, "wb") as out:
            while True:
                chunk = os.read(fd, CHUNK)
                if not chunk:
                    break
                size += len(chunk)
                digest.update(chunk)
                out.write(chunk)
        if size != entry.signature[1] or _signature(os.fstat(fd)) != entry.signature:
            raise _Changed
        return size, digest.hexdigest()
    finally:
        os.close(fd)
