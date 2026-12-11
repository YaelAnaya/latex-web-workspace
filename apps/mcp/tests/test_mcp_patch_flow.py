"""Propose -> human approve -> apply, builds, and every way the API says no.

There is no authentication (ADR-0006): the human reviewer is a ``cli`` client (python client or
the ``latexws`` CLI), the agent is a ``latexws-mcp`` process (``client_kind="mcp"`` + its own
client id).
"""

from __future__ import annotations

import difflib
import hashlib
import os
import subprocess
import sys
import uuid
from pathlib import Path
from typing import Any

import anyio.to_thread
import httpx
import pytest
from latexws_client import ApiError, LatexwsClient
from mcp_support import FULL, LiveApi, call, connect, http_json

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


async def propose(client, suffix: str = "% reviewed by agent\n") -> dict:
    """Read the file through MCP, build a diff against its LF text and propose it."""
    read = await call(client, "read_file", path=PATH)
    assert read["status"] == "ok", read
    text = read["data"]["text"]
    return await call(
        client,
        "propose_patch",
        path=PATH,
        base_hash=read["data"]["baseHash"],
        unified_diff=udiff(text, text + suffix),
        idempotency_key=key(),
    )


async def test_full_patch_flow(live_api: LiveApi, thesis, human: LatexwsClient) -> None:
    pid, root = thesis["id"], thesis["root"]
    target = root / PATH
    original = target.read_bytes()
    client_ids: list[str] = []
    async with connect(
        live_api, pid, propose=True, apply=True, label="my agent", client_ids=client_ids
    ) as client:
        env = await propose(client)
        assert env["status"] == "ok", env
        prop = env["data"]
        assert prop["status"] == "pending" and prop["proposerKind"] == "mcp"
        assert prop["proposerLabel"] == "my agent"
        assert prop["additions"] == 1 and prop["deletions"] == 0
        assert "unifiedDiff" not in prop and "NOT modified" in prop["next"]
        assert target.read_bytes() == original  # proposing never writes

        # not approved yet: apply is refused and writes nothing
        refused = await call(
            client, "apply_patch", proposal_id=prop["id"], patch_digest=prop["digest"]
        )
        assert refused["status"] == "error" and refused["error"]["code"] == "PROPOSAL_NOT_APPROVED"
        assert refused["error"]["status"] == 409
        assert target.read_bytes() == original

        got = await call(client, "get_proposal", proposal_id=prop["id"])
        assert got["data"]["status"] == "pending"
        assert "+% reviewed by agent" in got["data"]["unifiedDiff"]

        # the human reviews the exact digest and approves as a CLI client
        approved = human.approve_proposal(
            pid, prop["id"], digest=prop["digest"], base_hash=prop["baseHash"]
        )
        assert approved.status == "approved"
        assert approved.proposer_kind == "mcp" and approved.approved_by_kind == "cli"
        status = await call(client, "get_proposal", proposal_id=prop["id"])
        assert status["data"]["status"] == "approved"
        assert target.read_bytes() == original

        # a different digest never applies
        wrong = await call(client, "apply_patch", proposal_id=prop["id"], patch_digest="0" * 64)
        assert wrong["status"] == "error" and target.read_bytes() == original

        applied = await call(
            client, "apply_patch", proposal_id=prop["id"], patch_digest=prop["digest"]
        )
        assert applied["status"] == "ok", applied
        assert applied["data"]["status"] == "applied"
        new_bytes = original + b"% reviewed by agent\n"
        assert target.read_bytes() == new_bytes
        assert applied["data"]["resultHash"] == sha(new_bytes)

        # replaying the same approved digest is a no-op: it never writes a second time
        replay = await call(
            client, "apply_patch", proposal_id=prop["id"], patch_digest=prop["digest"]
        )
        assert replay["status"] == "ok" and replay["data"]["status"] == "applied"
        assert target.read_bytes() == new_bytes

        # the editor is told, with origin mcp
        changed = [e["data"] for e in live_api.events(pid) if e["type"] == "document.changed"]
        assert {"path": PATH, "diskHash": sha(new_bytes), "origin": "mcp"} in changed

        # the agent sees its own change when it reads again
        again = await call(client, "read_file", path=PATH)
        assert again["data"]["text"].endswith("% reviewed by agent\n")
        assert again["data"]["baseHash"] == sha(new_bytes)
    assert len(client_ids) == 1 and uuid.UUID(client_ids[0]).version == 4


