from __future__ import annotations

import json
import logging

from api_helpers import CLI, REPO_ROOT, assert_problem
from fastapi import APIRouter
from fastapi.testclient import TestClient

from latex_api.infrastructure.logging import JsonFormatter, redact_text
from latex_api.main import create_app


def test_health_public_minimal(client: TestClient) -> None:
    r = client.get("/api/v1/health")
    assert r.status_code == 200
    assert r.json() == {"status": "ok", "version": "0.2.0", "ready": True}
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["cache-control"] == "no-store"


def test_request_id_propagation(client: TestClient) -> None:
    r = client.get("/api/v1/health", headers={"X-Request-Id": "abc-123"})
    assert r.headers["x-request-id"] == "abc-123"
    r = client.get("/api/v1/health", headers={"X-Request-Id": "bad id\twith junk"})
    assert r.headers["x-request-id"] != "bad id\twith junk"
    assert len(r.headers["x-request-id"]) == 36


def test_doctor_is_public_and_hides_paths(client: TestClient, tmp_path, settings) -> None:
    r = client.get("/api/v1/doctor")  # no identity headers at all
    assert r.status_code == 200
    checks = {c["name"]: c for c in r.json()["checks"]}
    assert checks["database"]["status"] == "ok"
    assert checks["projects_root"]["status"] == "ok"
    assert checks["state_dir"]["status"] == "ok"
    assert checks["worker"]["status"] == "unknown"
    assert str(tmp_path) not in r.text
    for directory in (
        settings.projects_root,
        settings.state_dir,
        settings.artifacts_dir,
        settings.requests_dir,
        settings.results_dir,
    ):
        assert str(directory) not in r.text


def test_doctor_reads_worker_heartbeat(client: TestClient, settings) -> None:
    from datetime import UTC, datetime

    hb_dir = settings.results_dir / "_worker"
    hb_dir.mkdir(parents=True)
    (hb_dir / "heartbeat.json").write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "workerVersion": "0.2.0",
                "pid": 1,
                "startedAt": datetime.now(UTC).isoformat(),
                "updatedAt": datetime.now(UTC).isoformat(),
                "seq": 3,
                "state": "idle",
                "toolchain": {"latexmk": "4.86", "biber": None},
            }
        )
    )
    checks = {c["name"]: c for c in client.get("/api/v1/doctor").json()["checks"]}
    assert checks["worker"]["status"] == "ok"
    assert checks["toolchain"]["status"] == "warn"
    assert "biber=missing" in checks["toolchain"]["detail"]


def test_doctor_reports_missing_workspace(client, settings) -> None:
    settings.projects_root.rmdir()
    r = client.get("/api/v1/doctor").json()
    assert r["status"] == "error"
    assert {c["name"]: c["status"] for c in r["checks"]}["projects_root"] == "error"


def test_unknown_route_and_method_are_problems(client: TestClient) -> None:
    assert_problem(client.get("/api/v1/nope"), 404, "NOT_FOUND")
    json_headers = {"Content-Type": "application/json"}
    assert_problem(client.put("/api/v1/health", headers=json_headers), 405, "METHOD_NOT_ALLOWED")


def test_mutations_require_json_content_type(client: TestClient) -> None:
    assert_problem(client.post("/api/v1/projects", headers=CLI), 415, "UNSUPPORTED_MEDIA_TYPE")


def test_malformed_json_is_problem(client: TestClient) -> None:
    r = client.post(
        "/api/v1/projects",
        content=b"{not json",
        headers={**CLI, "content-type": "application/json"},
    )
    assert_problem(r, 422, "VALIDATION_FAILED")


def test_body_too_large(client: TestClient, settings) -> None:
    big = b"x" * (settings.max_body_bytes + 1)
    r = client.post(
        "/api/v1/projects", content=big, headers={**CLI, "content-type": "application/json"}
    )
    assert_problem(r, 413, "PAYLOAD_TOO_LARGE")


def test_unhandled_exception_is_opaque_500(settings, caplog) -> None:
    app = create_app(settings)
    router = APIRouter()

    @router.get("/api/v1/_boom")
    def boom() -> None:
        raise RuntimeError("secret detail /etc/passwd")

    app.include_router(router)
    with TestClient(app, raise_server_exceptions=False) as c:
        r = c.get("/api/v1/_boom")
    body = assert_problem(r, 500, "INTERNAL_ERROR")
    assert "secret detail" not in r.text and "RuntimeError" not in r.text
    assert body["detail"] == "Internal server error"


def test_redaction() -> None:
    text = (
        "Authorization: Bearer lws_abcdefghijklmnop cookie latexws_session=lwss_zzzzzzzzzz; "
        "token=abc123 x-csrf-token: qwerty"
    )
    out = redact_text(text)
    for leaked in ("lws_abcdefghijklmnop", "lwss_zzzzzzzzzz", "abc123", "qwerty"):
        assert leaked not in out
    record = logging.LogRecord(
        "t", logging.INFO, __file__, 1, "login %s", ("lws_secretvalue123",), None
    )
    record.token = "plain"
    record.headers = {"Authorization": "Bearer x", "accept": "json"}
    line = json.loads(JsonFormatter().format(record))
    assert "lws_secretvalue123" not in line["msg"]
    assert line["token"] == "[REDACTED]"
    assert line["headers"]["Authorization"] == "[REDACTED]" and line["headers"]["accept"] == "json"


def test_access_log_has_no_query_string(client: TestClient, caplog) -> None:
    with caplog.at_level(logging.INFO, logger="latex_api.access"):
        client.get("/api/v1/health?token=lws_shouldnotappear")
    assert caplog.records
    assert all(
        "lws_shouldnotappear" not in json.dumps(r.__dict__, default=str) for r in caplog.records
    )


def test_openapi_operation_ids_and_committed_file() -> None:
    from latex_api.openapi import build_schema

    schema = build_schema()
    ops = {op["operationId"] for path in schema["paths"].values() for op in path.values()}
    assert {
        "getHealth",
        "getDoctor",
        "listProjectsRootDirectories",
        "listProjects",
        "createProject",
        "getProject",
        "updateProjectSettings",
        "setProjectTrust",
        "deleteProject",
    } <= ops  # later milestones add operations; they assert their own ids
    assert not {"bootstrapAdminToken", "createSession", "createToken", "listTokens"} & ops
    assert not [p for p in schema["paths"] if p.startswith(("/api/v1/auth", "/api/v1/tokens"))]
    assert "HTTPValidationError" not in schema["components"]["schemas"]
    committed = REPO_ROOT / "packages" / "api-client" / "openapi.json"
    assert json.loads(committed.read_text()) == schema, (
        "OpenAPI drift: run `uv run python -m latex_api.openapi > packages/api-client/openapi.json`"
    )
