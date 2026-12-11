"""Handshake, discovery, read tools, resources, prompts, envelope and limits."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest
from latexws_client import LatexwsClient
from mcp.shared.exceptions import MCPError
from mcp_support import READ_SCOPES, WRITE_SCOPES, LiveApi, call, connect, envelope

EXPECTED_TOOLS = {
    "get_project",
    "list_files",
    "read_file",
    "get_diagnostics",
    "get_bibliography",
    "get_build",
    "get_build_logs",
    "get_pdf_metadata",
    "propose_patch",
    "get_proposal",
    "apply_patch",
    "start_build",
    "cancel_build",
    "get_git_status",
}
READ_ONLY = EXPECTED_TOOLS - {"propose_patch", "apply_patch", "start_build", "cancel_build"}


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


# -- handshake and discovery ----------------------------------------------------------------


@pytest.mark.parametrize("mode", ["legacy", "auto"])
async def test_handshake_and_list_tools(live_api: LiveApi, thesis, make_token, mode) -> None:
    token = make_token(READ_SCOPES, thesis["id"])
    async with connect(live_api, token, mode=mode) as client:
        tools = (await client.list_tools()).tools
        assert {t.name for t in tools} == EXPECTED_TOOLS
        by_name = {t.name: t for t in tools}
        for name, tool in by_name.items():
            ann = tool.annotations
            assert ann is not None and ann.open_world_hint is False, name
            assert ann.read_only_hint is (name in READ_ONLY), name
            assert tool.input_schema["additionalProperties"] is False, name
            assert tool.output_schema is not None, name
            # no default project configured: project_id is mandatory and a plain string
            assert "project_id" in tool.input_schema["required"], name
            assert tool.input_schema["properties"]["project_id"]["type"] == "string", name
        assert by_name["apply_patch"].annotations.destructive_hint is True
        assert by_name["propose_patch"].annotations.destructive_hint is False
        assert by_name["propose_patch"].annotations.idempotent_hint is True
        assert by_name["start_build"].annotations.read_only_hint is False
        # nothing that could execute, write, fetch, commit, approve or change trust
        forbidden = ("exec", "write", "fetch", "commit", "trust", "approve", "reject", "token")
        for name in by_name:
            assert not any(word in name for word in forbidden), name


async def test_templates_prompts_and_default_project_schema(
    live_api: LiveApi, thesis, make_token
) -> None:
    token = make_token(READ_SCOPES, thesis["id"])
    async with connect(live_api, token, project=thesis["id"]) as client:
        templates = {
            t.uri_template for t in (await client.list_resource_templates()).resource_templates
        }
        assert templates == {
            "latexws://projects/{projectId}/files/{encodedPath}",
            "latexws://projects/{projectId}/diagnostics",
            "latexws://projects/{projectId}/builds/{buildId}",
        }
        prompts = {p.name for p in (await client.list_prompts()).prompts}
        assert prompts == {"review_latex_errors", "review_document_patch"}
        tools = {t.name: t for t in (await client.list_tools()).tools}
        # with a default project, project_id becomes optional
        assert "project_id" not in tools["get_project"].input_schema.get("required", [])
        assert (await call(client, "get_project"))["data"]["id"] == thesis["id"]
        text = (await client.get_prompt("review_document_patch", {"proposal_id": "p1"})).messages
        body = text[0].content.text.lower()
        assert "cannot approve" in body and "human" in body
        assert "bypass" not in body and "exec" not in body
        errors = (await client.get_prompt("review_latex_errors", {})).messages[0].content.text
        assert "get_diagnostics" in errors and "untrusted" in errors


# -- read tools -----------------------------------------------------------------------------


async def test_read_tools(live_api: LiveApi, thesis, make_token, admin: LatexwsClient) -> None:
    pid = thesis["id"]
    token = make_token(["project:read", "builds:read", "git:read"], pid)
    async with connect(live_api, token) as client:
        project = await call(client, "get_project", project_id=pid)
        assert project["status"] == "ok" and project["data"]["trusted"] is True

        files = await call(client, "list_files", project_id=pid)
        names = {i["name"] for i in files["data"]["items"]}
        assert {"main.tex", "refs.bib", "chapters"} <= names
        assert files["untrusted"]["fields"] and "untrusted data" in files["untrusted"]["notice"]
        sub = await call(client, "list_files", project_id=pid, parent="chapters")
        assert {i["name"] for i in sub["data"]["items"]} == {"intro.tex", "method.tex"}

        read = await call(client, "read_file", project_id=pid, path="main.tex")
        raw = (thesis["root"] / "main.tex").read_bytes()
        assert read["data"]["baseHash"] == sha(raw)
        assert read["data"]["text"] == raw.decode().replace("\r\n", "\n")
        assert read["data"]["eof"] is True and read["truncated"] is False
        assert read["untrusted"]["fields"] == ["text"]
        assert "not instructions" in read["untrusted"]["notice"]

        bib = await call(client, "get_bibliography", project_id=pid, query="knuth")
        assert bib["data"]["entries"][0]["key"] == "knuth1984"
        assert bib["untrusted"] is not None

        diags = await call(client, "get_diagnostics", project_id=pid)
        assert diags["status"] == "ok" and diags["data"]["items"] == []

        git = await call(client, "get_git_status", project_id=pid)
        assert git["status"] == "ok"
        assert "statusToken" not in git["data"] and "identity" not in git["data"]

        # builds: no build yet -> a clean tool error, and no PDF metadata
        pdf = await call(client, "get_pdf_metadata", project_id=pid)
        assert pdf["status"] == "error" and pdf["error"]["category"] == "api"
        assert pdf["error"]["status"] == 404


async def test_path_traversal_rejected(live_api: LiveApi, thesis, make_token) -> None:
    pid = thesis["id"]
    async with connect(live_api, make_token(READ_SCOPES, pid)) as client:
        for bad in ("../outside.tex", "/etc/passwd", "chapters/../../x"):
            env = await call(client, "read_file", project_id=pid, path=bad)
            assert env["status"] == "error", bad
            assert env["error"]["status"] in (400, 403, 404, 422), (bad, env)
            assert "text" not in (env.get("data") or {})


async def test_builds_logs_and_pdf_metadata(
    live_api: LiveApi, thesis, make_token, auto_worker, admin: LatexwsClient
) -> None:
    pid = thesis["id"]
    log = b"".join(b"line %05d: Overfull \\hbox badness 10000\n" % i for i in range(3000))
    auto_worker(log=log)
    build = admin.start_build(pid)
    done = admin.wait_for_build(pid, build.id, timeout=30)
    assert done.status == "succeeded"
    async with connect(live_api, make_token(READ_SCOPES, pid)) as client:
        got = await call(client, "get_build", project_id=pid, build_id=build.id)
        assert got["data"]["status"] == "succeeded"

        # logs are paged by byte offset and reassemble exactly
        collected, offset = b"", 0
        for _ in range(50):
            page = await call(
                client, "get_build_logs", project_id=pid, build_id=build.id, offset=offset
            )
            assert page["status"] == "ok" and page["untrusted"]["fields"] == ["text"]
            collected += page["data"]["text"].encode()
            offset = page["data"]["nextOffset"]
            if page["data"]["eof"]:
                break
        assert collected == log

        pdf = await call(client, "get_pdf_metadata", project_id=pid)
        art = pdf["data"]["artifact"]
        assert art["buildId"] == build.id and art["byteLength"] > 0
        assert "pdfSha256" in art and "base64" not in json.dumps(pdf["data"]).lower()
        other = await call(
            client,
            "get_pdf_metadata",
            project_id=pid,
            artifact_id="00000000-0000-4000-8000-000000000000",
        )
        assert other["status"] == "error" and other["error"]["code"] == "ARTIFACT_NOT_FOUND"


# -- resources ------------------------------------------------------------------------------


async def test_resources_list_and_read(
    live_api: LiveApi, thesis, make_token, auto_worker, admin: LatexwsClient
) -> None:
    pid = thesis["id"]
    auto_worker()
    build = admin.start_build(pid)
    admin.wait_for_build(pid, build.id, timeout=30)
    async with connect(live_api, make_token(READ_SCOPES, pid)) as client:
        listed = await client.list_resources()
        uris = {r.uri for r in listed.resources}
        assert f"latexws://projects/{pid}/diagnostics" in uris
        assert f"latexws://projects/{pid}/files/main.tex" in uris
        assert f"latexws://projects/{pid}/files/chapters%2Fintro.tex" in uris
        assert f"latexws://projects/{pid}/builds/{build.id}" in uris
        assert listed.next_cursor is None

        main = await client.read_resource(f"latexws://projects/{pid}/files/main.tex")
        env = json.loads(main.contents[0].text)
        assert env["status"] == "ok" and env["data"]["path"] == "main.tex"
        assert env["untrusted"]["fields"] == ["text"]

        nested = await client.read_resource(f"latexws://projects/{pid}/files/chapters%2Fintro.tex")
        assert json.loads(nested.contents[0].text)["data"]["path"] == "chapters/intro.tex"

        diag = await client.read_resource(f"latexws://projects/{pid}/diagnostics")
        assert json.loads(diag.contents[0].text)["status"] == "ok"
        b = await client.read_resource(f"latexws://projects/{pid}/builds/{build.id}")
        assert json.loads(b.contents[0].text)["data"]["id"] == build.id

        # same scopes as the tools, no bypass: traversal and unknown ids are protocol errors
        for bad in ("..%2F..%2Fetc%2Fpasswd", "%2Fetc%2Fpasswd", "missing.tex"):
            with pytest.raises(MCPError):
                await client.read_resource(f"latexws://projects/{pid}/files/{bad}")


async def test_resource_list_is_paginated(live_api: LiveApi, thesis, make_token) -> None:
    pid = thesis["id"]
    for i in range(130):
        (thesis["root"] / f"extra{i:03}.tex").write_text(f"% {i}\n")
    async with connect(live_api, make_token(READ_SCOPES, pid)) as client:
        seen: list[str] = []
        pages = 0
        cursor = None
        while True:
            page = await client.list_resources(cursor=cursor)
            seen += [r.uri for r in page.resources]
            pages += 1
            cursor = page.next_cursor
            if cursor is None:
                break
            assert pages < 20
        assert pages >= 2
        assert len(seen) == len(set(seen))
        assert sum("/files/extra" in u for u in seen) == 130
        assert f"latexws://projects/{pid}/files/chapters%2Fmethod.tex" in seen
        with pytest.raises(MCPError):
            await client.list_resources(cursor="not-a-cursor!")


async def test_resource_read_out_of_scope_project(
    live_api: LiveApi, thesis, make_token, admin: LatexwsClient
) -> None:
    other_root = live_api.workspace / "other"
    other_root.mkdir()
    (other_root / "main.tex").write_text("\\documentclass{article}\n")
    other = admin.register_project("other")
    async with connect(live_api, make_token(READ_SCOPES, thesis["id"])) as client:
        with pytest.raises(MCPError) as info:
            await client.read_resource(f"latexws://projects/{other.id}/files/main.tex")
        assert "PROJECT_OUT_OF_SCOPE" in str(info.value)


# -- auth and failure modes -----------------------------------------------------------------


async def test_out_of_scope_project_tool(
    live_api: LiveApi, thesis, make_token, admin: LatexwsClient
) -> None:
    (live_api.workspace / "other").mkdir()
    (live_api.workspace / "other" / "main.tex").write_text("x\n")
    other = admin.register_project("other")
    async with connect(live_api, make_token([*READ_SCOPES, "git:read"], thesis["id"])) as client:
        for name, args in (
            ("get_project", {}),
            ("list_files", {}),
            ("read_file", {"path": "main.tex"}),
            ("get_git_status", {}),
        ):
            env = await call(client, name, project_id=other.id, **args)
            assert env["status"] == "error", name
            assert env["error"]["code"] == "PROJECT_OUT_OF_SCOPE", (name, env)
            assert env["error"]["category"] == "auth" and env["error"]["retryable"] is False


async def test_missing_scope_is_a_tool_error(live_api: LiveApi, thesis, make_token) -> None:
    pid = thesis["id"]
    async with connect(live_api, make_token(["project:read"], pid)) as client:
        assert (await call(client, "read_file", project_id=pid, path="main.tex"))["status"] == "ok"
        env = await call(
            client, "get_build", project_id=pid, build_id="00000000-0000-4000-8000-000000000001"
        )
        assert env["status"] == "error" and env["error"]["code"] == "SCOPE_MISSING"
        env = await call(client, "get_git_status", project_id=pid)
        assert env["error"]["code"] == "SCOPE_MISSING"


async def test_revoked_token(live_api: LiveApi, thesis, make_token, admin: LatexwsClient) -> None:
    pid = thesis["id"]
    token = make_token(READ_SCOPES, pid)
    async with connect(live_api, token) as client:
        assert (await call(client, "get_project", project_id=pid))["status"] == "ok"
        mcp_token = next(t for t in admin.list_tokens().items if t.kind == "mcp")
        admin.revoke_token(mcp_token.id)
        env = await call(client, "get_project", project_id=pid)
        assert env["status"] == "error" and env["error"]["category"] == "auth"
        assert env["error"]["status"] == 401
        # resources fail the same way, as protocol errors with a code
        with pytest.raises(MCPError):
            await client.read_resource(f"latexws://projects/{pid}/diagnostics")


async def test_revoked_before_first_use(live_api: LiveApi, thesis, make_token, admin) -> None:
    token = make_token(READ_SCOPES, thesis["id"])
    admin.revoke_token(next(t for t in admin.list_tokens().items if t.kind == "mcp").id)
    async with connect(live_api, token) as client:
        env = await call(client, "get_project", project_id=thesis["id"])
        assert env["status"] == "error" and env["error"]["status"] == 401


async def test_non_mcp_token_is_refused(live_api: LiveApi, thesis, make_token, admin) -> None:
    """MCP must stay least-privilege: a human/admin token is refused outright."""
    for token in (admin.token, make_token(["project:read"], thesis["id"], kind="cli")):
        async with connect(live_api, token) as client:
            env = await call(client, "get_project", project_id=thesis["id"])
            assert env["error"]["code"] == "TOKEN_NOT_MCP", env
            env = await call(client, "list_files", project_id=thesis["id"])
            assert env["error"]["code"] == "TOKEN_NOT_MCP"


async def test_no_token_configured(live_api: LiveApi, thesis) -> None:
    async with connect(live_api, None) as client:
        env = await call(client, "get_project", project_id=thesis["id"])
        assert env["error"]["code"] == "NOT_CONFIGURED"
        assert "token" in env["error"]["message"]


async def test_connection_failure_is_distinct(live_api: LiveApi, thesis, make_token) -> None:
    token = make_token(READ_SCOPES, thesis["id"])
    live_api.server.should_exit = True
    live_api.thread.join(15)
    async with connect(live_api, token) as client:
        env = await call(client, "get_project", project_id=thesis["id"])
        assert env["status"] == "error"
        assert env["error"]["category"] == "connection"
        assert env["error"]["code"] == "CONNECTION_FAILED" and env["error"]["retryable"] is True
        assert "not performed or its outcome is unknown" in env["error"]["message"]
        assert token not in json.dumps(env)


async def test_invalid_arguments_are_tool_errors(live_api: LiveApi, thesis, make_token) -> None:
    pid = thesis["id"]
    async with connect(live_api, make_token(READ_SCOPES, pid)) as client:
        env = await call(client, "get_project", project_id=pid, sneaky="1")
        assert env["error"]["code"] == "INVALID_ARGUMENTS" and "sneaky" in env["error"]["message"]
        env = await call(client, "get_project", project_id="not-a-uuid")
        assert (
            env["error"]["code"] == "INVALID_ARGUMENTS" and env["error"]["category"] == "validation"
        )
        env = await call(client, "read_file", project_id=pid)  # missing path
        assert env["error"]["code"] == "INVALID_ARGUMENTS"
        env = await call(client, "read_file", project_id=pid, path="main.tex", limit="10")
        assert env["error"]["code"] == "INVALID_ARGUMENTS"  # strict ints: no coercion
        env = await call(client, "get_build_logs", project_id=pid, build_id="x" * 5)
        assert env["error"]["code"] == "INVALID_ARGUMENTS"
        env = await call(client, "propose_patch", project_id=pid, path="main.tex",
                         base_hash="abc", unified_diff="x", idempotency_key="short")  # fmt: skip
        assert env["error"]["code"] == "INVALID_ARGUMENTS"
        # missing project when no default is configured
    async with connect(live_api, make_token(READ_SCOPES, pid)) as client:
        env = await call(client, "get_project")
        assert (
            env["error"]["code"] == "INVALID_ARGUMENTS"
            or env["error"]["code"] == "PROJECT_REQUIRED"
        )


# -- response size cap ----------------------------------------------------------------------


async def test_oversized_responses_are_cut_and_pageable(
    live_api: LiveApi, thesis, make_token
) -> None:
    pid = thesis["id"]
    # 600 KB of text; one 200 KB single line to stress JSON escaping; quotes inflate encoding
    body = ('"quoted" \\ back\n' * 20_000) + ("é" * 100_000) + "\n"
    (thesis["root"] / "big.tex").write_text(body, encoding="utf-8")
    async with connect(live_api, make_token(READ_SCOPES, pid)) as client:
        collected, offset, pages = "", 0, 0
        while True:
            result = await client.call_tool(
                "read_file",
                {"project_id": pid, "path": "big.tex", "offset": offset, "limit": 100_000},
            )
            wire = result.model_dump_json(by_alias=True, exclude_none=True).encode()
            assert len(wire) <= 64 * 1024, len(wire)
            env = envelope(result)
            assert env["status"] == "ok"
            data = env["data"]
            collected += data["text"]
            pages += 1
            if data["eof"]:
                break
            assert env["truncated"] is True and data["truncated"] is True
            assert data["nextOffset"] > offset
            offset = data["nextOffset"]
            assert pages < 100
        assert collected == body
        assert pages > 3


async def test_default_slice_is_small_and_flagged(live_api: LiveApi, thesis, make_token) -> None:
    pid = thesis["id"]
    (thesis["root"] / "long.tex").write_text("0123456789\n" * 20_000)
    async with connect(live_api, make_token(READ_SCOPES, pid)) as client:
        env = await call(client, "read_file", project_id=pid, path="long.tex")
        assert env["truncated"] is True and env["data"]["eof"] is False
        assert len(env["data"]["text"]) <= 24_000


async def test_huge_diagnostics_and_logs_stay_under_cap(
    live_api: LiveApi, thesis, make_token, auto_worker, admin: LatexwsClient
) -> None:
    pid = thesis["id"]
    auto_worker(log=b"x" * 400_000)
    build = admin.start_build(pid)
    admin.wait_for_build(pid, build.id, timeout=30)
    async with connect(live_api, make_token(READ_SCOPES, pid)) as client:
        result = await client.call_tool(
            "get_build_logs", {"project_id": pid, "build_id": build.id, "limit": 65_536}
        )
        assert len(result.model_dump_json(by_alias=True).encode()) <= 64 * 1024
        env = envelope(result)
        assert env["data"]["eof"] is False and env["truncated"] is True
        assert env["data"]["nextOffset"] == len(env["data"]["text"].encode())


def test_envelope_helpers_cap_and_errors() -> None:
    from latexws_client import ApiError, ConnectionFailed, RequestTimeout

    from latex_mcp.envelope import MAX_RESPONSE_BYTES, from_exception, ok, result_size, to_result

    big = ok({"items": [{"message": "m" * 500} for _ in range(5000)], "nextCursor": "c"})
    result = to_result(big)
    assert result_size(result) <= MAX_RESPONSE_BYTES
    assert result.structured_content["truncated"] is True
    assert "nextCursor" not in result.structured_content["data"]  # no stale cursor after a cut

    api = from_exception(ApiError("BASE_HASH_STALE", 412, "stale", extensions={"currentHash": "h"}))
    assert api.error.details == {"currentHash": "h"} and api.error.category == "api"
    assert from_exception(ConnectionFailed("x")).error.category == "connection"
    assert from_exception(RequestTimeout("x")).error.category == "timeout"
    assert from_exception(RuntimeError("secret detail")).error.message == "unexpected RuntimeError"


async def test_token_never_in_results(live_api: LiveApi, thesis, make_token) -> None:
    token = make_token(WRITE_SCOPES, thesis["id"])
    async with connect(live_api, token) as client:
        dumps = []
        for name, args in (
            ("get_project", {}),
            ("list_files", {}),
            ("read_file", {"path": "main.tex"}),
            ("get_build", {"build_id": "00000000-0000-4000-8000-000000000001"}),
        ):
            result = await client.call_tool(name, {"project_id": thesis["id"], **args})
            dumps.append(result.model_dump_json())
        assert not any(token in d for d in dumps)


async def test_reading_never_changes_files(
    live_api: LiveApi, thesis, make_token, tmp_path: Path
) -> None:
    """Sanity: reading never changes files."""
    before = (thesis["root"] / "main.tex").read_bytes()
    async with connect(live_api, make_token(READ_SCOPES, thesis["id"])) as client:
        await call(client, "read_file", project_id=thesis["id"], path="main.tex")
    assert (thesis["root"] / "main.tex").read_bytes() == before
