"""Shared test helpers (unique module name to avoid clashes with other test suites)."""

from __future__ import annotations

from pathlib import Path

SECRET = "test-installation-secret-0123456789abcdef"
ORIGIN = "http://testserver"
REPO_ROOT = Path(__file__).resolve().parents[3]


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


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
