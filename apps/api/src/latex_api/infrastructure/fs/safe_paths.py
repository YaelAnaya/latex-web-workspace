"""Path safety for everything under the projects root (TRD §3).

Reusable by later milestones (files, documents, snapshots). Rules:

* Client paths are *relative*, ``/``-separated, UTF-8 strings. Rejected: empty components,
  ``.``/``..``, absolute paths, drive letters, backslashes, NUL and other control characters,
  reserved components (``.git``, ``.latexws``, compared case-insensitively and ignoring
  trailing dots/spaces, NTFS 8.3 short names such as ``GIT~1`` and ``:stream`` suffixes),
  Unicode default-ignorable code points (zero-width, bidi controls, BOM, variation selectors,
  ...) that HFS+/APFS-style lookups ignore and that make ``.git`` + U+200C look different from
  ``.git`` (compare Git's ``is_hfs_dotgit``/``is_ntfs_dotgit``), over-long paths/components.
* Resolution never follows symbolic links: each component is opened relative to its parent
  directory descriptor with ``O_NOFOLLOW`` (``openat``-style traversal), so a symlink swapped
  in after validation cannot redirect the walk outside the root (TOCTOU). As defense in depth
  the resulting path is also checked with ``realpath`` containment.
* The projects root itself is configured by the administrator and resolved with ``realpath``
  once per operation; it is never created implicitly here.

Errors are domain errors with stable codes (``PATH_*``) and messages that never include the
absolute host path.
"""

from __future__ import annotations

import contextlib
import errno
import os
import re
import stat
import unicodedata
from collections.abc import Iterator
from pathlib import Path

from latex_api.domain.errors import InvalidInput, NotFound, ServiceUnavailable

RESERVED_COMPONENTS: frozenset[str] = frozenset({".git", ".latexws"})
MAX_PATH_BYTES = 1024
MAX_COMPONENT_BYTES = 255

_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
# Unicode default-ignorable code points that some filesystems skip when comparing names.
_IGNORABLE_RE = re.compile(
    "["
    "\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f"
    "\u200b-\u200f\u202a-\u202e\u2060-\u206f"
    "\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufff8"
    "\U0001bca0-\U0001bca3\U0001d173-\U0001d17a"
    "\U000e0000-\U000e0fff"
    "]"
)
# NTFS 8.3 short names of the reserved entries (``GIT~1``, ``LATEXW~1``, ...).
_SHORT_NAME_RE = re.compile(r"^(?:git|latexws?)~\d+$")
_DRIVE_RE = re.compile(r"^[A-Za-z]:")

_DIR_FLAGS = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
_CLOEXEC = getattr(os, "O_CLOEXEC", 0)
_HAS_DIR_FD = os.open in os.supports_dir_fd and os.stat in os.supports_dir_fd


class UnsafePath(InvalidInput):
    default_code = "PATH_INVALID"


def _reject(code: str, detail: str) -> UnsafePath:
    return UnsafePath(detail, code=code)


def is_reserved_component(name: str) -> bool:
    """``.git``/``.latexws`` however a filesystem might spell them.

    Covers any case, NFC/NFD form, trailing dots/spaces (stripped by Windows), ignorable code
    points, NTFS alternate-data-stream suffixes (``.git::$INDEX_ALLOCATION``) and NTFS 8.3 short
    names (``GIT~1``).
    """
    stem = _IGNORABLE_RE.sub("", unicodedata.normalize("NFC", name)).split(":", 1)[0]
    folded = stem.rstrip(" .").casefold()
    return folded in RESERVED_COMPONENTS or _SHORT_NAME_RE.match(folded) is not None


def validate_component(name: str) -> str:
    if name == "":
        raise _reject("PATH_INVALID", "Path contains an empty component")
    if name in (".", ".."):
        raise _reject("PATH_TRAVERSAL", "Path must not contain '.' or '..' components")
    if _CONTROL_RE.search(name):
        raise _reject("PATH_INVALID_CHARACTER", "Path contains NUL or control characters")
    if "\\" in name or "/" in name:
        raise _reject("PATH_INVALID_CHARACTER", "Path components must not contain separators")
    if _IGNORABLE_RE.search(name):
        raise _reject("PATH_INVALID_CHARACTER", "Path contains invisible or formatting characters")
    if len(name.encode("utf-8", "surrogatepass")) > MAX_COMPONENT_BYTES:
        raise _reject("PATH_TOO_LONG", "Path component is too long")
    if is_reserved_component(name):
        raise _reject("PATH_RESERVED", "Path contains a reserved component (.git, .latexws)")
    return name


