"""token create / list / revoke and the profiles they produce."""

from __future__ import annotations

import json
import stat
from typing import Any

import httpx
from cli_support import Cli, LiveApi


def mode(path) -> int:  # noqa: ANN001
    return stat.S_IMODE(path.stat().st_mode)


def test_mcp_token_defaults_to_read_only_and_project_bound(
    logged_in: Cli, project: dict[str, Any]
) -> None:
    out = logged_in.json("token", "create", "--project", "paper")
    principal = out["principal"]
    assert out["token"].startswith("lws_")
    assert principal["kind"] == "mcp" and principal["projectId"] == project["id"]
    assert sorted(principal["scopes"]) == ["builds:read", "project:read"]  # nothing writable
    assert "admin" not in principal["scopes"]


def test_token_value_is_printed_exactly_once_on_creation(
    logged_in: Cli, project: dict[str, Any]
) -> None:
    created = logged_in.run("token", "create", "--project", "paper")
    assert created.exit_code == 0
    token = created.stdout.strip()
    assert token.startswith("lws_") and "shown only once" in created.stderr
    assert token not in created.stderr
    for args in (
        ("token", "list"),
        ("token", "list", "--json"),
        ("token", "list", "--include-revoked"),
    ):
        listed = logged_in.run(*args)
        assert listed.exit_code == 0 and token not in listed.stdout + listed.stderr


def test_scope_ttl_and_validation(logged_in: Cli, project: dict[str, Any]) -> None:
    out = logged_in.json(
        "token",
        "create",
        "--project",
        "paper",
        "--scope",
        "project:read",
        "--scope",
        "files:write",
        "--ttl",
        "2h",
        "--label",
        "writer",
    )
    assert sorted(out["principal"]["scopes"]) == ["files:write", "project:read"]
    assert out["principal"]["label"] == "writer"
    expires = out["principal"]["expiresAt"]
    assert expires.startswith("20")
    for bad in (
        ("--scope", "root"),
        ("--scope", "admin"),  # MCP tokens cannot be admin
        ("--ttl", "soon"),
        ("--ttl", "5s"),
        ("--ttl", "999d"),
    ):
        r = logged_in.run("token", "create", "--project", "paper", *bad)
        assert r.exit_code == 2, bad
    no_project = logged_in.run("token", "create")
    assert no_project.exit_code == 2 and "--project" in no_project.stderr
    cli_token = logged_in.json("token", "create", "--kind", "cli", "--scope", "project:read")
    assert cli_token["principal"]["projectId"] is None


def test_profile_option_saves_the_token_and_prints_nothing_secret(
    logged_in: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    result = logged_in.run(
        "token",
        "create",
        "--project",
        "paper",
        "--ttl",
        "7d",
        "--profile",
        "thesis-agent",
        "--json",
    )
    assert result.exit_code == 0, result.stderr
    out = json.loads(result.stdout)
    assert "token" not in out and out["profile"] == "thesis-agent"
    token_file = logged_in.config / "credentials" / "thesis-agent.token"
    token = token_file.read_text().strip()
    assert token.startswith("lws_") and mode(token_file) == 0o600
    assert token not in result.stdout + result.stderr
    stored = json.loads((logged_in.config / "config.json").read_text())["profiles"]["thesis-agent"]
    assert stored["projectId"] == project["id"] and stored["kind"] == "mcp"
    assert stored["baseUrl"] == live_api.base_url
    # the admin profile is still the default and still works
    assert logged_in.json("project", "list")["items"]


def test_the_saved_profile_is_read_only_and_project_scoped(
    logged_in: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    logged_in.run("token", "create", "--project", "paper", "--profile", "agent")
    # --project defaults to the profile's project
    info = logged_in.json("project", "info", "--profile", "agent")
    assert info["id"] == project["id"]
    doc = logged_in.json("file", "read", "--profile", "agent", "--path", "main.tex")
    assert doc["diskHash"]
    denied = logged_in.run(
        "file",
        "write",
        "--profile",
        "agent",
        "--path",
        "main.tex",
        "--if-match",
        doc["diskHash"],
        input="x",
    )
    assert denied.exit_code == 3, denied.stderr
    no_admin = logged_in.run("token", "list", "--profile", "agent")
    assert no_admin.exit_code == 3
    no_build = logged_in.run("build", "start", "--profile", "agent")
    assert no_build.exit_code == 3  # needs builds:run, which was not granted


def test_cannot_overwrite_the_profile_in_use(logged_in: Cli, project: dict[str, Any]) -> None:
    r = logged_in.run("token", "create", "--project", "paper", "--profile", "default")
    assert r.exit_code == 2 and "pick another profile" in r.stderr
    bad = logged_in.run("token", "create", "--project", "paper", "--profile", "../x")
    assert bad.exit_code == 2


def test_revoke_makes_the_token_unusable(
    logged_in: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    created = logged_in.json("token", "create", "--project", "paper")
    token = created["token"]
    headers = {"Authorization": f"Bearer {token}"}
    assert httpx.get(f"{live_api.base_url}/api/v1/projects", headers=headers).status_code == 200
    out = logged_in.json("token", "revoke", created["principal"]["id"])
    assert out == {"revoked": created["principal"]["id"]}
    assert httpx.get(f"{live_api.base_url}/api/v1/projects", headers=headers).status_code == 401
    active = logged_in.json("token", "list")["items"]
    assert created["principal"]["id"] not in [t["id"] for t in active]
    everything = logged_in.json("token", "list", "--include-revoked")["items"]
    revoked = [t for t in everything if t["id"] == created["principal"]["id"]]
    assert revoked and revoked[0]["revokedAt"]
    missing = logged_in.run("token", "revoke", "00000000-0000-4000-8000-000000000000")
    assert missing.exit_code == 4


def test_token_command_needs_admin(logged_in: Cli, project: dict[str, Any]) -> None:
    logged_in.run(
        "token", "create", "--kind", "cli", "--scope", "project:read", "--profile", "reader"
    )
    denied = logged_in.run("--profile", "reader", "token", "create", "--project", "paper")
    assert denied.exit_code == 3
