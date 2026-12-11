"""profile add / list / remove: a profile is a base URL and a default project, never a secret."""

from __future__ import annotations

import json
import os
import stat
from pathlib import Path
from typing import Any

from cli_support import Cli, LiveApi


def mode(path: Path) -> int:
    return stat.S_IMODE(path.stat().st_mode)


def stored(cli: Cli) -> dict[str, Any]:
    return json.loads((cli.config / "config.json").read_text())


def test_add_saves_base_url_and_default_project_only(
    cli: Cli, live_api: LiveApi, project: dict[str, Any]
) -> None:
    result = cli.run(
        "profile", "add", "thesis", "--base-url", live_api.base_url, "--project", "paper", "--json"
    )
    assert result.exit_code == 0, (result.stdout, result.stderr)
    assert json.loads(result.stdout) == {
        "profile": "thesis",
        "baseUrl": live_api.base_url,
        "projectId": project["id"],  # the name was resolved through the API
    }
    config = stored(cli)
    assert set(config) == {"version", "defaultProfile", "profiles"}
    assert config["profiles"]["thesis"] == {
        "baseUrl": live_api.base_url,
        "projectId": project["id"],
    }
    assert mode(cli.config / "config.json") == 0o600
    # a profile with a default project lets commands omit --project
    files = cli.json("--profile", "thesis", "file", "list")
    assert "main.tex" in json.dumps(files)


def test_add_without_project_stores_just_the_url(cli: Cli, live_api: LiveApi) -> None:
    out = cli.json("profile", "add", "plain", "--base-url", live_api.base_url)
    assert out == {"profile": "plain", "baseUrl": live_api.base_url, "projectId": None}
    assert stored(cli)["profiles"]["plain"] == {"baseUrl": live_api.base_url}


def test_add_never_talks_to_the_api_without_a_project(cli: Cli) -> None:
    result = cli.run("profile", "add", "far", "--base-url", "http://127.0.0.1:9")
    assert result.exit_code == 0, result.stderr  # nothing to resolve, nothing to validate


def test_add_as_first_profile_becomes_default(cli: Cli, live_api: LiveApi) -> None:
    assert cli.run("profile", "add", "agent", "--base-url", live_api.base_url).exit_code == 0
    cli.run("profile", "add", "second", "--base-url", live_api.base_url)
    listing = cli.json("profile", "list")
    assert listing["default"] == "agent"
    cli.run("profile", "add", "third", "--base-url", live_api.base_url, "--default")
    assert cli.json("profile", "list")["default"] == "third"


def test_there_is_no_token_option_or_stdin_reading(cli: Cli) -> None:
    for extra in (["--token", "x"], ["--token-stdin"], ["--secret-file", "f"]):
        result = cli.run("profile", "add", "x", *extra, input="lws_secret\n")
        assert result.exit_code == 2, extra
        assert "No such option" in result.stderr
    help_text = cli.run("profile", "add", "--help").stdout.lower()
    assert "token" not in help_text and "secret" not in help_text and "stdin" not in help_text
    assert not (cli.config / "config.json").exists()


def test_add_with_unknown_or_unreachable_project(cli: Cli, live_api: LiveApi) -> None:
    unknown = cli.run("profile", "add", "a", "--base-url", live_api.base_url, "-p", "ghost")
    assert unknown.exit_code == 4, unknown.stderr
    far = cli.run(
        "profile", "add", "b", "--base-url", "http://127.0.0.1:9", "-p", "x", "--timeout", "2"
    )
    assert far.exit_code == 8, far.stderr
    assert not (cli.config / "config.json").exists()  # nothing was stored


def test_existing_profile_needs_force(cli: Cli, live_api: LiveApi) -> None:
    args = ("profile", "add", "agent", "--base-url", live_api.base_url)
    assert cli.run(*args).exit_code == 0
    clash = cli.run(*args, "--base-url", "http://127.0.0.1:1")
    assert clash.exit_code == 5
    assert stored(cli)["profiles"]["agent"]["baseUrl"] == live_api.base_url
    forced = cli.run("profile", "add", "agent", "--base-url", "http://127.0.0.1:1", "--force")
    assert forced.exit_code == 0
    assert stored(cli)["profiles"]["agent"]["baseUrl"] == "http://127.0.0.1:1"