def validate_relative_path(raw: str, *, allow_empty: bool = False) -> tuple[str, ...]:
    """Validate a client-supplied relative path and return its components.

    ``allow_empty`` permits ``""`` meaning the base directory itself.
    """
    if not isinstance(raw, str):
        raise _reject("PATH_INVALID", "Path must be a string")
    if raw == "":
        if allow_empty:
            return ()
        raise _reject("PATH_INVALID", "Path must not be empty")
    if "\x00" in raw or _CONTROL_RE.search(raw):
        raise _reject("PATH_INVALID_CHARACTER", "Path contains NUL or control characters")
    if "\\" in raw:
        raise _reject("PATH_INVALID_CHARACTER", "Use '/' as the path separator")
    if raw.startswith("/") or _DRIVE_RE.match(raw):
        raise _reject("PATH_ABSOLUTE", "Path must be relative")
    try:
        encoded_len = len(raw.encode("utf-8"))
    except UnicodeEncodeError as exc:
        raise _reject("PATH_INVALID_CHARACTER", "Path is not valid UTF-8") from exc
    if encoded_len > MAX_PATH_BYTES:
        raise _reject("PATH_TOO_LONG", "Path is too long")
    parts = tuple(raw.split("/"))
    for part in parts:
        validate_component(part)
    return parts


def join_parts(parts: tuple[str, ...]) -> str:
    return "/".join(parts)


def is_contained(base_real: str, candidate_real: str) -> bool:
    try:
        return os.path.commonpath([base_real, candidate_real]) == base_real
    except ValueError:
        return False


