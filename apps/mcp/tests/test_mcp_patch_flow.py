"""Propose -> human approve -> apply, builds, and every way the API says no."""

from __future__ import annotations

import difflib
import hashlib
import uuid
from typing import Any

import httpx
import pytest
from latexws_client import ApiError, LatexwsClient
from mcp_support import READ_SCOPES, WRITE_SCOPES, LiveApi, call, connect, http_json

PATH = "chapters/intro.tex"


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def udiff(old: str, new: str, path: str = PATH) -> str:
    return "".join(
        difflib.unified_diff(
            old.splitlines(keepends=True),
            new.splitlines(keepends=True),
            fromfile=f"a/{path}",
            tofile=f"b/{path}",
        )
    )


def key() -> str:
    return f"mcp-test-{uuid.uuid4().hex[:12]}"


async def propose(client, pid: str, root, *, suffix: str = "% reviewed by agent\n") -> dict:
    """Read the file through MCP, build a diff against its LF text and propose it."""
    read = await call(client, "read_file", project_id=pid, path=PATH)
    assert read["status"] == "ok", read
    text = read["data"]["text"]
    env = await call(
        client,
        "propose_patch",
        project_id=pid,
        path=PATH,
        base_hash=read["data"]["baseHash"],
        unified_diff=udiff(text, text + suffix),
        idempotency_key=key(),
    )
    return env


async def test_full_patch_flow(live_api: LiveApi, thesis, make_token, admin: LatexwsClient) -> None:
    pid, root = thesis["id"], thesis["root"]
    target = root / PATH
    original = target.read_bytes()
    token = make_token(WRITE_SCOPES, pid)
    async with connect(live_api, token) as client:
        env = await propose(client, pid, root)
        assert env["status"] == "ok", env
        prop = env["data"]
        assert prop["status"] == "pending" and prop["proposerKind"] == "mcp"
        assert prop["additions"] == 1 and prop["deletions"] == 0
        assert "unifiedDiff" not in prop and "NOT modified" in prop["next"]
        assert target.read_bytes() == original  # proposing never writes

        # not approved yet: apply is refused and writes nothing
        refused = await call(
            client,
            "apply_patch",
            project_id=pid,
            proposal_id=prop["id"],
            patch_digest=prop["digest"],
        )
        assert refused["status"] == "error" and refused["error"]["code"] == "PROPOSAL_NOT_APPROVED"
        assert refused["error"]["status"] == 409
        assert target.read_bytes() == original

        got = await call(client, "get_proposal", project_id=pid, proposal_id=prop["id"])
        assert got["data"]["status"] == "pending"
        assert "+% reviewed by agent" in got["data"]["unifiedDiff"]

        # the human reviews the exact digest and approves through the human client
        approved = admin.approve_proposal(
            pid, prop["id"], digest=prop["digest"], base_hash=prop["baseHash"]
        )
        assert approved.status == "approved"
        status = await call(client, "get_proposal", project_id=pid, proposal_id=prop["id"])
        assert status["data"]["status"] == "approved"
        assert target.read_bytes() == original

        # a different digest never applies
        wrong = await call(
            client, "apply_patch", project_id=pid, proposal_id=prop["id"], patch_digest="0" * 64
        )
        assert wrong["status"] == "error" and target.read_bytes() == original

        applied = await call(
            client,
            "apply_patch",
            project_id=pid,
            proposal_id=prop["id"],
            patch_digest=prop["digest"],
        )
        assert applied["status"] == "ok", applied
        assert applied["data"]["status"] == "applied"
        new_bytes = original + b"% reviewed by agent\n"
        assert target.read_bytes() == new_bytes
        assert applied["data"]["resultHash"] == sha(new_bytes)

        # replaying the same approved digest is a no-op: it never writes a second time
        replay = await call(
            client,
            "apply_patch",
            project_id=pid,
            proposal_id=prop["id"],
            patch_digest=prop["digest"],
        )
        assert replay["status"] == "ok" and replay["data"]["status"] == "applied"
        assert target.read_bytes() == new_bytes

        # the editor is told, with origin mcp
        changed = [e["data"] for e in live_api.events(pid) if e["type"] == "document.changed"]
        assert {"path": PATH, "diskHash": sha(new_bytes), "origin": "mcp"} in changed

        # the agent sees its own change when it reads again
        again = await call(client, "read_file", project_id=pid, path=PATH)
        assert again["data"]["text"].endswith("% reviewed by agent\n")
        assert again["data"]["baseHash"] == sha(new_bytes)


