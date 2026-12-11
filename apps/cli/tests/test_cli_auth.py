"""login, logout, doctor, profile storage and secret hygiene."""

from __future__ import annotations

import json
import os
import re
import stat
from pathlib import Path

import httpx
import pytest
from cli_support import Cli, LiveApi


def mode(path: Path) -> int:
    return stat.S_IMODE(path.stat().st_mode)


def test_login_stores_profile_and_token_privately(cli: Cli, live_api: LiveApi) -> None:
    result = cli.run(
        "login",
        "--base-url",
        live_api.base_url,
        "--secret-file",
        str(live_api.secret_file),
        "--json",
    )
    assert result.exit_code == 0, result.stderr
    out = json.loads(result.stdout)
    assert out["profile"] == "default" and out["tokenStorage"] == "file"
    assert out["principal"]["kind"] == "cli" and "admin" in out["principal"]["scopes"]
    assert "token" not in out
    token_file = cli.config / "credentials" / "default.token"
    token = token_file.read_text().strip()
    assert token.startswith("lws_")
    assert mode(token_file) == 0o600
    assert mode(cli.config / "config.json") == 0o600
    assert mode(cli.config) == 0o700 and mode(cli.config / "credentials") == 0o700
    assert token not in result.stdout + result.stderr
    assert token not in (cli.config / "config.json").read_text()
    profile = json.loads((cli.config / "config.json").read_text())
    assert profile["defaultProfile"] == "default"
    assert profile["profiles"]["default"]["baseUrl"] == live_api.base_url


def test_login_with_wrong_secret_is_exit_3(cli: Cli, live_api: LiveApi, tmp_path: Path) -> None:
    bad = tmp_path / "bad.secret"
    bad.write_text("x" * 40)
    os.chmod(bad, 0o600)
    result = cli.run("login", "--base-url", live_api.base_url, "--secret-file", str(bad))
    assert result.exit_code == 3, result.stderr
    assert "error:" in result.stderr and "x" * 40 not in result.stdout + result.stderr
    assert not (cli.config / "credentials").exists()


def test_login_secret_file_problems(cli: Cli, live_api: LiveApi, tmp_path: Path) -> None:
    missing = cli.run(
        "login", "--base-url", live_api.base_url, "--secret-file", str(tmp_path / "nope")
    )
    assert missing.exit_code == 4
    nothing = cli.run("login", "--base-url", live_api.base_url)
    assert nothing.exit_code == 2 and "--secret-file" in nothing.stderr


def test_login_warns_about_loose_secret_permissions(cli: Cli, live_api: LiveApi) -> None:
    os.chmod(live_api.secret_file, 0o644)
    result = cli.run(
        "login", "--base-url", live_api.base_url, "--secret-file", str(live_api.secret_file)
    )
    assert result.exit_code == 0 and "chmod 600" in result.stderr


def test_commands_need_a_login(cli: Cli, live_api: LiveApi) -> None:
    result = cli.run("project", "list", "--base-url", live_api.base_url)
    assert result.exit_code == 3 and "latexws login" in result.stderr


def test_token_from_environment_variable(logged_in: Cli, live_api: LiveApi, tmp_path: Path) -> None:
    token = (logged_in.config / "credentials" / "default.token").read_text().strip()
    (logged_in.config / "credentials" / "default.token").unlink()
    assert logged_in.run("project", "list").exit_code == 3
    result = logged_in.run("project", "list", "--json", env={"LATEXWS_TOKEN": token})
    assert result.exit_code == 0 and json.loads(result.stdout) == {"items": []}


def test_logout_revokes_on_the_server_and_forgets_locally(
    logged_in: Cli, live_api: LiveApi
) -> None:
    token = (logged_in.config / "credentials" / "default.token").read_text().strip()
    out = logged_in.json("logout")
    assert out == {"profile": "default", "loggedOut": True, "revokedOnServer": True}
    assert not (logged_in.config / "credentials" / "default.token").exists()
    r = httpx.get(
        f"{live_api.base_url}/api/v1/projects", headers={"Authorization": f"Bearer {token}"}
    )
    assert r.status_code == 401  # revoked server-side, not just forgotten
    again = logged_in.run("logout")
    assert again.exit_code == 0
    assert logged_in.run("project", "list").exit_code == 3


def test_login_browser_prints_a_one_time_code_that_the_api_accepts(
    logged_in: Cli, live_api: LiveApi
) -> None:
    out = logged_in.json("login", "--browser")
    assert out["url"] == f"{live_api.base_url}/login" and 5 <= out["ttlSeconds"] <= 60
    r = httpx.post(
        f"{live_api.base_url}/api/v1/auth/session",
        json={"code": out["code"]},
        headers={"Origin": live_api.base_url},
    )
    assert r.status_code == 201 and r.json()["principal"]["kind"] == "browser"
    reuse = httpx.post(
        f"{live_api.base_url}/api/v1/auth/session",
        json={"code": out["code"]},
        headers={"Origin": live_api.base_url},
    )
    assert reuse.status_code in (401, 403)  # single use
    human = logged_in.run("login", "--browser")
    assert human.exit_code == 0 and "One-time login code" in human.stdout
    assert f"{live_api.base_url}/login" in human.stdout


