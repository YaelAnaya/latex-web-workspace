"""The worker loop: poll requests, run one job at a time, publish results, heartbeat."""

from __future__ import annotations

import asyncio
import contextlib
import fcntl
import json
import logging
import os
import shutil
import signal
import time
from dataclasses import dataclass, field
from pathlib import Path

from latexws_contracts import spool

from . import __version__
from .config import WorkerConfig
from .jobs import (
    FINISHED_MARKER,
    JobContext,
    failed_result,
    interrupted_result,
    mark_scratch_finished,
    run_build,
    run_sync,
    scratch_path,
)
from .manifest import ManifestError, read_ready
from .spoolio import (
    atomic_write_bytes,
    is_complete,
    make_public_dir,
    now_rfc3339,
    publish_result,
)
from .toolchain import detect_toolchain

log = logging.getLogger("latex_worker")


class AlreadyRunning(RuntimeError):
    pass


@dataclass(slots=True)
class Worker:
    config: WorkerConfig
    stop_event: asyncio.Event = field(default_factory=asyncio.Event)
    toolchain: dict[str, str | None] = field(default_factory=dict)
    busy_job_id: str | None = None
    state: str = "idle"
    started_at: str = field(default_factory=now_rfc3339)
    _seq: int = 0
    _lock_fd: int | None = None

    # --- lifecycle -----------------------------------------------------------

    def prepare_directories(self) -> None:
        cfg = self.config
        for directory in (cfg.requests_dir, cfg.results_dir, cfg.jobs_dir):
            directory.mkdir(parents=True, exist_ok=True)
        (cfg.results_dir / spool.WORKER_STATE_DIR).mkdir(mode=0o755, exist_ok=True)
        make_public_dir(cfg.results_dir / spool.WORKER_STATE_DIR)
        os.chmod(cfg.jobs_dir, 0o700)
        cfg.cache_dir.mkdir(parents=True, exist_ok=True)

    def acquire_lock(self) -> None:
        """One worker per jobs directory: two would both run the same queue."""
        fd = os.open(self.config.jobs_dir / "_worker.lock", os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            os.close(fd)
            raise AlreadyRunning("another worker holds the jobs directory lock") from exc
        self._lock_fd = fd

    def release_lock(self) -> None:
        if self._lock_fd is not None:
            with contextlib.suppress(OSError):
                os.close(self._lock_fd)
            self._lock_fd = None

    async def startup(self) -> None:
        self.prepare_directories()
        self.acquire_lock()
        self.toolchain = await detect_toolchain(self.config, self.config.jobs_dir / "_probe")
        await asyncio.to_thread(self.reconcile)
        await asyncio.to_thread(self.cleanup)
        self.write_heartbeat()

    # --- heartbeat -----------------------------------------------------------

    def write_heartbeat(self) -> None:
        self._seq += 1
        beat = spool.WorkerHeartbeat(
            worker_version=__version__,
            pid=os.getpid(),
            started_at=self.started_at,
            updated_at=now_rfc3339(),
            seq=self._seq,
            state="stopping" if self.stop_event.is_set() else self.state,  # type: ignore[arg-type]
            busy_job_id=self.busy_job_id,
            toolchain=self.toolchain,
        )
        payload = (beat.model_dump_json(by_alias=True) + "\n").encode("utf-8")
        target = self.config.results_dir / spool.HEARTBEAT_RELATIVE_PATH
        try:
            atomic_write_bytes(target, payload)
        except OSError:
            log.exception("cannot write heartbeat")

    async def heartbeat_loop(self) -> None:
        while True:
            await asyncio.sleep(self.config.heartbeat_interval)
            self.write_heartbeat()

    # --- reconcile and retention ---------------------------------------------

    def _request_dirs(self) -> list[Path]:
        found: list[tuple[int, str, Path]] = []
        try:
            entries = list(os.scandir(self.config.requests_dir))
        except OSError:
            return []
        for entry in entries:
            if not spool.is_valid_job_id(entry.name):
                continue
            try:
                if entry.is_symlink() or not entry.is_dir(follow_symlinks=False):
                    continue
                ready = os.lstat(Path(entry.path) / spool.READY_MARKER)
            except OSError:
                continue  # not published yet (no ready.json)
            found.append((ready.st_mtime_ns, entry.name, Path(entry.path)))
        found.sort()
        return [p for _, _, p in found]

    def reconcile(self) -> None:
        """Mark requests that were started but never finished as interrupted.

        A request is "started" if its result directory or scratch exists. Requests that were
        never started are left for the normal loop. Nothing is ever re-run.
        """
        for request_dir in self._request_dirs():
            job_id = request_dir.name
            result_dir = self.config.results_dir / job_id
            scratch = scratch_path(self.config, job_id)
            if is_complete(result_dir):
                continue
            if not result_dir.exists() and not scratch.exists():
                continue
            kind = spool.JobKind.BUILD
            with contextlib.suppress(Exception):
                kind = read_ready(request_dir, self.config).kind
            result_dir.mkdir(mode=0o755, exist_ok=True)
            artifacts = result_dir / spool.ARTIFACTS_DIR
            if artifacts.exists():
                shutil.rmtree(artifacts, ignore_errors=True)
            log_path = result_dir / spool.LOG_FILE
            result = interrupted_result(job_id, kind, "the worker stopped before this job finished")
            if log_path.is_file():
                from .jobs import _log_artifact

                artifact, size = _log_artifact(result_dir)
                if artifact:
                    result.artifacts = [artifact]
                    result.log_bytes = size
            publish_result(result_dir, result)
            shutil.rmtree(scratch, ignore_errors=True)  # unfinished scratch is never reusable
            log.warning("job %s was interrupted by a worker restart", job_id)

    def cleanup(self) -> None:
        self.cleanup_scratch()
        self.cleanup_results()

    def cleanup_scratch(self) -> None:
        """Keep the scratch of the last N finished builds so sync queries keep working."""
        finished: list[tuple[int, Path]] = []
        # Temporary trees of sync rehydration never outlive their job (ADR-0004).
        shutil.rmtree(self.config.jobs_dir / "_rehydrate", ignore_errors=True)
        try:
            entries = list(os.scandir(self.config.jobs_dir))
        except OSError:
            return
        for entry in entries:
            if entry.name.startswith("_") or not entry.is_dir(follow_symlinks=False):
                continue
            path = Path(entry.path)
            if entry.name == self.busy_job_id:
                continue
            try:
                marker = os.lstat(path / FINISHED_MARKER)
            except OSError:
                shutil.rmtree(path, ignore_errors=True)  # orphan: never finished
                continue
            finished.append((marker.st_mtime_ns, path))
        finished.sort(reverse=True)
        for _, path in finished[self.config.retention :]:
            shutil.rmtree(path, ignore_errors=True)

    def cleanup_results(self) -> None:
        """Expire results the API had ``result_ttl`` seconds to ingest.

        Heavy files (artifacts, log) go first. ``result.json`` and ``complete`` stay as a
        tombstone for as long as the request directory exists, so an old request can never be
        run a second time; once the API has removed the request the whole directory goes.
        """
        cutoff = time.time() - self.config.result_ttl
        try:
            entries = list(os.scandir(self.config.results_dir))
        except OSError:
            return
        for entry in entries:
            if entry.name.startswith("_") or not entry.is_dir(follow_symlinks=False):
                continue
            directory = Path(entry.path)
            try:
                if (directory / spool.COMPLETE_MARKER).stat().st_mtime >= cutoff:
                    continue
            except OSError:
                continue
            if not os.path.lexists(self.config.requests_dir / entry.name):
                shutil.rmtree(directory, ignore_errors=True)
                continue
            shutil.rmtree(directory / spool.ARTIFACTS_DIR, ignore_errors=True)
            with contextlib.suppress(OSError):
                (directory / spool.LOG_FILE).unlink()

    # --- job processing ------------------------------------------------------

    def pending(self) -> list[Path]:
        return [d for d in self._request_dirs() if not (self.config.results_dir / d.name).exists()]

    async def process_next(self) -> bool:
        """Run the oldest pending request, if any. Returns True when a job was handled."""
        for request_dir in self.pending():
            job_id = request_dir.name
            result_dir = self.config.results_dir / job_id
            try:
                result_dir.mkdir(mode=0o755)  # exclusive: this is the "started" mark
                make_public_dir(result_dir)
            except FileExistsError:
                continue
            except OSError:
                log.exception("cannot create the result directory for job %s", job_id)
                return False
            await self._run_job(request_dir, result_dir)
            return True
        return False

    async def _run_job(self, request_dir: Path, result_dir: Path) -> None:
        job_id = request_dir.name
        self.busy_job_id = job_id
        self.state = "busy"
        self.write_heartbeat()
        ctx = JobContext(config=self.config, stop_event=self.stop_event)
        scratch = scratch_path(self.config, job_id)
        result: spool.JobResult
        try:
            try:
                ready = await asyncio.to_thread(read_ready, request_dir, self.config)
            except ManifestError as exc:
                result = failed_result(job_id, spool.JobKind.BUILD, exc.code, exc.message)
            else:
                if scratch.exists():
                    # A scratch with this id exists although no result did: never reuse it.
                    result = interrupted_result(
                        job_id, ready.kind, "scratch already existed for this job id"
                    )
                elif ready.kind is spool.JobKind.BUILD:
                    result = await run_build(
                        ctx, ready, request_dir, result_dir, request_dir / spool.CANCEL_MARKER
                    )
                    mark_scratch_finished(scratch, result)
                else:
                    if (request_dir / spool.CANCEL_MARKER).exists():
                        from .jobs import canceled_result

                        result = canceled_result(job_id, ready.kind, None)
                    else:
                        result = await run_sync(ctx, ready, request_dir)
            try:
                await asyncio.to_thread(publish_result, result_dir, result)
            except Exception:
                # A deleted or unwritable result dir must not take the worker down. The job
                # stays "started" without a result; the API times it out and a restart
                # reports it as interrupted.
                log.exception("job %s: cannot publish its result", job_id)
            else:
                log.info(
                    "job %s %s %s", job_id, result.terminal_status.value, result.error_code or ""
                )
        finally:
            self.busy_job_id = None
            self.state = "idle"
            await asyncio.to_thread(self.cleanup)
            self.write_heartbeat()

    # --- main loop -----------------------------------------------------------

    async def serve(self, *, once: bool = False) -> None:
        """Run until ``stop_event`` is set (or, with ``once``, until the queue is empty)."""
        heartbeat = asyncio.create_task(self.heartbeat_loop())
        try:
            while not self.stop_event.is_set():
                handled = await self.process_next()
                if once and not handled:
                    break
                if not handled:
                    with contextlib.suppress(TimeoutError):
                        await asyncio.wait_for(
                            self.stop_event.wait(), timeout=self.config.poll_interval
                        )
        finally:
            heartbeat.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await heartbeat
            self.state = "stopping"
            self.write_heartbeat()
            self.release_lock()


def install_signal_handlers(worker: Worker) -> None:
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        with contextlib.suppress(NotImplementedError):
            loop.add_signal_handler(sig, worker.stop_event.set)


def dump_toolchain(toolchain: dict[str, str | None]) -> str:
    return json.dumps(toolchain, indent=2, sort_keys=True)
