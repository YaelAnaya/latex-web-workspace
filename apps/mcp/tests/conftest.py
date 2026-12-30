"""MCP test fixtures: a REAL API (uvicorn in a thread, tmp dirs, scripted worker) and the real
MCP server driven through the SDK client, in memory or as a stdio subprocess.

Nothing here mocks HTTP and there is no authentication (ADR-0006): the "human reviewer" is a
python client declaring itself as a ``cli`` client. Shared classes and helpers live in
``mcp_support``.
"""

from __future__ import annotations

import socket
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
import uvicorn
from latex_api.config import Settings as ApiSettings
from latex_api.main import create_app
from latex_cli.config import Profile, ProfileStore
from latexws_client import LatexwsClient
from mcp_support import AutoWorker, LiveApi, copy_fixture


@pytest.fixture
def live_api(tmp_path: Path) -> Iterator[LiveApi]:
    projects_root = tmp_path / "workspace"
    projects_root.mkdir()
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    settings = ApiSettings(
        projects_root=projects_root,
        state_dir=tmp_path / "state",
        artifacts_dir=tmp_path / "artifacts",
        requests_dir=tmp_path / "requests",
        results_dir=tmp_path / "results",
        allowed_hosts=[f"127.0.0.1:{port}"],
        allowed_origins=[f"http://127.0.0.1:{port}"],
        dev_mode=False,
        build_poll_interval=0.05,
        watcher_enabled=False,
    )
    config = uvicorn.Config(
        create_app(settings), log_config=None, access_log=False, lifespan="on", log_level="error"
    )
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
    thread.start()
    deadline = time.monotonic() + 30
    while not server.started:
        assert thread.is_alive(), "API thread died during startup"
        assert time.monotonic() < deadline, "API did not start"
        time.sleep(0.02)
    try:
        yield LiveApi(f"http://127.0.0.1:{port}", port, settings, projects_root, server, thread)
    finally:
        server.should_exit = True
        thread.join(15)
        sock.close()


@pytest.fixture
def auto_worker(live_api: LiveApi) -> Iterator[Callable[..., AutoWorker]]:
    workers: list[AutoWorker] = []

    def make(**kw: Any) -> AutoWorker:
        worker = AutoWorker(live_api.settings, **kw)
        workers.append(worker)
        return worker

    yield make
    for worker in workers:
        worker.stop()


@pytest.fixture
def human(live_api: LiveApi) -> Iterator[LatexwsClient]:
    """The human reviewer: a ``cli`` client (what `latexws proposal approve` uses)."""
    with LatexwsClient(live_api.base_url, client_kind="cli") as client:
        yield client


@pytest.fixture
def thesis(live_api: LiveApi, human: LatexwsClient) -> dict[str, Any]:
    """A registered, trusted copy of the thesis fixture (main.tex, chapters/, refs.bib)."""
    root = copy_fixture(live_api, "thesis")
    project = human.register_project("thesis")
    human.set_project_trust(project.id, True)
    return {"id": project.id, "root": root}


@pytest.fixture
def profile_home(tmp_path: Path, live_api: LiveApi) -> Path:
    """An XDG config dir with a profile ``agent`` (base URL only: there are no secrets)."""
    root = tmp_path / "xdg" / "latexws"
    store = ProfileStore(root)
    store.put(Profile(name="agent", base_url=live_api.base_url))
    return root
