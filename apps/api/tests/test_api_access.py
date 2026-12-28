"""Local, same-origin access model (ADR-0006): no authentication, but no cross-site access.

The defenses under test are the ones that protect the loopback API from web pages the user
visits: exact Host (DNS rebinding), exact Origin, Sec-Fetch-Site, JSON-only mutations (CSRF),
Origin-only WebSockets and no CORS. Requests without Origin (CLI, MCP adapter) are allowed.
"""

from __future__ import annotations

import json
import uuid

import pytest
from api_helpers import CLI, FOREIGN_ORIGIN, ORIGIN, WEB, assert_problem, mcp
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from latex_api.main import create_app

PROJECTS = "/api/v1/projects"


def _create(client: TestClient, name: str, **headers: str):
    return client.post(
        PROJECTS, json={"rootRelativePath": name, "template": "minimal"}, headers=headers
    )


def _names(client: TestClient) -> set[str]:
    r = client.get(PROJECTS)
    assert r.status_code == 200, r.text
    return {p["rootRelativePath"] for p in r.json()["items"]}


# -- who may call ---------------------------------------------------------------------------


def test_no_credentials_needed_for_local_clients(client: TestClient, projects_root) -> None:
    """CLI/MCP-style requests (no Origin, no Sec-Fetch-Site) work without any login."""
    r = _create(client, "paper")
    assert r.status_code == 201, r.text
    assert "set-cookie" not in r.headers
    assert _names(client) == {"paper"}
    assert (projects_root / "paper" / "main.tex").is_file()


def test_allowed_origin_is_accepted(client: TestClient) -> None:
    assert _create(client, "web-paper", Origin=ORIGIN).status_code == 201
    r = client.get(PROJECTS, headers={**WEB, "Sec-Fetch-Site": "same-origin"})
    assert r.status_code == 200
    # typed URL / bookmark: Sec-Fetch-Site: none
    assert client.get(PROJECTS, headers={"Sec-Fetch-Site": "none"}).status_code == 200


@pytest.mark.parametrize("method", ["GET", "POST"])
def test_foreign_origin_is_refused(client: TestClient, projects_root, method: str) -> None:
    headers = {"Origin": FOREIGN_ORIGIN}
    if method == "GET":
        r = client.get(PROJECTS, headers=headers)
    else:
        r = _create(client, "evil", **headers)
    assert_problem(r, 403, "CROSS_ORIGIN_FORBIDDEN")
    assert not (projects_root / "evil").exists()
    assert "evil" not in _names(client)


@pytest.mark.parametrize(
    "origin", ["null", "http://testserver:8080", "https://testserver", "http://localhost"]
)
def test_origin_match_is_exact(client: TestClient, origin: str) -> None:
    assert_problem(client.get(PROJECTS, headers={"Origin": origin}), 403, "CROSS_ORIGIN_FORBIDDEN")


@pytest.mark.parametrize("site", ["cross-site", "same-site", "bogus"])
def test_cross_site_fetch_metadata_is_refused(client: TestClient, projects_root, site: str) -> None:
    """No-cors embeds (<img>, <script>, <iframe>) carry no Origin but do carry Sec-Fetch-Site;
    `same-site` is refused too because other localhost ports are "same site"."""
    assert_problem(
        client.get(PROJECTS, headers={"Sec-Fetch-Site": site}), 403, "CROSS_ORIGIN_FORBIDDEN"
    )
    r = _create(client, "evil", **{"Sec-Fetch-Site": site})
    assert_problem(r, 403, "CROSS_ORIGIN_FORBIDDEN")
    assert not (projects_root / "evil").exists()


def test_bad_host_is_rejected(client: TestClient, project) -> None:
    """DNS rebinding: a page served from evil.test that resolves to 127.0.0.1."""
    for headers in ({"Host": "evil.test"}, {"Host": "evil.test", "Origin": ORIGIN}):
        assert_problem(client.get(PROJECTS, headers=headers), 400, "HOST_NOT_ALLOWED")
    r = client.post(PROJECTS, json={"rootRelativePath": "evil"}, headers={"Host": "evil.test"})
    assert_problem(r, 400, "HOST_NOT_ALLOWED")


