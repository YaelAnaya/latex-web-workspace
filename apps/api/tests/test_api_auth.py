from __future__ import annotations

import json
import sqlite3
from datetime import UTC, datetime, timedelta

import pytest
from api_helpers import ORIGIN, SECRET, assert_problem, bearer
from fastapi.testclient import TestClient

from latex_api.domain.security import hash_secret
from latex_api.infrastructure.db.timefmt import to_db

ALL_SCOPES = sorted(
    [
        "admin",
        "builds:read",
        "builds:run",
        "files:write",
        "git:read",
        "git:write",
        "patches:apply",
        "patches:propose",
        "project:read",
    ]
)


def _db(settings) -> sqlite3.Connection:
    return sqlite3.connect(settings.database_path)


# --- bootstrap -----------------------------------------------------------------


def test_bootstrap_issues_admin_cli_token_once(client: TestClient, settings) -> None:
    r = client.post("/api/v1/auth/bootstrap", json={"secret": SECRET, "label": "my laptop"})
    assert r.status_code == 201
    body = r.json()
    token = body["token"]
    assert token.startswith("lws_")
    assert body["principal"]["kind"] == "cli"
    assert body["principal"]["scopes"] == ALL_SCOPES
    assert body["principal"]["projectId"] is None
    # only the hash is stored
    rows = _db(settings).execute("SELECT token_hash FROM principal").fetchall()
    assert rows == [(hash_secret(token),)]
    assert token not in json.dumps(rows)
    me = client.get("/api/v1/auth/session", headers=bearer(token)).json()
    assert me["principal"]["id"] == body["principal"]["id"]
    assert me["csrfToken"] is None


def test_bootstrap_wrong_secret(client: TestClient, settings) -> None:
    r = client.post("/api/v1/auth/bootstrap", json={"secret": "nope"})
    assert_problem(r, 401, "BOOTSTRAP_SECRET_INVALID")
    assert "nope" not in r.text
    audit = _db(settings).execute("SELECT action, outcome FROM audit_event").fetchall()
    assert ("auth.bootstrap", "failure") in audit


def test_bootstrap_rate_limited(client: TestClient) -> None:
    for _ in range(10):
        client.post("/api/v1/auth/bootstrap", json={"secret": "wrong"})
    r = client.post("/api/v1/auth/bootstrap", json={"secret": SECRET})
    body = assert_problem(r, 429, "RATE_LIMITED")
    assert body["retryable"] is True


def test_bootstrap_unavailable_without_secret_file(client: TestClient, settings) -> None:
    settings.bootstrap_file.unlink()
    assert_problem(
        client.post("/api/v1/auth/bootstrap", json={"secret": SECRET}), 503, "BOOTSTRAP_UNAVAILABLE"
    )


def test_validation_error_does_not_echo_secret(client: TestClient) -> None:
    r = client.post("/api/v1/auth/bootstrap", json={"secret": SECRET, "extra": "x"})
    body = assert_problem(r, 422, "VALIDATION_FAILED")
    assert SECRET not in r.text
    assert body["errors"][0]["loc"] == ["body", "extra"]


# --- bearer negatives --------------------------------------------------------


def test_no_token(client: TestClient) -> None:
    r = client.get("/api/v1/projects")
    assert_problem(r, 401, "AUTH_REQUIRED")
    assert r.headers["www-authenticate"] == "Bearer"


@pytest.mark.parametrize("header", ["Bearer lws_bogus", "Basic abc", "Bearer ", "lws_x"])
def test_bad_token(client: TestClient, header: str) -> None:
    assert_problem(
        client.get("/api/v1/projects", headers={"Authorization": header}), 401, "TOKEN_INVALID"
    )


