"""MCP test support: the live API handle, scripted worker and MCP client helpers.

Importable as ``mcp_support``; fixtures live in ``conftest.py``. The API test helpers
(``apps/api/tests``) are on ``pythonpath`` (see the pytest configuration).
"""

from __future__ import annotations

import json
import shutil
import threading
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import uvicorn
from builds_helpers import FIXTURES, FakeWorker
from latex_api.config import Settings as ApiSettings
from mcp import Client
from mcp_types import CallToolResult

from latex_mcp.config import Settings
from latex_mcp.server import build_server

__all__ = [
    "FIXTURES",
    "FULL",
    "READ_TOOLS",
    "AutoWorker",
    "LiveApi",
    "call",
    "connect",
    "copy_fixture",
    "envelope",
    "http_json",
]


@dataclass
class LiveApi:
    base_url: str
    port: int
    settings: ApiSettings
    projects_root: Path
    server: uvicorn.Server
    thread: threading.Thread

    @property
    def container(self) -> Any:
        return self.server.config.app.state.container  # type: ignore[union-attr]

    def events(self, project_id: str) -> list[dict[str, Any]]:
        bus = self.container.bus
        with bus._lock:
            return [e.to_wire() for e in bus._rings.get(project_id, ())]


class AutoWorker:
    """Completes every build request in the spool, like a (scripted) worker would."""

    def __init__(self, settings: ApiSettings, log: bytes | None = None, delay: float = 0.2) -> None:
        settings.results_dir.mkdir(parents=True, exist_ok=True)
        settings.requests_dir.mkdir(parents=True, exist_ok=True)
        self.settings = settings
        self.fake = FakeWorker(settings.requests_dir, settings.results_dir)
        self.log = log
        self.delay = delay
        self.seen: dict[str, float] = {}
        self.done: set[str] = set()
        self._stop = threading.Event()
        self.fake.heartbeat()
        self._thread = threading.Thread(target=self._loop, daemon=True)
        self._thread.start()

    def _loop(self) -> None:
        while not self._stop.is_set():
            self.fake.heartbeat()
            for job in self.settings.requests_dir.iterdir():
                if job.name in self.done or not (job / "ready.json").exists():
                    continue
                first = self.seen.setdefault(job.name, time.monotonic())
                if time.monotonic() - first >= self.delay:
                    extra = {"log": self.log} if self.log is not None else {}
                    self.fake.complete(job.name, **extra)
                    self.done.add(job.name)
            self._stop.wait(0.05)

    def stop(self) -> None:
        self._stop.set()
        self._thread.join(5)


def copy_fixture(live_api: LiveApi, name: str, dest: str | None = None) -> Path:
    target = live_api.projects_root / (dest or name)
    shutil.copytree(FIXTURES / name, target)
    return target


READ_TOOLS = {
    "get_project",
    "list_files",
    "read_file",
    "get_diagnostics",
    "get_bibliography",
    "search_library",
    "get_reference",
    "list_collections",
    "list_research_sessions",
    "get_research_session",
    "list_research_candidates",
    "get_import_proposal",
    "list_research_findings",
    "get_build",
    "get_build_logs",
    "get_pdf_metadata",
}
#: every capability flag (as ``connect`` keyword arguments)
FULL: dict[str, bool] = {
    "propose": True,
    "apply": True,
    "build": True,
    "git_read": True,
    "research": True,
    "library_proposals": True,
}


@asynccontextmanager
async def connect(
    live_api: LiveApi,
    project: str,
    *,
    propose: bool = False,
    apply: bool = False,
    build: bool = False,
    git_read: bool = False,
    research: bool = False,
    library_proposals: bool = False,
    label: str = "latexws-mcp",
    mode: str = "legacy",
    client_ids: list[str] | None = None,
) -> AsyncIterator[Client]:
    """The real MCP server (in memory) bound to ``project``, talking to the live API.

    Every call creates a new server, hence a new per-process client id (appended to
    ``client_ids`` when given).
    """
    settings = Settings(
        profile_name="test",
        base_url=live_api.base_url,
        project=project,
        label=label,
        allow_propose=propose,
        allow_apply=apply,
        allow_build=build,
        allow_git_read=git_read,
        allow_research=research,
        allow_library_proposals=library_proposals,
    )
    server = build_server(settings)
    if client_ids is not None:
        client_ids.append(server.access.client_id)
    try:
        async with Client(server, mode=mode) as client:  # type: ignore[arg-type]
            yield client
    finally:
        server.access.close()


def envelope(result: CallToolResult) -> dict[str, Any]:
    """The structured envelope of a tool result (and check it equals the JSON text)."""
    assert result.structured_content is not None
    text = result.content[0].text  # type: ignore[union-attr]
    assert json.loads(text) == result.structured_content
    return result.structured_content


async def call(client: Client, name: str, /, **arguments: Any) -> dict[str, Any]:
    result = await client.call_tool(name, arguments)
    env = envelope(result)
    assert result.is_error == (env["status"] == "error"), env
    return env


def http_json(live_api: LiveApi, method: str, path: str, **kw: Any) -> httpx.Response:
    """A raw API call as a local process (no Origin), declaring itself as the MCP adapter."""
    headers = {"X-Latexws-Client": "mcp", **kw.pop("headers", {})}
    if method.upper() in ("POST", "PUT", "PATCH", "DELETE"):
        headers.setdefault("Content-Type", "application/json")
    return httpx.request(
        method,
        f"{live_api.base_url}/api/v1{path}",
        headers=headers,
        trust_env=False,
        **kw,
    )
