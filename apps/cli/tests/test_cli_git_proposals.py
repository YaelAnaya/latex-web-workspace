"""git and proposal commands against the real API (git needs the host's git binary)."""

from __future__ import annotations

import difflib
import shutil
from typing import Any

import pytest
from cli_support import Cli, LiveApi
from latexws_client import LatexwsClient

pytestmark = pytest.mark.skipif(shutil.which("git") is None, reason="git not installed")


def test_git_flow_init_stage_commit_log(
    logged_in: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    before = logged_in.json("git", "status", "-p", "paper")
    assert before["repository"] is False
    assert "git init" in logged_in.run("git", "status", "-p", "paper").stdout

    init = logged_in.json("git", "init", "-p", "paper")
    assert init["repository"] is True and (live_api.workspace / "paper" / ".git").is_dir()
    status = logged_in.json("git", "status", "-p", "paper")
    assert [c["path"] for c in status["untracked"]] == ["main.tex"]

    empty = logged_in.run("git", "commit", "-p", "paper", "-m", "x")
    assert empty.exit_code == 2 and "nothing staged" in empty.stderr

    staged = logged_in.json("git", "stage", "-p", "paper", "--path", "main.tex")
    assert [c["path"] for c in staged["staged"]] == ["main.tex"] and staged["canCommit"] is True

    committed = logged_in.json(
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
    log = logged_in.json("git", "log", "-p", "paper")
    assert [i["subject"] for i in log["items"]] == ["Initial draft ünï"]
    clean = logged_in.json("git", "status", "-p", "paper")
    assert clean["staged"] == [] and clean["untracked"] == []


def test_git_diff_unstage_and_bad_arguments(
    logged_in: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    logged_in.json("git", "init", "-p", "paper")
    logged_in.json("git", "stage", "-p", "paper", "--path", "main.tex")
    logged_in.json(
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
    (live_api.workspace / "paper" / "main.tex").write_text("changed ünï\n", encoding="utf-8")
    diff = logged_in.run("git", "diff", "-p", "paper", "--path", "main.tex")
    assert diff.exit_code == 0 and "+changed ünï" in diff.stdout
    as_json = logged_in.json("git", "diff", "-p", "paper", "--path", "main.tex")
    assert as_json["staged"] is False and "+changed" in as_json["text"]
    logged_in.json("git", "stage", "-p", "paper", "--path", "main.tex")
    staged = logged_in.json("git", "diff", "-p", "paper", "--path", "main.tex", "--staged")
    assert "+changed" in staged["text"]
    unstaged = logged_in.json("git", "unstage", "-p", "paper", "--path", "main.tex")
    assert unstaged["staged"] == []
    assert logged_in.run("git", "stage", "-p", "paper").exit_code == 2  # no --path
    assert (
        logged_in.run(
            "git", "commit", "-p", "paper", "-m", "x", "--author-name", "only name"
        ).exit_code
        == 2
    )
    stale = logged_in.run("git", "stage", "-p", "paper", "--path", "../escape")
    assert stale.exit_code in (2, 4)


def test_git_requires_a_trusted_project(logged_in: Cli) -> None:
    logged_in.json("project", "create", "--name", "u", "--path", "u")
    denied = logged_in.run("git", "status", "-p", "u")
    assert denied.exit_code in (3, 5), denied.stderr


# -- proposals -----------------------------------------------------------------------------------


def agent_client(logged_in: Cli, live_api: LiveApi, project: dict[str, Any]) -> LatexwsClient:
    out = logged_in.json(
        "token",
        "create",
        "--project",
        "paper",
        "--scope",
        "project:read",
        "--scope",
        "patches:propose",
        "--scope",
        "patches:apply",
    )
    return LatexwsClient(live_api.base_url, out["token"])


def make_proposal(agent: LatexwsClient, project_id: str, logged_in: Cli) -> Any:
    doc = logged_in.json("file", "read", "-p", "paper", "--path", "main.tex")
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
    logged_in: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    agent = agent_client(logged_in, live_api, project)
    proposal = make_proposal(agent, project["id"], logged_in)
    listed = logged_in.json("proposal", "list", "-p", "paper")
    assert [i["id"] for i in listed["items"]] == [proposal.id]
    shown = logged_in.json("proposal", "show", "-p", "paper", "--proposal", proposal.id)
    assert shown["digest"] == proposal.digest and "Agent was here." in shown["unifiedDiff"]
    human = logged_in.run("proposal", "show", "-p", "paper", "--proposal", proposal.id)
    assert "+Agent was here." in human.stdout and proposal.digest in human.stdout

    declined = logged_in.run(
        "proposal", "approve", "-p", "paper", "--proposal", proposal.id, input="n\n"
    )
    assert declined.exit_code == 1 and "+Agent was here." in declined.stderr  # diff was shown
    assert (
        logged_in.json("proposal", "show", "-p", "paper", "--proposal", proposal.id)["status"]
        == "pending"
    )
    blind = logged_in.run("proposal", "approve", "-p", "paper", "--proposal", proposal.id, "--yes")
    assert blind.exit_code == 2 and "--digest" in blind.stderr
    wrong = logged_in.run(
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

    approved = logged_in.json(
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
    assert "Agent was here." in (live_api.workspace / "paper" / "main.tex").read_text()


def test_proposal_interactive_approve_and_reject(
    logged_in: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    agent = agent_client(logged_in, live_api, project)
    first = make_proposal(agent, project["id"], logged_in)
    ok = logged_in.run("proposal", "approve", "-p", "paper", "--proposal", first.id, input="y\n")
    assert ok.exit_code == 0 and "Approved" in ok.stdout
    second = make_proposal(agent, project["id"], logged_in)
    rejected = logged_in.json("proposal", "reject", "-p", "paper", "--proposal", second.id)
    assert rejected["status"] == "rejected"
    only = logged_in.json("proposal", "list", "-p", "paper", "--status", "rejected")
    assert [i["id"] for i in only["items"]] == [second.id]
    unknown = logged_in.run(
        "proposal", "show", "-p", "paper", "--proposal", "00000000-0000-4000-8000-000000000000"
    )
    assert unknown.exit_code == 4


def test_an_agent_token_cannot_approve_its_own_proposal(
    logged_in: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    logged_in.run(
        "token",
        "create",
        "--project",
        "paper",
        "--scope",
        "project:read",
        "--scope",
        "patches:propose",
        "--profile",
        "agent",
    )
    agent_token = (logged_in.config / "credentials" / "agent.token").read_text().strip()
    proposal = make_proposal(
        LatexwsClient(live_api.base_url, agent_token), project["id"], logged_in
    )
    denied = logged_in.run(
        "proposal",
        "approve",
        "--profile",
        "agent",
        "--proposal",
        proposal.id,
        "--yes",
        "--digest",
        proposal.digest,
    )
    assert denied.exit_code == 3, denied.stderr  # MCP principals are never humans
    still = logged_in.json("proposal", "show", "-p", "paper", "--proposal", proposal.id)
    assert still["status"] == "pending"
