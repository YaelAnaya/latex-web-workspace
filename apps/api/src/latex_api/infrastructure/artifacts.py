"""Immutable artifact cache and per-build metadata under ``ARTIFACTS_DIR``.

Layout (keys stored in the DB are the relative paths)::

    artifacts/<artifactId>/document.pdf          validated PDF (never rewritten)
    artifacts/<artifactId>/document.synctex.gz   optional SyncTeX of the same build
    builds/<buildId>/request.json                idempotency fingerprint, saved-only label
    builds/<buildId>/manifest.json               snapshot manifest (path, sha256, size)
    builds/<buildId>/outcome.json                validated diagnostics and error message
    builds/<buildId>/build.log                   copy of the worker log

Bytes are never served from the spool: the API copies them here first (TRD §5).
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import secrets
import shutil
import stat
from pathlib import Path
from typing import Any, BinaryIO

from latex_api.domain.builds import (
    BuildDiagnostic,
    BuildOutcome,
    BuildRequestInfo,
    Snapshot,
    SnapshotFile,
)

PDF_NAME = "document.pdf"
SYNCTEX_NAME = "document.synctex.gz"
LOG_NAME = "build.log"
_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
_KEY_RE = re.compile(
    r"^(artifacts|builds)/[A-Za-z0-9][A-Za-z0-9_-]{0,63}/"
    r"(document\.pdf|document\.synctex\.gz|build\.log|manifest\.json|outcome\.json|request\.json)$"
)
MAX_JSON_BYTES = 32 * 1024 * 1024
_READ_FLAGS = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0)


def _check_id(value: str) -> str:
    if not _ID_RE.match(value):
        raise ValueError("invalid id")
    return value


def atomic_write(target: Path, data: bytes, mode: int = 0o600) -> None:
    target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    tmp = target.with_name(f".{target.name}.{secrets.token_hex(4)}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, target)
    except BaseException:
        with contextlib.suppress(OSError):
            tmp.unlink()
        raise


class LocalArtifactStore:
    def __init__(self, root: Path) -> None:
        self._root = root

    # -- layout ------------------------------------------------------------------

    @property
    def root(self) -> Path:
        return self._root

    def build_dir(self, build_id: str) -> Path:
        return self._root / "builds" / _check_id(build_id)

    def artifact_dir(self, artifact_id: str) -> Path:
        return self._root / "artifacts" / _check_id(artifact_id)

    @staticmethod
    def pdf_key(artifact_id: str) -> str:
        return f"artifacts/{_check_id(artifact_id)}/{PDF_NAME}"

    @staticmethod
    def synctex_key(artifact_id: str) -> str:
        return f"artifacts/{_check_id(artifact_id)}/{SYNCTEX_NAME}"

    @staticmethod
    def log_key(build_id: str) -> str:
        return f"builds/{_check_id(build_id)}/{LOG_NAME}"

    def path_for(self, key: str) -> Path:
        if not _KEY_RE.match(key):
            raise ValueError("invalid artifact key")
        return self._root.joinpath(*key.split("/"))

    # -- JSON sidecars -------------------------------------------------------------

    def _write_json(self, build_id: str, name: str, payload: Any) -> str:
        target = self.build_dir(build_id) / name
        atomic_write(target, json.dumps(payload, sort_keys=True).encode("utf-8"))
        return f"builds/{build_id}/{name}"

    def _read_json(self, build_id: str, name: str) -> Any:
        try:
            with self._open(self.build_dir(build_id) / name) as (handle, size):
                if size > MAX_JSON_BYTES:
                    return None
                return json.loads(handle.read(MAX_JSON_BYTES + 1))
        except (OSError, ValueError):
            return None

    def write_request_info(self, build_id: str, info: BuildRequestInfo) -> None:
        self._write_json(build_id, "request.json", info.to_json())

    def read_request_info(self, build_id: str) -> BuildRequestInfo | None:
        data = self._read_json(build_id, "request.json")
        return BuildRequestInfo.from_json(data) if isinstance(data, dict) else None

    def write_manifest(self, build_id: str, snapshot: Snapshot) -> str:
        payload = {
            "files": [{"path": f.path, "sha256": f.sha256, "size": f.size} for f in snapshot.files]
        }
        return self._write_json(build_id, "manifest.json", payload)

    def read_manifest(self, build_id: str) -> Snapshot | None:
        data = self._read_json(build_id, "manifest.json")
        if not isinstance(data, dict) or not isinstance(data.get("files"), list):
            return None
        files = []
        for item in data["files"]:
            try:
                files.append(
                    SnapshotFile(str(item["path"]), str(item["sha256"]), int(item["size"]))
                )
            except (KeyError, TypeError, ValueError):
                return None
        return Snapshot(tuple(files))

    def write_outcome(self, build_id: str, outcome: BuildOutcome) -> None:
        payload = {
            "errorMessage": outcome.error_message,
            "logBytes": outcome.log_bytes,
            "diagnostics": [
                {
                    "severity": d.severity,
                    "message": d.message,
                    "tool": d.tool,
                    "path": d.path,
                    "line": d.line,
                    "raw": d.raw,
                }
                for d in outcome.diagnostics
            ],
        }
        self._write_json(build_id, "outcome.json", payload)

    def read_outcome(self, build_id: str) -> BuildOutcome | None:
        data = self._read_json(build_id, "outcome.json")
        if not isinstance(data, dict):
            return None
        diags: list[BuildDiagnostic] = []
        for d in data.get("diagnostics") or []:
            if not isinstance(d, dict):
                continue
            line = d.get("line")
            diags.append(
                BuildDiagnostic(
                    severity=str(d.get("severity", "error")),
                    message=str(d.get("message", "")),
                    tool=str(d.get("tool", "tex")),
                    path=d.get("path") if isinstance(d.get("path"), str) else None,
                    line=line if isinstance(line, int) and line >= 0 else None,
                    raw=str(d.get("raw", "")),
                )
            )
        message = data.get("errorMessage")
        return BuildOutcome(
            error_message=message if isinstance(message, str) else None,
            log_bytes=int(data.get("logBytes") or 0),
            diagnostics=tuple(diags),
        )

    # -- blobs -------------------------------------------------------------------

    @contextlib.contextmanager
    def _open(self, path: Path):  # type: ignore[no-untyped-def]
        fd = os.open(path, _READ_FLAGS)
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                raise OSError("not a regular file")
            with os.fdopen(fd, "rb", closefd=False) as handle:
                yield handle, st.st_size
        finally:
            os.close(fd)

    def open_blob(self, key: str) -> tuple[BinaryIO, int]:
        """Open a cached file for reading; the caller closes the handle."""
        fd = os.open(self.path_for(key), _READ_FLAGS)
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                raise OSError("not a regular file")
            return os.fdopen(fd, "rb"), st.st_size
        except BaseException:
            os.close(fd)
            raise

    def log_size(self, key: str) -> int:
        try:
            return os.stat(self.path_for(key), follow_symlinks=False).st_size
        except (OSError, ValueError):
            return 0

    def read_log(self, key: str, offset: int, limit: int) -> bytes:
        try:
            with self._open(self.path_for(key)) as (handle, _size):
                handle.seek(offset)
                return handle.read(limit)
        except (OSError, ValueError):
            return b""

    # -- retention -------------------------------------------------------------------

    def delete_build(self, build_id: str) -> None:
        shutil.rmtree(self.build_dir(build_id), ignore_errors=True)

    def delete_artifact(self, artifact_id: str) -> None:
        shutil.rmtree(self.artifact_dir(artifact_id), ignore_errors=True)

    def artifact_bytes(self, artifact_id: str) -> int:
        total = 0
        with contextlib.suppress(OSError, ValueError):
            for entry in os.scandir(self.artifact_dir(artifact_id)):
                with contextlib.suppress(OSError):
                    total += entry.stat(follow_symlinks=False).st_size
        return total

    def _ids(self, sub: str) -> set[str]:
        try:
            return {e.name for e in os.scandir(self._root / sub) if _ID_RE.match(e.name)}
        except OSError:
            return set()

    def build_ids(self) -> set[str]:
        return self._ids("builds")

    def artifact_ids(self) -> set[str]:
        return self._ids("artifacts")