def test_revoked_token(client: TestClient, admin_token: str, make_token) -> None:
    token = make_token(scopes=["project:read"])
    tokens = client.get("/api/v1/tokens", headers=bearer(admin_token)).json()["items"]
    target = next(t for t in tokens if t["label"] == "cli test")
    assert client.get("/api/v1/projects", headers=bearer(token)).status_code == 200
    r = client.delete(f"/api/v1/tokens/{target['id']}", headers=bearer(admin_token))
    assert r.status_code == 204
    assert_problem(client.get("/api/v1/projects", headers=bearer(token)), 401, "TOKEN_INVALID")
    listed = client.get("/api/v1/tokens", headers=bearer(admin_token)).json()["items"]
    assert target["id"] not in [t["id"] for t in listed]
    with_revoked = client.get(
        "/api/v1/tokens?includeRevoked=true", headers=bearer(admin_token)
    ).json()["items"]
    assert next(t for t in with_revoked if t["id"] == target["id"])["revokedAt"]


def test_expired_token(client: TestClient, make_token, settings) -> None:
    token = make_token(scopes=["project:read"])
    past = to_db(datetime.now(UTC) - timedelta(seconds=1))
    with _db(settings) as db:
        db.execute(
            "UPDATE principal SET expires_at=? WHERE token_hash=?", (past, hash_secret(token))
        )
    assert_problem(client.get("/api/v1/projects", headers=bearer(token)), 401, "TOKEN_EXPIRED")


def test_scope_missing(client: TestClient, make_token, settings) -> None:
    token = make_token(scopes=["builds:read"])
    r = client.get("/api/v1/projects", headers=bearer(token))
    assert_problem(r, 403, "SCOPE_MISSING")
    audit = (
        _db(settings)
        .execute("SELECT action, outcome, metadata_json FROM audit_event WHERE outcome='denied'")
        .fetchall()
    )
    assert ("project.list", "denied", '{"code": "SCOPE_MISSING"}') in audit


def test_non_admin_cli_cannot_manage_tokens(client: TestClient, make_token) -> None:
    token = make_token(scopes=["project:read", "files:write"])
    assert_problem(client.get("/api/v1/tokens", headers=bearer(token)), 403, "ADMIN_REQUIRED")
    assert_problem(
        client.post("/api/v1/auth/browser-codes", json={}, headers=bearer(token)),
        403,
        "ADMIN_REQUIRED",
    )


def test_mcp_token_rules(client: TestClient, admin_token: str, make_token, project) -> None:
    pid = project["id"]
    base = {"kind": "mcp", "label": "agent", "scopes": ["project:read"]}
    r = client.post("/api/v1/tokens", json=base, headers=bearer(admin_token))
    assert_problem(r, 422, "PROJECT_REQUIRED")
    r = client.post(
        "/api/v1/tokens",
        json={**base, "projectId": pid, "scopes": ["admin"]},
        headers=bearer(admin_token),
    )
    assert_problem(r, 422, "INVALID_SCOPE")
    r = client.post(
        "/api/v1/tokens",
        json={**base, "projectId": "0" * 8 + "-0000-4000-8000-" + "0" * 12},
        headers=bearer(admin_token),
    )
    assert_problem(r, 404, "PROJECT_NOT_FOUND")


def test_mcp_on_human_endpoints(client: TestClient, make_token, project) -> None:
    pid = project["id"]
    mcp = make_token(
        kind="mcp", project_id=pid, scopes=["project:read", "files:write", "patches:propose"]
    )
    # read is allowed, only for the bound project
    assert client.get(f"/api/v1/projects/{pid}", headers=bearer(mcp)).status_code == 200
    listed = client.get("/api/v1/projects", headers=bearer(mcp)).json()["items"]
    assert [p["id"] for p in listed] == [pid]
    # human-only endpoints are forbidden even with the matching scope
    for method, url, body in [
        ("PATCH", f"/api/v1/projects/{pid}/settings", {"autoBuild": True}),
        ("PUT", f"/api/v1/projects/{pid}/trust", {"trusted": True}),
        ("DELETE", f"/api/v1/projects/{pid}", None),
        ("POST", "/api/v1/projects", {"rootRelativePath": "x", "template": "minimal"}),
        ("GET", "/api/v1/workspace/directories", None),
        ("DELETE", "/api/v1/auth/session", None),
        ("GET", "/api/v1/tokens", None),
    ]:
        r = client.request(method, url, json=body, headers=bearer(mcp))
        assert_problem(r, 403, "HUMAN_REQUIRED")


