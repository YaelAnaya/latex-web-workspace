"""No authentication (ADR-0006): everything works without a login, and nothing secret exists.

Covers: commands against the real API with no profile at all, request headers (the CLI declares
itself and sends no credential), what ends up on disk, and ``latexws doctor``.
"""

from __future__ import annotations

import json
import stat
import sys
import types
from pathlib import Path
from typing import Any

import httpx
import pytest
from cli_support import Cli, LiveApi


def tree(root: Path) -> list[str]:
    return sorted(str(p.relative_to(root)) for p in root.rglob("*")) if root.exists() else []


@pytest.fixture
def seen_requests(monkeypatch: pytest.MonkeyPatch) -> list[httpx.Request]:
    """Record every request the CLI sends (the server still answers for real)."""
    seen: list[httpx.Request] = []
    send = httpx.Client.send

    def spy(self: httpx.Client, request: httpx.Request, **kw: Any) -> httpx.Response:  # noqa: ANN401
        seen.append(request)
        return send(self, request, **kw)

    monkeypatch.setattr(httpx.Client, "send", spy)
    return seen


def test_every_kind_of_command_works_with_no_profile_and_no_login(
    cli: Cli, live_api: LiveApi
) -> None:
    base = ["--base-url", live_api.base_url]
    created = cli.json("project", "create", "--name", "paper", "--path", "paper", *base)
    assert cli.json("project", "list", *base)["items"][0]["id"] == created["id"]
    assert cli.json("project", "trust", "-p", "paper", "--yes", *base)["trusted"] is True
    written = cli.run(
        "file", "write", "-p", "paper", "--path", "a.tex", "--create", *base, input="hello\n"
    )
    assert written.exit_code == 0, written.stderr
    assert cli.run("file", "read", "-p", "paper", "--path", "a.tex", *base).stdout == "hello\n"
    assert cli.json("git", "status", "-p", "paper", *base)  # a read-only Git call
    assert cli.json("build", "list", "-p", "paper", *base)["items"] == []
    # nothing was written to the configuration directory: no profile, no credentials
    assert tree(cli.config) == []


def test_the_cli_declares_itself_and_sends_no_credential(
    cli: Cli,
    live_api: LiveApi,
    seen_requests: list[httpx.Request],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # An old LATEXWS_TOKEN in the environment is not honoured (and not leaked either).
    monkeypatch.setenv("LATEXWS_TOKEN", "lws_" + "T" * 43)
    base = ["--base-url", live_api.base_url]
    cli.json("project", "create", "--name", "p", "--path", "p", *base)
    cli.json("project", "list", *base)
    assert seen_requests
    for request in seen_requests:
        headers = {k.lower(): v for k, v in request.headers.items()}
        assert headers["x-latexws-client"] == "cli", request.url
        for forbidden in ("authorization", "cookie", "x-csrf-token", "origin", "sec-fetch-site"):
            assert forbidden not in headers, (request.url, forbidden)
        assert "T" * 43 not in str(request.headers)
        if request.method in ("POST", "PUT", "PATCH", "DELETE"):
            assert headers["content-type"].startswith("application/json"), request.url


def test_no_auth_subcommands_remain(cli: Cli) -> None:
    for args in (("login",), ("logout",), ("token", "list"), ("token", "create")):
        result = cli.run(*args)
        assert result.exit_code == 2 and "No such command" in result.stderr, args
    root_help = cli.run("--help").stdout
    for word in ("login", "logout", "token"):
        assert f"\n  {word} " not in root_help


def test_profile_files_hold_no_secret_and_no_token_file_is_created(
    cli: Cli, live_api: LiveApi, project: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    # A keyring backend would be a secret store: prove the CLI never even imports one.
    trap = types.ModuleType("keyring")

    def boom(name: str) -> Any:  # noqa: ANN401
        raise AssertionError(f"keyring.{name} was used")

    trap.__getattr__ = boom  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "keyring", trap)
    monkeypatch.setenv("LATEXWS_TOKEN", "lws_" + "T" * 43)

    cli.run("profile", "add", "agent", "--base-url", live_api.base_url, "-p", "paper")
    cli.json("project", "list")
    cli.run("doctor")
    cli.run("profile", "list")

    config = json.loads((cli.config / "config.json").read_text())
    for profile in config["profiles"].values():
        assert set(profile) <= {"baseUrl", "projectId"}, profile
    assert not (cli.config / "credentials").exists()
    files = [p for p in cli.config.rglob("*") if p.is_file()]
    assert [p.name for p in files] == ["config.json"]
    text = (cli.config / "config.json").read_text()
    assert "lws_" not in text and "token" not in text.lower() and "secret" not in text.lower()
    assert stat.S_IMODE((cli.config / "config.json").stat().st_mode) == 0o600


def test_doctor_reports_checks_without_any_profile(cli: Cli, live_api: LiveApi) -> None:
    result = cli.run("doctor", "--json", "--base-url", live_api.base_url)
    assert result.exit_code == 0, (result.stdout, result.stderr)
    report = json.loads(result.stdout)
    names = {c["name"] for c in report["checks"]}
    assert {"cli", "profile", "api"} <= names and any(n.startswith("server.") for n in names)
    assert "auth" not in names
    assert report["serverVersion"] == "0.2.0"
    assert report["status"] == "warn"  # unsaved profile (and maybe no docker) is only a warning
    profile_check = next(c for c in report["checks"] if c["name"] == "profile")
    assert "login" not in profile_check["detail"]


def test_doctor_with_a_saved_profile_and_human_output(live_cli: Cli) -> None:
    result = live_cli.run("doctor", "--json")
    assert result.exit_code == 0, (result.stdout, result.stderr)
    profile = next(c for c in json.loads(result.stdout)["checks"] if c["name"] == "profile")
    assert profile["status"] == "ok"
    human = live_cli.run("doctor")
    assert human.exit_code == 0 and "api" in human.stdout and "server." in human.stdout


def test_doctor_with_a_dead_api_exits_8(cli: Cli) -> None:
    dead = cli.run("doctor", "--json", "--base-url", "http://127.0.0.1:9")
    assert dead.exit_code == 8
    checks = json.loads(dead.stdout)["checks"]
    assert any(c["name"] == "api" and c["status"] == "error" for c in checks)
    assert not any(c["name"].startswith("server.") for c in checks)


def test_doctor_with_a_forbidden_api_is_exit_3(
    cli: Cli, live_api: LiveApi, monkeypatch: pytest.MonkeyPatch
) -> None:
    send = httpx.Client.send

    def foreign(self: httpx.Client, request: httpx.Request, **kw: Any) -> httpx.Response:  # noqa: ANN401
        request.headers["Origin"] = "http://evil.test"  # the real server answers 403
        return send(self, request, **kw)

    monkeypatch.setattr(httpx.Client, "send", foreign)
    result = cli.run("doctor", "--json", "--base-url", live_api.base_url)
    assert result.exit_code == 3, (result.stdout, result.stderr)
    api = next(c for c in json.loads(result.stdout)["checks"] if c["name"] == "api")
    assert api["status"] == "error" and "CROSS_ORIGIN_FORBIDDEN" in api["detail"]
