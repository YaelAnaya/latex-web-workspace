"""Atomic filesystem primitives for the spool. Everything the API may read goes through here."""

from __future__ import annotations

import contextlib
import hashlib
import os
import secrets
import stat
from datetime import UTC, datetime
from pathlib import Path

from latexws_contracts import spool

CHUNK = 1024 * 1024


def now_rfc3339() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def make_public_dir(path: Path) -> None:
    """Directories the API reads must be traversable by its (different) user."""
    os.chmod(path, 0o755)  # noqa: S103


def fsync_dir(path: Path) -> None:
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    try:
        with contextlib.suppress(OSError):
            os.fsync(fd)
    finally:
        os.close(fd)


def atomic_write_bytes(target: Path, data: bytes, mode: int = 0o644) -> None:
    """Write ``data`` to ``target`` so that readers see either nothing or all of it."""
    tmp = target.with_name(f".{target.name}.{secrets.token_hex(4)}{spool.TMP_SUFFIX}")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp, mode)
        os.replace(tmp, target)
    except BaseException:
        with contextlib.suppress(OSError):
            tmp.unlink()
        raise
    fsync_dir(target.parent)


def sha256_file(path: Path) -> tuple[str, int]:
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as handle:
        while chunk := handle.read(CHUNK):
            digest.update(chunk)
            size += len(chunk)
    return digest.hexdigest(), size


class UnsafeFile(Exception):
    """Source file is a symlink, not a regular file, or too large."""


def copy_regular_nofollow(source: Path, dest: Path, max_bytes: int) -> tuple[str, int]:
    """Copy a regular, non-symlink file; return (sha256, size). Raises UnsafeFile."""
    flags = os.O_RDONLY | os.O_NOFOLLOW | getattr(os, "O_NONBLOCK", 0)
    try:
        fd = os.open(source, flags)
    except OSError as exc:
        raise UnsafeFile(f"cannot open {source.name}: {exc.strerror}") from exc
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise UnsafeFile(f"{source.name} is not a regular file")
        if info.st_size > max_bytes:
            raise UnsafeFile(f"{source.name} exceeds {max_bytes} bytes")
        digest = hashlib.sha256()
        total = 0
        dest.parent.mkdir(parents=True, exist_ok=True)
        out_fd = os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
        try:
            with os.fdopen(out_fd, "wb") as out, os.fdopen(fd, "rb", closefd=False) as src:
                while chunk := src.read(CHUNK):
                    total += len(chunk)
                    if total > max_bytes:
                        raise UnsafeFile(f"{source.name} exceeds {max_bytes} bytes")
                    digest.update(chunk)
                    out.write(chunk)
                out.flush()
                os.fsync(out.fileno())
        except BaseException:
            with contextlib.suppress(OSError):
                dest.unlink()
            raise
        return digest.hexdigest(), total
    finally:
        os.close(fd)


def publish_result(result_dir: Path, result: spool.JobResult) -> None:
    """Publish ``result.json`` then the ``complete`` marker. Call only when artifacts are final."""
    payload = (result.model_dump_json(by_alias=True, exclude_none=True) + "\n").encode("utf-8")
    atomic_write_bytes(result_dir / spool.RESULT_FILE, payload)
    digest = hashlib.sha256(payload).hexdigest()
    atomic_write_bytes(result_dir / spool.COMPLETE_MARKER, (digest + "\n").encode("ascii"))


def is_complete(result_dir: Path) -> bool:
    return (result_dir / spool.COMPLETE_MARKER).is_file()
