"""Descriptor-based file operations below a project root (TRD §3, M2-02).

Every access starts from the projects root and walks each component with
``openat(O_DIRECTORY|O_NOFOLLOW)`` (:class:`SafeRoot`), so symlinks are never followed, even if
swapped in after validation. Leaf files are opened with ``O_NOFOLLOW|O_NONBLOCK`` relative to
their parent directory fd and must be regular files.

Writes are atomic: a temp file is written in the same directory, fsynced, then renamed over the
target (overwrite) or hard-linked to it (create without overwrite), and the directory is
fsynced. Before an overwrite the current hash is re-checked right before the rename; an
external writer that ignores our lock can still race in that final window (TRD §3).
"""

from __future__ import annotations

import contextlib
import errno
import hashlib
import os
import secrets
import shutil
import stat
from collections.abc import Iterable, Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import BinaryIO

from latex_api.domain.errors import (
    Conflict,
    InvalidInput,
    NotFound,
    PayloadTooLarge,
    PreconditionFailed,
    ServiceUnavailable,
)
from latex_api.domain.files import (
    SNIFF_BYTES,
    TEMP_PREFIX,
    FileKind,
    ManifestEntry,
    NodeInfo,
    TreeNode,
    classify,
    is_temp_name,
    looks_textual,
)

from .safe_paths import (
    SafeRoot,
    UnsafePath,
    join_parts,
    validate_component,
    validate_relative_path,
)

CHUNK = 1024 * 1024
_CLOEXEC = getattr(os, "O_CLOEXEC", 0)
_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)
_READ_FLAGS = os.O_RDONLY | _NOFOLLOW | getattr(os, "O_NONBLOCK", 0) | _CLOEXEC
_DIR_FLAGS = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | _NOFOLLOW | _CLOEXEC
_NEW_FLAGS = os.O_WRONLY | os.O_CREAT | os.O_EXCL | _NOFOLLOW | _CLOEXEC
_NO_HARDLINK = {errno.EPERM, errno.ENOTSUP, errno.EOPNOTSUPP, errno.EXDEV, errno.EMLINK}


def _mtime(st: os.stat_result) -> datetime:
    return datetime.fromtimestamp(st.st_mtime, UTC)


def _temp_name() -> str:
    return f"{TEMP_PREFIX}{secrets.token_hex(8)}.tmp"


def _file_error(exc: OSError, dir_fd: int, name: str) -> Exception:
    if isinstance(exc, FileNotFoundError):
        return NotFound("Path does not exist", code="PATH_NOT_FOUND")
    try:
        st = os.stat(name, dir_fd=dir_fd, follow_symlinks=False)
    except OSError:
        st = None
    if exc.errno == errno.ELOOP or (st is not None and stat.S_ISLNK(st.st_mode)):
        return UnsafePath("Symbolic links are not allowed", code="PATH_SYMLINK")
    if exc.errno in (errno.EACCES, errno.EPERM):
        return UnsafePath("Permission denied", code="PATH_PERMISSION_DENIED")
    return UnsafePath("Path cannot be opened", code="PATH_INVALID")


def _split(path: str) -> tuple[tuple[str, ...], str]:
    parts = validate_relative_path(path)
    return parts[:-1], parts[-1]


def _hash_fd(fd: int) -> str:
    digest = hashlib.sha256()
    while chunk := os.read(fd, CHUNK):
        digest.update(chunk)
    return digest.hexdigest()


def _lstat(dir_fd: int, name: str) -> os.stat_result | None:
    try:
        return os.stat(name, dir_fd=dir_fd, follow_symlinks=False)
    except FileNotFoundError:
        return None


