"""Authentication-failure lockout (per client + global ceiling) and WebSocket connection caps."""

from __future__ import annotations

import contextlib
import json
import shutil
from pathlib import Path

import pytest
from api_helpers import ORIGIN, SECRET, assert_problem, bearer
from fastapi.testclient import TestClient
from lsp_helpers import THESIS
from starlette.websockets import WebSocketDisconnect

from latex_api.config import Settings
from latex_api.infrastructure.security.rate_limit import (
    ConnectionLimiter,
    FailureLimiter,
    client_key,
)

WS_CAP = 2


@pytest.fixture
def settings(settings: Settings) -> Settings:
    return settings.model_copy(update={"ws_max_connections_per_principal": WS_CAP})


# --- unit ----------------------------------------------------------------------------


def test_failure_limiter_window_and_bounded_memory() -> None:
    now = [0.0]
    limiter = FailureLimiter(2, 10, clock=lambda: now[0], max_keys=3)
    limiter.record_failure("a")
    assert not limiter.blocked("a")
    limiter.record_failure("a")
    assert limiter.blocked("a") and not limiter.blocked("b")
    now[0] = 11
    assert not limiter.blocked("a")
    for i in range(10):
        limiter.record_failure(f"k{i}")
    assert len(limiter._events) <= 3


def test_connection_limiter_counts() -> None:
    limiter = ConnectionLimiter(2)
    assert limiter.acquire("p") and limiter.acquire("p") and not limiter.acquire("p")
    assert limiter.acquire("q")
    limiter.release("p")
    assert limiter.acquire("p")
    limiter.release("p")
    limiter.release("p")
    limiter.release("p")  # extra release is harmless
    assert limiter.active("p") == 0


def test_client_key_is_stable_and_hides_user_agent() -> None:
    assert client_key("127.0.0.1", "curl/8") == client_key("127.0.0.1", "curl/8")
    assert client_key("127.0.0.1", "curl/8") != client_key("127.0.0.1", "firefox")
    assert client_key("127.0.0.1", "curl/8") != client_key("10.0.0.2", "curl/8")
    assert "curl" not in client_key("127.0.0.1", "curl/8")


# --- HTTP lockout ----------------------------------------------------------------------


def _bad_bootstrap(client: TestClient, ua: str) -> int:
    return client.post(
        "/api/v1/auth/bootstrap", json={"secret": "wrong"}, headers={"User-Agent": ua}
    ).status_code


def test_lockout_is_per_client(client: TestClient) -> None:
    for _ in range(10):
        assert _bad_bootstrap(client, "attacker/1") == 401
    assert _bad_bootstrap(client, "attacker/1") == 429
    ok = client.post(
        "/api/v1/auth/bootstrap", json={"secret": SECRET}, headers={"User-Agent": "attacker/1"}
    )
    assert_problem(ok, 429, "RATE_LIMITED")
    # another client (different User-Agent) is not locked out
    ok = client.post(
        "/api/v1/auth/bootstrap", json={"secret": SECRET}, headers={"User-Agent": "human/1"}
    )
    assert ok.status_code == 201, ok.text


def test_login_code_lockout_is_per_client_and_global_ceiling(client: TestClient) -> None:
    for _ in range(10):
        client.post(
            "/api/v1/auth/session",
            json={"code": "bad"},
            headers={"Origin": ORIGIN, "User-Agent": "attacker/1"},
        )
    blocked = client.post(
        "/api/v1/auth/session",
        json={"code": "bad"},
        headers={"Origin": ORIGIN, "User-Agent": "attacker/1"},
    )
    assert_problem(blocked, 429, "RATE_LIMITED")
    other = client.post(
        "/api/v1/auth/session",
        json={"code": "bad"},
        headers={"Origin": ORIGIN, "User-Agent": "human/1"},
    )
    assert_problem(other, 401, "LOGIN_CODE_INVALID")


def test_global_ceiling_stops_rotating_identities(client: TestClient) -> None:
    statuses = [_bad_bootstrap(client, f"rotating/{i}") for i in range(101)]
    assert set(statuses[:100]) == {401}
    assert statuses[100] == 429
    # even a never-seen client is now refused, correct secret or not
    r = client.post(
        "/api/v1/auth/bootstrap", json={"secret": SECRET}, headers={"User-Agent": "fresh/1"}
    )
    assert_problem(r, 429, "RATE_LIMITED")


# --- WebSocket caps --------------------------------------------------------------------


def _subscribe(stack: contextlib.ExitStack, client: TestClient, url: str, token: str):
    ws = stack.enter_context(client.websocket_connect(url, headers=bearer(token)))
    ws.send_text(json.dumps({"type": "subscribe"}))
    assert json.loads(ws.receive_text())["type"] == "subscribed"
    return ws


def test_event_sockets_capped_per_principal(client, admin_token, make_token, project) -> None:
    url = f"/api/v1/projects/{project['id']}/events"
    other = make_token(scopes=["project:read"])
    with contextlib.ExitStack() as stack:
        for _ in range(WS_CAP):
            _subscribe(stack, client, url, admin_token)
        over = stack.enter_context(client.websocket_connect(url, headers=bearer(admin_token)))
        msg = json.loads(over.receive_text())
        assert msg["type"] == "error" and msg["code"] == "TOO_MANY_CONNECTIONS"
        with pytest.raises(WebSocketDisconnect) as exc:
            over.receive_text()
        assert exc.value.code == 4429
        # the cap is per principal: a different token still connects
        _subscribe(stack, client, url, other)
    # slots are released on disconnect
    with contextlib.ExitStack() as stack:
        for _ in range(WS_CAP):
            _subscribe(stack, client, url, admin_token)


@pytest.fixture
def thesis(client: TestClient, admin_token: str, workspace: Path) -> dict:
    shutil.copytree(THESIS, workspace / "thesis")
    r = client.post(
        "/api/v1/projects", json={"rootRelativePath": "thesis"}, headers=bearer(admin_token)
    )
    project = r.json()
    r = client.put(
        f"/api/v1/projects/{project['id']}/trust",
        json={"trusted": True},
        headers=bearer(admin_token),
    )
    assert r.status_code == 200, r.text
    return project


def test_lsp_sockets_capped_per_principal(client, browser, thesis) -> None:
    client.app.state.container.lsp._server._executable = None  # no TexLab process needed
    url = f"/api/v1/projects/{thesis['id']}/lsp"
    headers = {"Origin": ORIGIN}
    with contextlib.ExitStack() as stack:
        for _ in range(WS_CAP):
            ws = stack.enter_context(client.websocket_connect(url, headers=headers))
            while json.loads(ws.receive_text()).get("type") != "status":
                pass
        over = stack.enter_context(client.websocket_connect(url, headers=headers))
        msg = json.loads(over.receive_text())
        while msg["type"] != "error":
            msg = json.loads(over.receive_text())
        assert msg["code"] == "TOO_MANY_CONNECTIONS"
        with pytest.raises(WebSocketDisconnect) as exc:
            over.receive_text()
        assert exc.value.code == 4429
