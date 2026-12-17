"""Unit tests for the HTTP client with ``httpx.MockTransport`` (no network, no server)."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable
from pathlib import Path

import httpx
import pytest

from latexws_client import (
    ApiError,
    ApiVersionMismatch,
    ConnectionFailed,
    DestinationExists,
    IntegrityError,
    LatexwsClient,
    ProjectAmbiguous,
    ProjectNotFound,
    RequestTimeout,
    WaitTimeout,
    normalize_base_url,
    versions_compatible,
)

PID = "11111111-1111-4111-8111-111111111111"
BID = "22222222-2222-4222-8222-222222222222"
AID = "33333333-3333-4333-8333-333333333333"
NOW = "2026-12-10T10:00:00Z"
HEALTH = {"status": "ok", "version": "0.2.0", "ready": True}
CLIENT_ID = "0f0e0d0c-0b0a-4908-8706-050403020100"


def problem(status: int, code: str, **extra: object) -> httpx.Response:
    body = {
        "type": f"urn:latexws:problem:{code.lower().replace('_', '-')}",
        "title": "t",
        "status": status,
        "detail": f"detail of {code}",
        "code": code,
        "requestId": "srv-req-1",
        "retryable": False,
        **extra,
    }
    return httpx.Response(status, json=body, headers={"content-type": "application/problem+json"})


def project_json(pid: str = PID, path: str = "thesis", name: str = "Thesis") -> dict:
    return {
        "id": pid,
        "rootRelativePath": path,
        "displayName": name,
        "trusted": True,
        "createdAt": NOW,
        "lastOpenedAt": NOW,
        "rootAvailable": True,
        "settings": {
            "rootTex": "main.tex",
            "engine": "pdflatex",
            "autoBuild": False,
            "autoSave": True,
            "debounceMs": 800,
            "timeoutSeconds": 120,
        },
    }


def build_json(status: str = "queued", **extra: object) -> dict:
    return {
        "id": BID,
        "projectId": PID,
        "rootTex": "main.tex",
        "engine": "pdflatex",
        "status": status,
        "trigger": "cli",
        "createdAt": NOW,
        **extra,
    }


class Recorder:
    """A MockTransport handler that records requests and dispatches by (method, path)."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.routes: dict[tuple[str, str], list[Callable[[httpx.Request], httpx.Response]]] = {}

    def on(self, method: str, path: str, *responses: Callable | httpx.Response | dict) -> None:
        wrapped = []
        for item in responses:
            if isinstance(item, dict):
                payload = item
                wrapped.append(lambda _r, payload=payload: httpx.Response(200, json=payload))
            elif isinstance(item, httpx.Response):
                wrapped.append(lambda _r, item=item: item)
            else:
                wrapped.append(item)
        self.routes[(method, "/api/v1" + path)] = wrapped

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        queue = self.routes.get((request.method, request.url.path))
        if queue is None:
            return problem(404, "NOT_FOUND")
        handler = queue.pop(0) if len(queue) > 1 else queue[0]
        return handler(request)

    def calls(self, method: str, path: str) -> list[httpx.Request]:
        return [r for r in self.requests if r.method == method and r.url.path == "/api/v1" + path]


@pytest.fixture
def rec() -> Recorder:
    r = Recorder()
    r.on("GET", "/health", HEALTH)
    return r


@pytest.fixture
def sleeps() -> list[float]:
    return []


@pytest.fixture
def make(rec: Recorder, sleeps: list[float]) -> Callable[..., LatexwsClient]:
    def _make(**kw: object) -> LatexwsClient:
        return LatexwsClient(
            "http://127.0.0.1:8080",
            transport=httpx.MockTransport(rec),
            sleep=sleeps.append,
            random_func=lambda: 1.0,
            **kw,  # type: ignore[arg-type]
        )

    return _make


# -- basics -----------------------------------------------------------------------------


def test_normalize_base_url() -> None:
    assert normalize_base_url("http://127.0.0.1:8080/") == "http://127.0.0.1:8080/api/v1"
    assert normalize_base_url("http://h:1/api/v1") == "http://h:1/api/v1"