def test_login_browser_bootstraps_first_when_logged_out(cli: Cli, live_api: LiveApi) -> None:
    result = cli.run(
        "login",
        "--browser",
        "--json",
        "--base-url",
        live_api.base_url,
        "--secret-file",
        str(live_api.secret_file),
    )
    assert result.exit_code == 0, result.stderr
    assert json.loads(result.stdout)["code"]
    assert (cli.config / "credentials" / "default.token").exists()


def test_doctor_reports_checks_and_never_secrets(logged_in: Cli, live_api: LiveApi) -> None:
    result = logged_in.run("doctor", "--json")
    assert result.exit_code == 0, (result.stdout, result.stderr)
    report = json.loads(result.stdout)
    names = {c["name"] for c in report["checks"]}
    assert {"cli", "profile", "api"} <= names and any(n.startswith("server.") for n in names)
    assert report["serverVersion"] == "0.2.0"
    token = (logged_in.config / "credentials" / "default.token").read_text().strip()
    assert (
        token not in result.stdout and live_api.secret_file.read_text().strip() not in result.stdout
    )
    human = logged_in.run("doctor")
    assert human.exit_code == 0 and "api" in human.stdout


def test_doctor_without_login_warns_and_with_dead_api_exits_8(cli: Cli, live_api: LiveApi) -> None:
    result = cli.run("doctor", "--json", "--base-url", live_api.base_url)
    assert result.exit_code == 0
    assert json.loads(result.stdout)["status"] == "warn"
    dead = cli.run("doctor", "--json", "--base-url", "http://127.0.0.1:9")
    assert dead.exit_code == 8
    assert any(
        c["name"] == "api" and c["status"] == "error" for c in json.loads(dead.stdout)["checks"]
    )


def test_doctor_with_a_rejected_token_is_exit_3(cli: Cli, live_api: LiveApi) -> None:
    result = cli.run(
        "doctor",
        "--json",
        "--base-url",
        live_api.base_url,
        env={"LATEXWS_TOKEN": "lws_" + "A" * 43},
    )
    assert result.exit_code == 3


def test_invalid_profile_names_cannot_escape_the_config_dir(cli: Cli, live_api: LiveApi) -> None:
    result = cli.run(
        "login",
        "--profile",
        "../evil",
        "--base-url",
        live_api.base_url,
        "--secret-file",
        str(live_api.secret_file),
    )
    assert result.exit_code == 2
    assert not (cli.xdg / "evil.token").exists()


def test_keyring_is_used_when_a_backend_exists(
    cli: Cli, live_api: LiveApi, monkeypatch: pytest.MonkeyPatch
) -> None:
    import sys
    import types

    store: dict[tuple[str, str], str] = {}
    fake = types.ModuleType("keyring")
    fake.set_password = lambda s, u, p: store.__setitem__((s, u), p)  # type: ignore[attr-defined]
    fake.get_password = lambda s, u: store.get((s, u))  # type: ignore[attr-defined]
    fake.delete_password = lambda s, u: store.pop((s, u), None)  # type: ignore[attr-defined]
    fake.get_keyring = lambda: object()  # type: ignore[attr-defined]
    backends = types.ModuleType("keyring.backends")
    fail = types.ModuleType("keyring.backends.fail")
    fail.Keyring = type("Keyring", (), {})  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "keyring", fake)
    monkeypatch.setitem(sys.modules, "keyring.backends", backends)
    monkeypatch.setitem(sys.modules, "keyring.backends.fail", fail)
    backends.fail = fail  # type: ignore[attr-defined]
    monkeypatch.delenv("LATEXWS_NO_KEYRING")
    out = cli.json(
        "login", "--base-url", live_api.base_url, "--secret-file", str(live_api.secret_file)
    )
    assert out["tokenStorage"] == "keyring"
    assert not (cli.config / "credentials").exists()
    assert store[("latexws", "default")].startswith("lws_")
    assert cli.json("project", "list") == {"items": []}  # read back from the keyring


def test_secrets_never_reach_stdout_or_stderr(logged_in: Cli, live_api: LiveApi) -> None:
    token = (logged_in.config / "credentials" / "default.token").read_text().strip()
    secret = live_api.secret_file.read_text().strip()
    logged_in.run("project", "create", "--name", "p", "--path", "p")
    outputs = []
    for args in (
        ("project", "list"),
        ("project", "list", "--json"),
        ("token", "list"),
        ("token", "list", "--json"),
        ("doctor",),
        ("project", "info", "--project", "p"),
        ("login", "--browser"),
        ("login", "--secret-file", str(live_api.secret_file)),
        ("file", "read", "--project", "p", "--path", "main.tex"),
        ("project", "list", "--base-url", "http://127.0.0.1:9"),
    ):
        r = logged_in.run(*args)
        outputs.append(r.stdout + r.stderr)
    blob = "\n".join(outputs)
    assert token not in blob and secret not in blob
    assert not re.search(r"lws_[A-Za-z0-9_-]{20,}", blob.replace("lws_cli_placeholder", ""))