class LocalProjectFiles:
    """Implements :class:`latex_api.domain.files.ProjectFilesystem`."""

    def __init__(self, projects_root: Path) -> None:
        self._safe = SafeRoot(projects_root)

    @property
    def safe_root(self) -> SafeRoot:
        return self._safe

    def normalize(self, path: str, *, allow_empty: bool = False) -> str:
        return join_parts(validate_relative_path(path, allow_empty=allow_empty))

    def project_real_path(self, root: str) -> Path:
        """Realpath of a project root after symlink-free validation (for the watcher)."""
        try:
            return self._safe.resolve_dir(validate_relative_path(root))
        except NotFound as exc:
            raise ServiceUnavailable(
                "Project directory is not available", code="PROJECT_FOLDER_UNAVAILABLE"
            ) from exc

    # -- traversal ------------------------------------------------------------------

    @contextlib.contextmanager
    def _open(self, root: str, parts: tuple[str, ...]) -> Iterator[int]:
        """Directory fd for ``<project root>/<parts>``; missing components raise NotFound."""
        root_parts = validate_relative_path(root)
        with contextlib.ExitStack() as stack:
            try:
                fd = stack.enter_context(self._safe.open_dir(root_parts))
            except NotFound as exc:
                raise ServiceUnavailable(
                    "Project directory is not available", code="PROJECT_FOLDER_UNAVAILABLE"
                ) from exc
            for name in parts:
                validate_component(name)
                try:
                    child = os.open(name, _DIR_FLAGS, dir_fd=fd)
                except OSError as exc:
                    raise SafeRoot.classify_open_error(exc, fd, name) from None
                stack.callback(os.close, child)
                fd = child
            yield fd

    @contextlib.contextmanager
    def _parent(self, root: str, parts: tuple[str, ...], *, missing_code: str) -> Iterator[int]:
        entered = False
        try:
            with self._open(root, parts) as fd:
                entered = True
                yield fd
        except NotFound as exc:
            if entered:  # raised by the caller's body, not by the traversal
                raise
            raise NotFound("Parent directory does not exist", code=missing_code) from exc

    @staticmethod
    def _open_regular(dir_fd: int, name: str) -> int | None:
        """Open a regular file read-only without following symlinks; ``None`` if missing."""
        try:
            fd = os.open(name, _READ_FLAGS, dir_fd=dir_fd)
        except FileNotFoundError:
            return None
        except OSError as exc:
            raise _file_error(exc, dir_fd, name) from None
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            os.close(fd)
            if stat.S_ISDIR(st.st_mode):
                raise UnsafePath("Path is a directory", code="PATH_IS_DIRECTORY")
            raise UnsafePath("Path is not a regular file", code="PATH_NOT_FILE")
        return fd

    # -- queries --------------------------------------------------------------------

    def _node(self, dir_fd: int, name: str, path: str, st: os.stat_result) -> NodeInfo | None:
        if stat.S_ISDIR(st.st_mode):
            return NodeInfo(name, path, FileKind.DIR, None, _mtime(st), None)
        if not stat.S_ISREG(st.st_mode):
            return None
        kind, textual = classify(name)
        if textual is None:
            textual = self._sniff(dir_fd, name)
        return NodeInfo(name, path, kind, st.st_size, _mtime(st), textual)

    @staticmethod
    def _sniff(dir_fd: int, name: str) -> bool:
        try:
            fd = os.open(name, _READ_FLAGS, dir_fd=dir_fd)
        except OSError:
            return False
        try:
            return looks_textual(os.read(fd, SNIFF_BYTES))
        except OSError:
            return False
        finally:
            os.close(fd)

    def list_dir(self, root: str, path: str) -> list[NodeInfo]:
        """Entries of a directory: real dirs and regular files only (no symlinks, reserved
        names, invalid names or our temp files)."""
        parts = validate_relative_path(path, allow_empty=True)
        prefix = join_parts(parts)
        if parts and self.stat(root, path) is None:
            raise NotFound("Directory does not exist", code="PATH_NOT_FOUND")
        out: list[NodeInfo] = []
        with self._open(root, parts) as fd, os.scandir(fd) as it:
            for entry in it:
                name = entry.name
                if is_temp_name(name):
                    continue
                try:
                    validate_component(name)
                    st = entry.stat(follow_symlinks=False)
                except (OSError, InvalidInput):
                    continue
                node = self._node(fd, name, f"{prefix}/{name}" if prefix else name, st)
                if node is not None:
                    out.append(node)
        return out

    def stat(self, root: str, path: str) -> NodeInfo | None:
        parent, name = _split(path)
        try:
            with self._open(root, parent) as fd:
                st = _lstat(fd, name)
                if st is None:
                    return None
                if stat.S_ISLNK(st.st_mode):
                    raise UnsafePath("Symbolic links are not allowed", code="PATH_SYMLINK")
                node = self._node(fd, name, join_parts(parent + (name,)), st)
        except NotFound:
            return None
        if node is None:
            raise UnsafePath("Unsupported file type", code="PATH_NOT_FILE")
        return node

    def read_file(self, root: str, path: str, *, max_bytes: int) -> bytes | None:
        parent, name = _split(path)
        try:
            with self._open(root, parent) as dir_fd:
                fd = self._open_regular(dir_fd, name)
                if fd is None:
                    return None
                try:
                    if os.fstat(fd).st_size > max_bytes:
                        raise PayloadTooLarge("File is too large", code="FILE_TOO_LARGE")
                    chunks: list[bytes] = []
                    total = 0
                    while chunk := os.read(fd, CHUNK):
                        total += len(chunk)
                        if total > max_bytes:
                            raise PayloadTooLarge("File is too large", code="FILE_TOO_LARGE")
                        chunks.append(chunk)
                    return b"".join(chunks)
                finally:
                    os.close(fd)
        except NotFound:
            return None

    def hash_file(self, root: str, path: str) -> str | None:
        parent, name = _split(path)
        try:
            with self._open(root, parent) as dir_fd:
                return self._hash_at(dir_fd, name)
        except NotFound:
            return None

    def _hash_at(self, dir_fd: int, name: str) -> str | None:
        fd = self._open_regular(dir_fd, name)
        if fd is None:
            return None
        try:
            return _hash_fd(fd)
        finally:
            os.close(fd)

    # -- writes -----------------------------------------------------------------------

    @staticmethod
    def _write_temp(
        dir_fd: int, chunks: Iterable[bytes], *, max_bytes: int | None = None, mode: int | None
    ) -> tuple[str, str, int]:
        """Write chunks to a new temp file in ``dir_fd``; returns (name, sha256, size)."""
        name = _temp_name()
        fd = os.open(name, _NEW_FLAGS, 0o644, dir_fd=dir_fd)
        digest = hashlib.sha256()
        size = 0
        try:
            try:
                if mode is not None:
                    os.fchmod(fd, mode)
                for chunk in chunks:
                    size += len(chunk)
                    if max_bytes is not None and size > max_bytes:
                        raise PayloadTooLarge("File is too large", code="FILE_TOO_LARGE")
                    digest.update(chunk)
                    view = memoryview(chunk)
                    while view:
                        view = view[os.write(fd, view) :]
                os.fsync(fd)
            finally:
                os.close(fd)
        except BaseException:
            with contextlib.suppress(OSError):
                os.unlink(name, dir_fd=dir_fd)
            raise
        return name, digest.hexdigest(), size

    def replace_file(self, root: str, path: str, data: bytes, *, expected_hash: str) -> None:
        parent, name = _split(path)
        with self._parent(root, parent, missing_code="PATH_NOT_FOUND") as dir_fd:
            fd = self._open_regular(dir_fd, name)
            if fd is None:
                raise PreconditionFailed("The file no longer exists", code="PRECONDITION_FAILED")
            try:
                mode = stat.S_IMODE(os.fstat(fd).st_mode)
            finally:
                os.close(fd)
            tmp, _, _ = self._write_temp(dir_fd, (data,), mode=mode)
            try:
                # Revalidate immediately before the rename (TRD §3).
                current = self._hash_at(dir_fd, name)
                if current != expected_hash:
                    extensions = {"currentHash": current} if current else None
                    raise PreconditionFailed("The file changed on disk", extensions=extensions)
                os.rename(tmp, name, src_dir_fd=dir_fd, dst_dir_fd=dir_fd)
            except BaseException:
                with contextlib.suppress(OSError):
                    os.unlink(tmp, dir_fd=dir_fd)
                raise
            os.fsync(dir_fd)

    def create_file(self, root: str, path: str, data: bytes) -> None:
        self._create(root, path, (data,), max_bytes=None)

    def create_file_from_stream(
        self, root: str, path: str, stream: BinaryIO, *, max_bytes: int
    ) -> tuple[str, int]:
        def chunks() -> Iterator[bytes]:
            while chunk := stream.read(CHUNK):
                yield chunk

        return self._create(root, path, chunks(), max_bytes=max_bytes)

    def _create(
        self, root: str, path: str, chunks: Iterable[bytes], *, max_bytes: int | None
    ) -> tuple[str, int]:
        """Create a new file without ever overwriting: temp + fsync + ``link`` (EEXIST-safe)."""
        parent, name = _split(path)
        with self._parent(root, parent, missing_code="PARENT_NOT_FOUND") as dir_fd:
            if _lstat(dir_fd, name) is not None:
                raise Conflict("A file or directory with this name exists", code="FILE_EXISTS")
            tmp, digest, size = self._write_temp(dir_fd, chunks, max_bytes=max_bytes, mode=None)
            try:
                try:
                    os.link(tmp, name, src_dir_fd=dir_fd, dst_dir_fd=dir_fd, follow_symlinks=False)
                except FileExistsError:
                    raise Conflict(
                        "A file or directory with this name exists", code="FILE_EXISTS"
                    ) from None
                except OSError as exc:
                    if exc.errno not in _NO_HARDLINK:
                        raise
                    # Filesystem without hard links: rename after a last existence check.
                    if _lstat(dir_fd, name) is not None:
                        raise Conflict(
                            "A file or directory with this name exists", code="FILE_EXISTS"
                        ) from None
                    os.rename(tmp, name, src_dir_fd=dir_fd, dst_dir_fd=dir_fd)
            finally:
                with contextlib.suppress(OSError):
                    os.unlink(tmp, dir_fd=dir_fd)
            os.fsync(dir_fd)
            return digest, size

    def make_dir(self, root: str, path: str) -> None:
        parent, name = _split(path)
        with self._parent(root, parent, missing_code="PARENT_NOT_FOUND") as dir_fd:
            try:
                os.mkdir(name, 0o755, dir_fd=dir_fd)
            except FileExistsError:
                raise Conflict(
                    "A file or directory with this name exists", code="FILE_EXISTS"
                ) from None
            os.fsync(dir_fd)

    def rename(self, root: str, source: str, target: str) -> None:
        sp, sn = _split(source)
        tp, tn = _split(target)
        if target.startswith(source + "/"):
            raise InvalidInput("Cannot move a directory into itself", code="RENAME_INTO_SELF")
        with (
            self._parent(root, sp, missing_code="PATH_NOT_FOUND") as src_fd,
            self._parent(root, tp, missing_code="PARENT_NOT_FOUND") as dst_fd,
        ):
            src = _lstat(src_fd, sn)
            if src is None:
                raise NotFound("Path does not exist", code="PATH_NOT_FOUND")
            if stat.S_ISLNK(src.st_mode):
                raise UnsafePath("Symbolic links are not allowed", code="PATH_SYMLINK")
            if not (stat.S_ISREG(src.st_mode) or stat.S_ISDIR(src.st_mode)):
                raise UnsafePath("Unsupported file type", code="PATH_NOT_FILE")
            dst = _lstat(dst_fd, tn)
            # A case-only rename on a case-insensitive filesystem sees the same inode.
            if dst is not None and (dst.st_dev, dst.st_ino) != (src.st_dev, src.st_ino):
                raise Conflict("A file or directory with this name exists", code="FILE_EXISTS")
            try:
                os.rename(sn, tn, src_dir_fd=src_fd, dst_dir_fd=dst_fd)
            except OSError as exc:
                if exc.errno in (errno.EINVAL,):
                    raise InvalidInput(
                        "Cannot move a directory into itself", code="RENAME_INTO_SELF"
                    ) from None
                if exc.errno in (errno.EEXIST, errno.ENOTEMPTY):
                    raise Conflict(
                        "A file or directory with this name exists", code="FILE_EXISTS"
                    ) from None
                raise
            os.fsync(src_fd)
            if sp != tp:
                os.fsync(dst_fd)

    def delete(self, root: str, path: str) -> None:
        parent, name = _split(path)
        with self._parent(root, parent, missing_code="PATH_NOT_FOUND") as dir_fd:
            st = _lstat(dir_fd, name)
            if st is None:
                raise NotFound("Path does not exist", code="PATH_NOT_FOUND")
            if stat.S_ISLNK(st.st_mode):
                raise UnsafePath("Symbolic links are not allowed", code="PATH_SYMLINK")
            if stat.S_ISDIR(st.st_mode):
                # fd-based rmtree: never follows symlinks inside the tree.
                assert shutil.rmtree.avoids_symlink_attacks
                shutil.rmtree(name, dir_fd=dir_fd)
            elif stat.S_ISREG(st.st_mode):
                os.unlink(name, dir_fd=dir_fd)
            else:
                raise UnsafePath("Unsupported file type", code="PATH_NOT_FILE")
            os.fsync(dir_fd)

    # -- trees ------------------------------------------------------------------------

    def manifest(self, root: str, path: str, *, max_entries: int) -> list[ManifestEntry]:
        """Every entry below a directory (including hidden/reserved names and symlinks, which a
        recursive delete would remove), with file hashes. ``[]`` + NotFound if missing."""
        parts = validate_relative_path(path, allow_empty=True)
        if parts:
            node = self.stat(root, path)
            if node is None:
                raise NotFound("Path does not exist", code="PATH_NOT_FOUND")
            if node.kind is not FileKind.DIR:
                digest = self.hash_file(root, path)
                return [ManifestEntry("", "file", digest)]
        out: list[ManifestEntry] = []
        with self._open(root, parts) as fd:
            self._walk_all(fd, "", out, max_entries)
        return out

    def _walk_all(self, dir_fd: int, prefix: str, out: list[ManifestEntry], limit: int) -> None:
        with os.scandir(dir_fd) as it:
            names = sorted(e.name for e in it)
        for name in names:
            rel = prefix + name
            st = _lstat(dir_fd, name)
            if st is None:
                continue
            if len(out) >= limit:
                raise InvalidInput("Directory has too many entries", code="TOO_MANY_ENTRIES")
            if stat.S_ISLNK(st.st_mode):
                out.append(ManifestEntry(rel, "symlink"))
            elif stat.S_ISDIR(st.st_mode):
                out.append(ManifestEntry(rel, "dir"))
                child = os.open(name, _DIR_FLAGS, dir_fd=dir_fd)
                try:
                    self._walk_all(child, rel + "/", out, limit)
                finally:
                    os.close(child)
            elif stat.S_ISREG(st.st_mode):
                fd = os.open(name, _READ_FLAGS, dir_fd=dir_fd)
                try:
                    out.append(ManifestEntry(rel, "file", _hash_fd(fd)))
                finally:
                    os.close(fd)
            else:
                out.append(ManifestEntry(rel, "other"))

    def snapshot(self, root: str, path: str, *, recursive: bool) -> dict[str, TreeNode]:
        """Watcher view of ``path`` (``""`` = whole project): visible dirs and regular files with
        hashes. Missing, symlinked or invalid paths yield ``{}``."""
        try:
            parts = validate_relative_path(path, allow_empty=True)
        except InvalidInput:
            return {}
        out: dict[str, TreeNode] = {}
        try:
            if parts:
                with self._open(root, parts[:-1]) as dir_fd:
                    name = parts[-1]
                    if is_temp_name(name):
                        return {}
                    st = _lstat(dir_fd, name)
                    if st is None or not (stat.S_ISDIR(st.st_mode) or stat.S_ISREG(st.st_mode)):
                        return {}
                    if stat.S_ISREG(st.st_mode):
                        digest = self._hash_at(dir_fd, name)
                        return {path: TreeNode(False, digest)} if digest else {}
                    out[path] = TreeNode(True)
                    if not recursive:
                        return out
            with self._open(root, parts) as fd:
                self._walk_visible(fd, f"{path}/" if path else "", out)
        except (NotFound, UnsafePath, FileNotFoundError, NotADirectoryError):
            return out
        return out

    def _walk_visible(self, dir_fd: int, prefix: str, out: dict[str, TreeNode]) -> None:
        with os.scandir(dir_fd) as it:
            names = [e.name for e in it]
        for name in names:
            if is_temp_name(name):
                continue
            try:
                validate_component(name)
            except InvalidInput:
                continue
            st = _lstat(dir_fd, name)
            if st is None:
                continue
            rel = prefix + name
            if stat.S_ISDIR(st.st_mode):
                try:
                    child = os.open(name, _DIR_FLAGS, dir_fd=dir_fd)
                except OSError:
                    continue
                out[rel] = TreeNode(True)
                try:
                    self._walk_visible(child, rel + "/", out)
                finally:
                    os.close(child)
            elif stat.S_ISREG(st.st_mode):
                try:
                    digest = self._hash_at(dir_fd, name)
                except (OSError, UnsafePath):
                    continue
                if digest is not None:
                    out[rel] = TreeNode(False, digest)