def test_force_keeps_the_existing_url_and_project_when_not_overridden(
    cli: Cli, live_api: LiveApi, project: dict[str, Any]
) -> None:
    cli.run("profile", "add", "p", "--base-url", live_api.base_url, "-p", "paper")
    again = cli.json("profile", "add", "p", "--force")
    assert again["baseUrl"] == live_api.base_url and again["projectId"] == project["id"]


def test_list_shows_name_url_project_and_default_marker(
    cli: Cli, live_api: LiveApi, project: dict[str, Any]
) -> None:
    # the `project` fixture already saved a profile called "default" (just a base URL)
    cli.run("profile", "add", "one", "--base-url", live_api.base_url, "-p", "paper", "--default")
    cli.run("profile", "add", "two", "--base-url", "http://127.0.0.1:1")
    listing = cli.json("profile", "list")
    assert listing["default"] == "one"
    assert listing["profiles"] == [
        {"name": "default", "default": False, "baseUrl": live_api.base_url, "projectId": None},
        {"name": "one", "default": True, "baseUrl": live_api.base_url, "projectId": project["id"]},
        {"name": "two", "default": False, "baseUrl": "http://127.0.0.1:1", "projectId": None},
    ]
    human = cli.run("profile", "list")
    assert human.exit_code == 0
    header = human.stdout.splitlines()[0].split()
    assert header == ["NAME", "DEFAULT", "BASE", "URL", "PROJECT"]
    assert "*" in human.stdout and live_api.base_url in human.stdout


def test_remove_forgets_the_profile_and_resets_the_default(cli: Cli, live_api: LiveApi) -> None:
    cli.run("profile", "add", "agent", "--base-url", live_api.base_url)
    removed = cli.run("profile", "remove", "agent")
    assert removed.exit_code == 0 and "Removed profile" in removed.stdout
    assert "token" not in (removed.stdout + removed.stderr).lower()
    config = stored(cli)
    assert config["profiles"] == {} and config["defaultProfile"] == "default"
    assert cli.run("profile", "remove", "agent").exit_code == 4


def test_old_profile_files_still_load_and_are_cleaned_up(cli: Cli, live_api: LiveApi) -> None:
    """Configs written by older versions carry token/scope keys: they are ignored, never read,
    and dropped the next time the file is rewritten."""
    cli.config.mkdir(parents=True)
    (cli.config / "credentials").mkdir()
    legacy_token = cli.config / "credentials" / "old.token"
    legacy_token.write_text("lws_" + "A" * 43 + "\n")
    (cli.config / "config.json").write_text(
        json.dumps(
            {
                "version": 1,
                "defaultProfile": "old",
                "profiles": {
                    "old": {
                        "baseUrl": live_api.base_url,
                        "tokenStorage": "file",
                        "principalId": "p1",
                        "label": "latexws cli",
                        "kind": "cli",
                        "expiresAt": "2030-01-01T00:00:00+00:00",
                        "scopes": ["admin"],
                        "instance": "default",
                        "projectId": None,
                    }
                },
            }
        )
    )
    # it loads, is the default, and works without ever sending the legacy token anywhere
    assert cli.json("profile", "list")["profiles"][0]["baseUrl"] == live_api.base_url
    assert cli.json("project", "list") == {"items": []}
    cli.run("profile", "add", "new", "--base-url", live_api.base_url)
    assert stored(cli)["profiles"]["old"] == {"baseUrl": live_api.base_url}  # rewritten clean
    assert legacy_token.exists()  # not touched until the profile is removed
    cli.run("profile", "remove", "old")
    assert not legacy_token.exists()


def test_profile_file_is_private_and_a_broken_one_is_a_clear_error(cli: Cli) -> None:
    cli.run("profile", "add", "a", "--base-url", "http://127.0.0.1:1")
    assert mode(cli.config / "config.json") == 0o600 and mode(cli.config) == 0o700
    (cli.config / "config.json").write_text("{not json")
    result = cli.run("profile", "list", "--json")
    assert result.exit_code == 1
    assert json.loads(result.stderr)["error"]["code"] == "INVALID_PROFILE"
    assert "login" not in result.stderr


def test_invalid_profile_name_is_a_usage_error(cli: Cli) -> None:
    result = cli.run("profile", "add", "../evil", "--base-url", "http://127.0.0.1:1")
    assert result.exit_code == 2
    assert not (cli.xdg / "evil").exists() and not os.path.exists(cli.config / "config.json")
