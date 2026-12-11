"""Cross-cutting CLI contract: exit codes, --help, JSON/colour, global flags, stdout hygiene."""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path
from typing import Any

import httpx
import pytest
import typer.main
from cli_support import Cli, LiveApi

from latex_cli.app import app
from latex_cli.exit_codes import ExitCode

ANSI = re.compile(r"\x1b\[")


# -- --help for every command ------------------------------------------------------------------


def walk(command: Any, prefix: tuple[str, ...] = ()) -> list[tuple[str, ...]]:
    found = [prefix]
    for name, sub in getattr(command, "commands", {}).items():
        found += walk(sub, (*prefix, name))
    return found


ALL_COMMANDS = walk(typer.main.get_command(app))


def test_command_tree_matches_the_documented_surface() -> None:
    expected = {
        ("instance", "init"),
        ("instance", "up"),
        ("instance", "down"),
        ("instance", "status"),
        ("doctor",),
        ("profile", "add"),
        ("profile", "list"),
        ("profile", "remove"),
        ("project", "list"),
        ("project", "create"),
        ("project", "open"),
        ("project", "info"),
        ("project", "trust"),
        ("file", "list"),
        ("file", "read"),
        ("file", "write"),
        ("file", "mkdir"),
        ("file", "rename"),
        ("file", "delete"),
        ("build", "start"),
        ("build", "status"),
        ("build", "cancel"),
        ("build", "logs"),
        ("pdf", "download"),
        ("diagnostics", "list"),
        ("mcp", "serve"),
        ("git", "status"),
        ("git", "diff"),
        ("git", "log"),
        ("git", "init"),
        ("git", "stage"),
        ("git", "unstage"),
        ("git", "commit"),
        ("proposal", "list"),
        ("proposal", "show"),
        ("proposal", "approve"),
        ("proposal", "reject"),
    }
    assert expected <= set(ALL_COMMANDS)
    # authentication is gone (ADR-0006): no login/logout/token commands exist anymore
    assert not {c[0] for c in ALL_COMMANDS if c} & {"login", "logout", "token"}


def test_exit_code_enum_matches_the_documented_values() -> None:
    assert [(c.name, int(c)) for c in ExitCode] == [
        ("OK", 0),
        ("FAILURE", 1),
        ("USAGE", 2),
        ("FORBIDDEN", 3),
        ("NOT_FOUND", 4),
        ("CONFLICT", 5),
        ("BUILD_FAILED", 6),
        ("TIMEOUT", 7),
        ("UNAVAILABLE", 8),
    ]


def test_help_lists_exit_code_3_as_forbidden_and_no_auth_wording(cli: Cli) -> None:
    result = cli.run("--help")
    flat = " ".join(result.stdout.split())
    assert "3 forbidden" in flat
    for word in ("login", "logout", "token", "auth"):
        assert word not in flat.lower(), word


@pytest.mark.parametrize("path", ALL_COMMANDS, ids=lambda p: " ".join(p) or "latexws")
def test_help_for_every_command(cli: Cli, path: tuple[str, ...]) -> None:
    result = cli.run(*path, "--help")
    assert result.exit_code == 0, result.stderr
    assert "Usage:" in result.stdout and "latexws" in result.stdout
    assert not ANSI.search(result.stdout)
    groups = {c for c in ALL_COMMANDS if any(o[: len(c)] == c and o != c for o in ALL_COMMANDS)}
    if path not in groups:
        # every leaf command accepts the global flags after its name
        for flag in ("--json", "--quiet", "--no-color", "--timeout", "--base-url"):
            assert flag in result.stdout, (path, flag)


# -- exit codes: one scenario per class --------------------------------------------------------


def test_exit_0_success(live_cli: Cli) -> None:
    assert live_cli.run("project", "list").exit_code == 0