def test_version_policy() -> None:
    assert versions_compatible("0.2.7")
    assert not versions_compatible("0.3.0")
    assert not versions_compatible("1.0.0")
    assert not versions_compatible("garbage")


def test_headers_request_id_and_cli_identity_without_credentials(
    rec: Recorder, make: Callable[..., LatexwsClient]
) -> None:
    rec.on("GET", "/projects", {"items": [], "nextCursor": None})
    client = make()
    client.list_projects()
    req = rec.calls("GET", "/projects")[0]
    assert "authorization" not in req.headers and "cookie" not in req.headers
    assert "origin" not in req.headers  # same-machine client: no Origin, no Sec-Fetch-*
    assert req.headers["x-latexws-client"] == "cli"
    assert "x-latexws-client-id" not in req.headers
    assert req.headers["x-request-id"].startswith("lws-")
    assert client.last_request_id == req.headers["x-request-id"]
    assert "client='cli'" in repr(client)


def test_mcp_identity_headers(rec: Recorder, make: Callable[..., LatexwsClient]) -> None:
    rec.on("GET", "/projects", {"items": [], "nextCursor": None})
    make(client_kind="mcp", client_label="claude", client_id=CLIENT_ID).list_projects()
    req = rec.calls("GET", "/projects")[0]
    assert req.headers["x-latexws-client"] == "mcp"
    assert req.headers["x-latexws-client-label"] == "claude"
    assert req.headers["x-latexws-client-id"] == CLIENT_ID


def test_unknown_client_kind_is_rejected() -> None:
    with pytest.raises(ValueError):
        LatexwsClient("http://127.0.0.1:8080", client_kind="admin")


def test_mutations_are_always_json(rec: Recorder, make: Callable[..., LatexwsClient]) -> None:
    pid2 = "66666666-6666-4666-8666-666666666666"
    rec.on("POST", f"/projects/{PID}/proposals/{pid2}/reject", httpx.Response(200, json=PROPOSAL))
    rec.on("PATCH", f"/projects/{PID}/settings", project_json())
    client = make()
    client.reject_proposal(PID, pid2)  # body-less POST still declares JSON
    client.update_project_settings(PID, engine="xelatex")
    for method, path in (
        ("POST", f"/projects/{PID}/proposals/{pid2}/reject"),
        ("PATCH", f"/projects/{PID}/settings"),
    ):
        assert rec.calls(method, path)[0].headers["content-type"] == "application/json"
    assert "content-type" not in rec.calls("GET", "/health")[0].headers


def test_health_has_no_credentials_and_503_body_is_returned(
    rec: Recorder, make: Callable[..., LatexwsClient]
) -> None:
    rec.on(
        "GET",
        "/health",
        httpx.Response(503, json={"status": "unavailable", "version": "0.2.0", "ready": False}),
    )
    health = make().health()
    assert health.ready is False
    assert "authorization" not in rec.calls("GET", "/health")[0].headers


def test_problem_json_becomes_typed_api_error(
    rec: Recorder, make: Callable[..., LatexwsClient]
) -> None:
    rec.on("GET", f"/projects/{PID}", problem(404, "PROJECT_NOT_FOUND", extra1="x"))
    with pytest.raises(ApiError) as info:
        make().get_project(PID)
    err = info.value
    assert (err.code, err.status, err.request_id, err.retryable) == (
        "PROJECT_NOT_FOUND",
        404,
        "srv-req-1",
        False,
    )
    assert err.detail == "detail of PROJECT_NOT_FOUND"
    assert err.extensions == {"extra1": "x"}
    assert err.is_not_found and not err.is_forbidden and not err.is_conflict


def test_non_problem_error_bodies_are_still_typed(
    rec: Recorder, make: Callable[..., LatexwsClient], sleeps: list[float]
) -> None:
    rec.on("GET", "/projects", httpx.Response(502, text="<html>bad gateway</html>"))
    with pytest.raises(ApiError) as info:
        make(max_retries=0).list_projects()
    assert info.value.code == "HTTP_502" and info.value.is_unavailable
    assert not sleeps