class SafeRoot:
    """A directory tree that may only be traversed without following symlinks."""

    def __init__(self, root: Path) -> None:
        self._root = Path(root)

    @property
    def configured_path(self) -> Path:
        return self._root

    def real_root(self) -> str:
        """``realpath`` of the root; raises if missing or not a directory (never creates it)."""
        real = os.path.realpath(self._root)
        try:
            st = os.stat(real)
        except FileNotFoundError as exc:
            raise ServiceUnavailable(
                "Projects root is not available", code="PROJECTS_ROOT_UNAVAILABLE"
            ) from exc
        if not stat.S_ISDIR(st.st_mode):
            raise ServiceUnavailable(
                "Projects root is not a directory", code="PROJECTS_ROOT_UNAVAILABLE"
            )
        return real

    # -- descriptor-based traversal -------------------------------------------------

    @staticmethod
    def classify_open_error(exc: OSError, parent_fd: int, name: str) -> Exception:
        if isinstance(exc, FileNotFoundError):
            return NotFound("Path does not exist", code="PATH_NOT_FOUND")
        try:
            st = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
        except OSError:
            st = None
        if st is not None and stat.S_ISLNK(st.st_mode):
            return _reject("PATH_SYMLINK", "Symbolic links are not allowed")
        if exc.errno in (errno.ENOTDIR,) or (st is not None and not stat.S_ISDIR(st.st_mode)):
            return _reject("PATH_NOT_DIRECTORY", "Path component is not a directory")
        if exc.errno == errno.ELOOP:
            return _reject("PATH_SYMLINK", "Symbolic links are not allowed")
        if exc.errno in (errno.EACCES, errno.EPERM):
            return _reject("PATH_PERMISSION_DENIED", "Permission denied")
        return _reject("PATH_INVALID", "Path cannot be opened")

    @contextlib.contextmanager
    def open_dir(self, parts: tuple[str, ...]) -> Iterator[int]:
        """Yield a read-only directory fd for ``root/parts`` without following symlinks."""
        real_root = self.real_root()
        if not _HAS_DIR_FD:  # pragma: no cover - non-POSIX fallback
            path = self._fallback_resolve(real_root, parts, want_dir=True)
            fd = os.open(path, os.O_RDONLY | _CLOEXEC)
            try:
                yield fd
            finally:
                os.close(fd)
            return
        fd = os.open(real_root, _DIR_FLAGS | _CLOEXEC)
        try:
            for name in parts:
                validate_component(name)
                try:
                    child = os.open(name, _DIR_FLAGS | _CLOEXEC, dir_fd=fd)
                except OSError as exc:
                    raise self.classify_open_error(exc, fd, name) from None
                os.close(fd)
                fd = child
            # Defense in depth: realpath of the traversed path must stay inside the root.
            candidate = os.path.realpath(os.path.join(real_root, *parts))
            if not is_contained(real_root, candidate):
                raise _reject("PATH_ESCAPE", "Path escapes the projects root")
            yield fd
        finally:
            os.close(fd)

    def _fallback_resolve(  # pragma: no cover - non-POSIX fallback
        self, real_root: str, parts: tuple[str, ...], *, want_dir: bool
    ) -> str:
        current = real_root
        for name in parts:
            validate_component(name)
            current = os.path.join(current, name)
            try:
                st = os.lstat(current)
            except FileNotFoundError as exc:
                raise NotFound("Path does not exist", code="PATH_NOT_FOUND") from exc
            if stat.S_ISLNK(st.st_mode):
                raise _reject("PATH_SYMLINK", "Symbolic links are not allowed")
        if not is_contained(real_root, os.path.realpath(current)):
            raise _reject("PATH_ESCAPE", "Path escapes the projects root")
        return current

    def lstat_child(self, dir_fd: int, name: str) -> os.stat_result | None:
        """``lstat`` a direct child of ``dir_fd``; ``None`` if it does not exist."""
        validate_component(name)
        try:
            return os.stat(name, dir_fd=dir_fd, follow_symlinks=False)
        except FileNotFoundError:
            return None

    def resolve_dir(self, parts: tuple[str, ...]) -> Path:
        """Validate that ``root/parts`` is a real (non-symlink) directory and return its path."""
        with self.open_dir(parts):
            pass
        return Path(self.real_root(), *parts)

    def kind_of(self, parts: tuple[str, ...]) -> str | None:
        """Return ``"dir"``, ``"file"``, ``"symlink"``, ``"other"`` or ``None`` if missing.

        Intermediate components must be real directories.
        """
        if not parts:
            self.real_root()
            return "dir"
        try:
            with self.open_dir(parts[:-1]) as parent:
                st = self.lstat_child(parent, parts[-1])
        except NotFound:
            return None
        if st is None:
            return None
        if stat.S_ISLNK(st.st_mode):
            return "symlink"
        if stat.S_ISDIR(st.st_mode):
            return "dir"
        if stat.S_ISREG(st.st_mode):
            return "file"
        return "other"

    def list_subdirectories(self, parts: tuple[str, ...]) -> list[str]:
        """Names of real subdirectories (symlinks, reserved and invalid names excluded)."""
        names: list[str] = []
        with self.open_dir(parts) as fd, os.scandir(fd) as it:
            for entry in it:
                try:
                    if not entry.is_dir(follow_symlinks=False):
                        continue
                    validate_component(entry.name)
                except (OSError, InvalidInput):
                    continue
                names.append(entry.name)
        names.sort()
        return names

    @staticmethod
    def write_new_file(dir_fd: int, name: str, content: bytes, mode: int = 0o644) -> None:
        """Create ``name`` exclusively (``O_EXCL|O_NOFOLLOW``) and fsync it."""
        validate_component(name)
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0) | _CLOEXEC
        fd = os.open(name, flags, mode, dir_fd=dir_fd)
        try:
            view = memoryview(content)
            while view:
                written = os.write(fd, view)
                view = view[written:]
            os.fsync(fd)
        finally:
            os.close(fd)

    @staticmethod
    def open_child_dir(dir_fd: int, name: str) -> int:
        validate_component(name)
        return os.open(name, _DIR_FLAGS | _CLOEXEC, dir_fd=dir_fd)
