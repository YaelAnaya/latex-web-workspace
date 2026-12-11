"""CLI test fixtures: a REAL API (uvicorn in a thread, tmp dirs) and the real Typer app.

Nothing here mocks the HTTP layer; shared classes live in ``cli_support``.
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
from cli_support import SECRET, AutoWorker, Cli, LiveApi, RealWorker
from latex_api.config import Settings
from latex_api.main import create_app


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
    settings = Settings(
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
def real_worker(live_api: LiveApi, tmp_path: Path) -> Iterator[RealWorker]:
    live_api.settings.requests_dir.mkdir(parents=True, exist_ok=True)
    worker = RealWorker(
        live_api.settings.requests_dir, live_api.settings.results_dir, tmp_path / "jobs"
    )
    worker.start()
    try:
        yield worker
    finally:
        worker.stop()


@pytest.fixture
def auto_worker(live_api: LiveApi) -> Iterator[Callable[..., AutoWorker]]:
    workers: list[AutoWorker] = []

    def make(mode: str = "succeeded", delay: float = 0.3) -> AutoWorker:
        worker = AutoWorker(live_api.settings, mode, delay)
        workers.append(worker)
        return worker

    yield make
    for worker in workers:
        worker.stop()


# -- CLI harness ----------------------------------------------------------------------------


@pytest.fixture
def cli(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Cli:
    xdg = tmp_path / "xdg"
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("XDG_CONFIG_HOME", str(xdg))
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("LATEXWS_NO_KEYRING", "1")
    for name in (
        "LATEXWS_TOKEN",
        "LATEXWS_PROFILE",
        "LATEXWS_BASE_URL",
        "LATEXWS_PROJECT",
        "LATEXWS_DEBUG",
        "LATEXWS_INSTALL_DIR",
        "LATEXWS_BOOTSTRAP_SECRET_FILE",
        "NO_COLOR",
        "WORKSPACE_DIR",
    ):
        monkeypatch.delenv(name, raising=False)
    return Cli(xdg, home)


@pytest.fixture
def logged_in(cli: Cli, live_api: LiveApi) -> Cli:
    """A CLI whose default profile holds an admin token for the live API."""
    result = cli.run(
        "login", "--base-url", live_api.base_url, "--secret-file", str(live_api.secret_file)
    )
    assert result.exit_code == 0, (result.stdout, result.stderr)
    return cli


@pytest.fixture
def project(logged_in: Cli, live_api: LiveApi) -> dict[str, Any]:
    """A registered, trusted minimal project called ``paper``."""
    created = logged_in.json("project", "create", "--name", "paper", "--path", "paper")
    logged_in.run("project", "trust", "--project", created["id"], "--yes")
    return created