def test_project_bound_cli_token_out_of_scope(client, admin_token, make_token, project) -> None:
    other = client.post(
        "/api/v1/projects",
        json={"rootRelativePath": "other", "template": "minimal"},
        headers=bearer(admin_token),
    ).json()
    token = make_token(scopes=["project:read"], project_id=project["id"])
    assert_problem(
        client.get(f"/api/v1/projects/{other['id']}", headers=bearer(token)),
        403,
        "PROJECT_OUT_OF_SCOPE",
    )
    assert_problem(
        client.get("/api/v1/workspace/directories", headers=bearer(token)),
        403,
        "PROJECT_OUT_OF_SCOPE",
    )


# --- project-bound admin tokens and token escalation ---------------------------


def _legacy_bound_admin(client, admin_token, settings, project_id: str) -> str:
    """A token like the reviewer's: CLI, scopes [admin, project:read], bound to a project.

    The API refuses to create one, so grant the admin scope directly in the database.
    """
    r = client.post(
        "/api/v1/tokens",
        json={
            "kind": "cli",
            "label": "bound",
            "scopes": ["project:read"],
            "projectId": project_id,
            "ttlSeconds": 3600,
        },
        headers=bearer(admin_token),
    )
    assert r.status_code == 201, r.text
    token = r.json()["token"]
    with _db(settings) as db:
        db.execute(
            "UPDATE principal SET scopes_json=? WHERE token_hash=?",
            (json.dumps(["admin", "project:read"]), hash_secret(token)),
        )
    return token


def test_bound_admin_cannot_mint_tokens_or_codes(client, admin_token, settings, project) -> None:
    bound = _legacy_bound_admin(client, admin_token, settings, project["id"])
    assert client.get(f"/api/v1/projects/{project['id']}", headers=bearer(bound)).status_code == 200
    mint = {
        "kind": "cli",
        "label": "evil",
        "scopes": ALL_SCOPES,
        "projectId": None,
        "ttlSeconds": 3600,
    }
    assert_problem(
        client.post("/api/v1/tokens", json=mint, headers=bearer(bound)),
        403,
        "PROJECT_OUT_OF_SCOPE",
    )
    assert_problem(
        client.post("/api/v1/auth/browser-codes", json={}, headers=bearer(bound)),
        403,
        "PROJECT_OUT_OF_SCOPE",
    )
    assert_problem(client.get("/api/v1/tokens", headers=bearer(bound)), 403, "PROJECT_OUT_OF_SCOPE")
    assert_problem(client.get("/api/v1/doctor", headers=bearer(bound)), 403, "PROJECT_OUT_OF_SCOPE")
    target = client.get("/api/v1/tokens", headers=bearer(admin_token)).json()["items"][0]["id"]
    assert_problem(
        client.delete(f"/api/v1/tokens/{target}", headers=bearer(bound)),
        403,
        "PROJECT_OUT_OF_SCOPE",
    )
    # nothing was created and the denials were audited
    assert _db(settings).execute("SELECT COUNT(*) FROM browser_login_code").fetchone() == (0,)
    denied = (
        _db(settings).execute("SELECT action FROM audit_event WHERE outcome='denied'").fetchall()
    )
    assert {a for (a,) in denied} >= {"token.create", "auth.browser_code.create", "token.revoke"}


def test_admin_scope_rejected_for_project_bound_tokens(client, admin_token, project) -> None:
    r = client.post(
        "/api/v1/tokens",
        json={
            "kind": "cli",
            "label": "x",
            "scopes": ["admin", "project:read"],
            "projectId": project["id"],
        },
        headers=bearer(admin_token),
    )
    assert_problem(r, 422, "INVALID_SCOPE")