def test_412_carries_current_hash_and_is_not_retried(
    rec: Recorder, make: Callable[..., LatexwsClient], sleeps: list[float]
) -> None:
    rec.on(
        "PUT",
        f"/projects/{PID}/document",
        problem(412, "PRECONDITION_FAILED", currentHash="a" * 64),
    )
    with pytest.raises(ApiError) as info:
        make().put_document(PID, "main.tex", "x", if_match="b" * 64)
    assert info.value.status == 412 and info.value.current_hash == "a" * 64
    assert info.value.is_conflict
    assert len(rec.calls("PUT", f"/projects/{PID}/document")) == 1
    assert not sleeps


# -- retries ----------------------------------------------------------------------------


def test_get_retries_bounded_with_jitter(
    rec: Recorder, make: Callable[..., LatexwsClient], sleeps: list[float]
) -> None:
    rec.on("GET", "/projects", problem(503, "SERVICE_UNAVAILABLE", retryable=True))
    with pytest.raises(ApiError) as info:
        make(max_retries=2, backoff_base=0.25).list_projects()
    assert info.value.status == 503 and info.value.retryable
    assert len(rec.calls("GET", "/projects")) == 3  # 1 + 2 retries, then give up
    assert len(sleeps) == 2
    assert all(0 < s <= 4.0 for s in sleeps)
    assert sleeps[0] <= 0.25 and sleeps[1] <= 0.5  # exponential ceiling with jitter below it


def test_get_recovers_after_transient_failure(
    rec: Recorder, make: Callable[..., LatexwsClient], sleeps: list[float]
) -> None:
    rec.on(
        "GET",
        "/projects",
        problem(503, "SERVICE_UNAVAILABLE", retryable=True),
        {"items": [project_json()], "nextCursor": None},
    )
    assert make().list_projects().items[0].id == PID
    assert len(sleeps) == 1


def test_retry_after_header_is_honoured_and_capped(
    rec: Recorder, make: Callable[..., LatexwsClient], sleeps: list[float]
) -> None:
    resp = problem(429, "RATE_LIMITED", retryable=True)
    resp.headers["retry-after"] = "999"
    rec.on("GET", "/projects", resp, {"items": [], "nextCursor": None})
    make().list_projects()
    assert sleeps == [10.0]


def test_post_without_idempotency_key_is_never_retried(
    rec: Recorder, make: Callable[..., LatexwsClient], sleeps: list[float]
) -> None:
    rec.on("POST", "/projects", problem(503, "SERVICE_UNAVAILABLE", retryable=True))
    with pytest.raises(ApiError):
        make().create_project("paper")
    assert len(rec.calls("POST", "/projects")) == 1 and not sleeps


def test_start_build_has_idempotency_key_and_retries_with_the_same_one(
    rec: Recorder, make: Callable[..., LatexwsClient], sleeps: list[float]
) -> None:
    rec.on(
        "POST",
        f"/projects/{PID}/builds",
        problem(503, "SERVICE_UNAVAILABLE", retryable=True),
        httpx.Response(202, json=build_json()),
    )
    build = make().start_build(PID, saved_only=True, engine="xelatex")
    assert build.status == "queued"
    first, second = rec.calls("POST", f"/projects/{PID}/builds")
    assert first.headers["idempotency-key"] == second.headers["idempotency-key"]
    assert json.loads(second.content) == {"savedOnly": True, "engine": "xelatex"}
    assert len(sleeps) == 1


