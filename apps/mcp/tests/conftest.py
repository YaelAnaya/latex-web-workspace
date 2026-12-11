"""MCP test fixtures: a REAL API (uvicorn in a thread, tmp dirs, scripted worker) and the real
MCP server driven through the SDK client, in memory or as a stdio subprocess.

Nothing here mocks HTTP: tokens are created through the real API, authorization is the
API's. Shared classes and helpers live in ``mcp_support``.
"""

from __future__ import annotations

import os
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
from mcp_support import SECRET, AutoWorker, LiveApi, copy_fixture


@pytest.fixture
def live_api(tmp_path: Path) -> Iterator[LiveApi]:
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    secret_file = tmp_path / "bootstrap.secret"
    secret_file.write_text(SECRET + "\n")
    os.chmod(secret_file, 0o600)
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    settings = ApiSettings(
        workspace_dir=workspace,
        state_dir=tmp_path / "state",
        artifacts_dir=tmp_path / "artifacts",
        requests_dir=tmp_path / "requests",
        results_dir=tmp_path / "results",
        bootstrap_file=secret_file,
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
        yield LiveApi(
            f"http://127.0.0.1:{port}", port, settings, workspace, secret_file, server, thread
        )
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
def admin(live_api: LiveApi) -> Iterator[LatexwsClient]:
    """The human reviewer: an admin CLI-kind token (what `latexws login` stores)."""
    with LatexwsClient(live_api.base_url) as bootstrap:
        created = bootstrap.bootstrap(SECRET)
    with LatexwsClient(live_api.base_url, created.token) as client:
        yield client


@pytest.fixture
def thesis(live_api: LiveApi, admin: LatexwsClient) -> dict[str, Any]:
    """A registered, trusted copy of the thesis fixture (main.tex, chapters/, refs.bib)."""
    root = copy_fixture(live_api, "thesis")
    project = admin.register_project("thesis")
    admin.set_project_trust(project.id, True)
    return {"id": project.id, "root": root}


@pytest.fixture
def make_token(admin: LatexwsClient) -> Callable[..., str]:
    def make(
        scopes: list[str], project_id: str | None = None, kind: str = "mcp", ttl: int = 3600
    ) -> str:
        created = admin.create_token(
            kind=kind,
            label=f"{kind} test",
            scopes=scopes,
            project_id=project_id,
            ttl_seconds=ttl,
        )
        return created.token

    return make


@pytest.fixture
def profile_home(tmp_path: Path, live_api: LiveApi) -> Path:
    """An XDG config dir with a profile ``agent`` (token stored via the CLI's ProfileStore)."""
    root = tmp_path / "xdg" / "latexws"
    store = ProfileStore(root)
    store.put(Profile(name="agent", base_url=live_api.base_url, token_storage="file"))
    return root