async def test_propose_is_idempotent_per_key(live_api: LiveApi, thesis, make_token) -> None:
    pid = thesis["id"]
    async with connect(live_api, make_token(WRITE_SCOPES, pid)) as client:
        read = await call(client, "read_file", project_id=pid, path=PATH)
        text = read["data"]["text"]
        args: dict[str, Any] = {
            "project_id": pid,
            "path": PATH,
            "base_hash": read["data"]["baseHash"],
            "unified_diff": udiff(text, text + "% once\n"),
            "idempotency_key": key(),
        }
        first = await call(client, "propose_patch", **args)
        second = await call(client, "propose_patch", **args)
        assert first["data"]["id"] == second["data"]["id"]
        other = await call(
            client, "propose_patch", **{**args, "unified_diff": udiff(text, text + "% twice\n")}
        )
        assert other["status"] == "error" and other["error"]["code"] == "IDEMPOTENCY_KEY_REUSED"


async def test_read_only_token_cannot_propose(live_api: LiveApi, thesis, make_token) -> None:
    pid, root = thesis["id"], thesis["root"]
    before = {p: p.read_bytes() for p in root.rglob("*") if p.is_file()}
    async with connect(live_api, make_token(READ_SCOPES, pid)) as client:
        read = await call(client, "read_file", project_id=pid, path=PATH)
        assert read["status"] == "ok"  # it can read...
        text = read["data"]["text"]
        env = await call(
            client,
            "propose_patch",
            project_id=pid,
            path=PATH,
            base_hash=read["data"]["baseHash"],
            unified_diff=udiff(text, text + "% nope\n"),
            idempotency_key=key(),
        )  # ...but not propose
        assert env["status"] == "error"
        assert env["error"]["code"] == "SCOPE_MISSING" and env["error"]["category"] == "auth"
        assert env["error"]["retryable"] is False
        assert "patches:propose" in env["error"]["message"]
        env = await call(
            client, "apply_patch", project_id=pid,
            proposal_id="00000000-0000-4000-8000-000000000001", patch_digest="1" * 64,
        )  # fmt: skip
        assert env["error"]["code"] == "SCOPE_MISSING"
    assert before == {p: p.read_bytes() for p in root.rglob("*") if p.is_file()}
    assert live_api.events(pid) == [] or all(
        e["type"] != "document.changed" for e in live_api.events(pid)
    )


async def test_agent_cannot_self_approve(
    live_api: LiveApi, thesis, make_token, admin: LatexwsClient
) -> None:
    pid, root = thesis["id"], thesis["root"]
    original = (root / PATH).read_bytes()
    token = make_token(WRITE_SCOPES, pid)
    async with connect(live_api, token) as client:
        tool_names = {t.name for t in (await client.list_tools()).tools}
        assert not {"approve_patch", "approve_proposal", "reject_proposal"} & tool_names
        prop = (await propose(client, pid, root))["data"]

    # even by calling the approval endpoint directly with the MCP token: 403, still pending
    with LatexwsClient(live_api.base_url, token) as agent_http:
        with pytest.raises(ApiError) as info:
            agent_http.approve_proposal(
                pid, prop["id"], digest=prop["digest"], base_hash=prop["baseHash"]
            )
        assert info.value.status == 403
        assert info.value.code == "HUMAN_REQUIRED"
        with pytest.raises(ApiError) as info:
            agent_http.reject_proposal(pid, prop["id"])
        assert info.value.status == 403
        # nor can it write the file directly
        with pytest.raises(ApiError) as info:
            agent_http.put_document(pid, PATH, "overwritten", if_match=sha(original))
        assert info.value.status == 403
    assert admin.get_proposal(pid, prop["id"]).status == "pending"
    assert (root / PATH).read_bytes() == original


async def test_stale_base_hash(live_api: LiveApi, thesis, make_token, admin: LatexwsClient) -> None:
    pid, root = thesis["id"], thesis["root"]
    target = root / PATH
    async with connect(live_api, make_token(WRITE_SCOPES, pid)) as client:
        read = await call(client, "read_file", project_id=pid, path=PATH)
        text = read["data"]["text"]
        # 1) proposing against an out-of-date hash is refused with the current hash
        env = await call(
            client, "propose_patch", project_id=pid, path=PATH, base_hash="0" * 64,
            unified_diff=udiff(text, text + "% x\n"), idempotency_key=key(),
        )  # fmt: skip
        assert env["error"]["code"] == "BASE_HASH_STALE" and env["error"]["status"] == 412
        assert env["error"]["details"]["currentHash"] == read["data"]["baseHash"]

        # 2) the file changes after approval: apply conflicts and nothing is written
        prop = (await propose(client, pid, root))["data"]
        admin.approve_proposal(pid, prop["id"], digest=prop["digest"], base_hash=prop["baseHash"])
        external = target.read_bytes() + b"% edited elsewhere\n"
        target.write_bytes(external)
        env = await call(
            client,
            "apply_patch",
            project_id=pid,
            proposal_id=prop["id"],
            patch_digest=prop["digest"],
        )
        assert env["status"] == "error" and env["error"]["code"] == "PROPOSAL_CONFLICT"
        assert env["error"]["status"] == 409
        assert target.read_bytes() == external
        assert (await call(client, "get_proposal", project_id=pid, proposal_id=prop["id"]))["data"][
            "status"
        ] == "conflict"