def test_transport_errors_map_to_typed_errors(sleeps: list[float]) -> None:
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    client = LatexwsClient(
        "http://127.0.0.1:1", transport=httpx.MockTransport(refuse), sleep=sleeps.append
    )
    with pytest.raises(ConnectionFailed) as info:
        client.health()
    assert info.value.code == "CONNECTION_FAILED" and info.value.status == 0
    assert info.value.is_unavailable and len(sleeps) == 2  # GET retried twice

    def slow(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    client = LatexwsClient(
        "http://127.0.0.1:1",
        transport=httpx.MockTransport(slow),
        sleep=sleeps.append,
        max_retries=0,
    )
    with pytest.raises(RequestTimeout) as slow_info:
        client.health()
    assert slow_info.value.is_timeout


# -- version check ----------------------------------------------------------------------


def test_version_checked_once_before_first_mutation_only(
    rec: Recorder, make: Callable[..., LatexwsClient]
) -> None:
    rec.on("GET", "/projects", {"items": [], "nextCursor": None})
    rec.on("PUT", f"/projects/{PID}/trust", project_json())
    client = make()
    client.list_projects()
    assert not rec.calls("GET", "/health")  # reads do not check
    client.set_project_trust(PID, True)
    client.set_project_trust(PID, False)
    assert len(rec.calls("GET", "/health")) == 1
    assert [r.method for r in rec.requests][:2] == ["GET", "GET"]  # list, then the health check


def test_incompatible_server_blocks_mutations(
    rec: Recorder, make: Callable[..., LatexwsClient]
) -> None:
    rec.on("GET", "/health", {"status": "ok", "version": "9.0.0", "ready": True})
    rec.on("PUT", f"/projects/{PID}/trust", project_json())
    with pytest.raises(ApiVersionMismatch) as info:
        make().set_project_trust(PID, True)
    assert info.value.code == "API_VERSION_MISMATCH"
    assert not rec.calls("PUT", f"/projects/{PID}/trust")


# -- documents and files ----------------------------------------------------------------


def test_put_document_preconditions(rec: Recorder, make: Callable[..., LatexwsClient]) -> None:
    result = {"path": "main.tex", "diskHash": "c" * 64, "eol": "LF", "bom": False, "created": False}
    rec.on("PUT", f"/projects/{PID}/document", httpx.Response(200, json=result))
    client = make()
    with pytest.raises(ValueError):
        client.put_document(PID, "main.tex", "x")
    with pytest.raises(ValueError):
        client.put_document(PID, "main.tex", "x", if_match="a" * 64, create=True)
    client.put_document(PID, "main.tex", "héllo", if_match="a" * 64)
    client.put_document(PID, "new.tex", "x", create=True, eol="CRLF")
    over, create = rec.calls("PUT", f"/projects/{PID}/document")
    assert over.headers["if-match"] == f'"{"a" * 64}"' and "if-none-match" not in over.headers
    assert create.headers["if-none-match"] == "*" and "if-match" not in create.headers
    assert json.loads(over.content) == {"path": "main.tex", "text": "héllo"}
    assert json.loads(create.content)["eol"] == "CRLF"


def test_paths_travel_in_query_and_body_not_in_the_url_path(
    rec: Recorder, make: Callable[..., LatexwsClient]
) -> None:
    rec.on(
        "GET",
        f"/projects/{PID}/document",
        {"path": "ünï/c.tex", "text": "t", "diskHash": "d" * 64, "eol": "LF", "bom": False},
    )
    rec.on("DELETE", f"/projects/{PID}/files", httpx.Response(204))
    client = make()
    assert client.get_document(PID, "ünï/c.tex").path == "ünï/c.tex"
    client.delete_file(PID, "a/../b.tex", expected_hash="e" * 64, confirm=True)
    get = rec.calls("GET", f"/projects/{PID}/document")[0]
    assert get.url.params["path"] == "ünï/c.tex"
    delete = rec.calls("DELETE", f"/projects/{PID}/files")[0]
    assert delete.url.params["path"] == "a/../b.tex"
    assert delete.url.params["confirm"] == "true" and delete.url.params["expectedHash"] == "e" * 64


def test_ids_cannot_escape_their_path_segment(
    rec: Recorder, make: Callable[..., LatexwsClient]
) -> None:
    rec.on("GET", f"/projects/{PID}%2F..%2Ftokens/builds/x", problem(404, "NOT_FOUND"))
    with pytest.raises(ApiError):
        make().get_build(f"{PID}/../tokens", "x")
    assert "%2F" in str(rec.requests[-1].url)


def test_upload_asset_and_directory_are_forms(
    rec: Recorder, make: Callable[..., LatexwsClient], tmp_path: Path
) -> None:
    entry = {
        "name": "a",
        "path": "fig/a",
        "kind": "asset",
        "size": 3,
        "modifiedAt": NOW,
        "textual": False,
    }
    rec.on("POST", f"/projects/{PID}/files", httpx.Response(201, json=entry))
    client = make()
    src = tmp_path / "pic.png"
    src.write_bytes(b"\x89PNG")
    client.upload_asset(PID, "fig/pic.png", src)
    client.create_directory(PID, "fig")
    up, mk = rec.calls("POST", f"/projects/{PID}/files")
    assert up.headers["content-type"].startswith("multipart/form-data") and b"\x89PNG" in up.content
    assert b'name="kind"' in up.content and b"asset" in up.content
    # the route only accepts multipart form data (form-urlencoded would be a 415)
    assert mk.headers["content-type"].startswith("multipart/form-data")
    assert b'name="kind"' in mk.content and b"directory" in mk.content


# -- project resolution -----------------------------------------------------------------


def test_resolve_project_by_uuid_alias_name_and_basename(
    rec: Recorder, make: Callable[..., LatexwsClient]
) -> None:
    other = "44444444-4444-4444-8444-444444444444"
    third = "55555555-5555-4555-8555-555555555555"
    rec.on("GET", f"/projects/{PID}", project_json())
    rec.on(
        "GET",
        "/projects",
        {
            "items": [
                project_json(PID, "thesis", "My Thesis"),
                project_json(other, "papers/Über", "Überschrift"),
                project_json(third, "a/notes", "Notes"),
            ],
            "nextCursor": None,
        },
    )
    client = make()
    assert client.resolve_project(PID).id == PID
    assert client.resolve_project("THESIS").id == PID  # alias = root path, case-insensitive
    assert client.resolve_project("my thesis").id == PID  # display name
    assert client.resolve_project("über").id == other  # directory name, Unicode-folded
    with pytest.raises(ProjectNotFound):
        client.resolve_project("nope")


def test_resolve_project_ambiguous(rec: Recorder, make: Callable[..., LatexwsClient]) -> None:
    other = "44444444-4444-4444-8444-444444444444"
    rec.on(
        "GET",
        "/projects",
        {
            "items": [
                project_json(PID, "a/paper", "Paper"),
                project_json(other, "b/paper", "Paper"),
            ],
            "nextCursor": None,
        },
    )
    with pytest.raises(ProjectAmbiguous) as info:
        make().resolve_project("paper")
    assert info.value.code == "PROJECT_AMBIGUOUS" and len(info.value.extensions["matches"]) == 2


# -- builds -----------------------------------------------------------------------------


def test_wait_for_build_polls_until_terminal_and_times_out(
    rec: Recorder, make: Callable[..., LatexwsClient], sleeps: list[float]
) -> None:
    path = f"/projects/{PID}/builds/{BID}"
    rec.on(
        "GET",
        path,
        build_json("queued"),
        build_json("running"),
        build_json("succeeded", artifactId=AID),
    )
    seen: list[str] = []
    done = make().wait_for_build(PID, BID, on_update=lambda b: seen.append(b.status))
    assert done.status == "succeeded" and seen == ["queued", "running", "succeeded"]
    assert len(sleeps) == 2

    rec.on("GET", path, build_json("running"))
    with pytest.raises(WaitTimeout):
        make().wait_for_build(PID, BID, timeout=0.0)


def test_follow_build_logs_pages_until_eof(
    rec: Recorder, make: Callable[..., LatexwsClient]
) -> None:
    def chunk(offset: int, nxt: int, text: str, eof: bool) -> dict:
        return {
            "buildId": BID,
            "offset": offset,
            "nextOffset": nxt,
            "text": text,
            "size": nxt,
            "eof": eof,
            "truncated": False,
        }

    rec.on(
        "GET",
        f"/projects/{PID}/builds/{BID}/logs",
        lambda r: (
            httpx.Response(200, json=chunk(0, 3, "abc", False))
            if r.url.params["offset"] == "0"
            else httpx.Response(200, json=chunk(3, 3, "", False))
            if not getattr(rec, "ready", False)
            else httpx.Response(200, json=chunk(3, 5, "dé", True))
        ),
    )
    iterator = make().follow_build_logs(PID, BID)
    assert next(iterator).text == "abc"
    rec.ready = True  # type: ignore[attr-defined]
    assert next(iterator).text == "dé"
    with pytest.raises(StopIteration):
        next(iterator)


# -- downloads --------------------------------------------------------------------------


def pdf_response(data: bytes, *, etag: str | None = None) -> httpx.Response:
    digest = etag or hashlib.sha256(data).hexdigest()
    return httpx.Response(
        200, content=data, headers={"etag": f'"{digest}"', "content-type": "application/pdf"}
    )


def test_download_streams_to_file_verifies_and_never_overwrites(
    rec: Recorder, make: Callable[..., LatexwsClient], tmp_path: Path
) -> None:
    data = b"%PDF-1.7\n" + b"x" * 200_000
    rec.on("GET", f"/projects/{PID}/artifacts/{AID}/pdf", pdf_response(data))
    client = make()
    seen: list[int] = []
    target = tmp_path / "thesis ü.pdf"
    result = client.download_pdf(PID, AID, target, on_progress=lambda n, _t: seen.append(n))
    assert target.read_bytes() == data and result.bytes == len(data)
    assert result.sha256 == hashlib.sha256(data).hexdigest() and seen[-1] == len(data)
    assert (
        rec.calls("GET", f"/projects/{PID}/artifacts/{AID}/pdf")[0].url.params["download"] == "true"
    )
    with pytest.raises(DestinationExists):
        client.download_pdf(PID, AID, target)
    assert target.read_bytes() == data
    client.download_pdf(PID, AID, target, overwrite=True)
    assert sorted(p.name for p in tmp_path.iterdir()) == ["thesis ü.pdf"]  # no .part leftovers


def test_download_rejects_corrupt_bytes_and_cleans_up(
    rec: Recorder, make: Callable[..., LatexwsClient], tmp_path: Path
) -> None:
    rec.on("GET", f"/projects/{PID}/artifacts/{AID}/pdf", pdf_response(b"%PDF-bad", etag="0" * 64))
    target = tmp_path / "out.pdf"
    with pytest.raises(IntegrityError):
        make().download_pdf(PID, AID, target)
    assert list(tmp_path.iterdir()) == []


def test_download_error_status_is_an_api_error(
    rec: Recorder, make: Callable[..., LatexwsClient], tmp_path: Path
) -> None:
    rec.on("GET", f"/projects/{PID}/artifacts/{AID}/pdf", problem(404, "ARTIFACT_NOT_FOUND"))
    with pytest.raises(ApiError) as info:
        make().download_pdf(PID, AID, tmp_path / "o.pdf")
    assert info.value.code == "ARTIFACT_NOT_FOUND" and list(tmp_path.iterdir()) == []


# -- sync and settings ------------------------------------------------------------------


def test_sync_union_results(rec: Recorder, make: Callable[..., LatexwsClient]) -> None:
    path = f"/projects/{PID}/artifacts/{AID}/sync"
    rec.on(
        "POST",
        path,
        {
            "kind": "boxes",
            "artifactId": AID,
            "boxes": [{"page": 1, "x": 1.0, "y": 2.0, "width": 3.0, "height": 4.0}],
        },
        {
            "kind": "locations",
            "artifactId": AID,
            "locations": [
                {"path": "main.tex", "position": {"line": 3, "character": 0}, "diskHash": "f" * 64}
            ],
        },
    )
    client = make()
    boxes = client.sync_forward(PID, AID, path="main.tex", line=1, character=0, disk_hash="f" * 64)
    assert boxes.kind == "boxes" and boxes.boxes[0].width == 3.0
    locations = client.sync_inverse(PID, AID, page=1, x=1, y=2)
    assert locations.kind == "locations" and locations.locations[0].position.line == 3
    forward_body = json.loads(rec.calls("POST", path)[0].content)
    assert forward_body["direction"] == "forward" and forward_body["diskHash"] == "f" * 64


def test_settings_patch_sends_only_given_keys(
    rec: Recorder, make: Callable[..., LatexwsClient]
) -> None:
    rec.on("PATCH", f"/projects/{PID}/settings", project_json())
    make().update_project_settings(PID, engine="xelatex", root_tex=None)
    body = json.loads(rec.calls("PATCH", f"/projects/{PID}/settings")[0].content)
    assert body == {"engine": "xelatex", "rootTex": None}


# -- git, proposals, bibliography ---------------------------------------------------------------

STATUS = {"repository": True, "branch": "main", "statusToken": "a" * 64, "canCommit": True}
PROPOSAL = {
    "id": "66666666-6666-4666-8666-666666666666",
    "projectId": PID,
    "path": "main.tex",
    "baseHash": "b" * 64,
    "digest": "c" * 64,
    "status": "pending",
    "proposerKind": "mcp",
    "proposerLabel": "agent",
    "additions": 1,
    "deletions": 0,
    "createdAt": NOW,
    "expiresAt": NOW,
    "unifiedDiff": "--- a/main.tex\n+++ b/main.tex\n",
}


def test_git_methods(rec: Recorder, make: Callable[..., LatexwsClient]) -> None:
    base = f"/projects/{PID}/git"
    commit = {
        "hash": "d" * 40,
        "shortHash": "ddddddd",
        "authorName": "Ada",
        "authorEmail": "a@b.c",
        "authoredAt": NOW,
        "subject": "s",
        "parents": [],
    }
    rec.on("GET", f"{base}/status", STATUS)
    rec.on("GET", f"{base}/diff", {"path": "main.tex", "staged": True, "text": "+x\n"})
    rec.on("GET", f"{base}/log", {"items": [commit]})
    rec.on("POST", f"{base}/init", STATUS)
    rec.on("POST", f"{base}/stage", STATUS)
    rec.on("POST", f"{base}/unstage", STATUS)
    rec.on("POST", f"{base}/commit", {"commit": commit, "status": STATUS})
    rec.on("PUT", "/git/identity", {"identity": {"name": "Ada", "email": "a@b.c"}})
    client = make()
    assert client.git_status(PID).status_token == "a" * 64
    assert client.git_diff(PID, "main.tex", staged=True).staged is True
    assert rec.calls("GET", f"{base}/diff")[0].url.params["staged"] == "true"
    assert client.git_log(PID, limit=5).items[0].short_hash == "ddddddd"
    client.git_init(PID)
    client.git_stage(PID, ["main.tex"])
    client.git_unstage(PID, ["main.tex"], expected_status_token="a" * 64)
    assert json.loads(rec.calls("POST", f"{base}/unstage")[0].content) == {
        "paths": ["main.tex"],
        "expectedStatusToken": "a" * 64,
    }
    result = client.git_commit(
        PID,
        "msg",
        expected_status_token="a" * 64,
        identity=("Ada", "a@b.c"),
        remember_identity=True,
    )
    assert result.commit.subject == "s"
    assert json.loads(rec.calls("POST", f"{base}/commit")[0].content) == {
        "message": "msg",
        "expectedStatusToken": "a" * 64,
        "identity": {"name": "Ada", "email": "a@b.c"},
        "rememberIdentity": True,
    }
    assert client.set_git_identity(("Ada", "a@b.c")).identity is not None


def test_proposal_methods(rec: Recorder, make: Callable[..., LatexwsClient]) -> None:
    base = f"/projects/{PID}/proposals"
    pid = PROPOSAL["id"]
    rec.on("POST", base, httpx.Response(201, json=PROPOSAL))
    rec.on("GET", base, {"items": [PROPOSAL], "nextCursor": None})
    rec.on("GET", f"{base}/{pid}", PROPOSAL)
    rec.on("POST", f"{base}/{pid}/approve", {**PROPOSAL, "status": "approved"})
    rec.on("POST", f"{base}/{pid}/reject", {**PROPOSAL, "status": "rejected"})
    rec.on("POST", f"{base}/{pid}/apply", {**PROPOSAL, "status": "applied"})
    client = make()
    created = client.create_proposal(PID, path="main.tex", base_hash="b" * 64, unified_diff="d")
    assert created.digest == "c" * 64
    assert rec.calls("POST", base)[0].headers["idempotency-key"].startswith("cli-")
    assert client.list_proposals(PID, status="pending").items[0].id == pid
    assert rec.calls("GET", base)[0].url.params["status"] == "pending"
    assert client.get_proposal(PID, pid).unified_diff
    approved = client.approve_proposal(PID, pid, digest="c" * 64, base_hash="b" * 64)
    assert approved.status == "approved"
    assert json.loads(rec.calls("POST", f"{base}/{pid}/approve")[0].content) == {
        "digest": "c" * 64,
        "baseHash": "b" * 64,
    }
    assert client.reject_proposal(PID, pid).status == "rejected"
    assert client.apply_proposal(PID, pid, digest="c" * 64).status == "applied"


def test_bibliography_and_activity(rec: Recorder, make: Callable[..., LatexwsClient]) -> None:
    rec.on(
        "GET",
        f"/projects/{PID}/bibliography",
        {"entries": [], "warnings": [], "files": [], "total": 0, "nextCursor": None},
    )
    rec.on("GET", f"/projects/{PID}/activity", {"items": [], "nextCursor": None})
    client = make()
    assert client.get_bibliography(PID, query="knuth", limit=10).total == 0
    params = rec.calls("GET", f"/projects/{PID}/bibliography")[0].url.params
    assert params["query"] == "knuth" and params["limit"] == "10"
    assert client.list_activity(PID).items == []


def test_library_read_methods(rec: Recorder, make: Callable[..., LatexwsClient]) -> None:
    RID = "55555555-5555-4555-8555-555555555555"
    ref = {
        "id": RID,
        "citekey": "knuth1984",
        "entryType": "book",
        "fields": [{"name": "year", "value": "1984"}],
        "doi": None,
        "author": "Knuth",
        "title": "TeX",
        "year": "1984",
        "projectCount": 1,
        "createdAt": NOW,
        "updatedAt": NOW,
    }
    rec.on("GET", "/library/references", {"items": [ref], "total": 1, "nextCursor": None})
    rec.on(
        "GET", f"/library/references/{RID}", {**ref, "projects": [{"id": PID, "displayName": "p"}]}
    )
    rec.on("GET", "/library/export", httpx.Response(200, text="@book{knuth1984,\n}\n"))
    rec.on(
        "GET",
        f"/projects/{PID}/library-file",
        {
            "path": "pliego.bib",
            "state": "synced",
            "stale": False,
            "referenceCount": 1,
            "loaded": True,
            "rootTex": "main.tex",
        },
    )
    client = make()
    page = client.list_references(query="knuth", project_id=PID, limit=5)
    assert page.items[0].citekey == "knuth1984" and page.items[0].project_count == 1
    params = rec.calls("GET", "/library/references")[0].url.params
    assert params["query"] == "knuth" and params["projectId"] == PID and params["limit"] == "5"
    assert client.get_reference(RID).projects[0].display_name == "p"
    assert client.export_library(reference_ids=[RID, PID]).startswith("@book{knuth1984")
    assert rec.calls("GET", "/library/export")[0].url.params["ids"] == f"{RID},{PID}"
    assert client.get_library_file(PID).state == "synced"


def test_workspace_filters_batches_and_projects_root(
    rec: Recorder, make: Callable[..., LatexwsClient]
) -> None:
    WS = "44444444-4444-4444-8444-444444444444"
    member = {**project_json(), "workspaceId": WS}
    rec.on("GET", "/projects", {"items": [member], "nextCursor": None})
    rec.on("POST", "/projects", httpx.Response(201, json=member))
    rec.on("POST", "/projects/batch/workspace", {"items": [member]})
    rec.on("POST", "/projects/batch/lifecycle", {"items": [member]})
    rec.on(
        "GET",
        "/projects-root/directories",
        {"parent": "", "items": [{"name": "a", "relativePath": "a", "projectId": None}]},
    )
    client = make()

    page = client.list_projects(status="active", workspace="none")
    assert page.items[0].workspace_id == WS
    params = rec.calls("GET", "/projects")[0].url.params
    assert params["status"] == "active" and params["workspace"] == "none"

    assert client.create_project("paper", workspace_id=WS).workspace_id == WS
    assert json.loads(rec.calls("POST", "/projects")[0].content)["workspaceId"] == WS

    assert client.set_projects_workspace([PID], None)[0].id == PID
    sent = json.loads(rec.calls("POST", "/projects/batch/workspace")[0].content)
    assert sent == {"projectIds": [PID], "workspaceId": None}

    client.set_projects_lifecycle([PID], change="trash", value=True)
    sent = json.loads(rec.calls("POST", "/projects/batch/lifecycle")[0].content)
    assert sent == {"projectIds": [PID], "change": "trash", "value": True}

    assert client.list_projects_root_directories().items[0].relative_path == "a"
