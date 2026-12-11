"""Lazy, thread-offloaded access to the API through the shared ``latexws_client``.

The MCP process never touches the DB, the filesystem workspace or TeX: every operation is one
HTTP call authorized server-side. This class only adds (a) running the sync client off the
event loop, (b) a one-time check that the token is an MCP token, and (c) default-project
resolution.
"""

from __future__ import annotations

import logging
import re
import threading
from collections.abc import Callable
from typing import TypeVar

import anyio.to_thread
from latexws_client import ApiError, LatexwsClient

from .config import Settings

log = logging.getLogger(__name__)
T = TypeVar("T")
_UUID_RE = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)


class NotConfigured(ApiError):
    """No usable token/profile: reported as a tool error, not a crash."""

    def __init__(self, detail: str) -> None:
        super().__init__("NOT_CONFIGURED", 0, detail)


class WrongPrincipal(ApiError):
    """The configured token is not an MCP token (refused: MCP must stay least-privilege)."""

    def __init__(self, detail: str) -> None:
        super().__init__("TOKEN_NOT_MCP", 403, detail)


class Access:
    def __init__(
        self,
        settings: Settings,
        *,
        client: LatexwsClient | None = None,
    ) -> None:
        self.settings = settings
        self._client = client
        self._lock = threading.Lock()
        self._checked = False
        self._default_project: str | None = None
        self.principal_project_id: str | None = None

    # -- sync part (runs in a worker thread) ---------------------------------------------

    def _ensure_client(self) -> LatexwsClient:
        with self._lock:
            if self._client is None:
                if not self.settings.token:
                    raise NotConfigured(
                        f"no token for profile {self.settings.profile_name!r}; create an MCP token "
                        "with `latexws token create --kind mcp ...` and store it with "
                        "`latexws login --profile NAME` (never put it in the MCP client config)"
                    )
                self._client = LatexwsClient(
                    self.settings.base_url, self.settings.token, timeout=self.settings.timeout
                )
            client = self._client
            if not self._checked:
                session = client.get_session()
                kind = session.principal.kind
                if kind != "mcp":
                    raise WrongPrincipal(
                        f"this server only runs with an MCP token, but the configured token is "
                        f"of kind {kind!r}; create one with `latexws token create --kind mcp`"
                    )
                self.principal_project_id = session.principal.project_id
                self._checked = True
                log.info("authenticated as MCP principal %s", session.principal.id)
            return client

    def call(self, fn: Callable[[LatexwsClient], T]) -> T:
        return fn(self._ensure_client())

    def resolve_project(self, project_id: str | None) -> str:
        """An explicit UUID, else the configured default project (UUID or alias)."""
        ref = project_id or self.settings.default_project
        if not ref:
            raise ApiError(
                "PROJECT_REQUIRED",
                400,
                "project_id is required (no default project is configured for this server)",
            )
        if _UUID_RE.match(ref):
            return ref.lower()
        if self._default_project and ref == self.settings.default_project:
            return self._default_project
        client = self._ensure_client()
        resolved = client.resolve_project(ref).id  # alias lookup needs an unbound token
        if ref == self.settings.default_project:
            self._default_project = resolved
        return resolved

    # -- async API -------------------------------------------------------------------------

    async def run(self, fn: Callable[[LatexwsClient], T]) -> T:
        return await anyio.to_thread.run_sync(self.call, fn)

    async def project(self, project_id: str | None) -> str:
        return await anyio.to_thread.run_sync(self.resolve_project, project_id)

    def close(self) -> None:
        with self._lock:
            if self._client is not None:
                self._client.close()
                self._client = None
