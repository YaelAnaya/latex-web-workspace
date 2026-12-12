"""API side of the worker spool (``latexws_contracts.spool`` schema v1).

The API writes ``<requests>/<jobId>/{files/, ready.json, cancel.json}`` and only reads
``<results>``. ``ready.json`` is always published last via ``rename`` so the worker never sees a
half-written request. Results are validated in :mod:`.spool_results` before any byte is copied
into the artifact cache.
"""

from __future__ import annotations

import contextlib
import hashlib
import os
import secrets
import shutil
import stat
from collections.abc import Callable, Mapping
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import Any

from latexws_contracts import spool
from pydantic import ValidationError

from latex_api.domain.builds import (
    Snapshot,
    SnapshotError,
    SyncAnswer,
    SyncRehydration,
    WorkerInfo,
    WorkerResult,
)

from .artifacts import LocalArtifactStore
from .spool_results import ResultLimits, ingest_build_result, read_sync_result
from .spool_snapshot import ProjectScanner, SnapshotLimits, take_snapshot

POLICY_VERSION = 1
MAX_HEARTBEAT_BYTES = 64 * 1024
_READ_FLAGS = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0)


def _rfc3339(now: datetime) -> str:
    return now.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _write_atomic(directory: Path, name: str, data: bytes) -> None:
    tmp = directory / f".{name}.{secrets.token_hex(4)}{spool.TMP_SUFFIX}"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, directory / name)
    except BaseException:
        with contextlib.suppress(OSError):
            tmp.unlink()
        raise


