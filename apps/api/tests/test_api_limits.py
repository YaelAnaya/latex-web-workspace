"""Global WebSocket connection caps (events and LSP are counted separately)."""

from __future__ import annotations

import contextlib
import json
import shutil
from pathlib import Path

import pytest
from api_helpers import CLI, WEB
from fastapi.testclient import TestClient
from lsp_helpers import THESIS
from starlette.websockets import WebSocketDisconnect

from latex_api.config import Settings
from latex_api.infrastructure.security.rate_limit import ConnectionLimiter

WS_CAP = 2


@pytest.fixture
def settings(settings: Settings) -> Settings:
    return settings.model_copy(
        update={"ws_max_event_connections": WS_CAP, "ws_max_lsp_connections": WS_CAP}
    )


# --- unit ----------------------------------------------------------------------------


def test_connection_limiter_counts_per_key() -> None:
    limiter = ConnectionLimiter({"events": 2, "lsp": 1})
    assert limiter.acquire("events") and limiter.acquire("events")
    assert not limiter.acquire("events")
    assert limiter.acquire("lsp") and not limiter.acquire("lsp")  # kinds are counted separately
    limiter.release("events")
    assert limiter.acquire("events")
    for _ in range(3):
        limiter.release("events")  # extra release is harmless
    assert limiter.active("events") == 0 and limiter.active("lsp") == 1


# --- WebSocket caps --------------------------------------------------------------------


def _subscribe(stack: contextlib.ExitStack, client: TestClient, url: str):
    ws = stack.enter_context(client.websocket_connect(url, headers=dict(WEB)))
    ws.send_text(json.dumps({"type": "subscribe"}))
    assert json.loads(ws.receive_text())["type"] == "subscribed"
    return ws


def test_event_sockets_capped_globally(client, project) -> None:
    url = f"/api/v1/projects/{project['id']}/events"
    with contextlib.ExitStack() as stack:
        for _ in range(WS_CAP):
            _subscribe(stack, client, url)
        over = stack.enter_context(client.websocket_connect(url, headers=dict(WEB)))
        msg = json.loads(over.receive_text())
        assert msg["type"] == "error" and msg["code"] == "TOO_MANY_CONNECTIONS"
        with pytest.raises(WebSocketDisconnect) as exc:
            over.receive_text()
        assert exc.value.code == 4429
    # slots are released on disconnect
    with contextlib.ExitStack() as stack:
        for _ in range(WS_CAP):
            _subscribe(stack, client, url)


def test_event_socket_without_origin_is_rejected_before_accept(client, project) -> None:
    url = f"/api/v1/projects/{project['id']}/events"
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(url, headers=dict(CLI)):
            pass


@pytest.fixture
def thesis(client: TestClient, projects_root: Path) -> dict:
    shutil.copytree(THESIS, projects_root / "thesis")
    r = client.post("/api/v1/projects", json={"rootRelativePath": "thesis"}, headers=CLI)
    project = r.json()
    r = client.put(f"/api/v1/projects/{project['id']}/trust", json={"trusted": True}, headers=CLI)
    assert r.status_code == 200, r.text
    return project


def test_lsp_sockets_capped_globally(client, thesis) -> None:
    client.app.state.container.lsp._server._executable = None  # no TexLab process needed
    url = f"/api/v1/projects/{thesis['id']}/lsp"
    with contextlib.ExitStack() as stack:
        for _ in range(WS_CAP):
            ws = stack.enter_context(client.websocket_connect(url, headers=dict(WEB)))
            while json.loads(ws.receive_text()).get("type") != "status":
                pass
        over = stack.enter_context(client.websocket_connect(url, headers=dict(WEB)))
        msg = json.loads(over.receive_text())
        while msg["type"] != "error":
            msg = json.loads(over.receive_text())
        assert msg["code"] == "TOO_MANY_CONNECTIONS"
        with pytest.raises(WebSocketDisconnect) as exc:
            over.receive_text()
        assert exc.value.code == 4429