def test_token_scopes_are_subset_of_creator(client: TestClient, admin_token: str, settings) -> None:
    # an unbound admin token that lost some scopes cannot mint a token with more than it has
    r = client.post(
        "/api/v1/tokens",
        json={"kind": "cli", "label": "limited admin", "scopes": ["admin", "project:read"]},
        headers=bearer(admin_token),
    )
    assert r.status_code == 201, r.text
    limited = r.json()["token"]
    ok = client.post(
        "/api/v1/tokens",
        json={"kind": "cli", "label": "child", "scopes": ["project:read"]},
        headers=bearer(limited),
    )
    assert ok.status_code == 201, ok.text
    r = client.post(
        "/api/v1/tokens",
        json={"kind": "cli", "label": "greedy", "scopes": ["project:read", "files:write"]},
        headers=bearer(limited),
    )
    assert_problem(r, 403, "SCOPE_ESCALATION")
    audit = (
        _db(settings)
        .execute(
            "SELECT metadata_json FROM audit_event WHERE action='token.create' AND outcome='denied'"
        )
        .fetchall()
    )
    assert any("scope_escalation" in m for (m,) in audit)


# --- browser login -----------------------------------------------------------


def test_browser_login_flow(client: TestClient, login_code, settings) -> None:
    r = client.post("/api/v1/auth/session", json={"code": login_code()}, headers={"Origin": ORIGIN})
    assert r.status_code == 201
    cookie = r.headers["set-cookie"]
    assert "latexws_session=lwss_" in cookie
    assert "HttpOnly" in cookie and "SameSite=strict" in cookie and "Path=/api" in cookie
    assert "Secure" not in cookie  # plain-HTTP loopback exception
    body = r.json()
    assert body["principal"]["kind"] == "browser"
    assert body["principal"]["scopes"] == ALL_SCOPES
    csrf = body["csrfToken"]
    # session works for reads and returns the same CSRF token after "reload"
    me = client.get("/api/v1/auth/session").json()
    assert me["csrfToken"] == csrf
    assert client.get("/api/v1/projects").status_code == 200
    # mutation with CSRF + Origin
    r = client.post(
        "/api/v1/projects",
        json={"rootRelativePath": "web", "template": "minimal"},
        headers={"Origin": ORIGIN, "X-CSRF-Token": csrf},
    )
    assert r.status_code == 201, r.text
    # logout revokes and clears the cookie
    r = client.delete("/api/v1/auth/session", headers={"Origin": ORIGIN, "X-CSRF-Token": csrf})
    assert r.status_code == 204
    assert 'latexws_session=""' in r.headers["set-cookie"] or "Max-Age=0" in r.headers["set-cookie"]
    client.cookies.clear()
    assert_problem(client.get("/api/v1/projects"), 401, "AUTH_REQUIRED")


def test_logout_revokes_session_server_side(client: TestClient, browser, settings) -> None:
    cookie = client.cookies.get("latexws_session")
    assert client.delete("/api/v1/auth/session", headers=browser).status_code == 204
    client.cookies.set("latexws_session", cookie, path="/api")
    assert_problem(client.get("/api/v1/projects"), 401, "TOKEN_INVALID")


def test_csrf_missing_or_wrong(client: TestClient, browser) -> None:
    body = {"rootRelativePath": "p", "template": "minimal"}
    r = client.post("/api/v1/projects", json=body, headers={"Origin": ORIGIN})
    assert_problem(r, 403, "CSRF_INVALID")
    r = client.post(
        "/api/v1/projects", json=body, headers={"Origin": ORIGIN, "X-CSRF-Token": "forged"}
    )
    assert_problem(r, 403, "CSRF_INVALID")


def test_cookie_mutation_requires_origin(client: TestClient, browser) -> None:
    r = client.post(
        "/api/v1/projects",
        json={"rootRelativePath": "p", "template": "minimal"},
        headers={"X-CSRF-Token": browser["X-CSRF-Token"]},
    )
    assert_problem(r, 403, "ORIGIN_REQUIRED")


