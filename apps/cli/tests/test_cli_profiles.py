"""profile add / list / remove: storing an existing token (from stdin only) in a named profile."""

from __future__ import annotations

import io
import json
import stat
import sys
from pathlib import Path
from typing import Any

import pytest
from cli_support import Cli, LiveApi

from latex_cli.commands.profile import read_token_from_stdin
from latex_cli.exit_codes import CliError


def mode(path: Path) -> int:
    return stat.S_IMODE(path.stat().st_mode)


def mcp_token(logged_in: Cli, project: str = "paper", *extra: str) -> str:
    out = logged_in.json("token", "create", "--project", project, *extra)
    return str(out["token"])


def test_add_stores_validated_token_privately_and_prints_no_secret(
    logged_in: Cli, live_api: LiveApi, project: dict[str, Any]
) -> None:
    token = mcp_token(logged_in)
    result = logged_in.run(
        "profile",
        "add",
        "thesis-agent",
        "--token-stdin",
        "--base-url",
        live_api.base_url,
        "--json",
        input=token + "\n",
    )
    assert result.exit_code == 0, (result.stdout, result.stderr)
    assert token not in result.stdout + result.stderr
    out = json.loads(result.stdout)
    assert out["profile"] == "thesis-agent" and out["tokenStorage"] == "file"
    assert out["principal"]["kind"] == "mcp" and out["principal"]["projectId"] == project["id"]
    assert "token" not in out
    token_file = logged_in.config / "credentials" / "thesis-agent.token"
    assert token_file.read_text().strip() == token and mode(token_file) == 0o600
    config_text = (logged_in.config / "config.json").read_text()
    assert token not in config_text and mode(logged_in.config / "config.json") == 0o600
    stored = json.loads(config_text)["profiles"]["thesis-agent"]
    assert stored["baseUrl"] == live_api.base_url and stored["projectId"] == project["id"]
    assert json.loads(config_text)["defaultProfile"] == "default"  # not hijacked

    # the new profile is usable by the rest of the CLI (and by latexws-mcp --profile)
    listed = logged_in.json("--profile", "thesis-agent", "project", "list")
    assert [p["id"] for p in listed["items"]] == [project["id"]]