async def test_bad_diffs_are_rejected(live_api: LiveApi, thesis, make_token) -> None:
    pid = thesis["id"]
    async with connect(live_api, make_token(WRITE_SCOPES, pid)) as client:
        read = await call(client, "read_file", project_id=pid, path=PATH)
        text, base = read["data"]["text"], read["data"]["baseHash"]
        good = udiff(text, text + "% x\n")
        for label, diff in (
            ("other file", good.replace(PATH, "main.tex")),
            ("not a diff", "just some text\n"),
            ("hunk mismatch", udiff("totally\ndifferent\n", "totally\nchanged\n")),
        ):
            env = await call(
                client, "propose_patch", project_id=pid, path=PATH, base_hash=base,
                unified_diff=diff, idempotency_key=key(),
            )  # fmt: skip
            assert env["status"] == "error", label
            assert env["error"]["status"] in (400, 409, 422), (label, env)


async def test_oversized_patch_rejected_by_schema(live_api: LiveApi, thesis, make_token) -> None:
    pid = thesis["id"]
    async with connect(live_api, make_token(WRITE_SCOPES, pid)) as client:
        env = await call(
            client, "propose_patch", project_id=pid, path=PATH, base_hash="0" * 64,
            unified_diff="+" * 70_000, idempotency_key=key(),
        )  # fmt: skip
        assert env["error"]["code"] == "INVALID_ARGUMENTS"


async def test_proposals_are_private_to_the_proposer(live_api: LiveApi, thesis, make_token) -> None:
    pid, root = thesis["id"], thesis["root"]
    async with connect(live_api, make_token(WRITE_SCOPES, pid)) as agent_a:
        prop = (await propose(agent_a, pid, root))["data"]
    async with connect(live_api, make_token(WRITE_SCOPES, pid)) as agent_b:
        env = await call(agent_b, "get_proposal", project_id=pid, proposal_id=prop["id"])
        assert env["status"] == "error", env  # another agent cannot see/apply it
        env = await call(
            agent_b,
            "apply_patch",
            project_id=pid,
            proposal_id=prop["id"],
            patch_digest=prop["digest"],
        )
        assert env["status"] == "error"


def browser_session(live_api: LiveApi, admin: LatexwsClient) -> tuple[httpx.Client, dict[str, str]]:
    """A cookie-authenticated UI session (what the web editor uses)."""
    origin = f"http://127.0.0.1:{live_api.port}"
    http = httpx.Client(base_url=f"{live_api.base_url}/api/v1", trust_env=False)
    code = admin.create_browser_code().code
    resp = http.post("/auth/session", json={"code": code}, headers={"Origin": origin})
    assert resp.status_code == 201, resp.text
    return http, {"Origin": origin, "X-CSRF-Token": resp.json()["csrfToken"]}


async def test_dirty_editor_buffer_and_draft_block_apply(
    live_api: LiveApi, thesis, make_token, admin: LatexwsClient
) -> None:
    pid, root = thesis["id"], thesis["root"]
    target = root / PATH
    original = target.read_bytes()
    http, browser = browser_session(live_api, admin)
    try:
        async with connect(live_api, make_token(WRITE_SCOPES, pid)) as client:
            prop = (await propose(client, pid, root))["data"]
            admin.approve_proposal(
                pid, prop["id"], digest=prop["digest"], base_hash=prop["baseHash"]
            )
            apply_args = {
                "project_id": pid, "proposal_id": prop["id"], "patch_digest": prop["digest"],
            }  # fmt: skip

            # 1) the human has unsaved edits in the tab (editor lease reports dirty paths)
            lease = http.post(
                f"/projects/{pid}/lease", json={"dirtyPaths": [PATH]}, headers=browser
            )
            assert lease.status_code in (200, 201), lease.text
            generation = lease.json()["generation"]
            env = await call(client, "apply_patch", **apply_args)
            assert env["status"] == "error" and env["error"]["code"] == "DIRTY_DOCUMENT"
            assert env["error"]["status"] == 409
            assert target.read_bytes() == original

            # 2) buffer clean but a backend draft exists: still blocked
            http.put(
                f"/projects/{pid}/lease",
                json={"generation": generation, "dirtyPaths": []},
                headers=browser,
            )
            draft = {
                "path": PATH, "text": "draft", "baseHash": None, "eol": "LF", "bom": False,
                "generation": generation, "bufferVersion": 1,
            }  # fmt: skip
            assert http.put(f"/projects/{pid}/drafts", json=draft, headers=browser).status_code in (
                200,
                201,
            )
            env = await call(client, "apply_patch", **apply_args)
            assert env["error"]["code"] == "DIRTY_DOCUMENT"
            assert target.read_bytes() == original
            # the proposal stays approved: once the editor is clean the agent can apply
            assert (await call(client, "get_proposal", project_id=pid, proposal_id=prop["id"]))[
                "data"
            ]["status"] == "approved"
            deleted = http.delete(
                f"/projects/{pid}/drafts",
                params={"path": PATH, "generation": generation, "bufferVersion": 1},
                headers=browser,
            )
            assert deleted.status_code in (200, 204), deleted.text
            env = await call(client, "apply_patch", **apply_args)
            assert env["status"] == "ok" and env["data"]["status"] == "applied"
            assert target.read_bytes().endswith(b"% reviewed by agent\n")
    finally:
        http.close()