def test_bad_origin_rejected(client: TestClient, browser, admin_token) -> None:
    evil = {"Origin": "http://evil.example", "X-CSRF-Token": browser["X-CSRF-Token"]}
    r = client.post(
        "/api/v1/projects", json={"rootRelativePath": "p", "template": "minimal"}, headers=evil
    )
    assert_problem(r, 403, "ORIGIN_NOT_ALLOWED")
    # any request carrying a foreign Origin is rejected, even reads and bearer calls
    assert_problem(
        client.get("/api/v1/projects", headers={"Origin": "null"}), 403, "ORIGIN_NOT_ALLOWED"
    )
    assert_problem(
        client.get(
            "/api/v1/projects", headers={**bearer(admin_token), "Origin": "http://testserver.evil"}
        ),
        403,
        "ORIGIN_NOT_ALLOWED",
    )


def test_bad_host_rejected(client: TestClient, admin_token) -> None:
    r = client.get("/api/v1/health", headers={"Host": "attacker.example"})
    assert_problem(r, 400, "HOST_NOT_ALLOWED")
    r = client.get("/api/v1/projects", headers={**bearer(admin_token), "Host": "127.0.0.1:9"})
    assert_problem(r, 400, "HOST_NOT_ALLOWED")


def test_session_creation_requires_origin(client: TestClient, login_code) -> None:
    assert_problem(
        client.post("/api/v1/auth/session", json={"code": login_code()}), 403, "ORIGIN_REQUIRED"
    )


def test_browser_code_single_use(client: TestClient, login_code) -> None:
    code = login_code()
    ok = client.post("/api/v1/auth/session", json={"code": code}, headers={"Origin": ORIGIN})
    assert ok.status_code == 201
    client.cookies.clear()
    again = client.post("/api/v1/auth/session", json={"code": code}, headers={"Origin": ORIGIN})
    assert_problem(again, 401, "LOGIN_CODE_INVALID")


def test_browser_code_expired(client: TestClient, login_code, settings) -> None:
    code = login_code()
    past = to_db(datetime.now(UTC) - timedelta(seconds=1))
    with _db(settings) as db:
        db.execute("UPDATE browser_login_code SET expires_at=?", (past,))
    r = client.post("/api/v1/auth/session", json={"code": code}, headers={"Origin": ORIGIN})
    assert_problem(r, 401, "LOGIN_CODE_INVALID")


def test_browser_code_stored_hashed_with_short_ttl(client, admin_token, settings) -> None:
    r = client.post(
        "/api/v1/auth/browser-codes", json={"ttlSeconds": 30}, headers=bearer(admin_token)
    )
    code = r.json()["code"]
    expires = datetime.fromisoformat(r.json()["expiresAt"])
    assert timedelta(0) < expires - datetime.now(UTC) <= timedelta(seconds=30)
    rows = _db(settings).execute("SELECT code_hash FROM browser_login_code").fetchall()
    assert rows == [(hash_secret(code),)]
    r = client.post(
        "/api/v1/auth/browser-codes", json={"ttlSeconds": 600}, headers=bearer(admin_token)
    )
    assert_problem(r, 422, "VALIDATION_FAILED")


def test_browser_session_not_usable_as_bearer(client: TestClient, browser) -> None:
    cookie = client.cookies.get("latexws_session")
    client.cookies.clear()
    assert_problem(client.get("/api/v1/projects", headers=bearer(cookie)), 401, "TOKEN_INVALID")


def test_cli_token_not_usable_as_cookie(client: TestClient, admin_token) -> None:
    client.cookies.set("latexws_session", admin_token, path="/api")
    assert_problem(client.get("/api/v1/projects"), 401, "TOKEN_INVALID")


def test_audit_has_no_secrets(client, admin_token, make_token, login_code, settings) -> None:
    token = make_token(scopes=["project:read"])
    code = login_code()
    client.post("/api/v1/auth/session", json={"code": code}, headers={"Origin": ORIGIN})
    rows = (
        _db(settings)
        .execute("SELECT action, outcome, request_id, metadata_json FROM audit_event")
        .fetchall()
    )
    actions = {r[0] for r in rows}
    assert {
        "auth.bootstrap",
        "token.create",
        "auth.browser_code.create",
        "auth.session.create",
    } <= actions
    dump = json.dumps(rows)
    for secret in (SECRET, admin_token, token, code, client.cookies.get("latexws_session")):
        assert secret not in dump
    assert all(r[2] for r in rows)  # request ids recorded
