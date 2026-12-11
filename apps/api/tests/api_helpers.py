"""Shared test helpers (unique module name to avoid clashes with other test suites).

There is no authentication (ADR-0006). Callers only differ by the headers they send:

* ``CLI``: a same-machine process (no ``Origin``; ``X-Latexws-Client: cli`` is the default).
* ``WEB``: the app's own pages (an allowed ``Origin``; defaults to ``X-Latexws-Client: web``).
* :func:`mcp`: the MCP adapter (``X-Latexws-Client: mcp`` + a per-process client id).
"""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path
from types import MappingProxyType

ORIGIN = "http://testserver"
FOREIGN_ORIGIN = "http://evil.test"
REPO_ROOT = Path(__file__).resolve().parents[3]
MCP_CLIENT_ID = "6f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f"

# Read-only on purpose: Starlette's ``websocket_connect`` adds handshake headers to the dict it
# is given, so pass ``dict(WEB)`` there; mutation of the shared constants fails loudly.
CLI: Mapping[str, str] = MappingProxyType({"X-Latexws-Client": "cli"})
WEB: Mapping[str, str] = MappingProxyType({"Origin": ORIGIN})


def mcp(client_id: str = MCP_CLIENT_ID, label: str = "agent") -> dict[str, str]:
    """Headers of one ``latexws-mcp`` process (its client id scopes proposals/idempotency)."""
    return {
        "X-Latexws-Client": "mcp",
        "X-Latexws-Client-Id": client_id,
        "X-Latexws-Client-Label": label,
    }


def assert_problem(response, status: int, code: str | None = None) -> dict:
    assert response.status_code == status, response.text
    assert response.headers["content-type"].startswith("application/problem+json")
    body = response.json()
    for key in ("type", "title", "status", "detail", "code", "requestId", "retryable"):
        assert key in body, body
    assert body["status"] == status
    assert body["requestId"] == response.headers["x-request-id"]
    assert "Traceback" not in response.text
    if code is not None:
        assert body["code"] == code, body
    return body