# -- builds ---------------------------------------------------------------------------------


async def test_start_build_requires_scope_and_trust(
    live_api: LiveApi, thesis, make_token, auto_worker, admin: LatexwsClient
) -> None:
    pid = thesis["id"]
    auto_worker()
    # scope: builds:read is not builds:run
    async with connect(live_api, make_token(READ_SCOPES, pid)) as client:
        env = await call(client, "start_build", project_id=pid, idempotency_key=key())
        assert env["error"]["code"] == "SCOPE_MISSING" and "builds:run" in env["error"]["message"]
        env = await call(
            client, "cancel_build", project_id=pid, build_id="00000000-0000-4000-8000-000000000001"
        )
        assert env["error"]["code"] == "SCOPE_MISSING"

    run_scopes = [*READ_SCOPES, "builds:run"]
    async with connect(live_api, make_token(run_scopes, pid)) as client:
        # trust is a human decision: revoke it and the agent cannot build
        admin.set_project_trust(pid, False)
        env = await call(client, "start_build", project_id=pid, idempotency_key=key())
        assert env["status"] == "error" and env["error"]["code"] == "PROJECT_NOT_TRUSTED"
        assert env["error"]["status"] == 409 and env["error"]["retryable"] is False

        admin.set_project_trust(pid, True)
        started = await call(client, "start_build", project_id=pid, idempotency_key=key())
        assert started["status"] == "ok", started
        build_id = started["data"]["id"]
        assert started["data"]["trigger"] == "mcp"
        done = admin.wait_for_build(pid, build_id, timeout=30)
        assert done.status == "succeeded"
        got = await call(client, "get_build", project_id=pid, build_id=build_id)
        assert got["data"]["status"] == "succeeded"

        # idempotent per key
        k = key()
        one = await call(client, "start_build", project_id=pid, idempotency_key=k)
        two = await call(client, "start_build", project_id=pid, idempotency_key=k)
        assert one["data"]["id"] == two["data"]["id"]


async def test_cancel_build(
    live_api: LiveApi, thesis, make_token, admin: LatexwsClient, auto_worker
) -> None:
    pid = thesis["id"]
    # no worker running: the build stays queued, so it can be canceled
    token = make_token([*READ_SCOPES, "builds:run"], pid)
    async with connect(live_api, token) as client:
        started = await call(client, "start_build", project_id=pid, idempotency_key=key())
        assert started["status"] == "ok", started
        env = await call(client, "cancel_build", project_id=pid, build_id=started["data"]["id"])
        assert env["status"] == "ok", env
        final = admin.wait_for_build(pid, started["data"]["id"], timeout=30)
        assert final.status == "canceled"


async def test_plain_http_cannot_bypass(live_api: LiveApi, thesis, make_token) -> None:
    """The MCP token is limited by the API itself, whatever the MCP server exposes."""
    token = make_token(WRITE_SCOPES, thesis["id"])
    pid = thesis["id"]
    resp = http_json(live_api, token, "POST", f"/projects/{pid}/git/commit",
                     json={"message": "x", "expectedStatusToken": "x" * 8})  # fmt: skip
    assert resp.status_code in (400, 403, 404, 422)
    resp = http_json(live_api, token, "PUT", f"/projects/{pid}/trust", json={"trusted": True})
    assert resp.status_code == 403
    body = {"kind": "mcp", "label": "x", "scopes": ["admin"], "ttlSeconds": 600}
    resp = http_json(live_api, token, "POST", "/tokens", json=body)
    assert resp.status_code == 403