async def test_approval_through_the_latexws_cli(live_api: LiveApi, thesis, tmp_path: Path) -> None:
    """The documented human path: `latexws proposal approve` (a real subprocess)."""
    pid, root = thesis["id"], thesis["root"]
    target = root / PATH
    original = target.read_bytes()
    exe = Path(sys.executable).parent / "latexws"
    env = {k: v for k, v in os.environ.items() if not k.startswith("LATEXWS_")}
    env["XDG_CONFIG_HOME"] = env["HOME"] = str(tmp_path)
    async with connect(live_api, pid, propose=True, apply=True) as client:
        prop = (await propose(client))["data"]
        cmd = [
            str(exe), "--base-url", live_api.base_url, "proposal", "approve",
            "--proposal", prop["id"], "--project", pid, "--digest", prop["digest"], "--yes",
        ]  # fmt: skip
        done = await anyio.to_thread.run_sync(
            lambda: subprocess.run(cmd, capture_output=True, text=True, env=env, timeout=60)
        )
        assert done.returncode == 0, (done.stdout, done.stderr)
        assert (await call(client, "get_proposal", proposal_id=prop["id"]))["data"]["status"] == (
            "approved"
        )
        applied = await call(
            client, "apply_patch", proposal_id=prop["id"], patch_digest=prop["digest"]
        )
        assert applied["status"] == "ok", applied
    assert target.read_bytes() == original + b"% reviewed by agent\n"


async def test_other_mcp_process_cannot_apply(
    live_api: LiveApi, thesis, human: LatexwsClient
) -> None:
    """Proposals belong to the proposing process (client id), not to "any MCP"."""
    pid, root = thesis["id"], thesis["root"]
    target = root / PATH
    original = target.read_bytes()
    ids: list[str] = []
    async with connect(live_api, pid, propose=True, apply=True, client_ids=ids) as agent_a:
        prop = (await propose(agent_a))["data"]
        human.approve_proposal(pid, prop["id"], digest=prop["digest"], base_hash=prop["baseHash"])
        async with connect(live_api, pid, propose=True, apply=True, client_ids=ids) as agent_b:
            assert ids[0] != ids[1]
            env = await call(
                agent_b, "apply_patch", proposal_id=prop["id"], patch_digest=prop["digest"]
            )
            assert env["status"] == "error", env
            assert env["error"]["code"] == "PROPOSAL_CLIENT_MISMATCH", env
            assert env["error"]["status"] == 403
            assert target.read_bytes() == original
            # an agent also cannot even see it
            seen = await call(agent_b, "get_proposal", proposal_id=prop["id"])
            assert seen["status"] == "error", seen
        # the proposing process still can
        ok = await call(agent_a, "apply_patch", proposal_id=prop["id"], patch_digest=prop["digest"])
        assert ok["status"] == "ok", ok
    assert target.read_bytes() == original + b"% reviewed by agent\n"


