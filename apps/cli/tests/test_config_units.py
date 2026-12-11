"""Unit tests for pure helpers: env files, profile store, paths."""

from __future__ import annotations

import json
import os
import stat
from pathlib import Path

import pytest

from latex_cli import config
from latex_cli.exit_codes import CliError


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


def test_profile_has_only_name_url_and_default_project() -> None:
    assert [f for f in config.Profile.__dataclass_fields__] == ["name", "base_url", "project_id"]
    assert config.Profile("a").to_json() == {"baseUrl": config.DEFAULT_BASE_URL}
    profile = config.Profile("a", "http://127.0.0.1:1", "11111111-1111-4111-8111-111111111111")
    assert profile.to_json() == {
        "baseUrl": "http://127.0.0.1:1",
        "projectId": "11111111-1111-4111-8111-111111111111",
    }


def test_profile_from_json_ignores_unknown_and_removed_keys() -> None:
    loaded = config.Profile.from_json(
        "old",
        {
            "baseUrl": "http://127.0.0.1:1",
            "projectId": "p",
            "tokenStorage": "keyring",
            "scopes": ["admin"],
            "principalId": "x",
            "label": "l",
            "kind": "cli",
            "expiresAt": "2030-01-01",
            "instance": "default",
            "somethingNew": 1,
        },
    )
    assert loaded == config.Profile("old", "http://127.0.0.1:1", "p")


def test_profile_store_roundtrip(tmp_path: Path) -> None:
    store = config.ProfileStore(tmp_path)
    assert store.get("default") is None and store.names() == []
    assert store.default_name() == config.DEFAULT_PROFILE
    store.put(config.Profile("agent", "http://127.0.0.1:1", "proj"), make_default=True)
    store.put(config.Profile("other", "http://127.0.0.1:2"))
    assert store.default_name() == "agent" and store.names() == ["agent", "other"]
    assert store.get("agent") == config.Profile("agent", "http://127.0.0.1:1", "proj")
    on_disk = json.loads((tmp_path / "config.json").read_text())
    assert on_disk["profiles"]["other"] == {"baseUrl": "http://127.0.0.1:2"}
    store.delete("agent")
    assert store.get("agent") is None and store.default_name() == config.DEFAULT_PROFILE
    assert not hasattr(store, "get_token") and not hasattr(store, "set_token")


def test_profile_store_drops_removed_keys_on_rewrite_and_deletes_legacy_token_file(
    tmp_path: Path,
) -> None:
    (tmp_path / "credentials").mkdir()
    legacy = tmp_path / "credentials" / "old.token"
    legacy.write_text("lws_whatever\n")
    (tmp_path / "config.json").write_text(
        json.dumps(
            {
                "version": 1,
                "defaultProfile": "old",
                "profiles": {"old": {"baseUrl": "http://127.0.0.1:1", "tokenStorage": "file"}},
            }
        )
    )
    store = config.ProfileStore(tmp_path)
    assert store.get("old") == config.Profile("old", "http://127.0.0.1:1")  # loads fine
    store.put(config.Profile("new"))
    assert json.loads((tmp_path / "config.json").read_text())["profiles"]["old"] == {
        "baseUrl": "http://127.0.0.1:1"
    }
    assert legacy.exists()  # only deleted together with its profile, and never read
    store.delete("old")
    assert not legacy.exists()


def test_instance_config_has_no_bootstrap_file(tmp_path: Path) -> None:
    assert "bootstrap_file" not in config.InstanceConfig.__dataclass_fields__
    directory = config.instance_dir("default", tmp_path)
    directory.mkdir(parents=True)
    # an instance.env written by an older version still loads (the extra key is ignored)
    (directory / "instance.env").write_text(
        "WORKSPACE_DIR='/w'\nBOOTSTRAP_FILE='/old/secret'\nWEB_PORT='9000'\n"
        "LATEXWS_INSTALL_DIR='/i'\n"
    )
    cfg = config.load_instance("default", tmp_path)
    assert cfg.web_port == 9000 and cfg.workspace_dir == Path("/w")


def test_corrupt_profile_file_is_a_clear_error(tmp_path: Path) -> None:
    store = config.ProfileStore(tmp_path)
    (tmp_path / "config.json").write_text("{not json")
    with pytest.raises(CliError) as info:
        store.get("default")
    assert info.value.code == "INVALID_PROFILE"
    assert "login" not in (info.value.hint or "")
