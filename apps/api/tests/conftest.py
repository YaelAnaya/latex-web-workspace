from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from api_helpers import CLI, ORIGIN, WEB
from fastapi.testclient import TestClient

from latex_api.config import Settings
from latex_api.main import create_app


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    projects_root = tmp_path / "workspace"
    projects_root.mkdir()
    return Settings(
        projects_root=projects_root,
        state_dir=tmp_path / "state",
        artifacts_dir=tmp_path / "artifacts",
        requests_dir=tmp_path / "requests",
        results_dir=tmp_path / "results",
        allowed_hosts=["testserver"],
        allowed_origins=[ORIGIN],
        dev_mode=False,
        ws_heartbeat_seconds=0.2,
    )


@pytest.fixture
def projects_root(settings: Settings) -> Path:
    return settings.projects_root


@pytest.fixture
def client(settings: Settings) -> Iterator[TestClient]:
    with TestClient(create_app(settings)) as c:
        yield c


@pytest.fixture
def browser() -> dict[str, str]:
    """Headers of the web UI (same-origin page): just the allowed ``Origin``."""
    return dict(WEB)


@pytest.fixture
def project(client: TestClient, projects_root: Path) -> dict:
    r = client.post(
        "/api/v1/projects",
        json={"rootRelativePath": "paper", "template": "minimal"},
        headers=CLI,
    )
    assert r.status_code == 201, r.text
    return r.json()
