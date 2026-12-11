"""Lazy, thread-offloaded access to the API through the shared ``latexws_client``.

The MCP process never touches the DB, the filesystem workspace or TeX: every operation is one
HTTP call. This class only adds (a) running the sync client off the event loop, (b) the
per-process client identity (``X-Latexws-Client: mcp`` + a random client id + a label), and
(c) one-time resolution of the project this process is bound to.

The identity is self-declared, not a credential (see :mod:`latex_mcp.config`): the API uses it
for audit, proposal ownership and best-effort guard rails.
"""

from __future__ import annotations

import logging
import threading
import uuid
from collections.abc import Callable
from typing import TypeVar

import anyio.to_thread
from latexws_client import LatexwsClient

from .config import Settings

log = logging.getLogger(__name__)
T = TypeVar("T")


class Access:
    def __init__(
        self,
        settings: Settings,
        *,
        client: LatexwsClient | None = None,
        client_id: str | None = None,
    ) -> None:
        self.settings = settings
        self.client_id = client_id or str(uuid.uuid4())  # one per process
        self._client = client
        self._lock = threading.RLock()
        self._project_id: str | None = None

    # -- sync part (runs in a worker thread) ---------------------------------------------

    def _ensure_client(self) -> LatexwsClient:
        with self._lock:
            if self._client is None:
                self._client = LatexwsClient(
                    self.settings.base_url,
                    client_kind="mcp",
                    client_id=self.client_id,
                    client_label=self.settings.label,
                    timeout=self.settings.timeout,
                )
            return self._client

    def call(self, fn: Callable[[LatexwsClient], T]) -> T:
        return fn(self._ensure_client())

    def resolve_project(self) -> str:
        """The bound project's id: resolved once (UUID or alias), then cached."""
        with self._lock:
            if self._project_id is None:
                project = self._ensure_client().resolve_project(self.settings.project)
                self._project_id = project.id.lower()
                log.info("bound to project %s (%s)", self._project_id, project.display_name)
            return self._project_id

    # -- async API -------------------------------------------------------------------------

    async def run(self, fn: Callable[[LatexwsClient], T]) -> T:
        return await anyio.to_thread.run_sync(self.call, fn)

    async def project(self) -> str:
        return await anyio.to_thread.run_sync(self.resolve_project)

    async def run_bound(self, fn: Callable[[LatexwsClient, str], T]) -> T:
        """Run ``fn(client, bound_project_id)`` off the event loop."""

        def work() -> T:
            return fn(self._ensure_client(), self.resolve_project())

        return await anyio.to_thread.run_sync(work)

    def close(self) -> None:
        with self._lock:
            if self._client is not None:
                self._client.close()
                self._client = None
