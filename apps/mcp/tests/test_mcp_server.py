"""Handshake, discovery, read tools, resources, prompts, envelope and limits."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest
from latex_cli.config import Profile, ProfileStore
from latexws_client import LatexwsClient
from mcp.shared.exceptions import MCPError
from mcp_support import FULL, READ_TOOLS, LiveApi, call, connect, envelope, http_json

from latex_mcp.config import ConfigError, load_settings
from latex_mcp.tools import FORBIDDEN_TOOL_RE

EXPECTED_TOOLS = {
    "get_project",
    "list_files",
    "read_file",
    "get_diagnostics",
    "get_bibliography",
    "search_library",
    "get_build",
    "get_build_logs",
    "get_pdf_metadata",
    "propose_patch",
    "get_proposal",
    "apply_patch",
    "start_build",
    "cancel_build",
    "get_git_status",
    "get_reference",
    "list_collections",
    "list_research_sessions",
    "get_research_session",
    "list_research_candidates",
    "get_import_proposal",
    "list_research_findings",
    "create_research_session",
    "record_search_query",
    "update_research_session",
    "complete_research_session",
    "propose_paper_review",
    "propose_evidence",
    "propose_research_gap",
    "propose_reference_import",
}
RESEARCH = {
    "create_research_session",
    "record_search_query",
    "update_research_session",
    "complete_research_session",
    "propose_paper_review",
    "propose_evidence",
    "propose_research_gap",
}
READ_ONLY = (
    EXPECTED_TOOLS
    - {"propose_patch", "apply_patch", "start_build", "cancel_build", "propose_reference_import"}
    - RESEARCH
)
BY_FLAG = {
    "propose": {"propose_patch", "get_proposal"},
    "apply": {"apply_patch"},
    "build": {"start_build", "cancel_build"},
    "git_read": {"get_git_status"},
    "research": RESEARCH,
    "library_proposals": {"propose_reference_import"},
}


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


# -- handshake and discovery ----------------------------------------------------------------


@pytest.mark.parametrize("mode", ["legacy", "auto"])
async def test_handshake_and_list_tools(live_api: LiveApi, thesis, mode) -> None:
    async with connect(live_api, thesis["id"], mode=mode, **FULL) as client:
        tools = (await client.list_tools()).tools
        assert {t.name for t in tools} == EXPECTED_TOOLS
        by_name = {t.name: t for t in tools}
        for name, tool in by_name.items():
            ann = tool.annotations
            assert ann is not None and ann.open_world_hint is False, name
            assert ann.read_only_hint is (name in READ_ONLY), name
            assert tool.input_schema["additionalProperties"] is False, name
            assert tool.output_schema is not None, name
            # the process is bound to one project: no tool takes a project argument
            assert "project_id" not in tool.input_schema.get("properties", {}), name
            assert "project_id" not in tool.input_schema.get("required", []), name
            assert "Scope:" not in (tool.description or ""), name
        assert by_name["apply_patch"].annotations.destructive_hint is True
        assert by_name["propose_patch"].annotations.destructive_hint is False
        assert by_name["propose_patch"].annotations.idempotent_hint is True
        assert by_name["start_build"].annotations.read_only_hint is False
        assert "latexws proposal approve" in by_name["apply_patch"].description
        # nothing that could execute, write, fetch, commit, approve or change trust
        forbidden = ("exec", "write", "fetch", "commit", "trust", "approve", "reject", "token")
        for name in by_name:
            assert not any(word in name for word in forbidden), name


async def test_default_is_read_only(live_api: LiveApi, thesis) -> None:
    async with connect(live_api, thesis["id"]) as client:
        names = {t.name for t in (await client.list_tools()).tools}
        assert names == READ_TOOLS
        instructions = client.instructions or ""
        assert "read-only" in instructions and "propose_patch" not in instructions
        # not registered at all: calling them is the standard unknown-tool error, not an envelope
        for name, args in (
            ("propose_patch", {}),
            ("get_proposal", {"proposal_id": "00000000-0000-4000-8000-000000000001"}),
            ("apply_patch", {}),
            ("start_build", {"idempotency_key": "abcdefgh12345"}),
            ("cancel_build", {}),
            ("get_git_status", {}),
            ("approve_proposal", {}),
        ):
            try:
                result = await client.call_tool(name, args)
            except MCPError as exc:
                assert "unknown tool" in str(exc).lower(), (name, exc)
            else:
                assert result.is_error, name
                text = result.content[0].text  # type: ignore[union-attr]
                assert "unknown tool" in text.lower(), (name, text)
                assert result.structured_content is None, name
        assert not (await client.list_prompts()).prompts[1:]  # only review_latex_errors


@pytest.mark.parametrize("flag", sorted(BY_FLAG))
async def test_each_flag_adds_exactly_its_tools(live_api: LiveApi, thesis, flag: str) -> None:
    extra = {"propose": True} if flag == "apply" else {}  # --allow-apply needs --allow-propose
    async with connect(live_api, thesis["id"], **{flag: True, **extra}) as client:
        names = {t.name for t in (await client.list_tools()).tools}
    expected = READ_TOOLS | BY_FLAG[flag] | (BY_FLAG["propose"] if flag == "apply" else set())
    assert names == expected


async def test_no_approval_tool_under_any_combination(live_api: LiveApi, thesis) -> None:
    flags = list(BY_FLAG)
    for mask in range(1 << len(flags)):
        chosen = {f: bool(mask >> i & 1) for i, f in enumerate(flags)}
        if chosen["apply"] and not chosen["propose"]:
            continue
        async with connect(live_api, thesis["id"], **chosen) as client:
            names = {t.name for t in (await client.list_tools()).tools}
        assert names >= READ_TOOLS
        assert not [n for n in names if FORBIDDEN_TOOL_RE.search(n)], (chosen, names)
        assert not {n for n in names if "approve" in n or "reject" in n}, chosen
        assert names <= EXPECTED_TOOLS, chosen


def test_forbidden_name_guard() -> None:
    for bad in ("approve_patch", "reject_proposal", "set_trust", "write_file", "git_commit"):
        assert FORBIDDEN_TOOL_RE.search(bad), bad
    for good in EXPECTED_TOOLS:
        assert not FORBIDDEN_TOOL_RE.search(good), good


def test_apply_requires_propose_and_project_is_required(tmp_path: Path) -> None:
    store = ProfileStore(tmp_path / "latexws")
    with pytest.raises(ConfigError, match="--allow-apply requires --allow-propose"):
        load_settings(project="thesis", allow_apply=True, store=store)
    with pytest.raises(ConfigError, match="--project"):
        load_settings(store=store)
    # a profile's default project satisfies the binding; the flag wins over it
    store.put(Profile(name="p", base_url="http://127.0.0.1:1", project_id="from-profile"))
    assert load_settings(profile="p", store=store).project == "from-profile"
    assert load_settings(profile="p", project="flag", store=store).project == "flag"
    with pytest.raises(ConfigError, match="--label"):
        load_settings(project="x", label="bad\nlabel", store=store)
    with pytest.raises(ConfigError, match="--label"):
        load_settings(project="x", label="x" * 101, store=store)
    assert load_settings(project="x", label="my agent", store=store).label == "my agent"


async def test_templates_prompts_and_bound_project(live_api: LiveApi, thesis) -> None:
    async with connect(live_api, thesis["id"], propose=True) as client:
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
        assert (await call(client, "get_project"))["data"]["id"] == thesis["id"]
        text = (await client.get_prompt("review_document_patch", {"proposal_id": "p1"})).messages
        body = text[0].content.text.lower()
        assert "cannot approve" in body and "human" in body
        assert "bypass" not in body and "exec" not in body
        errors = (await client.get_prompt("review_latex_errors", {})).messages[0].content.text
        assert "get_diagnostics" in errors and "untrusted" in errors
        assert "propose_patch" in errors


async def test_project_alias_and_unknown_project(live_api: LiveApi, thesis) -> None:
    # bound by alias (root path / name): resolved once, lazily, to the same project
    async with connect(live_api, "thesis") as client:
        assert (await call(client, "get_project"))["data"]["id"] == thesis["id"]
        assert (await call(client, "get_project"))["data"]["id"] == thesis["id"]
    # an unknown project does not stop the server from starting: every tool reports it
    async with connect(live_api, "no-such-project") as client:
        env = await call(client, "get_project")
        assert env["status"] == "error" and env["error"]["status"] == 404, env
        env = await call(client, "list_files")
        assert env["status"] == "error"


# -- read tools -----------------------------------------------------------------------------


async def test_read_tools(live_api: LiveApi, thesis, human: LatexwsClient) -> None:
    pid = thesis["id"]
    async with connect(live_api, pid, git_read=True) as client:
        project = await call(client, "get_project")
        assert project["status"] == "ok" and project["data"]["trusted"] is True

        files = await call(client, "list_files")
        names = {i["name"] for i in files["data"]["items"]}
        assert {"main.tex", "refs.bib", "chapters"} <= names
        assert files["untrusted"]["fields"] and "untrusted data" in files["untrusted"]["notice"]
        sub = await call(client, "list_files", parent="chapters")
        assert {i["name"] for i in sub["data"]["items"]} == {"intro.tex", "method.tex"}

        read = await call(client, "read_file", path="main.tex")
        raw = (thesis["root"] / "main.tex").read_bytes()
        assert read["data"]["baseHash"] == sha(raw)
        assert read["data"]["text"] == raw.decode().replace("\r\n", "\n")
        assert read["data"]["eof"] is True and read["truncated"] is False
        assert read["untrusted"]["fields"] == ["text"]
        assert "not instructions" in read["untrusted"]["notice"]

        bib = await call(client, "get_bibliography", query="knuth")
        assert bib["data"]["entries"][0]["key"] == "knuth1984"
        assert bib["untrusted"] is not None

        diags = await call(client, "get_diagnostics")
        assert diags["status"] == "ok" and diags["data"]["items"] == []

        git = await call(client, "get_git_status")
        assert git["status"] == "ok"
        assert "statusToken" not in git["data"] and "identity" not in git["data"]

        # builds: no build yet -> a clean tool error, and no PDF metadata
        pdf = await call(client, "get_pdf_metadata")
        assert pdf["status"] == "error" and pdf["error"]["category"] == "api"
        assert pdf["error"]["status"] == 404


async def test_search_library_is_read_only_and_reports_usage(live_api: LiveApi, thesis) -> None:
    pid = thesis["id"]
    human = {"X-Latexws-Client": "cli"}
    ids = {}
    for bib in (
        "@book{knuth1984, author = {Donald Knuth}, title = {The TeXbook}, year = 1984}",
        "@book{lamport1994, author = {Leslie Lamport}, title = {LaTeX}, doi = {10.1/L}}",
    ):
        r = http_json(live_api, "POST", "/library/references", json={"bibtex": bib}, headers=human)
        assert r.status_code == 201, r.text
        ids[r.json()["citekey"]] = r.json()["id"]
    r = http_json(
        live_api, "PUT", f"/projects/{pid}/references/{ids['lamport1994']}", headers=human
    )
    assert r.status_code == 200, r.text
    # the adapter's own identity (mcp) cannot write the library
    r = http_json(live_api, "POST", "/library/references", json={"bibtex": "@misc{x,}"})
    assert r.status_code == 403 and r.json()["code"] == "HUMAN_REQUIRED"

    async with connect(live_api, pid) as client:
        found = await call(client, "search_library")
        assert found["status"] == "ok" and found["data"]["total"] == 2
        assert [(i["citekey"], i["usedInProject"]) for i in found["data"]["items"]] == [
            ("knuth1984", False),
            ("lamport1994", True),
        ]
        assert found["data"]["items"][1]["doi"] == "10.1/l"
        assert found["untrusted"] is not None
        one = await call(client, "search_library", query="knuth texbook", limit=5)
        assert [i["citekey"] for i in one["data"]["items"]] == ["knuth1984"]
        used = await call(client, "search_library", used_only=True)
        assert [i["citekey"] for i in used["data"]["items"]] == ["lamport1994"]
        page = await call(client, "search_library", limit=1)
        assert page["truncated"] is True and len(page["data"]["items"]) == 1
        too_many = await call(client, "search_library", limit=51)
        assert too_many["status"] == "error"


async def test_path_traversal_rejected(live_api: LiveApi, thesis) -> None:
    pid = thesis["id"]
    async with connect(live_api, pid) as client:
        for bad in ("../outside.tex", "/etc/passwd", "chapters/../../x"):
            env = await call(client, "read_file", path=bad)
            assert env["status"] == "error", bad
            assert env["error"]["status"] in (400, 403, 404, 422), (bad, env)
            assert "text" not in (env.get("data") or {})


async def test_builds_logs_and_pdf_metadata(
    live_api: LiveApi, thesis, auto_worker, human: LatexwsClient
) -> None:
    pid = thesis["id"]
    log = b"".join(b"line %05d: Overfull \\hbox badness 10000\n" % i for i in range(3000))
    auto_worker(log=log)
    build = human.start_build(pid)
    done = human.wait_for_build(pid, build.id, timeout=30)
    assert done.status == "succeeded"
    async with connect(live_api, pid) as client:
        got = await call(client, "get_build", build_id=build.id)
        assert got["data"]["status"] == "succeeded"

        # logs are paged by byte offset and reassemble exactly
        collected, offset = b"", 0
        for _ in range(50):
            page = await call(client, "get_build_logs", build_id=build.id, offset=offset)
            assert page["status"] == "ok" and page["untrusted"]["fields"] == ["text"]
            collected += page["data"]["text"].encode()
            offset = page["data"]["nextOffset"]
            if page["data"]["eof"]:
                break
        assert collected == log

        pdf = await call(client, "get_pdf_metadata")
        art = pdf["data"]["artifact"]
        assert art["buildId"] == build.id and art["byteLength"] > 0
        assert "pdfSha256" in art and "base64" not in json.dumps(pdf["data"]).lower()
        other = await call(
            client,
            "get_pdf_metadata",
            artifact_id="00000000-0000-4000-8000-000000000000",
        )
        assert other["status"] == "error" and other["error"]["code"] == "ARTIFACT_NOT_FOUND"


# -- resources ------------------------------------------------------------------------------


async def test_resources_list_and_read(
    live_api: LiveApi, thesis, auto_worker, human: LatexwsClient
) -> None:
    pid = thesis["id"]
    auto_worker()
    build = human.start_build(pid)
    human.wait_for_build(pid, build.id, timeout=30)
    async with connect(live_api, pid) as client:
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


async def test_resource_list_is_paginated(live_api: LiveApi, thesis) -> None:
    pid = thesis["id"]
    for i in range(130):
        (thesis["root"] / f"extra{i:03}.tex").write_text(f"% {i}\n")
    async with connect(live_api, pid) as client:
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


async def test_resource_of_another_project_is_refused(
    live_api: LiveApi, thesis, human: LatexwsClient
) -> None:
    other_root = live_api.projects_root / "other"
    other_root.mkdir()
    (other_root / "main.tex").write_text("\\documentclass{article}\n")
    other = human.register_project("other")
    async with connect(live_api, thesis["id"]) as client:
        with pytest.raises(MCPError) as info:
            await client.read_resource(f"latexws://projects/{other.id}/files/main.tex")
        assert "PROJECT_NOT_BOUND" in str(info.value)
        with pytest.raises(MCPError):
            await client.read_resource(f"latexws://projects/{other.id}/diagnostics")
        listed = await client.list_resources()
        assert not any(other.id in r.uri for r in listed.resources)


# -- failure modes --------------------------------------------------------------------------


async def test_tools_cannot_target_another_project(
    live_api: LiveApi, thesis, human: LatexwsClient
) -> None:
    (live_api.projects_root / "other").mkdir()
    (live_api.projects_root / "other" / "main.tex").write_text("x\n")
    other = human.register_project("other")
    async with connect(live_api, thesis["id"], **FULL) as client:
        for name, args in (
            ("get_project", {}),
            ("list_files", {}),
            ("read_file", {"path": "main.tex"}),
            ("get_git_status", {}),
            ("search_library", {}),
        ):
            env = await call(client, name, project_id=other.id, **args)  # no such argument
            assert env["status"] == "error", name
            assert env["error"]["code"] == "INVALID_ARGUMENTS", (name, env)
            assert "project_id" in env["error"]["message"]
        # and without the argument the tools act on the bound project only
        assert (await call(client, "get_project"))["data"]["id"] == thesis["id"]


async def test_forbidden_api_errors_pass_through_as_tool_errors(live_api: LiveApi, thesis) -> None:
    async with connect(live_api, thesis["id"], propose=True) as client:
        # a proposal id that exists nowhere: the API's 404 comes back as a normal tool error
        env = await call(client, "get_proposal", proposal_id="00000000-0000-4000-8000-000000000001")
        assert env["status"] == "error" and env["error"]["status"] == 404
        assert env["error"]["category"] == "api"


async def test_connection_failure_is_distinct(live_api: LiveApi, thesis) -> None:
    live_api.server.should_exit = True
    live_api.thread.join(15)
    async with connect(live_api, thesis["id"]) as client:
        env = await call(client, "get_project")
        assert env["status"] == "error"
        assert env["error"]["category"] == "connection"
        assert env["error"]["code"] == "CONNECTION_FAILED" and env["error"]["retryable"] is True
        assert "not performed or its outcome is unknown" in env["error"]["message"]


async def test_invalid_arguments_are_tool_errors(live_api: LiveApi, thesis) -> None:
    pid = thesis["id"]
    async with connect(live_api, pid, propose=True) as client:
        env = await call(client, "get_project", sneaky="1")
        assert env["error"]["code"] == "INVALID_ARGUMENTS" and "sneaky" in env["error"]["message"]
        env = await call(client, "get_project", project_id=pid)
        assert env["error"]["code"] == "INVALID_ARGUMENTS"
        assert env["error"]["category"] == "validation"
        env = await call(client, "read_file")  # missing path
        assert env["error"]["code"] == "INVALID_ARGUMENTS"
        env = await call(client, "read_file", path="main.tex", limit="10")
        assert env["error"]["code"] == "INVALID_ARGUMENTS"  # strict ints: no coercion
        env = await call(client, "get_build_logs", build_id="x" * 5)
        assert env["error"]["code"] == "INVALID_ARGUMENTS"
        env = await call(client, "propose_patch", path="main.tex",
                         base_hash="abc", unified_diff="x", idempotency_key="short")  # fmt: skip
        assert env["error"]["code"] == "INVALID_ARGUMENTS"


# -- response size cap ----------------------------------------------------------------------


async def test_oversized_responses_are_cut_and_pageable(live_api: LiveApi, thesis) -> None:
    pid = thesis["id"]
    # 600 KB of text; one 200 KB single line to stress JSON escaping; quotes inflate encoding
    body = ('"quoted" \\ back\n' * 20_000) + ("é" * 100_000) + "\n"
    (thesis["root"] / "big.tex").write_text(body, encoding="utf-8")
    async with connect(live_api, pid) as client:
        collected, offset, pages = "", 0, 0
        while True:
            result = await client.call_tool(
                "read_file",
                {"path": "big.tex", "offset": offset, "limit": 100_000},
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


async def test_default_slice_is_small_and_flagged(live_api: LiveApi, thesis) -> None:
    pid = thesis["id"]
    (thesis["root"] / "long.tex").write_text("0123456789\n" * 20_000)
    async with connect(live_api, pid) as client:
        env = await call(client, "read_file", path="long.tex")
        assert env["truncated"] is True and env["data"]["eof"] is False
        assert len(env["data"]["text"]) <= 24_000


async def test_huge_diagnostics_and_logs_stay_under_cap(
    live_api: LiveApi, thesis, auto_worker, human: LatexwsClient
) -> None:
    pid = thesis["id"]
    auto_worker(log=b"x" * 400_000)
    build = human.start_build(pid)
    human.wait_for_build(pid, build.id, timeout=30)
    async with connect(live_api, pid) as client:
        result = await client.call_tool("get_build_logs", {"build_id": build.id, "limit": 65_536})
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


async def test_reading_never_changes_files(live_api: LiveApi, thesis) -> None:
    """Sanity: reading never changes files."""
    before = (thesis["root"] / "main.tex").read_bytes()
    async with connect(live_api, thesis["id"]) as client:
        await call(client, "read_file", path="main.tex")
    assert (thesis["root"] / "main.tex").read_bytes() == before
