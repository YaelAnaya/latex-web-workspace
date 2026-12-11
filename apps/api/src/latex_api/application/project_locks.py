"""Per-project mutation lock (TRD §3: "lock per project for app mutations").

The API is a single process (TRD ADR-02), so an in-process lock is enough. It is a plain
``threading.Lock`` because most use cases run in FastAPI's threadpool; async code (watcher,
build snapshots) uses :meth:`ProjectLocks.ahold`, which acquires the same lock from a worker
thread so the event loop is never blocked. Holding it serializes document saves, file
operations, watcher batches and anything else that must see a stable tree.
"""

from __future__ import annotations

import asyncio
import threading
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager, contextmanager

from latex_api.domain.errors import ServiceUnavailable

DEFAULT_TIMEOUT_S = 15.0


class ProjectLocks:
    def __init__(self, *, timeout: float = DEFAULT_TIMEOUT_S) -> None:
        self._timeout = timeout
        self._guard = threading.Lock()
        self._locks: dict[str, threading.Lock] = {}

    def _lock(self, project_id: str) -> threading.Lock:
        with self._guard:
            lock = self._locks.get(project_id)
            if lock is None:
                lock = self._locks[project_id] = threading.Lock()
            return lock

    def _busy(self) -> ServiceUnavailable:
        return ServiceUnavailable("The project is busy, retry shortly", code="PROJECT_BUSY")

    @contextmanager
    def hold(self, project_id: str) -> Iterator[None]:
        lock = self._lock(project_id)
        if not lock.acquire(timeout=self._timeout):
            raise self._busy()
        try:
            yield
        finally:
            lock.release()

    @asynccontextmanager
    async def ahold(self, project_id: str) -> AsyncIterator[None]:
        lock = self._lock(project_id)
        pending = asyncio.ensure_future(asyncio.to_thread(lock.acquire, True, self._timeout))
        try:
            acquired = await asyncio.shield(pending)
        except asyncio.CancelledError:
            # The worker thread may still obtain the lock: release it as soon as it does.
            def _release(fut: asyncio.Future[bool]) -> None:
                if not fut.cancelled() and fut.exception() is None and fut.result():
                    lock.release()

            pending.add_done_callback(_release)
            raise
        if not acquired:
            raise self._busy()
        try:
            yield
        finally:
            lock.release()
