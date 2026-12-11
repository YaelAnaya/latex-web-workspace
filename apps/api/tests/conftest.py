from __future__ import annotations

import os
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from api_helpers import ORIGIN, SECRET, bearer
from fastapi.testclient import TestClient

from latex_api.config import Settings
from latex_api.main import create_app


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    secret_file = tmp_path / "bootstrap.secret"
    secret_file.write_text(SECRET + "\n")
    os.chmod(secret_file, 0o600)
    return Settings(
        workspace_dir=workspace,
        state_dir=tmp_path / "state",
        artifacts_dir=tmp_path / "artifacts",
        requests_dir=tmp_path / "requests",
        results_dir=tmp_path / "results",
        bootstrap_file=secret_file,
        allowed_hosts=["testserver"],
        allowed_origins=[ORIGIN],
        dev_mode=False,
        ws_heartbeat_seconds=0.2,
    )


@pytest.fixture
def workspace(settings: Settings) -> Path:
    return settings.workspace_dir


@pytest.fixture
def client(settings: Settings) -> Iterator[TestClient]:
    with TestClient(create_app(settings)) as c:
        yield c


@pytest.fixture
def admin_token(client: TestClient) -> str:
    r = client.post("/api/v1/auth/bootstrap", json={"secret": SECRET})
    assert r.status_code == 201, r.text
    return r.json()["token"]


@pytest.fixture
def make_token(client: TestClient, admin_token: str) -> Callable[..., str]:
    def _make(
        kind: str = "cli",
        scopes: list[str] | None = None,
        project_id: str | None = None,
        ttl: int = 3600,
    ) -> str:
        body = {
            "kind": kind,
            "label": f"{kind} test",
            "scopes": scopes or ["project:read"],
            "projectId": project_id,
            "ttlSeconds": ttl,
        }
        r = client.post("/api/v1/tokens", json=body, headers=bearer(admin_token))
        assert r.status_code == 201, r.text
        return r.json()["token"]

    return _make


@pytest.fixture
def login_code(client: TestClient, admin_token: str) -> Callable[[], str]:
    def _code() -> str:
        r = client.post("/api/v1/auth/browser-codes", json={}, headers=bearer(admin_token))
        assert r.status_code == 201, r.text
        return r.json()["code"]

    return _code


@pytest.fixture
def browser(client: TestClient, login_code: Callable[[], str]) -> dict[str, str]:
    """Log the TestClient in with a cookie session; returns headers for mutations."""
    r = client.post("/api/v1/auth/session", json={"code": login_code()}, headers={"Origin": ORIGIN})
    assert r.status_code == 201, r.text
    return {"Origin": ORIGIN, "X-CSRF-Token": r.json()["csrfToken"]}


@pytest.fixture
def project(client: TestClient, admin_token: str, workspace: Path) -> dict:
    r = client.post(
        "/api/v1/projects",
        json={"rootRelativePath": "paper", "template": "minimal"},
        headers=bearer(admin_token),
    )
    assert r.status_code == 201, r.text
    return r.json()
