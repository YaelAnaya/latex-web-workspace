"""Unit tests for pure helpers: TTLs, env files, redaction, profile store, paths."""

from __future__ import annotations

import os
import stat
from pathlib import Path

import pytest

from latex_cli import config
from latex_cli.commands.tokens import parse_ttl
from latex_cli.exit_codes import CliError, ExitCode
from latex_cli.output import dumps, redact


def test_parse_ttl() -> None:
    assert parse_ttl("7d") == 7 * 86400
    assert parse_ttl("12h") == 43200 and parse_ttl("90m") == 5400 and parse_ttl("3600") == 3600
    assert parse_ttl("1w") == 604800 and parse_ttl(" 2D ") == 172800
    for bad in ("", "d", "-5d", "1.5d", "10y", "59s", "366d"):
        with pytest.raises(CliError) as info:
            parse_ttl(bad)
        assert info.value.exit_code == ExitCode.USAGE


def test_config_dir_honours_xdg(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "x"))
    assert config.config_dir() == tmp_path / "x" / "latexws"
    monkeypatch.setenv("XDG_CONFIG_HOME", "relative/ignored")  # XDG: relative paths are invalid
    monkeypatch.setenv("HOME", str(tmp_path / "h"))
    assert config.config_dir() == Path.home() / ".config" / "latexws"
    monkeypatch.delenv("XDG_CONFIG_HOME")
    assert config.config_dir() == Path.home() / ".config" / "latexws"


def test_env_file_roundtrip_and_quoting() -> None:
    values = {"WORKSPACE_DIR": "/home/u/my projects/ü $HOME", "WEB_PORT": "8080"}
    text = config.render_env_file(values)
    assert "WORKSPACE_DIR='/home/u/my projects/ü $HOME'" in text  # single quotes: no expansion
    assert config.parse_env_file(text) == values
    with pytest.raises(CliError):
        config.render_env_file({"A": "it's"})
    with pytest.raises(CliError):
        config.render_env_file({"A": "line\nbreak"})


def test_profile_names_are_validated() -> None:
    for ok in ("default", "thesis-agent", "a.b_c", "A1"):
        assert config.validate_name(ok) == ok
    for bad in ("", "../x", "a/b", ".hidden", "-x", "a b", "x" * 65, "a\x00b"):
        with pytest.raises(CliError):
            config.validate_name(bad)


def test_write_private_is_atomic_and_0600(tmp_path: Path) -> None:
    target = tmp_path / "d" / "f"
    config.write_private(target, "one")
    config.write_private(target, "two")
    assert target.read_text() == "two" and stat.S_IMODE(target.stat().st_mode) == 0o600
    assert stat.S_IMODE(target.parent.stat().st_mode) == 0o700
    assert [p.name for p in target.parent.iterdir()] == ["f"]  # no temp files left behind
    os.chmod(target, 0o644)
    config.write_private(target, "three")
    assert stat.S_IMODE(target.stat().st_mode) == 0o600


def test_profile_store_roundtrip(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LATEXWS_NO_KEYRING", "1")
    store = config.ProfileStore(tmp_path)
    assert store.get("default") is None and store.names() == []
    store.put(
        config.Profile("agent", "http://127.0.0.1:1", "file", scopes=["project:read"]),
        make_default=True,
    )
    assert store.default_name() == "agent"
    assert store.set_token("agent", "lws_secret") == "file"
    assert store.get_token("agent", "file") == "lws_secret"
    loaded = store.get("agent")
    assert loaded is not None and loaded.scopes == ["project:read"]
    store.delete("agent")
    assert store.get("agent") is None and store.get_token("agent") is None


def test_corrupt_profile_file_is_a_clear_error(tmp_path: Path) -> None:
    store = config.ProfileStore(tmp_path)
    (tmp_path / "config.json").write_text("{not json")
    with pytest.raises(CliError) as info:
        store.get("default")
    assert info.value.code == "INVALID_PROFILE"


def test_redaction() -> None:
    token = "lws_" + "A1b2" * 11
    session = "lwss_" + "x" * 43
    assert redact(f"token {token} and {session}") == "token [redacted-token] and [redacted-token]"
    assert "Bearer [redacted]" in redact("Authorization: Bearer abcdefghijklmnop")
    assert token not in dumps({"message": f"bad {token}"})
    assert token in dumps({"token": token}, redact_secrets=False)
    assert redact("plain text lws_ok") == "plain text lws_ok"