async def test_propose_is_idempotent_per_key(live_api: LiveApi, thesis) -> None:
    async with connect(live_api, thesis["id"], propose=True) as client:
        read = await call(client, "read_file", path=PATH)
        text = read["data"]["text"]
        args: dict[str, Any] = {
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


async def test_read_only_default_cannot_propose_or_apply(live_api: LiveApi, thesis) -> None:
    pid, root = thesis["id"], thesis["root"]
    before = {p: p.read_bytes() for p in root.rglob("*") if p.is_file()}
    async with connect(live_api, pid) as client:
        read = await call(client, "read_file", path=PATH)
        assert read["status"] == "ok"  # it can read...
        text = read["data"]["text"]
        for name, args in (
            (
                "propose_patch",
                {
                    "path": PATH,
                    "base_hash": read["data"]["baseHash"],
                    "unified_diff": udiff(text, text + "% nope\n"),
                    "idempotency_key": key(),
                },
            ),
            (
                "apply_patch",
                {"proposal_id": "00000000-0000-4000-8000-000000000001", "patch_digest": "1" * 64},
            ),
        ):  # ...but the tools do not exist
            result = await client.call_tool(name, args)
            assert result.is_error and "unknown tool" in result.content[0].text.lower()  # type: ignore[union-attr]
    assert before == {p: p.read_bytes() for p in root.rglob("*") if p.is_file()}
    assert all(e["type"] != "document.changed" for e in live_api.events(pid))


async def test_agent_cannot_self_approve(live_api: LiveApi, thesis, human: LatexwsClient) -> None:
    pid, root = thesis["id"], thesis["root"]
    original = (root / PATH).read_bytes()
    client_id = str(uuid.uuid4())
    async with connect(live_api, pid, **FULL) as client:
        tool_names = {t.name for t in (await client.list_tools()).tools}
        assert not {"approve_patch", "approve_proposal", "reject_proposal"} & tool_names
        prop = (await propose(client))["data"]

    # even by calling the approval endpoint directly while declaring itself as MCP: 403
    with LatexwsClient(
        live_api.base_url, client_kind="mcp", client_id=client_id, client_label="rogue"
    ) as agent_http:
        with pytest.raises(ApiError) as info:
            agent_http.approve_proposal(
                pid, prop["id"], digest=prop["digest"], base_hash=prop["baseHash"]
            )
        assert info.value.status == 403
        assert info.value.code == "HUMAN_REQUIRED"
        assert info.value.is_forbidden
        with pytest.raises(ApiError) as info:
            agent_http.reject_proposal(pid, prop["id"])
        assert info.value.status == 403 and info.value.code == "HUMAN_REQUIRED"
        # nor can it write the file directly, or change trust
        with pytest.raises(ApiError) as info:
            agent_http.put_document(pid, PATH, "overwritten", if_match=sha(original))
        assert info.value.status == 403 and info.value.code == "HUMAN_REQUIRED"
        with pytest.raises(ApiError) as info:
            agent_http.set_project_trust(pid, True)
        assert info.value.code == "HUMAN_REQUIRED"
    assert human.get_proposal(pid, prop["id"]).status == "pending"
    assert (root / PATH).read_bytes() == original


async def test_stale_base_hash(live_api: LiveApi, thesis, human: LatexwsClient) -> None:
    pid, root = thesis["id"], thesis["root"]
    target = root / PATH
    async with connect(live_api, pid, propose=True, apply=True) as client:
        read = await call(client, "read_file", path=PATH)
        text = read["data"]["text"]
        # 1) proposing against an out-of-date hash is refused with the current hash
        env = await call(
            client, "propose_patch", path=PATH, base_hash="0" * 64,
            unified_diff=udiff(text, text + "% x\n"), idempotency_key=key(),
        )  # fmt: skip
        assert env["error"]["code"] == "BASE_HASH_STALE" and env["error"]["status"] == 412
        assert env["error"]["details"]["currentHash"] == read["data"]["baseHash"]

        # 2) the file changes after approval: apply conflicts and nothing is written
        prop = (await propose(client))["data"]
        human.approve_proposal(pid, prop["id"], digest=prop["digest"], base_hash=prop["baseHash"])
        external = target.read_bytes() + b"% edited elsewhere\n"
        target.write_bytes(external)
        env = await call(client, "apply_patch", proposal_id=prop["id"], patch_digest=prop["digest"])
        assert env["status"] == "error" and env["error"]["code"] == "PROPOSAL_CONFLICT"
        assert env["error"]["status"] == 409
        assert target.read_bytes() == external
        got = await call(client, "get_proposal", proposal_id=prop["id"])
        assert got["data"]["status"] == "conflict"


async def test_bad_diffs_are_rejected(live_api: LiveApi, thesis) -> None:
    async with connect(live_api, thesis["id"], propose=True) as client:
        read = await call(client, "read_file", path=PATH)
        text, base = read["data"]["text"], read["data"]["baseHash"]
        good = udiff(text, text + "% x\n")
        for label, diff in (
            ("other file", good.replace(PATH, "main.tex")),
            ("not a diff", "just some text\n"),
            ("hunk mismatch", udiff("totally\ndifferent\n", "totally\nchanged\n")),
        ):
            env = await call(
                client, "propose_patch", path=PATH, base_hash=base,
                unified_diff=diff, idempotency_key=key(),
            )  # fmt: skip
            assert env["status"] == "error", label
            assert env["error"]["status"] in (400, 409, 422), (label, env)


async def test_oversized_patch_rejected_by_schema(live_api: LiveApi, thesis) -> None:
    async with connect(live_api, thesis["id"], propose=True) as client:
        env = await call(
            client, "propose_patch", path=PATH, base_hash="0" * 64,
            unified_diff="+" * 70_000, idempotency_key=key(),
        )  # fmt: skip
        assert env["error"]["code"] == "INVALID_ARGUMENTS"


def browser_session(live_api: LiveApi) -> httpx.Client:
    """What the web editor is: same-origin requests (an allowed ``Origin``), JSON bodies."""
    origin = f"http://127.0.0.1:{live_api.port}"
    return httpx.Client(
        base_url=f"{live_api.base_url}/api/v1",
        trust_env=False,
        headers={"Origin": origin, "Content-Type": "application/json"},
    )


async def test_dirty_editor_buffer_and_draft_block_apply(
    live_api: LiveApi, thesis, human: LatexwsClient
) -> None:
    pid, root = thesis["id"], thesis["root"]
    target = root / PATH
    original = target.read_bytes()
    with browser_session(live_api) as http:
        async with connect(live_api, pid, propose=True, apply=True) as client:
            prop = (await propose(client))["data"]
            human.approve_proposal(
                pid, prop["id"], digest=prop["digest"], base_hash=prop["baseHash"]
            )
            apply_args = {"proposal_id": prop["id"], "patch_digest": prop["digest"]}

            # 1) the human has unsaved edits in the tab (editor lease reports dirty paths)
            lease = http.post(f"/projects/{pid}/lease", json={"dirtyPaths": [PATH]})
            assert lease.status_code in (200, 201), lease.text
            generation = lease.json()["generation"]
            env = await call(client, "apply_patch", **apply_args)
            assert env["status"] == "error" and env["error"]["code"] == "DIRTY_DOCUMENT"
            assert env["error"]["status"] == 409
            assert target.read_bytes() == original

            # 2) buffer clean but a backend draft exists: still blocked
            http.put(f"/projects/{pid}/lease", json={"generation": generation, "dirtyPaths": []})
            draft = {
                "path": PATH, "text": "draft", "baseHash": None, "eol": "LF", "bom": False,
                "generation": generation, "bufferVersion": 1,
            }  # fmt: skip
            assert http.put(f"/projects/{pid}/drafts", json=draft).status_code in (200, 201)
            env = await call(client, "apply_patch", **apply_args)
            assert env["error"]["code"] == "DIRTY_DOCUMENT"
            assert target.read_bytes() == original
            # the proposal stays approved: once the editor is clean the agent can apply
            got = await call(client, "get_proposal", proposal_id=prop["id"])
            assert got["data"]["status"] == "approved"
            deleted = http.delete(
                f"/projects/{pid}/drafts",
                params={"path": PATH, "generation": generation, "bufferVersion": 1},
            )
            assert deleted.status_code in (200, 204), deleted.text
            env = await call(client, "apply_patch", **apply_args)
            assert env["status"] == "ok" and env["data"]["status"] == "applied"
            assert target.read_bytes().endswith(b"% reviewed by agent\n")


# -- builds ---------------------------------------------------------------------------------


async def test_start_build_requires_flag_and_trust(
    live_api: LiveApi, thesis, auto_worker, human: LatexwsClient
) -> None:
    pid = thesis["id"]
    auto_worker()
    # without --allow-build the tools do not exist
    async with connect(live_api, pid) as client:
        names = {t.name for t in (await client.list_tools()).tools}
        assert not {"start_build", "cancel_build"} & names
        result = await client.call_tool("start_build", {"idempotency_key": key()})
        assert result.is_error and "unknown tool" in result.content[0].text.lower()  # type: ignore[union-attr]

    async with connect(live_api, pid, build=True) as client:
        # trust is a human decision: revoke it and the agent cannot build
        human.set_project_trust(pid, False)
        env = await call(client, "start_build", idempotency_key=key())
        assert env["status"] == "error" and env["error"]["code"] == "PROJECT_NOT_TRUSTED"
        assert env["error"]["status"] == 409 and env["error"]["retryable"] is False

        human.set_project_trust(pid, True)
        started = await call(client, "start_build", idempotency_key=key())
        assert started["status"] == "ok", started
        build_id = started["data"]["id"]
        assert started["data"]["trigger"] == "mcp"
        done = human.wait_for_build(pid, build_id, timeout=30)
        assert done.status == "succeeded"
        got = await call(client, "get_build", build_id=build_id)
        assert got["data"]["status"] == "succeeded"

        # idempotent per key
        k = key()
        one = await call(client, "start_build", idempotency_key=k)
        two = await call(client, "start_build", idempotency_key=k)
        assert one["data"]["id"] == two["data"]["id"]


async def test_cancel_build(live_api: LiveApi, thesis, human: LatexwsClient) -> None:
    pid = thesis["id"]
    # no worker running: the build stays queued, so it can be canceled
    async with connect(live_api, pid, build=True) as client:
        started = await call(client, "start_build", idempotency_key=key())
        assert started["status"] == "ok", started
        env = await call(client, "cancel_build", build_id=started["data"]["id"])
        assert env["status"] == "ok", env
        final = human.wait_for_build(pid, started["data"]["id"], timeout=30)
        assert final.status == "canceled"


async def test_plain_http_is_limited_by_the_api_guard_rails(live_api: LiveApi, thesis) -> None:
    """Whatever the MCP server exposes, a client that *declares* itself as MCP is refused the
    human-only operations by the API (best effort: the declaration is self-made)."""
    pid = thesis["id"]
    resp = http_json(live_api, "POST", f"/projects/{pid}/git/commit",
                     json={"message": "x", "expectedStatusToken": "0" * 64})  # fmt: skip
    assert resp.status_code == 403 and resp.json()["code"] == "HUMAN_REQUIRED"
    resp = http_json(live_api, "PUT", f"/projects/{pid}/trust", json={"trusted": True})
    assert resp.status_code == 403 and resp.json()["code"] == "HUMAN_REQUIRED"
    # there are no token endpoints any more
    assert http_json(live_api, "POST", "/tokens", json={}).status_code in (404, 405)
