"""Strict validation of request manifests and safe materialisation of their files."""

from __future__ import annotations

import contextlib
import errno
import hashlib
import json
import os
import re
import stat
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

from latexws_contracts import spool
from pydantic import ValidationError

from .config import WorkerConfig

MAX_MANIFEST_BYTES = 8 * 1024 * 1024
MAX_COMPONENT_BYTES = 255
CHUNK = 1024 * 1024

# rootTex ends up on a latexmk command line, and latexmk hands that to a shell when it runs the
# engine. Keep it to a conservative alphabet so no shell metacharacter or option can get through.
_ROOT_TEX_RE = re.compile(r"^[\w.+/ -]+\.tex$")
_DRIVE_RE = re.compile(r"^[A-Za-z]:")


class ManifestError(Exception):
    def __init__(self, code: spool.ErrorCode, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def _invalid(message: str) -> ManifestError:
    return ManifestError(spool.ErrorCode.INVALID_MANIFEST, message)


def validate_rel_path(path: object, *, what: str = "path") -> tuple[str, ...]:
    """Return the components of a safe relative POSIX path, or raise ManifestError."""
    if not isinstance(path, str) or not path:
        raise _invalid(f"{what} must be a non-empty string")
    if "\x00" in path:
        raise _invalid(f"{what} contains NUL")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in path):
        raise _invalid(f"{what} contains control characters")
    if "\\" in path:
        raise _invalid(f"{what} contains a backslash")
    if path.startswith("/") or _DRIVE_RE.match(path):
        raise _invalid(f"{what} must be relative")
    try:
        encoded = path.encode("utf-8")
    except UnicodeEncodeError as exc:
        raise _invalid(f"{what} is not valid UTF-8") from exc
    if len(encoded) > spool.MAX_PATH_BYTES:
        raise _invalid(f"{what} is too long")
    parts = tuple(path.split("/"))
    for part in parts:
        if part in ("", ".", ".."):
            raise _invalid(f"{what} has an empty, '.' or '..' component")
        if len(part.encode("utf-8")) > MAX_COMPONENT_BYTES:
            raise _invalid(f"{what} has a component longer than {MAX_COMPONENT_BYTES} bytes")
    return parts


def read_ready(request_dir: Path, config: WorkerConfig) -> spool.ReadyManifest:
    """Read and strictly validate ``ready.json`` of ``request_dir`` (shape only, no file access)."""
    ready_path = request_dir / spool.READY_MARKER
    try:
        fd = os.open(ready_path, os.O_RDONLY | os.O_NOFOLLOW | getattr(os, "O_NONBLOCK", 0))
    except OSError as exc:
        raise _invalid(f"cannot open {spool.READY_MARKER}: {exc.strerror}") from exc
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise _invalid(f"{spool.READY_MARKER} is not a regular file")
        if info.st_size > MAX_MANIFEST_BYTES:
            raise ManifestError(spool.ErrorCode.LIMIT_EXCEEDED, "manifest too large")
        with os.fdopen(fd, "rb", closefd=False) as handle:
            raw = handle.read(MAX_MANIFEST_BYTES + 1)
    finally:
        os.close(fd)
    if len(raw) > MAX_MANIFEST_BYTES:
        raise ManifestError(spool.ErrorCode.LIMIT_EXCEEDED, "manifest too large")
    try:
        document = json.loads(raw)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise _invalid(f"manifest is not valid JSON: {exc}") from exc
    if not isinstance(document, dict):
        raise _invalid("manifest must be a JSON object")
    version = document.get("schemaVersion")
    if version != spool.SCHEMA_VERSION or isinstance(version, bool):
        raise ManifestError(
            spool.ErrorCode.UNSUPPORTED_SCHEMA, f"unsupported schemaVersion {version!r}"
        )
    try:
        ready = spool.ReadyManifest.model_validate(document)
    except ValidationError as exc:
        first = exc.errors(include_url=False, include_input=False)[0]
        where = ".".join(str(p) for p in first["loc"])
        raise _invalid(f"invalid manifest at {where or '<root>'}: {first['msg']}") from exc
    if ready.job_id != request_dir.name:
        raise _invalid("jobId does not match the request directory name")
    if ready.kind is spool.JobKind.BUILD:
        validate_build(ready, config)
    elif ready.rehydrate is not None:
        validate_rehydrate(ready.rehydrate, config)
    return ready


def validate_build(ready: spool.ReadyManifest, config: WorkerConfig) -> None:
    """Everything checkable without touching the snapshot files."""
    assert ready.root_tex is not None
    _validate_file_list(ready.files, ready.root_tex, config)


