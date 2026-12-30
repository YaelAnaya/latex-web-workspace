"""git and proposal commands against the real API (git needs the host's git binary)."""

from __future__ import annotations

import difflib
import shutil
from typing import Any
from uuid import uuid4

import pytest
from cli_support import Cli, LiveApi
from latexws_client import ApiError, LatexwsClient

pytestmark = pytest.mark.skipif(shutil.which("git") is None, reason="git not installed")


def test_git_flow_init_stage_commit_log(
    live_cli: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    before = live_cli.json("git", "status", "-p", "paper")
    assert before["repository"] is False
    assert "git init" in live_cli.run("git", "status", "-p", "paper").stdout

    init = live_cli.json("git", "init", "-p", "paper")
    assert init["repository"] is True and (live_api.projects_root / "paper" / ".git").is_dir()
    status = live_cli.json("git", "status", "-p", "paper")
    assert [c["path"] for c in status["untracked"]] == ["main.tex"]

    empty = live_cli.run("git", "commit", "-p", "paper", "-m", "x")
    assert empty.exit_code == 2 and "nothing staged" in empty.stderr

    staged = live_cli.json("git", "stage", "-p", "paper", "--path", "main.tex")
    assert [c["path"] for c in staged["staged"]] == ["main.tex"] and staged["canCommit"] is True

    committed = live_cli.json(
        "git",
        "commit",
        "-p",
        "paper",
        "-m",
        "Initial draft ünï",
        "--author-name",
        "Ada Lovelace",
        "--author-email",
        "ada@example.org",
    )
    assert committed["commit"]["authorName"] == "Ada Lovelace"
    assert committed["commit"]["subject"] == "Initial draft ünï"
    log = live_cli.json("git", "log", "-p", "paper")
    assert [i["subject"] for i in log["items"]] == ["Initial draft ünï"]
    clean = live_cli.json("git", "status", "-p", "paper")
    assert clean["staged"] == [] and clean["untracked"] == []


def test_git_diff_unstage_and_bad_arguments(
    live_cli: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    live_cli.json("git", "init", "-p", "paper")
    live_cli.json("git", "stage", "-p", "paper", "--path", "main.tex")
    live_cli.json(
        "git",
        "commit",
        "-p",
        "paper",
        "-m",
        "base",
        "--author-name",
        "Ada",
        "--author-email",
        "ada@example.org",
    )
    (live_api.projects_root / "paper" / "main.tex").write_text("changed ünï\n", encoding="utf-8")
    diff = live_cli.run("git", "diff", "-p", "paper", "--path", "main.tex")
    assert diff.exit_code == 0 and "+changed ünï" in diff.stdout
    as_json = live_cli.json("git", "diff", "-p", "paper", "--path", "main.tex")
    assert as_json["staged"] is False and "+changed" in as_json["text"]
    live_cli.json("git", "stage", "-p", "paper", "--path", "main.tex")
    staged = live_cli.json("git", "diff", "-p", "paper", "--path", "main.tex", "--staged")
    assert "+changed" in staged["text"]
    unstaged = live_cli.json("git", "unstage", "-p", "paper", "--path", "main.tex")
    assert unstaged["staged"] == []
    assert live_cli.run("git", "stage", "-p", "paper").exit_code == 2  # no --path
    assert (
        live_cli.run(
            "git", "commit", "-p", "paper", "-m", "x", "--author-name", "only name"
        ).exit_code
        == 2
    )
    stale = live_cli.run("git", "stage", "-p", "paper", "--path", "../escape")
    assert stale.exit_code in (2, 4)


def test_git_requires_a_trusted_project(live_cli: Cli) -> None:
    live_cli.json("project", "create", "--name", "u", "--path", "u")
    denied = live_cli.run("git", "status", "-p", "u")
    assert denied.exit_code == 5, denied.stderr  # 409 PROJECT_NOT_TRUSTED


# -- proposals -----------------------------------------------------------------------------------


def agent_client(live_api: LiveApi) -> LatexwsClient:
    """An MCP-style client: declares ``mcp`` and a per-process id, like ``latexws-mcp`` does."""
    return LatexwsClient(
        live_api.base_url, client_kind="mcp", client_id=str(uuid4()), client_label="agent"
    )


def make_proposal(agent: LatexwsClient, project_id: str, live_cli: Cli) -> Any:
    doc = live_cli.json("file", "read", "-p", "paper", "--path", "main.tex")
    new_text = doc["text"].replace("\\end{document}", "Agent was here.\n\\end{document}")
    diff = "".join(
        difflib.unified_diff(
            doc["text"].splitlines(True), new_text.splitlines(True), "a/main.tex", "b/main.tex"
        )
    )
    return agent.create_proposal(
        project_id, path="main.tex", base_hash=doc["diskHash"], unified_diff=diff
    )


def test_proposal_review_approve_apply(
    live_cli: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    agent = agent_client(live_api)
    proposal = make_proposal(agent, project["id"], live_cli)
    listed = live_cli.json("proposal", "list", "-p", "paper")
    assert [i["id"] for i in listed["items"]] == [proposal.id]
    shown = live_cli.json("proposal", "show", "-p", "paper", "--proposal", proposal.id)
    assert shown["digest"] == proposal.digest and "Agent was here." in shown["unifiedDiff"]
    human = live_cli.run("proposal", "show", "-p", "paper", "--proposal", proposal.id)
    assert "+Agent was here." in human.stdout and proposal.digest in human.stdout

    declined = live_cli.run(
        "proposal", "approve", "-p", "paper", "--proposal", proposal.id, input="n\n"
    )
    assert declined.exit_code == 1 and "+Agent was here." in declined.stderr  # diff was shown
    assert (
        live_cli.json("proposal", "show", "-p", "paper", "--proposal", proposal.id)["status"]
        == "pending"
    )
    blind = live_cli.run("proposal", "approve", "-p", "paper", "--proposal", proposal.id, "--yes")
    assert blind.exit_code == 2 and "--digest" in blind.stderr
    wrong = live_cli.run(
        "proposal",
        "approve",
        "-p",
        "paper",
        "--proposal",
        proposal.id,
        "--yes",
        "--digest",
        "0" * 64,
    )
    assert wrong.exit_code == 5

    approved = live_cli.json(
        "proposal",
        "approve",
        "-p",
        "paper",
        "--proposal",
        proposal.id,
        "--yes",
        "--digest",
        proposal.digest,
    )
    assert approved["status"] == "approved"
    applied = agent.apply_proposal(project["id"], proposal.id, digest=proposal.digest)
    assert applied.status == "applied"
    assert "Agent was here." in (live_api.projects_root / "paper" / "main.tex").read_text()


def test_proposal_interactive_approve_and_reject(
    live_cli: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    agent = agent_client(live_api)
    first = make_proposal(agent, project["id"], live_cli)
    ok = live_cli.run("proposal", "approve", "-p", "paper", "--proposal", first.id, input="y\n")
    assert ok.exit_code == 0 and "Approved" in ok.stdout
    second = make_proposal(agent, project["id"], live_cli)
    rejected = live_cli.json("proposal", "reject", "-p", "paper", "--proposal", second.id)
    assert rejected["status"] == "rejected"
    only = live_cli.json("proposal", "list", "-p", "paper", "--status", "rejected")
    assert [i["id"] for i in only["items"]] == [second.id]
    unknown = live_cli.run(
        "proposal", "show", "-p", "paper", "--proposal", "00000000-0000-4000-8000-000000000000"
    )
    assert unknown.exit_code == 4


def test_an_mcp_client_cannot_approve_its_own_proposal_and_the_cli_can(
    live_cli: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    agent = agent_client(live_api)
    proposal = make_proposal(agent, project["id"], live_cli)
    # an mcp-declaring client is refused by the API (best-effort guard rail, not security)
    with pytest.raises(ApiError) as refused:
        agent.approve_proposal(
            project["id"], proposal.id, digest=proposal.digest, base_hash=proposal.base_hash
        )
    assert refused.value.status == 403 and refused.value.code == "HUMAN_REQUIRED"
    still = live_cli.json("proposal", "show", "-p", "paper", "--proposal", proposal.id)
    assert still["status"] == "pending"
    # the CLI is the human path: it approves, and the proposing client then applies
    approved = live_cli.json(
        "proposal",
        "approve",
        "-p",
        "paper",
        "--proposal",
        proposal.id,
        "--yes",
        "--digest",
        proposal.digest,
    )
    assert approved["status"] == "approved"
    assert approved["approvedByKind"] == "cli"
    applied = agent.apply_proposal(project["id"], proposal.id, digest=proposal.digest)
    assert applied.status == "applied"


def test_the_cli_sees_proposals_of_every_mcp_client(
    live_cli: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    first = make_proposal(agent_client(live_api), project["id"], live_cli)
    second = make_proposal(agent_client(live_api), project["id"], live_cli)
    listed = live_cli.json("proposal", "list", "-p", "paper")
    assert {i["id"] for i in listed["items"]} == {first.id, second.id}
    assert {i["proposerKind"] for i in listed["items"]} == {"mcp"}