# -- CSRF: only JSON may change state ----------------------------------------------------------


@pytest.mark.parametrize(
    ("kwargs", "label"),
    [
        ({"data": {"rootRelativePath": "evil", "template": "minimal"}}, "form-urlencoded"),
        (
            {
                "content": json.dumps({"rootRelativePath": "evil", "template": "minimal"}),
                "headers": {"Content-Type": "text/plain"},
            },
            "text/plain",
        ),
        (
            {
                "files": {"rootRelativePath": (None, "evil"), "template": (None, "minimal")},
            },
            "multipart on a JSON route",
        ),
        ({"content": b""}, "no content type"),
    ],
)
def test_simple_request_bodies_cannot_mutate(
    client: TestClient, projects_root, kwargs: dict, label: str
) -> None:
    """The bodies a cross-site <form> or no-cors fetch can send are all refused (415)."""
    r = client.post(PROJECTS, **kwargs)
    assert_problem(r, 415, "UNSUPPORTED_MEDIA_TYPE")
    assert not (projects_root / "evil").exists(), label
    assert "evil" not in _names(client)


def test_json_content_type_with_parameters_is_accepted(client: TestClient) -> None:
    r = client.post(
        PROJECTS,
        content=json.dumps({"rootRelativePath": "p2", "template": "minimal"}),
        headers={"Content-Type": "Application/JSON; charset=utf-8"},
    )
    assert r.status_code == 201, r.text


def test_bodyless_mutations_need_json_content_type(client: TestClient, project) -> None:
    url = f"{PROJECTS}/{project['id']}"
    assert_problem(client.delete(url), 415, "UNSUPPORTED_MEDIA_TYPE")
    assert client.get(url).status_code == 200  # still registered
    r = client.delete(url, headers={"Content-Type": "application/json"})
    assert r.status_code == 204, r.text


def test_multipart_upload_route_rules(client: TestClient, project, projects_root) -> None:
    url = f"{PROJECTS}/{project['id']}/files"
    form = {"path": (None, "figs"), "kind": (None, "directory")}
    # local client without Origin: fine
    assert client.post(url, files=form).status_code == 201
    # the app's own page: fine
    form2 = {"path": (None, "figs2"), "kind": (None, "directory")}
    assert client.post(url, files=form2, headers=WEB).status_code == 201
    # a cross-site form post (enctype=multipart/form-data) carries a foreign Origin
    form3 = {"path": (None, "evil"), "kind": (None, "directory")}
    r = client.post(url, files=form3, headers={"Origin": FOREIGN_ORIGIN})
    assert_problem(r, 403, "CROSS_ORIGIN_FORBIDDEN")
    # multipart without Origin but with browser fetch metadata is refused
    r = client.post(url, files=form3, headers={"Sec-Fetch-Site": "same-origin"})
    assert_problem(r, 403, "CROSS_ORIGIN_FORBIDDEN")
    assert not (projects_root / "paper" / "evil").exists()
    # form-urlencoded is never accepted, even on the upload route
    r = client.post(url, data={"path": "evil", "kind": "directory"})
    assert_problem(r, 415, "UNSUPPORTED_MEDIA_TYPE")


# -- no CORS ------------------------------------------------------------------------------------


def test_no_cors_headers_ever(client: TestClient, project) -> None:
    responses = [
        client.get(PROJECTS, headers=WEB),
        client.get(PROJECTS),
        client.get(PROJECTS, headers={"Origin": FOREIGN_ORIGIN}),
        client.options(
            PROJECTS,
            headers={
                "Origin": FOREIGN_ORIGIN,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
            },
        ),
        client.options(
            PROJECTS,
            headers={"Origin": ORIGIN, "Access-Control-Request-Method": "POST"},
        ),
        _create(client, "p3", Origin=ORIGIN),
    ]
    for r in responses:
        leaked = [h for h in r.headers if h.lower().startswith("access-control-")]
        assert leaked == [], (r.request.method, r.status_code, leaked)
    assert responses[3].status_code == 403  # a foreign preflight is refused outright


