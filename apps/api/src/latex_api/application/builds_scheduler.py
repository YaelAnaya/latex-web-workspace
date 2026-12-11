"""Durable build scheduler: dispatch, result ingestion, reconcile, retention, auto build.

Runs as one asyncio task in the API lifespan. Each tick runs in a worker thread and works only
through compare-and-set state transitions in SQLite, so it can race safely with the request
handlers (cancel, enqueue) that run in the threadpool.

* One active build globally (``preparing``/``running``/``canceling``/``validating``); queued
  builds are dispatched oldest first (FIFO across projects) and only while the worker heartbeat
  is fresh.
* ``running``/``canceling`` builds are watched for ``complete``; the result is validated and
  copied, and build + artifact + last-good are recorded in one transaction.
* At startup, active builds without a reconcilable result (and without a live worker that still
  has the request) are marked ``interrupted``. Results that arrive for a build that is already
  terminal are ignored and cleaned up.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
import uuid
from dataclasses import dataclass, replace
from datetime import timedelta
from typing import Any

from latex_api.domain.builds import (
    ArtifactRecord,
    ArtifactStore,
    Build,
    BuildOutcome,
    BuildStatus,
    Snapshot,
    SnapshotError,
    SpoolGateway,
    WorkerResult,
)
from latex_api.domain.errors import DomainError
from latex_api.domain.ports import Clock, EventPublisher, UnitOfWorkFactory

from .builds_service import ArtifactPins, BuildService
from .project_locks import ProjectLocks

log = logging.getLogger(__name__)

AUTO_TRIGGER_EVENTS = frozenset(
    {"document.changed", "file.created", "file.deleted", "file.renamed"}
)
_STATUS_FOR_RESULT = {
    "succeeded": BuildStatus.SUCCEEDED,
    "failed": BuildStatus.FAILED,
    "canceled": BuildStatus.CANCELED,
    "interrupted": BuildStatus.INTERRUPTED,
}


@dataclass(frozen=True, slots=True)
class SchedulerPolicy:
    poll_interval: float = 0.5
    keep_terminal_artifacts: int = 3  # plus last good and pinned
    keep_build_rows: int = 50
    quota_bytes: int = 1024 * 1024 * 1024
    log_event_interval: float = 0.5
    worker_grace_seconds: float = 60.0  # beyond the build timeout before giving up
    sweep_interval: float = 30.0
    orphan_age_seconds: float = 600.0


class BuildScheduler:
    def __init__(
        self,
        *,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        spool: SpoolGateway,
        store: ArtifactStore,
        events: EventPublisher,
        service: BuildService,
        pins: ArtifactPins,
        policy: SchedulerPolicy,
        locks: ProjectLocks | None = None,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._spool = spool
        self._store = store
        self._events = events
        self._service = service
        self._pins = pins
        self.policy = policy
        self._locks = locks
        self._orphans: dict[str, float] = {}
        self._loop: asyncio.AbstractEventLoop | None = None
        self._wake_event: asyncio.Event | None = None
        self._task: asyncio.Task[None] | None = None
        self._log_progress: dict[str, tuple[int, float]] = {}
        self._last_sweep = 0.0
        self._timers: dict[str, asyncio.TimerHandle] = {}
        self._auto_tasks: set[asyncio.Task[Any]] = set()

    # -- lifecycle -------------------------------------------------------------------

    async def start(self) -> None:
        self._loop = asyncio.get_running_loop()
        self._wake_event = asyncio.Event()
        self._service.set_waker(self.wake)
        await asyncio.to_thread(self.reconcile)
        self._task = asyncio.create_task(self._run(), name="build-scheduler")

    async def stop(self) -> None:
        for timer in self._timers.values():
            timer.cancel()
        self._timers.clear()
        tasks = [t for t in (self._task, *self._auto_tasks) if t is not None]
        for task in tasks:
            task.cancel()
        for task in tasks:
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task
        self._task = None
        self._loop = None

    def wake(self) -> None:
        """Thread-safe: run a tick as soon as possible."""
        loop, event = self._loop, self._wake_event
        if loop is None or event is None:
            return
        with contextlib.suppress(RuntimeError):
            loop.call_soon_threadsafe(event.set)

    async def _run(self) -> None:
        assert self._wake_event is not None
        while True:
            self._wake_event.clear()
            try:
                await asyncio.to_thread(self.tick)
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("build scheduler tick failed")
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._wake_event.wait(), self.policy.poll_interval)

    # -- auto build (event bus listener) ------------------------------------------------

    def on_event(self, event: Any) -> None:
        """Bus listener; may be called from any thread."""
        if getattr(event, "type", None) not in AUTO_TRIGGER_EVENTS:
            return
        loop = self._loop
        if loop is None:
            return
        with contextlib.suppress(RuntimeError):
            loop.call_soon_threadsafe(self._schedule_auto, event.project_id)

    def _schedule_auto(self, project_id: str) -> None:
        task = asyncio.ensure_future(self._arm_auto(project_id))
        self._auto_tasks.add(task)
        task.add_done_callback(self._auto_tasks.discard)

    async def _arm_auto(self, project_id: str) -> None:
        delay = await asyncio.to_thread(self._auto_delay, project_id)
        if delay is None or self._loop is None:
            return
        previous = self._timers.pop(project_id, None)
        if previous is not None:
            previous.cancel()  # debounce: restart the timer on every change
        self._timers[project_id] = self._loop.call_later(delay, self._fire_auto, project_id)

    def _auto_delay(self, project_id: str) -> float | None:
        with self._uow() as uow:
            project = uow.projects.get(project_id)
        if project is None or not project.trusted or not project.settings.auto_build:
            return None
        return project.settings.debounce_ms / 1000.0

    def _fire_auto(self, project_id: str) -> None:
        self._timers.pop(project_id, None)
        task = asyncio.ensure_future(asyncio.to_thread(self._service.enqueue_auto, project_id))
        self._auto_tasks.add(task)
        task.add_done_callback(self._auto_tasks.discard)

    # -- tick ----------------------------------------------------------------------------

    def tick(self) -> None:
        with self._uow() as uow:
            active = list(uow.builds.active())
        for build in active:
            self._watch(build)
        with self._uow() as uow:
            busy = bool(uow.builds.active())
            queued = None if busy else uow.builds.oldest_queued()
        if queued is not None and self._spool.worker_info().available:
            self._dispatch(queued)
        if time.monotonic() - self._last_sweep >= self.policy.sweep_interval:
            self._last_sweep = time.monotonic()
            self.sweep(startup=False)

    def _watch(self, build: Build) -> None:
        if build.status is BuildStatus.PREPARING:
            return  # only ever seen mid-dispatch, which happens on this same thread
        if build.status is BuildStatus.VALIDATING or self._spool.result_complete(build.id):
            self._ingest(build)
            return
        self._publish_log_progress(build)
        self._check_worker_lost(build)

    def _publish_log_progress(self, build: Build) -> None:
        size = self._spool.log_size(build.id)
        if size is None:
            return
        last_size, last_at = self._log_progress.get(build.id, (0, 0.0))
        now = time.monotonic()
        if size > last_size and now - last_at >= self.policy.log_event_interval:
            self._log_progress[build.id] = (size, now)
            self._events.publish(
                build.project_id,
                "build.log_available",
                {"buildId": build.id, "bytes": size, "final": False},
            )

    def _check_worker_lost(self, build: Build) -> None:
        """Give up on a dispatched build when the worker has been gone for too long."""
        if self._spool.worker_info().available or build.started_at is None:
            return
        with self._uow() as uow:
            project = uow.projects.get(build.project_id)
        timeout = project.settings.timeout_seconds if project else 600
        limit = timedelta(seconds=timeout + self.policy.worker_grace_seconds)
        if self._clock.now() - build.started_at < limit:
            return
        dst = (
            BuildStatus.CANCELED
            if build.status is BuildStatus.CANCELING
            else BuildStatus.INTERRUPTED
        )
        self._finish_without_result(
            build, dst, "WORKER_UNAVAILABLE", "The build worker stopped responding"
        )

    # -- dispatch ---------------------------------------------------------------------

    def _dispatch(self, build: Build) -> None:
        now = self._clock.now()
        with self._uow(write=True) as uow:
            if not uow.builds.transition(build.id, BuildStatus.PREPARING, started_at=now):
                return
            project = uow.projects.get(build.project_id)
            uow.commit()
        build = replace(build, status=BuildStatus.PREPARING, started_at=now)
        self._service.publish_status(build)
        if project is None:
            return  # unregistered meanwhile: the row cascaded away
        if not project.trusted:
            self._fail_preparing(build, "PROJECT_NOT_TRUSTED", "The project is no longer trusted")
            return
        try:
            # serialize with document saves / file operations so the tree is stable
            with self._locks.hold(build.project_id) if self._locks else contextlib.nullcontext():
                snapshot = self._spool.publish_build(
                    job_id=build.id,
                    project_id=build.project_id,
                    project_root=project.root_relative_path,
                    root_tex=build.root_tex,
                    engine=build.engine.value,
                    timeout_seconds=project.settings.timeout_seconds,
                )
        except SnapshotError as exc:
            self._fail_preparing(build, exc.code, exc.message)
            return
        except DomainError as exc:  # PROJECT_BUSY: the lock was held for too long
            self._fail_preparing(build, exc.code, exc.detail)
            return
        except Exception:
            log.exception("snapshot failed", extra={"buildId": build.id})
            self._fail_preparing(build, "SNAPSHOT_FAILED", "The snapshot could not be prepared")
            return
        manifest_key = self._store.write_manifest(build.id, snapshot)
        with self._uow(write=True) as uow:
            ok = uow.builds.transition(
                build.id,
                BuildStatus.RUNNING,
                expected=frozenset({BuildStatus.PREPARING}),
                manifest_key=manifest_key,
            )
            uow.commit()
        if not ok:
            # canceled while the snapshot was being taken: stop the worker, ignore the result
            self._spool.request_cancel(build.id, "canceled before start")
            return
        self._service.publish_status(replace(build, status=BuildStatus.RUNNING))

    def _fail_preparing(self, build: Build, code: str, message: str) -> None:
        self._store.write_outcome(build.id, BuildOutcome(error_message=message))
        with self._uow(write=True) as uow:
            ok = uow.builds.transition(
                build.id,
                BuildStatus.FAILED,
                expected=frozenset({BuildStatus.PREPARING}),
                finished_at=self._clock.now(),
                error_code=code,
            )
            uow.commit()
        if ok:
            self._service.publish_status(replace(build, status=BuildStatus.FAILED, error_code=code))
            self._events.publish(
                build.project_id,
                "diagnostics.updated",
                {"source": "build", "buildId": build.id, "count": 0},
            )

    # -- ingest -----------------------------------------------------------------------

    def _ingest(self, build: Build) -> None:
        if build.status is not BuildStatus.VALIDATING:
            with self._uow(write=True) as uow:
                ok = uow.builds.transition(
                    build.id,
                    BuildStatus.VALIDATING,
                    expected=frozenset({BuildStatus.RUNNING, BuildStatus.CANCELING}),
                )
                uow.commit()
            if not ok:
                return
            build = replace(build, status=BuildStatus.VALIDATING)
            self._service.publish_status(build)
        manifest = self._store.read_manifest(build.id) or Snapshot(())
        artifact_id = str(uuid.uuid4())
        result = self._spool.ingest_build_result(
            job_id=build.id, artifact_id=artifact_id, manifest=manifest
        )
        self._record(build, result, artifact_id)

    def _record(self, build: Build, result: WorkerResult, artifact_id: str) -> None:
        dst = _STATUS_FOR_RESULT.get(result.terminal_status, BuildStatus.FAILED)
        files = result.files
        if dst is BuildStatus.SUCCEEDED and (files.pdf_key is None or files.pdf_sha256 is None):
            dst = BuildStatus.FAILED
        error_code = (
            None if dst is BuildStatus.SUCCEEDED else (result.error_code or dst.value.upper())
        )
        self._store.write_outcome(build.id, result.outcome)
        now = self._clock.now()
        artifact: ArtifactRecord | None = None
        with self._uow(write=True) as uow:
            ok = uow.builds.transition(
                build.id,
                dst,
                expected=frozenset({BuildStatus.VALIDATING}),
                finished_at=now,
                exit_code=result.exit_code,
                error_code=error_code,
                log_key=files.log_key,
                log_truncated=result.log_truncated,
            )
            if ok and dst is BuildStatus.SUCCEEDED:
                assert files.pdf_key is not None and files.pdf_sha256 is not None
                artifact = ArtifactRecord(
                    id=artifact_id,
                    project_id=build.project_id,
                    build_id=build.id,
                    pdf_key=files.pdf_key,
                    synctex_key=files.synctex_key,
                    pdf_sha256=files.pdf_sha256,
                    byte_length=files.pdf_size,
                    server_validated=True,
                    created_at=now,
                )
                uow.builds.add_artifact(artifact)
                uow.builds.set_last_good(build.project_id, artifact_id)
            if ok:
                uow.commit()
        if not ok:
            self._store.delete_artifact(artifact_id)
            self._spool.remove_job(build.id)
            return
        if dst is not BuildStatus.SUCCEEDED:
            self._store.delete_artifact(artifact_id)
        self._log_progress.pop(build.id, None)
        project_id = build.project_id
        self._events.publish(
            project_id,
            "build.log_available",
            {"buildId": build.id, "bytes": result.outcome.log_bytes, "final": True},
        )
        diags = result.outcome.diagnostics
        self._events.publish(
            project_id,
            "diagnostics.updated",
            {
                "source": "build",
                "buildId": build.id,
                "count": len(diags),
                "errors": sum(1 for d in diags if d.severity == "error"),
                "warnings": sum(1 for d in diags if d.severity == "warning"),
            },
        )
        if artifact is not None:
            self._events.publish(
                project_id,
                "artifact.ready",
                {
                    "artifactId": artifact.id,
                    "buildId": build.id,
                    "pdfSha256": artifact.pdf_sha256,
                    "byteLength": artifact.byte_length,
                    "hasSynctex": artifact.synctex_key is not None,
                },
            )
        self._service.publish_status(
            replace(
                build,
                status=dst,
                error_code=error_code,
                artifact_id=artifact.id if artifact else None,
            )
        )
        self._spool.remove_job(build.id)
        try:
            self.apply_retention(project_id)
        except Exception:
            log.exception("artifact retention failed", extra={"projectId": project_id})

    def _finish_without_result(
        self, build: Build, dst: BuildStatus, code: str, message: str
    ) -> bool:
        self._store.write_outcome(build.id, BuildOutcome(error_message=message))
        with self._uow(write=True) as uow:
            ok = uow.builds.transition(
                build.id,
                dst,
                expected=frozenset({build.status}),
                finished_at=self._clock.now(),
                error_code=code,
            )
            uow.commit()
        if ok:
            self._spool.request_cancel(build.id, message)
            self._service.publish_status(replace(build, status=dst, error_code=code))
        return ok

    # -- startup reconcile and cleanup ---------------------------------------------------

    def reconcile(self) -> None:
        """Startup: settle builds a previous API process left active."""
        with self._uow() as uow:
            active = list(uow.builds.active())
        worker = self._spool.worker_info()
        for build in active:
            try:
                if build.status is BuildStatus.PREPARING:
                    # the snapshot never finished (or was never acknowledged): do not run it
                    self._finish_without_result(
                        build,
                        BuildStatus.INTERRUPTED,
                        "INTERRUPTED",
                        "The API restarted while the build was being prepared",
                    )
                elif build.status is BuildStatus.VALIDATING or self._spool.result_complete(
                    build.id
                ):
                    self._ingest(build)
                elif worker.available and self._spool.request_exists(build.id):
                    continue  # the live worker still owns it; the loop will pick up the result
                else:
                    self._finish_without_result(
                        build,
                        BuildStatus.INTERRUPTED,
                        "INTERRUPTED",
                        "The build was interrupted (API restart without a worker result)",
                    )
            except Exception:
                log.exception("reconcile failed", extra={"buildId": build.id})
        self.sweep(startup=True)

    def sweep(self, *, startup: bool) -> None:
        """Remove spool jobs and cache entries no build refers to any more."""
        with self._uow() as uow:
            active = {b.id for b in uow.builds.active()}
            known_builds = uow.builds.all_ids()
            artifact_ids = {a.id for a in uow.builds.artifacts()}
        pending_sync = self._service.pending_sync_jobs()
        for job_id in self._spool.job_ids():
            if job_id in active or job_id in pending_sync:
                continue
            if self._spool.result_complete(job_id):
                self._spool.remove_job(job_id)  # late result of a terminal build, or leftovers
            elif self._spool.result_started(job_id):
                self._spool.request_cancel(job_id, "no longer wanted")  # wait for its result
            elif job_id in known_builds or startup or self._older_than_orphan_age(job_id):
                self._spool.remove_job(job_id)  # never started: drop the request
        for build_id in self._store.build_ids() - known_builds:
            if startup or self._store_entry_old(build_id):
                self._store.delete_build(build_id)
        for artifact_id in self._store.artifact_ids() - artifact_ids:
            if startup:
                self._store.delete_artifact(artifact_id)

    def _older_than_orphan_age(self, job_id: str) -> bool:
        first_seen = self._orphans.setdefault(job_id, time.monotonic())
        return time.monotonic() - first_seen >= self.policy.orphan_age_seconds

    def _store_entry_old(self, build_id: str) -> bool:
        first_seen = self._orphans.setdefault(f"store:{build_id}", time.monotonic())
        return time.monotonic() - first_seen >= 60.0

    # -- retention ------------------------------------------------------------------------

    def apply_retention(self, project_id: str) -> None:
        """Keep the last N terminal builds' artifacts, last good and pinned; enforce quota."""
        policy = self.policy
        pinned = self._pins.pinned()
        drop_artifacts: list[str] = []
        drop_builds: list[str] = []
        with self._uow(write=True) as uow:
            terminal = list(uow.builds.terminal_ids_by_age(project_id))
            keep = set(terminal[: policy.keep_terminal_artifacts])
            last_good = uow.builds.last_good(project_id)
            if last_good is not None:
                keep.add(last_good.build_id)
            for art in uow.builds.artifacts(project_id):
                if art.build_id in keep or art.id in pinned:
                    continue
                uow.builds.delete_artifact(art.id)
                drop_artifacts.append(art.id)
            keep_rows = set(terminal[: policy.keep_build_rows])
            if last_good is not None:
                keep_rows.add(last_good.build_id)
            pinned_builds = {a.build_id for a in uow.builds.artifacts(project_id) if a.id in pinned}
            for build_id in terminal:
                if build_id not in keep_rows and build_id not in pinned_builds:
                    art = uow.builds.artifact_for_build(build_id)
                    if art is not None:
                        drop_artifacts.append(art.id)
                    uow.builds.delete(build_id)
                    drop_builds.append(build_id)
            uow.commit()
        for artifact_id in drop_artifacts:
            self._store.delete_artifact(artifact_id)
        for build_id in drop_builds:
            self._store.delete_build(build_id)
        self.enforce_quota()

    def enforce_quota(self) -> None:
        pinned = self._pins.pinned()
        with self._uow() as uow:
            artifacts = list(uow.builds.artifacts())
            protected = {
                art.id
                for pid in {a.project_id for a in artifacts}
                if (art := uow.builds.last_good(pid)) is not None
            }
        sizes = {a.id: self._store.artifact_bytes(a.id) for a in artifacts}
        total = sum(sizes.values())
        for art in artifacts:  # oldest first
            if total <= self.policy.quota_bytes:
                break
            if art.id in protected or art.id in pinned:
                continue
            with self._uow(write=True) as uow:
                uow.builds.delete_artifact(art.id)
                uow.commit()
            self._store.delete_artifact(art.id)
            total -= sizes[art.id]


__all__ = ["BuildScheduler", "SchedulerPolicy"]