def test_add_as_first_profile_becomes_default(
    logged_in: Cli, live_api: LiveApi, project: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    token = mcp_token(logged_in)
    fresh = Cli(logged_in.xdg.parent / "xdg2", logged_in.home)
    monkeypatch.setenv("XDG_CONFIG_HOME", str(fresh.xdg))
    result = fresh.run(
        "profile", "add", "agent", "--token-stdin", "--base-url", live_api.base_url, input=token
    )
    assert result.exit_code == 0, result.stderr
    assert "agent" in result.stdout and token not in result.stdout + result.stderr
    listing = fresh.json("profile", "list")
    assert listing["default"] == "agent"


def test_token_is_never_accepted_on_argv(logged_in: Cli) -> None:
    result = logged_in.run("profile", "add", "x", "--token", "lws_secret")
    assert result.exit_code == 2
    assert "lws_secret" not in result.stdout + result.stderr


def test_add_requires_the_token_stdin_flag(logged_in: Cli) -> None:
    result = logged_in.run("profile", "add", "x", input="lws_whatever\n")
    assert result.exit_code == 2 and "--token-stdin" in result.stderr
    assert logged_in.json("profile", "list")["profiles"][0]["name"] == "default"


@pytest.mark.parametrize("payload", ["", "  \n", "two words\n", "a\nb\n"])
def test_add_rejects_empty_or_malformed_input(logged_in: Cli, payload: str) -> None:
    result = logged_in.run("profile", "add", "x", "--token-stdin", input=payload)
    assert result.exit_code == 2
    assert [p["name"] for p in logged_in.json("profile", "list")["profiles"]] == ["default"]


def test_add_with_rejected_token_stores_nothing(
    logged_in: Cli, live_api: LiveApi, project: dict[str, Any]
) -> None:
    result = logged_in.run(
        "profile",
        "add",
        "bad",
        "--token-stdin",
        "--base-url",
        live_api.base_url,
        input="lws_" + "x" * 40,
    )
    assert result.exit_code == 3, (result.stdout, result.stderr)
    assert not (logged_in.config / "credentials" / "bad.token").exists()
    assert [p["name"] for p in logged_in.json("profile", "list")["profiles"]] == ["default"]


def test_add_with_unreachable_api_is_exit_8(logged_in: Cli) -> None:
    result = logged_in.run(
        "profile",
        "add",
        "far",
        "--token-stdin",
        "--base-url",
        "http://127.0.0.1:9",
        "--timeout",
        "2",
        input="lws_" + "x" * 40,
    )
    assert result.exit_code == 8, (result.stdout, result.stderr)
    assert not (logged_in.config / "credentials" / "far.token").exists()


def test_existing_profile_needs_force(
    logged_in: Cli, live_api: LiveApi, project: dict[str, Any]
) -> None:
    first = mcp_token(logged_in)
    second = mcp_token(logged_in)
    args = ("profile", "add", "agent", "--token-stdin", "--base-url", live_api.base_url)
    assert logged_in.run(*args, input=first).exit_code == 0
    clash = logged_in.run(*args, input=second)
    assert clash.exit_code == 5
    token_file = logged_in.config / "credentials" / "agent.token"
    assert token_file.read_text().strip() == first
    assert logged_in.run(*args, "--force", input=second).exit_code == 0
    assert token_file.read_text().strip() == second


def test_project_option_resolves_and_must_match_bound_tokens(
    logged_in: Cli, live_api: LiveApi, project: dict[str, Any]
) -> None:
    other = logged_in.json("project", "create", "--name", "other", "--path", "other")
    base = ("--token-stdin", "--base-url", live_api.base_url)
    unbound = logged_in.json("token", "create", "--kind", "cli", "--scope", "project:read")["token"]
    # an unbound CLI token takes the project from --project (name resolved through the API)
    result = logged_in.run("profile", "add", "a", *base, "--project", "other", input=unbound)
    assert result.exit_code == 0, (result.stdout, result.stderr)
    stored = json.loads((logged_in.config / "config.json").read_text())["profiles"]["a"]
    assert stored["projectId"] == other["id"]
    # a project-bound token refuses a different project
    bound = mcp_token(logged_in)
    clash = logged_in.run("profile", "add", "b", *base, "--project", "other", input=bound)
    assert clash.exit_code == 2 and "bound to project" in clash.stderr


def test_list_and_remove_never_expose_the_token(
    logged_in: Cli, live_api: LiveApi, project: dict[str, Any]
) -> None:
    token = mcp_token(logged_in)
    base = ["--base-url", live_api.base_url]
    assert (
        logged_in.run("profile", "add", "agent", "--token-stdin", *base, input=token).exit_code == 0
    )
    for args in (("profile", "list"), ("profile", "list", "--json")):
        listed = logged_in.run(*args)
        assert listed.exit_code == 0 and token not in listed.stdout + listed.stderr
        assert "agent" in listed.stdout
    removed = logged_in.run("profile", "remove", "agent")
    assert removed.exit_code == 0 and token not in removed.stdout + removed.stderr
    assert "still valid on the server" in removed.stderr
    assert not (logged_in.config / "credentials" / "agent.token").exists()
    assert [p["name"] for p in logged_in.json("profile", "list")["profiles"]] == ["default"]
    missing = logged_in.run("profile", "remove", "agent")
    assert missing.exit_code == 4


def test_removing_the_default_profile_resets_the_default(logged_in: Cli) -> None:
    assert logged_in.run("profile", "remove", "default").exit_code == 0
    config = json.loads((logged_in.config / "config.json").read_text())
    assert config["profiles"] == {} and config["defaultProfile"] == "default"


def test_invalid_profile_name_is_a_usage_error(logged_in: Cli) -> None:
    result = logged_in.run("profile", "add", "../evil", "--token-stdin", input="lws_x")
    assert result.exit_code == 2


def test_reading_from_a_terminal_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    class Tty(io.StringIO):
        def isatty(self) -> bool:
            return True

    monkeypatch.setattr(sys, "stdin", Tty("lws_secret"))
    with pytest.raises(CliError) as caught:
        read_token_from_stdin()
    assert "interactive terminal" in caught.value.message