def test_no_auth_endpoints_remain(client: TestClient) -> None:
    for method, path in [
        ("POST", "/api/v1/auth/bootstrap"),
        ("POST", "/api/v1/auth/browser-codes"),
        ("POST", "/api/v1/auth/session"),
        ("GET", "/api/v1/auth/session"),
        ("GET", "/api/v1/tokens"),
        ("POST", "/api/v1/tokens"),
    ]:
        r = client.request(method, path, json={}, headers=CLI)
        assert r.status_code in (404, 405), (method, path, r.status_code)
    paths = client.get("/api/v1/openapi.json").json()["paths"]
    assert not [p for p in paths if "/auth" in p or "/tokens" in p]


def test_openapi_has_no_security_schemes(client: TestClient) -> None:
    schema = client.get("/api/v1/openapi.json").json()
    assert "securitySchemes" not in schema.get("components", {})
    text = json.dumps(schema)
    for word in ("Bearer", "X-CSRF-Token", "latexws_session"):
        assert word not in text


# -- WebSockets ---------------------------------------------------------------------------------


@pytest.mark.parametrize("kind", ["events", "lsp"])
@pytest.mark.parametrize(
    "headers",
    [{}, {"Origin": FOREIGN_ORIGIN}, {"Origin": ORIGIN, "Sec-Fetch-Site": "cross-site"}],
    ids=["no-origin", "foreign-origin", "cross-site"],
)
def test_websocket_requires_allowed_origin(
    client: TestClient, project, kind: str, headers: dict
) -> None:
    url = f"{PROJECTS}/{project['id']}/{kind}"
    with pytest.raises(WebSocketDisconnect) as info, client.websocket_connect(url, headers=headers):
        pass  # pragma: no cover - the handshake is refused before accept
    assert info.value.code == 1008


def test_websocket_with_allowed_origin_is_accepted(client: TestClient, project) -> None:
    url = f"{PROJECTS}/{project['id']}/events"
    with client.websocket_connect(url, headers=dict(WEB)) as ws:
        ws.send_json({"type": "subscribe"})
        assert ws.receive_json()["type"] == "subscribed"


def test_websocket_bad_host_rejected(client: TestClient, project) -> None:
    url = f"{PROJECTS}/{project['id']}/events"
    with (
        pytest.raises(WebSocketDisconnect),
        client.websocket_connect(url, headers={"Origin": ORIGIN, "Host": "evil.test"}),
    ):
        pass  # pragma: no cover


def test_event_websocket_cap_is_global(settings) -> None:
    """No principals: the cap counts every event socket, whoever opened it."""
    capped = settings.model_copy(update={"ws_max_event_connections": 2})
    with TestClient(create_app(capped)) as client:
        pid = _create(client, "paper").json()["id"]
        url = f"{PROJECTS}/{pid}/events"
        with (
            client.websocket_connect(url, headers=dict(WEB)) as a,
            client.websocket_connect(url, headers=dict(WEB)) as b,
        ):
            for ws in (a, b):
                ws.send_json({"type": "subscribe"})
                assert ws.receive_json()["type"] == "subscribed"
            with client.websocket_connect(url, headers=dict(WEB)) as c:
                assert c.receive_json()["code"] == "TOO_MANY_CONNECTIONS"
                with pytest.raises(WebSocketDisconnect) as info:
                    c.receive_json()
                assert info.value.code == 4429


# -- self-declared client identity --------------------------------------------------------------