class FileSpoolGateway:
    def __init__(
        self,
        *,
        requests_dir: Path,
        results_dir: Path,
        store: LocalArtifactStore,
        scanner: ProjectScanner,
        stale_after_seconds: float = 15.0,
        snapshot_limits: SnapshotLimits | None = None,
        result_limits: ResultLimits | None = None,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._requests = requests_dir
        self._results = results_dir
        self._store = store
        self._scanner = scanner
        self._stale_after = stale_after_seconds
        self._snapshot_limits = snapshot_limits or SnapshotLimits()
        self._result_limits = result_limits or ResultLimits()
        self._now = now

    # -- worker heartbeat ----------------------------------------------------------

    def read_heartbeat(self) -> spool.WorkerHeartbeat | None:
        path = self._results / spool.WORKER_STATE_DIR / spool.HEARTBEAT_FILE
        try:
            fd = os.open(path, _READ_FLAGS)
        except OSError:
            return None
        try:
            if not stat.S_ISREG(os.fstat(fd).st_mode):
                return None
            raw = os.read(fd, MAX_HEARTBEAT_BYTES + 1)
        finally:
            os.close(fd)
        if len(raw) > MAX_HEARTBEAT_BYTES:
            return None
        try:
            return spool.WorkerHeartbeat.model_validate_json(raw)
        except ValidationError:
            return None

    def worker_info(self) -> WorkerInfo:
        beat = self.read_heartbeat()
        if beat is None:
            return WorkerInfo(
                available=False, state="unknown", age_seconds=None, worker_version=None
            )
        try:
            updated = datetime.fromisoformat(beat.updated_at.replace("Z", "+00:00"))
            if updated.tzinfo is None:
                updated = updated.replace(tzinfo=UTC)
            age = max(0.0, (self._now() - updated).total_seconds())
        except ValueError:
            age = None
        available = age is not None and age <= self._stale_after and beat.state != "stopping"
        return WorkerInfo(
            available=available,
            state=beat.state,
            age_seconds=age,
            worker_version=beat.worker_version[:64],
            busy_job_id=beat.busy_job_id,
            toolchain=dict(beat.toolchain),
        )

    # -- requests ------------------------------------------------------------------

    def _job_dir(self, job_id: str) -> Path:
        if not spool.is_valid_job_id(job_id):
            raise ValueError("invalid job id")
        return self._requests / job_id

    def publish_build(
        self,
        *,
        job_id: str,
        project_id: str,
        project_root: str,
        root_tex: str,
        engine: str,
        timeout_seconds: int,
    ) -> Snapshot:
        job_dir = self._job_dir(job_id)
        job_dir.mkdir(mode=0o755, parents=False, exist_ok=False)  # ids are never reused
        try:
            snapshot = take_snapshot(
                self._scanner,
                project_root,
                root_tex,
                job_dir / spool.REQUEST_FILES_DIR,
                self._snapshot_limits,
            )
            ready = spool.ReadyManifest(
                job_id=job_id,
                kind=spool.JobKind.BUILD,
                project_id=project_id,
                timeout_seconds=min(timeout_seconds, spool.MAX_TIMEOUT_SECONDS),
                policy_version=POLICY_VERSION,
                root_tex=root_tex,
                engine=spool.Engine(engine),
                files=[
                    spool.SpoolFile(path=f.path, sha256=f.sha256, size=f.size)
                    for f in snapshot.files
                ],
            )
        except (SnapshotError, ValidationError, ValueError, OSError) as exc:
            shutil.rmtree(job_dir, ignore_errors=True)
            if isinstance(exc, SnapshotError):
                raise
            raise SnapshotError("SNAPSHOT_FAILED", "The snapshot could not be prepared") from exc
        payload = ready.model_dump_json(by_alias=True, exclude_none=True).encode("utf-8")
        _write_atomic(job_dir, spool.READY_MARKER, payload)
        return snapshot

    def publish_sync(
        self,
        *,
        job_id: str,
        project_id: str,
        build_job_id: str,
        sync: Mapping[str, Any],
        rehydrate: SyncRehydration | None = None,
    ) -> None:
        """Publish a sync request; ``rehydrate`` ships the cached PDF + SyncTeX along (ADR-0004)."""
        job_dir = self._job_dir(job_id)
        job_dir.mkdir(mode=0o755, exist_ok=False)
        try:
            document: dict[str, Any] = {
                "schemaVersion": spool.SCHEMA_VERSION,
                "jobId": job_id,
                "kind": "sync",
                "projectId": project_id,
                "policyVersion": POLICY_VERSION,
                "buildJobId": build_job_id,
                "sync": dict(sync),
            }
            if rehydrate is not None:
                document["rehydrate"] = self._stage_rehydration(job_dir, rehydrate)
            ready = spool.ReadyManifest.model_validate(document)
            payload = ready.model_dump_json(by_alias=True, exclude_none=True).encode("utf-8")
            _write_atomic(job_dir, spool.READY_MARKER, payload)
        except BaseException:
            shutil.rmtree(job_dir, ignore_errors=True)
            raise

    def _stage_rehydration(self, job_dir: Path, rehydrate: SyncRehydration) -> dict[str, Any]:
        """Copy the cached PDF + SyncTeX into ``<request>/rehydrate/`` and describe them."""
        stem = PurePosixPath(rehydrate.root_tex).stem
        target = job_dir / spool.REHYDRATE_DIR
        target.mkdir(mode=0o755)
        entries: dict[str, dict[str, Any]] = {}
        for field, key, name in (
            ("pdf", rehydrate.pdf_key, f"{stem}.pdf"),
            ("synctex", rehydrate.synctex_key, f"{stem}.synctex.gz"),
        ):
            digest = hashlib.sha256()
            size = 0
            handle, _ = self._store.open_blob(key)
            fd = os.open(target / name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
            with handle, os.fdopen(fd, "wb") as out:
                while chunk := handle.read(1024 * 1024):
                    digest.update(chunk)
                    size += len(chunk)
                    out.write(chunk)
            entries[field] = {"path": name, "sha256": digest.hexdigest(), "size": size}
        return {
            "rootTex": rehydrate.root_tex,
            "files": [
                {"path": f.path, "sha256": f.sha256, "size": f.size}
                for f in rehydrate.manifest.files
            ],
            **entries,
        }

    def request_cancel(self, job_id: str, reason: str) -> None:
        job_dir = self._job_dir(job_id)
        if not job_dir.is_dir() or job_dir.is_symlink():
            return
        cancel = spool.CancelRequest(
            job_id=job_id, requested_at=_rfc3339(self._now()), reason=reason[:200]
        )
        with contextlib.suppress(OSError):
            _write_atomic(
                job_dir,
                spool.CANCEL_MARKER,
                cancel.model_dump_json(by_alias=True, exclude_none=True).encode("utf-8"),
            )

    def request_exists(self, job_id: str) -> bool:
        return os.path.lexists(self._job_dir(job_id) / spool.READY_MARKER)

    # -- results -------------------------------------------------------------------

    def _result_path(self, job_id: str, *names: str) -> Path:
        if not spool.is_valid_job_id(job_id):
            raise ValueError("invalid job id")
        return self._results.joinpath(job_id, *names)

    def result_complete(self, job_id: str) -> bool:
        try:
            st = os.stat(self._result_path(job_id, spool.COMPLETE_MARKER), follow_symlinks=False)
        except OSError:
            return False
        return stat.S_ISREG(st.st_mode)

    def result_started(self, job_id: str) -> bool:
        try:
            st = os.stat(self._result_path(job_id), follow_symlinks=False)
        except OSError:
            return False
        return stat.S_ISDIR(st.st_mode)

    def _open_live_log(self, job_id: str) -> int | None:
        try:
            dir_fd = os.open(
                self._result_path(job_id),
                os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0),
            )
        except (OSError, ValueError):
            return None
        try:
            fd = os.open(spool.LOG_FILE, _READ_FLAGS | getattr(os, "O_NONBLOCK", 0), dir_fd=dir_fd)
        except OSError:
            return None
        finally:
            os.close(dir_fd)
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            os.close(fd)
            return None
        return fd

    def log_size(self, job_id: str) -> int | None:
        fd = self._open_live_log(job_id)
        if fd is None:
            return None
        try:
            return min(os.fstat(fd).st_size, self._result_limits.max_log_file_bytes)
        finally:
            os.close(fd)

    def read_live_log(self, job_id: str, offset: int, limit: int) -> bytes | None:
        fd = self._open_live_log(job_id)
        if fd is None:
            return None
        try:
            cap = self._result_limits.max_log_file_bytes
            if offset >= cap:
                return b""
            return os.pread(fd, min(limit, cap - offset), offset)
        finally:
            os.close(fd)

    def read_sync_result(self, job_id: str) -> SyncAnswer:
        return read_sync_result(self._results, job_id, self._result_limits)

    def ingest_build_result(
        self, *, job_id: str, artifact_id: str, manifest: Snapshot
    ) -> WorkerResult:
        return ingest_build_result(
            self._results,
            self._store,
            job_id=job_id,
            artifact_id=artifact_id,
            manifest=manifest,
            limits=self._result_limits,
        )

    # -- cleanup -------------------------------------------------------------------

    def remove_job(self, job_id: str) -> None:
        """Drop our request, then (best effort: it may be a read-only mount) the result."""
        shutil.rmtree(self._job_dir(job_id), ignore_errors=True)
        shutil.rmtree(self._result_path(job_id), ignore_errors=True)

    def job_ids(self) -> set[str]:
        ids: set[str] = set()
        for base in (self._requests, self._results):
            with contextlib.suppress(OSError):
                for entry in os.scandir(base):
                    if spool.is_valid_job_id(entry.name):
                        ids.add(entry.name)
        return ids