def _validate_file_list(files: list[spool.SpoolFile], root_tex: str, config: WorkerConfig) -> None:
    if len(files) > config.max_snapshot_entries:
        raise ManifestError(
            spool.ErrorCode.LIMIT_EXCEEDED,
            f"{len(files)} entries exceed the limit of {config.max_snapshot_entries}",
        )
    total = sum(f.size for f in files)
    if total > config.max_snapshot_bytes:
        raise ManifestError(
            spool.ErrorCode.LIMIT_EXCEEDED,
            f"snapshot of {total} bytes exceeds the limit of {config.max_snapshot_bytes}",
        )
    seen: set[str] = set()
    for entry in files:
        validate_rel_path(entry.path, what="file path")
        if entry.path in seen:
            raise _invalid(f"duplicate path {entry.path!r}")
        seen.add(entry.path)
    root_parts = validate_rel_path(root_tex, what="rootTex")
    if root_parts[0].startswith("-") or not _ROOT_TEX_RE.match(root_tex):
        raise _invalid("rootTex has characters that are not allowed")
    if root_tex not in seen:
        raise _invalid("rootTex is not listed in files")


def validate_rehydrate(rehydrate: spool.SyncRehydrate, config: WorkerConfig) -> None:
    """Shape checks of a sync request's rehydration block (no file access)."""
    _validate_file_list(rehydrate.files, rehydrate.root_tex, config)
    stem = rehydrate_stem(rehydrate.root_tex)
    if rehydrate.pdf.path != f"{stem}.pdf" or rehydrate.synctex.path != f"{stem}.synctex.gz":
        raise _invalid("rehydrate files must be named <rootTex stem>.pdf and .synctex.gz")
    for entry in (rehydrate.pdf, rehydrate.synctex):
        if entry.size > config.max_pdf_bytes:
            raise ManifestError(
                spool.ErrorCode.LIMIT_EXCEEDED, f"{entry.path} exceeds {config.max_pdf_bytes} bytes"
            )


def rehydrate_stem(root_tex: str) -> str:
    return PurePosixPath(root_tex).stem


@dataclass(frozen=True, slots=True)
class StagedSnapshot:
    root: Path
    paths: frozenset[str]


def _open_no_follow(root_fd: int, parts: tuple[str, ...]) -> int:
    """Open parts below ``root_fd`` without following any symlink; return a file fd."""
    current = os.dup(root_fd)
    try:
        for part in parts[:-1]:
            nxt = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=current)
            os.close(current)
            current = nxt
        return os.open(
            parts[-1],
            os.O_RDONLY | os.O_NOFOLLOW | getattr(os, "O_NONBLOCK", 0),
            dir_fd=current,
        )
    finally:
        os.close(current)


def stage_snapshot(
    ready: spool.ReadyManifest, request_dir: Path, dest_root: Path
) -> StagedSnapshot:
    """Copy every manifest file into ``dest_root``, verifying type, size and sha256 while copying.

    Reads go through directory file descriptors with O_NOFOLLOW so a symlink anywhere in the
    request tree is refused, and the hash is taken over the very bytes that are written, so a
    concurrent modification of the request cannot slip past verification.
    """
    files_dir = request_dir / spool.REQUEST_FILES_DIR
    try:
        root_fd = os.open(files_dir, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    except OSError as exc:
        raise _invalid(f"request has no usable {spool.REQUEST_FILES_DIR}/ directory") from exc
    dest_root.mkdir(parents=True, exist_ok=True)
    try:
        for entry in ready.files:
            parts = validate_rel_path(entry.path, what="file path")
            try:
                fd = _open_no_follow(root_fd, parts)
            except OSError as exc:
                if exc.errno in (errno.ELOOP, errno.ENOTDIR, errno.EMLINK):
                    raise _invalid(f"{entry.path!r} is or traverses a symlink") from exc
                if exc.errno == errno.ENOENT:
                    raise _invalid(f"{entry.path!r} is listed but missing") from exc
                raise _invalid(f"{entry.path!r} cannot be opened: {exc.strerror}") from exc
            try:
                info = os.fstat(fd)
                if not stat.S_ISREG(info.st_mode):
                    raise _invalid(f"{entry.path!r} is not a regular file")
                if info.st_size != entry.size:
                    raise _invalid(f"{entry.path!r} size does not match the manifest")
                target = dest_root.joinpath(*parts)
                try:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    out_fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
                except (FileExistsError, NotADirectoryError, IsADirectoryError) as exc:
                    raise _invalid(f"{entry.path!r} collides with another path") from exc
                digest = hashlib.sha256()
                total = 0
                with os.fdopen(out_fd, "wb") as out, os.fdopen(fd, "rb", closefd=False) as src:
                    while chunk := src.read(CHUNK):
                        total += len(chunk)
                        if total > entry.size:
                            raise _invalid(f"{entry.path!r} grew while being read")
                        digest.update(chunk)
                        out.write(chunk)
                if total != entry.size:
                    raise _invalid(f"{entry.path!r} size does not match the manifest")
                if digest.hexdigest() != entry.sha256:
                    raise _invalid(f"{entry.path!r} sha256 does not match the manifest")
            finally:
                with contextlib.suppress(OSError):
                    os.close(fd)
    finally:
        os.close(root_fd)
    return StagedSnapshot(root=dest_root, paths=frozenset(f.path for f in ready.files))