def _activity(client: TestClient, pid: str) -> list[dict]:
    r = client.get(f"{PROJECTS}/{pid}/activity")
    assert r.status_code == 200, r.text
    return r.json()["items"]


def test_client_identity_defaults_and_mapping(client: TestClient, project) -> None:
    pid = project["id"]
    url = f"{PROJECTS}/{pid}/settings"
    assert client.patch(url, json={"autoBuild": True}).status_code == 200  # default: cli
    assert client.patch(url, json={"autoBuild": False}, headers=WEB).status_code == 200
    labelled = {"X-Latexws-Client": "cli", "X-Latexws-Client-Label": "my script"}
    assert client.patch(url, json={"autoSave": True}, headers=labelled).status_code == 200
    rows = [
        (e["clientKind"], e["clientLabel"])
        for e in _activity(client, pid)
        if e["action"] == "project.settings.update"
    ]
    assert rows == [("cli", "my script"), ("web", None), ("cli", None)]
    created = [e for e in _activity(client, pid) if e["action"] == "project.created"]
    assert created[0]["clientKind"] == "cli"
    assert "principalId" not in created[0]


@pytest.mark.parametrize(
    "headers",
    [
        {"X-Latexws-Client": "admin"},
        {"X-Latexws-Client": "browser"},
        {"X-Latexws-Client-Label": "x" * 101},
        {"X-Latexws-Client-Label": "tab\tlabel"},
        {"X-Latexws-Client-Id": "not-a-uuid"},
    ],
)
def test_invalid_client_headers_are_rejected(client: TestClient, headers: dict) -> None:
    assert_problem(client.get(PROJECTS, headers=headers), 422, "CLIENT_INVALID")


def test_self_declared_agent_cannot_take_human_actions(
    client: TestClient, project, projects_root
) -> None:
    """Best-effort guard rail (not a boundary): honest agents can't trust/write/delete."""
    pid = project["id"]
    agent = mcp()
    r = client.put(f"{PROJECTS}/{pid}/trust", json={"trusted": True}, headers=agent)
    assert_problem(r, 403, "HUMAN_REQUIRED")
    r = _create(client, "agent-made", **agent)
    assert_problem(r, 403, "HUMAN_REQUIRED")
    assert client.get(f"{PROJECTS}/{pid}").json()["trusted"] is False
    denied = [e for e in _activity(client, pid) if e["outcome"] == "denied"]
    assert denied[0]["clientKind"] == "mcp" and denied[0]["clientLabel"] == "agent"
    assert denied[0]["metadata"] == {"code": "HUMAN_REQUIRED"}
    # reads are open to the agent
    assert client.get(f"{PROJECTS}/{pid}", headers=agent).status_code == 200


def test_trust_is_an_explicit_local_action(client: TestClient, project) -> None:
    pid = project["id"]
    r = client.put(f"{PROJECTS}/{pid}/trust", json={"trusted": True}, headers=WEB)
    assert r.status_code == 200 and r.json()["trusted"] is True
    r = client.put(f"{PROJECTS}/{pid}/trust", json={"trusted": False}, headers=CLI)
    assert r.status_code == 200 and r.json()["trusted"] is False


def test_doctor_is_public_and_leaks_no_paths(client: TestClient, settings) -> None:
    r = client.get("/api/v1/doctor")
    assert r.status_code == 200, r.text
    body = r.text
    for path in (settings.projects_root, settings.state_dir, settings.artifacts_dir):
        assert str(path) not in body
    names = {c["name"] for c in r.json()["checks"]}
    assert "bootstrap_secret" not in names
    assert {"database", "projects_root", "worker"} <= names


def test_validation_errors_do_not_echo_values(client: TestClient) -> None:
    secret_like = "PRIVATE-" + uuid.uuid4().hex
    r = client.post(PROJECTS, json={"rootRelativePath": 123, "displayName": secret_like * 50})
    assert_problem(r, 422, "VALIDATION_FAILED")
    assert secret_like not in r.text