def test_exit_1_generic_failures(
    live_cli: Cli, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("PATH", str(tmp_path / "nothing"))
    mcp = live_cli.run("mcp", "serve")
    assert mcp.exit_code == 1 and "latexws-mcp is not installed" in mcp.stderr
    live_cli.json("project", "create", "--name", "p", "--path", "p")
    declined = live_cli.run("project", "trust", "-p", "p", input="n\n")
    assert declined.exit_code == 1


def test_exit_2_usage(live_cli: Cli) -> None:
    for args in (
        ("nosuchcommand",),
        ("project", "create"),  # missing --path
        ("file", "read"),  # missing --path
        ("--timeout", "0", "project", "list"),
        ("build", "start", "--engine", "bash"),
        ("project", "info"),  # no project given
        ("login",),  # removed command
        ("token", "list"),  # removed command group
    ):
        result = live_cli.run(*args)
        assert result.exit_code == 2, (args, result.stderr)


def declare_headers(monkeypatch: pytest.MonkeyPatch, **headers: str) -> None:
    """Make every request of the CLI carry extra headers, as a hostile or misdeclared caller
    would. The CLI has no option for this (it never sends ``Origin`` and always declares
    ``cli``), and the server answers for real: this only injects the request header, it does
    not fake the response."""
    send = httpx.Client.send

    def patched(self: httpx.Client, request: httpx.Request, **kw: Any) -> httpx.Response:  # noqa: ANN401
        for key, value in headers.items():
            request.headers[key] = value
        return send(self, request, **kw)

    monkeypatch.setattr(httpx.Client, "send", patched)


def test_exit_3_forbidden_cross_origin(
    live_cli: Cli, project: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    declare_headers(monkeypatch, Origin="http://evil.test")
    result = live_cli.run("project", "list", "--json")
    assert result.exit_code == 3, (result.stdout, result.stderr)
    body = json.loads(result.stderr)
    assert body["error"]["code"] == "CROSS_ORIGIN_FORBIDDEN" and body["error"]["status"] == 403
    assert body["exitCode"] == 3 and result.stdout == ""
    human = live_cli.run("project", "list")
    assert human.exit_code == 3 and human.stderr.startswith("error:")
    for stale_hint in ("login", "logged in", "token"):
        assert stale_hint not in human.stderr.lower()


def test_exit_3_forbidden_human_required(
    live_cli: Cli, project: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    declare_headers(monkeypatch, **{"X-Latexws-Client": "mcp"})
    refused = live_cli.run("project", "create", "--name", "x", "--path", "x", "--json")
    assert refused.exit_code == 3, (refused.stdout, refused.stderr)
    assert json.loads(refused.stderr)["error"]["code"] == "HUMAN_REQUIRED"
    assert live_cli.run("project", "list").exit_code == 0  # reads stay allowed for agents


def test_other_client_errors_are_not_exit_3(live_cli: Cli, project: dict[str, Any]) -> None:
    # a 4xx that is not 403 never maps to "forbidden"
    assert live_cli.run("project", "info", "-p", "ghost").exit_code == 4
    assert live_cli.run("build", "start", "--engine", "bash").exit_code == 2


def test_commands_need_no_login(cli: Cli, live_api: LiveApi) -> None:
    result = cli.run("project", "list", "--json", "--base-url", live_api.base_url)
    assert result.exit_code == 0 and json.loads(result.stdout) == {"items": []}
    assert not (cli.config / "credentials").exists()


def test_exit_4_not_found(live_cli: Cli, project: dict[str, Any]) -> None:
    gone = "00000000-0000-4000-8000-000000000000"
    assert live_cli.run("project", "info", "-p", gone).exit_code == 4
    assert live_cli.run("file", "read", "-p", "paper", "--path", "ghost.tex").exit_code == 4


def test_exit_5_conflict(live_cli: Cli, project: dict[str, Any]) -> None:
    again = live_cli.run("project", "create", "--name", "dup", "--path", "paper", "--register")
    assert again.exit_code == 5
    stale = live_cli.run(
        "file", "write", "-p", "paper", "--path", "main.tex", "--if-match", "0" * 64, input="x"
    )
    assert stale.exit_code == 5


def test_exit_8_service_unavailable(cli: Cli) -> None:
    dead = cli.run("project", "list", "--base-url", "http://127.0.0.1:9")
    assert dead.exit_code == 8 and "cannot reach" in dead.stderr
    as_json = cli.run(
        "project",
        "list",
        "--json",
        "--base-url",
        "http://127.0.0.1:9",
    )
    body = json.loads(as_json.stderr)
    assert as_json.exit_code == 8 and body["error"]["code"] == "CONNECTION_FAILED"
    assert body["exitCode"] == 8 and as_json.stdout == ""


def test_exit_7_for_request_timeouts(
    cli: Cli, live_api: LiveApi, monkeypatch: pytest.MonkeyPatch
) -> None:
    import httpx

    def hang(self: Any, request: Any, **kw: Any) -> Any:  # noqa: ANN401
        raise httpx.ReadTimeout("slow", request=request)

    monkeypatch.setattr(httpx.Client, "send", hang)
    result = cli.run("project", "list", "--base-url", live_api.base_url)
    assert result.exit_code == 7 and "timed out" in result.stderr


# -- JSON, colour, stdout/stderr discipline ----------------------------------------------------


def test_json_is_one_parseable_object_without_colour(
    live_cli: Cli, project: dict[str, Any]
) -> None:
    commands = [
        ("project", "list"),
        ("project", "info", "-p", "paper"),
        ("file", "list", "-p", "paper"),
        ("file", "read", "-p", "paper", "--path", "main.tex"),
        ("build", "list", "-p", "paper"),
        ("doctor",),
        ("diagnostics", "list", "-p", "paper"),
    ]
    for args in commands:
        for env in ({}, {"FORCE_COLOR": "1"}, {"TERM": "xterm-256color", "FORCE_COLOR": "1"}):
            result = live_cli.run(*args, "--json", env=env)
            assert result.exit_code in (0, 4), (args, result.stderr)
            if result.exit_code == 0:
                assert result.stdout.count("\n") == 1, args  # exactly one line, one object
                assert isinstance(json.loads(result.stdout), dict)
            assert not ANSI.search(result.stdout + result.stderr), (args, env)


def test_no_color_flag_and_env_strip_styling(live_cli: Cli, project: dict[str, Any]) -> None:
    coloured = live_cli.run("project", "list", env={"FORCE_COLOR": "1"})
    assert ANSI.search(coloured.stdout)  # sanity: styling exists when forced
    for args, env in (
        (("project", "list", "--no-color"), {"FORCE_COLOR": "1"}),
        (("--no-color", "project", "list"), {"FORCE_COLOR": "1"}),
        (("project", "list"), {"FORCE_COLOR": "1", "NO_COLOR": "1"}),
    ):
        plain = live_cli.run(*args, env=env)
        assert plain.exit_code == 0 and not ANSI.search(plain.stdout + plain.stderr)


def test_global_flags_work_before_and_after_the_command(
    live_cli: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    before = live_cli.run("--json", "project", "list")
    after = live_cli.run("project", "list", "--json")
    assert json.loads(before.stdout) == json.loads(after.stdout)
    wrong_url = live_cli.run("--base-url", "http://127.0.0.1:9", "project", "list")
    assert wrong_url.exit_code == 8
    override = live_cli.run(
        "--base-url", "http://127.0.0.1:9", "project", "list", "--base-url", live_api.base_url
    )
    assert override.exit_code == 0  # the command-level flag wins
    version = live_cli.run("--version")
    assert version.exit_code == 0 and version.stdout.startswith("latexws ")


def test_quiet_hides_notes_but_not_the_result_or_errors(
    live_cli: Cli, project: dict[str, Any]
) -> None:
    noisy = live_cli.run("file", "read", "-p", "paper", "--path", "main.tex")
    quiet = live_cli.run("file", "read", "-p", "paper", "--path", "main.tex", "--quiet")
    assert noisy.stdout == quiet.stdout and noisy.stderr and not quiet.stderr
    err = live_cli.run("project", "info", "-p", "ghost", "--quiet")
    assert err.exit_code == 4 and "error:" in err.stderr  # errors are never suppressed
    done = live_cli.run("project", "trust", "-p", "paper", "--yes", "--quiet")
    assert done.exit_code == 0 and done.stdout == ""


def test_stdout_carries_only_the_result(live_cli: Cli, project: dict[str, Any]) -> None:
    result = live_cli.run("project", "create", "--name", "n", "--path", "n")
    assert "not trusted yet" in result.stderr  # advice goes to stderr
    assert "not trusted yet" not in result.stdout
    err = live_cli.run("project", "info", "-p", "ghost")
    assert err.stdout == "" and err.stderr.startswith("error:")


def test_error_messages_carry_the_request_id(live_cli: Cli, project: dict[str, Any]) -> None:
    result = live_cli.run("file", "read", "-p", "paper", "--path", "ghost.tex")
    assert re.search(r"\(request lws-[0-9a-f]{16}\)", result.stderr)


def test_markup_in_user_data_is_printed_verbatim(live_cli: Cli, project: dict[str, Any]) -> None:
    live_cli.json(
        "file", "write", "-p", "paper", "--path", "[bold red]x.tex", "--create", input="x"
    )
    listing = live_cli.run("file", "list", "-p", "paper")
    assert "[bold red]x.tex" in listing.stdout


def test_unexpected_exceptions_are_reported_without_a_traceback(
    live_cli: Cli, monkeypatch: pytest.MonkeyPatch
) -> None:
    import latexws_client

    def boom(self: Any) -> Any:  # noqa: ANN401
        raise RuntimeError("kaboom")

    monkeypatch.setattr(latexws_client.LatexwsClient, "iter_projects", boom)
    result = live_cli.run("project", "list")
    assert result.exit_code == 1 and "Traceback" not in result.stderr
    assert "kaboom" in result.stderr


def test_mcp_serve_execs_the_adapter_with_the_profile(
    live_cli: Cli, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    bin_dir = tmp_path / "mcpbin"
    bin_dir.mkdir()
    exe = bin_dir / "latexws-mcp"
    exe.write_text("#!/bin/sh\nexit 0\n")
    exe.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_dir}{os.pathsep}{os.environ['PATH']}")
    calls: list[tuple[str, list[str]]] = []
    monkeypatch.setattr(os, "execv", lambda path, argv: calls.append((path, argv)))
    result = live_cli.run("mcp", "serve", "--profile", "agent", "--extra", "x")
    assert result.exit_code == 0 and result.stdout == ""
    assert calls == [
        (str(exe), [str(exe), "--profile", "agent", "--transport", "stdio", "--extra", "x"])
    ]
    assert live_cli.run("mcp", "serve", "--transport", "http").exit_code == 2


def test_python_module_entry_point_runs(cli: Cli) -> None:
    import subprocess

    done = subprocess.run(  # noqa: S603
        [sys.executable, "-m", "latex_cli", "--version"],
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
    )
    assert done.returncode == 0 and done.stdout.startswith("latexws ")
