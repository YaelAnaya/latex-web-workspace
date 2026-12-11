"""Filesystem watcher per project (M2-04, TRD §3).

* One ``watchfiles`` watcher per registered project that has an events subscriber or an
  active editor lease. A supervisor loop starts watchers lazily and stops them after
  ``idle_seconds`` without interest.
* The watcher keeps a snapshot ``path -> (dir | file hash)`` of the visible tree. On start it
  re-scans; if a previous snapshot exists (watcher restarted, or changes happened while it was
  idle) the differences are published, so a resuming client learns about them.
* Each batch of OS events is re-probed under the per-project lock and diffed against the
  snapshot. Deleted + created entries with the same content in one batch become
  ``file.renamed``. Events carry ``origin: "external"`` and ``diskHash`` for files.
* Dedupe: use cases report their own writes (:class:`ChangeTracker`) while holding the project
  lock, updating the snapshot with the expected hash. When the OS event for our own write
  arrives, the probed hash equals the snapshot and nothing is published (the use case already
  published the event with the real origin).
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import threading
import time
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from typing import Any

from watchfiles import Change, awatch

from latex_api.application.project_locks import ProjectLocks
from latex_api.domain.errors import DomainError
from latex_api.domain.files import TreeNode, classify, is_temp_name, is_within
from latex_api.domain.ports import Clock, EventPublisher, UnitOfWorkFactory

from .project_files import LocalProjectFiles
from .safe_paths import is_reserved_component

log = logging.getLogger(__name__)

Snapshot = dict[str, TreeNode]


def _subtree(snapshot: Mapping[str, TreeNode], path: str) -> dict[str, TreeNode]:
    return {k: v for k, v in snapshot.items() if is_within(k, path)}


def _kind(path: str, node: TreeNode) -> str:
    return "dir" if node.is_dir else classify(path.rsplit("/", 1)[-1])[0].value


def _signature(path: str, snap: Mapping[str, TreeNode]) -> Any:
    node = snap[path]
    if not node.is_dir:
        return ("file", node.sha256)
    prefix = path + "/"
    return (
        "dir",
        frozenset((k[len(prefix) :], v) for k, v in snap.items() if k.startswith(prefix)),
    )


def _top_level(paths: Iterable[str]) -> list[str]:
    ordered = sorted(paths, key=lambda p: (p.count("/"), p))
    tops: list[str] = []
    for p in ordered:
        if not any(is_within(p, t) for t in tops):
            tops.append(p)
    return tops


def diff_snapshots(old: Snapshot, new: Snapshot) -> list[tuple[str, dict[str, Any]]]:
    """Events (type, data without origin) turning ``old`` into ``new``."""
    created = {k for k, v in new.items() if k not in old or old[k].is_dir != v.is_dir}
    deleted = {k for k, v in old.items() if k not in new or new[k].is_dir != v.is_dir}
    changed = sorted(
        k
        for k, v in new.items()
        if k in old and not v.is_dir and not old[k].is_dir and old[k].sha256 != v.sha256
    )
    top_created = _top_level(created)
    top_deleted = _top_level(deleted)
    events: list[tuple[str, dict[str, Any]]] = []
    unmatched = list(top_created)
    for src in top_deleted:
        sig = _signature(src, old)
        match = next((dst for dst in unmatched if _signature(dst, new) == sig), None)
        if match is None:
            node = old[src]
            events.append(("file.deleted", {"path": src, "kind": _kind(src, node)}))
            continue
        unmatched.remove(match)
        node = new[match]
        events.append(
            (
                "file.renamed",
                {"from": src, "to": match, "kind": _kind(match, node), "diskHash": node.sha256},
            )
        )
    for dst in unmatched:
        node = new[dst]
        data: dict[str, Any] = {"path": dst, "kind": _kind(dst, node)}
        if not node.is_dir:
            data["diskHash"] = node.sha256
        events.append(("file.created", data))
    for path in changed:
        events.append(("document.changed", {"path": path, "diskHash": new[path].sha256}))
    return events


@dataclass(eq=False)
class _ProjectWatch:
    project_id: str
    root: str  # project root, relative to the workspace
    snapshot: Snapshot | None = None
    task: asyncio.Task[None] | None = None
    stop: asyncio.Event | None = None
    idle_since: float | None = None
    failed_at: float | None = None
    ready: threading.Event = field(default_factory=threading.Event)

    @property
    def running(self) -> bool:
        return self.task is not None and not self.task.done()


class WatcherSupervisor:
    """Implements :class:`latex_api.domain.files.ChangeTracker` and owns the watch tasks."""

    def __init__(
        self,
        *,
        fs: LocalProjectFiles,
        bus: EventPublisher,
        subscriber_count: Callable[[str], int],
        locks: ProjectLocks,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        enabled: bool = True,
        force_polling: bool = False,
        idle_seconds: float = 30.0,
        tick_seconds: float = 1.0,
        retry_seconds: float = 5.0,
    ) -> None:
        self._fs = fs
        self._bus = bus
        self._subscriber_count = subscriber_count
        self._locks = locks
        self._uow = uow_factory
        self._clock = clock
        self._enabled = enabled
        self._force_polling = force_polling
        self._idle = idle_seconds
        self._tick = tick_seconds
        self._retry = retry_seconds
        self._watches: dict[str, _ProjectWatch] = {}
        self._mutex = threading.Lock()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._wake: asyncio.Event | None = None
        self._task: asyncio.Task[None] | None = None

    # -- lifecycle ---------------------------------------------------------------------

    async def start(self) -> None:
        if not self._enabled or self._task is not None:
            return
        self._loop = asyncio.get_running_loop()
        self._wake = asyncio.Event()
        self._task = asyncio.create_task(self._supervise(), name="latexws-watch-supervisor")

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task
        for watch in list(self._watches.values()):
            await self._stop_watch(watch)
        self._loop = None

    def activate(self, project_id: str) -> None:
        """Thread-safe hint that a project needs watching now (e.g. lease acquired)."""
        loop, wake = self._loop, self._wake
        if loop is not None and wake is not None:
            with contextlib.suppress(RuntimeError):
                loop.call_soon_threadsafe(wake.set)

    def is_watching(self, project_id: str) -> bool:
        watch = self._watches.get(project_id)
        return watch is not None and watch.running and watch.ready.is_set()

    # -- ChangeTracker (called under the project lock by use cases) ---------------------

    def _snapshot_of(self, project_id: str) -> Snapshot | None:
        with self._mutex:
            watch = self._watches.get(project_id)
            return None if watch is None else watch.snapshot

    def note_written(self, project_id: str, path: str, sha256: str) -> None:
        snap = self._snapshot_of(project_id)
        if snap is not None:
            self._add_ancestors(snap, path)
            snap[path] = TreeNode(False, sha256)

    def note_dir_created(self, project_id: str, path: str) -> None:
        snap = self._snapshot_of(project_id)
        if snap is not None:
            self._add_ancestors(snap, path)
            snap[path] = TreeNode(True)

    def note_deleted(self, project_id: str, path: str) -> None:
        snap = self._snapshot_of(project_id)
        if snap is not None:
            for key in list(_subtree(snap, path)):
                del snap[key]

    def note_renamed(self, project_id: str, source: str, target: str) -> None:
        snap = self._snapshot_of(project_id)
        if snap is None:
            return
        moved = _subtree(snap, source)
        for key in moved:
            del snap[key]
        self._add_ancestors(snap, target)
        for key, node in moved.items():
            snap[target + key[len(source) :]] = node

    @staticmethod
    def _add_ancestors(snap: Snapshot, path: str) -> None:
        parts = path.split("/")[:-1]
        for i in range(1, len(parts) + 1):
            snap.setdefault("/".join(parts[:i]), TreeNode(True))

    # -- supervisor ------------------------------------------------------------------------

    async def _supervise(self) -> None:
        assert self._wake is not None
        while True:
            try:
                await self._reconcile()
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("watcher supervisor iteration failed")
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._wake.wait(), self._tick)
            self._wake.clear()

    def _interest(self) -> tuple[dict[str, str], set[str]]:
        with self._uow() as uow:
            projects = uow.projects.list(limit=100_000, after=None, only_id=None)
            leased = set(uow.leases.active_project_ids(self._clock.now()))
        roots = {p.id: p.root_relative_path for p in projects}
        wanted = {pid for pid in roots if pid in leased or self._subscriber_count(pid) > 0}
        return roots, wanted

    async def _reconcile(self) -> None:
        roots, wanted = await asyncio.to_thread(self._interest)
        now = time.monotonic()
        for pid in list(self._watches):
            if pid not in roots:  # unregistered: forget everything
                watch = self._watches.pop(pid)
                await self._stop_watch(watch)
        for pid in wanted:
            watch = self._watches.get(pid)
            if watch is None or watch.root != roots[pid]:
                if watch is not None:
                    await self._stop_watch(watch)
                watch = _ProjectWatch(pid, roots[pid])
                with self._mutex:
                    self._watches[pid] = watch
            watch.idle_since = None
            if not watch.running:
                if watch.failed_at is not None and now - watch.failed_at < self._retry:
                    continue
                self._start_watch(watch)
        for pid, watch in list(self._watches.items()):
            if pid in wanted or not watch.running:
                continue
            if watch.idle_since is None:
                watch.idle_since = now
            elif now - watch.idle_since >= self._idle:
                await self._stop_watch(watch)

    def _start_watch(self, watch: _ProjectWatch) -> None:
        watch.stop = asyncio.Event()
        watch.ready.clear()
        watch.task = asyncio.create_task(
            self._run_watch(watch), name=f"latexws-watch-{watch.project_id}"
        )

    async def _stop_watch(self, watch: _ProjectWatch) -> None:
        task, watch.task = watch.task, None
        watch.ready.clear()
        if watch.stop is not None:
            watch.stop.set()
        if task is None:
            return
        try:
            await asyncio.wait_for(asyncio.shield(task), 2.0)
        except (TimeoutError, asyncio.CancelledError, Exception):
            task.cancel()
            with contextlib.suppress(BaseException):
                await task

    # -- per-project watch -----------------------------------------------------------------

    async def _run_watch(self, watch: _ProjectWatch) -> None:
        try:
            # realpath of the workspace + symlink-free components: already canonical.
            real_root = str(await asyncio.to_thread(self._fs.project_real_path, watch.root))
            async with self._locks.ahold(watch.project_id):
                await asyncio.to_thread(self._rescan, watch)
            watch.ready.set()
            watch.failed_at = None
            assert watch.stop is not None
            async for changes in awatch(
                real_root,
                watch_filter=self._filter_for(real_root),
                stop_event=watch.stop,
                debounce=1600,
                step=50,
                force_polling=self._force_polling or None,
                poll_delay_ms=300,
                recursive=True,
                ignore_permission_denied=True,
            ):
                rels = self._relative(real_root, changes)
                if rels:
                    async with self._locks.ahold(watch.project_id):
                        await asyncio.to_thread(self._process, watch, rels)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            watch.failed_at = time.monotonic()
            level = logging.WARNING if isinstance(exc, DomainError) else logging.ERROR
            log.log(
                level,
                "project watcher stopped",
                exc_info=not isinstance(exc, DomainError),
                extra={"projectId": watch.project_id},
            )
        finally:
            watch.ready.clear()

    @staticmethod
    def _filter_for(real_root: str) -> Callable[[Change, str], bool]:
        prefix = real_root.rstrip(os.sep) + os.sep

        def accept(_change: Change, path: str) -> bool:
            if not path.startswith(prefix):
                return False
            for part in path[len(prefix) :].split(os.sep):
                if is_reserved_component(part) or is_temp_name(part):
                    return False
            return True

        return accept

    @staticmethod
    def _relative(real_root: str, changes: set[tuple[Change, str]]) -> set[str]:
        prefix = real_root.rstrip(os.sep) + os.sep
        out: set[str] = set()
        for _change, path in changes:
            if path.startswith(prefix):
                rel = path[len(prefix) :].replace(os.sep, "/")
                if rel:
                    out.add(rel)
        return out

    def _publish(self, project_id: str, events: list[tuple[str, dict[str, Any]]]) -> None:
        for event_type, data in events:
            self._bus.publish(project_id, event_type, {**data, "origin": "external"})

    def _rescan(self, watch: _ProjectWatch) -> None:
        """Full scan (holding the project lock); publish differences vs. the last snapshot."""
        new = self._fs.snapshot(watch.root, "", recursive=True)
        with self._mutex:
            old = watch.snapshot
            watch.snapshot = new
        if old is not None:
            self._publish(watch.project_id, diff_snapshots(old, new))

    def _process(self, watch: _ProjectWatch, rels: set[str]) -> None:
        """Re-probe changed paths (holding the project lock) and publish the differences."""
        snap = watch.snapshot
        if snap is None:
            return
        scopes: set[str] = set()
        for rel in rels:
            parts = rel.split("/")
            scope = rel
            for i in range(1, len(parts)):  # promote to the shallowest unknown ancestor
                ancestor = "/".join(parts[:i])
                if ancestor not in snap:
                    scope = ancestor
                    break
            scopes.add(scope)
        old_sub: Snapshot = {}
        new_sub: Snapshot = {}
        covered: list[str] = []  # scopes re-scanned recursively (appeared/disappeared)
        for scope in sorted(scopes, key=lambda p: (p.count("/"), p)):
            if any(is_within(scope, c) for c in covered):
                continue
            before = snap.get(scope)
            probe = self._fs.snapshot(watch.root, scope, recursive=False)
            after = probe.get(scope)
            if before is None and after is None:
                continue
            if before is not None and after is not None and before.is_dir and after.is_dir:
                continue  # directory still there: its children report their own changes
            if before == after:
                continue  # unchanged content (e.g. our own write, already noted)
            covered.append(scope)
            old_sub.update(_subtree(snap, scope))
            if after is not None and after.is_dir:
                new_sub.update(self._fs.snapshot(watch.root, scope, recursive=True))
            elif after is not None:
                new_sub[scope] = after
        if not old_sub and not new_sub:
            return
        for key in old_sub:
            snap.pop(key, None)
        snap.update(new_sub)
        self._publish(watch.project_id, diff_snapshots(old_sub, new_sub))
