"""Profiles and per-instance configuration (all outside the repository).

There is no authentication (ADR-0006), so nothing here is a secret.

Layout under ``$XDG_CONFIG_HOME/latexws`` (default ``~/.config/latexws``)::

    config.json                    default profile + profiles (name -> baseUrl, projectId), 0600
    instances/<name>/instance.env  Docker Compose variables of one installation, mode 0600

Files left behind by older versions (``credentials/``, ``bootstrap.secret``, extra profile
keys) are never read; unknown profile keys are ignored.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import tempfile
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from latexws_client import DEFAULT_BASE_URL
from pydantic.alias_generators import to_camel, to_snake

from .exit_codes import CliError, ExitCode

APP_DIR_NAME = "latexws"
DEFAULT_PROFILE = "default"
DEFAULT_INSTANCE = "default"
_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")


def config_dir() -> Path:
    if os.name == "nt":  # pragma: no cover - Windows is smoke-tested only
        base = Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming")
    else:
        xdg = os.environ.get("XDG_CONFIG_HOME", "")
        base = Path(xdg) if xdg and os.path.isabs(xdg) else Path.home() / ".config"
    return base / APP_DIR_NAME


def validate_name(name: str, what: str = "profile") -> str:
    if not _NAME_RE.match(name):
        raise CliError(
            f"invalid {what} name {name!r}: use 1-64 letters, digits, '.', '_' or '-'",
            ExitCode.USAGE,
            code="USAGE",
        )
    return name


def ensure_private_dir(path: Path) -> Path:
    path.mkdir(parents=True, exist_ok=True)
    with contextlib.suppress(OSError):
        os.chmod(path, 0o700)
    return path


def write_private(path: Path, data: str | bytes) -> None:
    """Atomically write ``data`` to ``path`` with mode 0600 (never briefly world-readable)."""
    raw = data.encode() if isinstance(data, str) else data
    ensure_private_dir(path.parent)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)  # created 0600
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(raw)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp, 0o600)
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(FileNotFoundError):
            os.unlink(tmp)
        raise


@dataclass
class Profile:
    """A named connection: API base URL and an optional default project (UUID)."""

    name: str
    base_url: str = DEFAULT_BASE_URL
    project_id: str | None = None

    def to_json(self) -> dict[str, Any]:
        return {to_camel(k): v for k, v in asdict(self).items() if k != "name" and v is not None}

    @classmethod
    def from_json(cls, name: str, raw: dict[str, Any]) -> Profile:
        """Unknown keys (written by older versions) are ignored."""
        known = {f for f in cls.__dataclass_fields__ if f != "name"}
        snake = {to_snake(k): v for k, v in raw.items()}
        return cls(name=name, **{k: v for k, v in snake.items() if k in known})


class ProfileStore:
    def __init__(self, root: Path | None = None) -> None:
        self.root = root or config_dir()

    @property
    def config_file(self) -> Path:
        return self.root / "config.json"

    def _legacy_token_file(self, name: str) -> Path:
        """Where older versions kept a token. Only ever deleted, never read."""
        return self.root / "credentials" / f"{validate_name(name)}.token"

    # -- profiles -------------------------------------------------------------------

    def _read(self) -> dict[str, Any]:
        try:
            data = json.loads(self.config_file.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {"version": 1, "defaultProfile": DEFAULT_PROFILE, "profiles": {}}
        except (OSError, ValueError) as exc:
            raise CliError(
                f"invalid profile configuration {self.config_file}: {type(exc).__name__}",
                ExitCode.FAILURE,
                code="INVALID_PROFILE",
                hint="fix or delete the file, then run `latexws profile add` again",
            ) from None
        if not isinstance(data, dict) or not isinstance(data.get("profiles", {}), dict):
            raise CliError(
                f"invalid profile configuration {self.config_file}",
                ExitCode.FAILURE,
                code="INVALID_PROFILE",
            )
        data.setdefault("profiles", {})
        return data

    def _write(self, data: dict[str, Any]) -> None:
        write_private(self.config_file, json.dumps(data, indent=2, sort_keys=True) + "\n")

    def default_name(self) -> str:
        return str(self._read().get("defaultProfile") or DEFAULT_PROFILE)

    def names(self) -> list[str]:
        return sorted(self._read()["profiles"])

    def get(self, name: str) -> Profile | None:
        raw = self._read()["profiles"].get(validate_name(name))
        return Profile.from_json(name, raw) if isinstance(raw, dict) else None

    def put(self, profile: Profile, *, make_default: bool = False) -> None:
        validate_name(profile.name)
        data = self._read()
        data["profiles"] = {
            n: Profile.from_json(n, raw).to_json()
            for n, raw in data["profiles"].items()
            if isinstance(raw, dict)
        }
        data["profiles"][profile.name] = profile.to_json()
        if make_default:
            data["defaultProfile"] = profile.name
        self._write(data)

    def delete(self, name: str) -> None:
        data = self._read()
        data["profiles"].pop(name, None)
        if data.get("defaultProfile") == name:
            data["defaultProfile"] = DEFAULT_PROFILE
        self._write(data)
        with contextlib.suppress(OSError):  # best effort: a token file of an older version
            self._legacy_token_file(name).unlink()


# -- instances ------------------------------------------------------------------------


def instance_dir(name: str, root: Path | None = None) -> Path:
    return (root or config_dir()) / "instances" / validate_name(name, "instance")


def compose_project_name(instance: str) -> str:
    return "latexws" if instance == DEFAULT_INSTANCE else f"latexws-{instance}"


@dataclass(frozen=True)
class InstanceConfig:
    name: str
    install_dir: Path
    workspace_dir: Path
    web_port: int
    env_file: Path

    @property
    def project_name(self) -> str:
        return compose_project_name(self.name)

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.web_port}"


def _quote_env(value: str) -> str:
    if any(c in value for c in "'\n\r\0"):
        raise CliError(
            f"cannot store value {value!r} in the instance file (quote or newline)",
            ExitCode.USAGE,
            code="USAGE",
        )
    return f"'{value}'"


def render_env_file(values: dict[str, str]) -> str:
    lines = ["# Generated by `latexws instance init`. Safe to edit; outside the repository."]
    lines += [f"{key}={_quote_env(value)}" for key, value in values.items()]
    return "\n".join(lines) + "\n"


def parse_env_file(text: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
            value = value[1:-1]
        out[key.strip()] = value
    return out


def load_instance(name: str, root: Path | None = None) -> InstanceConfig:
    directory = instance_dir(name, root)
    env_file = directory / "instance.env"
    try:
        values = parse_env_file(env_file.read_text(encoding="utf-8"))
        return InstanceConfig(
            name=name,
            install_dir=Path(values["LATEXWS_INSTALL_DIR"]),
            workspace_dir=Path(values["WORKSPACE_DIR"]),
            web_port=int(values.get("WEB_PORT", "8080")),
            env_file=env_file,
        )
    except FileNotFoundError:
        raise CliError(
            f"instance {name!r} is not initialised ({env_file} is missing)",
            ExitCode.NOT_FOUND,
            code="INSTANCE_NOT_FOUND",
            hint="run `latexws instance init --workspace-dir DIR`",
        ) from None
    except (KeyError, ValueError, OSError):
        raise CliError(
            f"instance file {env_file} is incomplete or unreadable",
            ExitCode.FAILURE,
            code="INSTANCE_INVALID",
            hint="run `latexws instance init` again",
        ) from None
