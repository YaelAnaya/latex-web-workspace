"""Profiles, token storage and per-instance configuration (all outside the repository).

Layout under ``$XDG_CONFIG_HOME/latexws`` (default ``~/.config/latexws``)::

    config.json                    default profile + profiles (no secrets), mode 0600
    credentials/<profile>.token    token when no keyring is available, mode 0600
    instances/<name>/instance.env  Docker Compose variables of one installation, mode 0600
    instances/<name>/bootstrap.secret   installation secret, mode 0600

The token goes to the OS keyring when the optional ``keyring`` package has a real backend
(``LATEXWS_NO_KEYRING=1`` disables it), else to a private file. Tokens are never logged.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import tempfile
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from latexws_client import DEFAULT_BASE_URL
from pydantic.alias_generators import to_camel, to_snake

from .exit_codes import CliError, ExitCode

APP_DIR_NAME = "latexws"
KEYRING_SERVICE = "latexws"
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
    name: str
    base_url: str = DEFAULT_BASE_URL
    token_storage: str | None = None  # "keyring" | "file" | None (no stored token)
    project_id: str | None = None  # default project (project-bound agent profiles)
    instance: str | None = None  # instance whose bootstrap secret `login` may use
    principal_id: str | None = None
    label: str | None = None
    kind: str | None = None
    expires_at: str | None = None
    scopes: list[str] = field(default_factory=list)

    def to_json(self) -> dict[str, Any]:
        return {
            to_camel(k): v for k, v in asdict(self).items() if k != "name" and v not in (None, [])
        }

    @classmethod
    def from_json(cls, name: str, raw: dict[str, Any]) -> Profile:
        known = {f for f in cls.__dataclass_fields__ if f != "name"}
        snake = {to_snake(k): v for k, v in raw.items()}
        return cls(name=name, **{k: v for k, v in snake.items() if k in known})


def _keyring() -> Any | None:
    if os.environ.get("LATEXWS_NO_KEYRING", "").lower() in ("1", "true", "yes"):
        return None
    try:
        import keyring  # type: ignore[import-not-found]  # noqa: PLC0415 - optional dep
        from keyring.backends import fail  # type: ignore[import-not-found]  # noqa: PLC0415
    except Exception:  # noqa: BLE001 - missing or broken keyring never blocks the CLI
        return None
    try:
        if isinstance(keyring.get_keyring(), fail.Keyring):
            return None
    except Exception:  # noqa: BLE001
        return None
    return keyring


class ProfileStore:
    def __init__(self, root: Path | None = None) -> None:
        self.root = root or config_dir()

    @property
    def config_file(self) -> Path:
        return self.root / "config.json"

    def _token_file(self, name: str) -> Path:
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
                hint="fix or delete the file, then run `latexws login` again",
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
        self.delete_token(name)

    # -- tokens ---------------------------------------------------------------------

    def set_token(self, name: str, token: str) -> str:
        """Store the token; returns ``"keyring"`` or ``"file"``."""
        validate_name(name)
        kr = _keyring()
        if kr is not None:
            try:
                kr.set_password(KEYRING_SERVICE, name, token)
            except Exception:  # noqa: BLE001 - locked/unsupported keyring: use the file
                kr = None
            if kr is not None:
                with contextlib.suppress(FileNotFoundError):
                    self._token_file(name).unlink()
                return "keyring"
        write_private(self._token_file(name), token + "\n")
        return "file"

    def get_token(self, name: str, storage: str | None = None) -> str | None:
        validate_name(name)
        if storage in (None, "keyring"):
            kr = _keyring()
            if kr is not None:
                try:
                    value = kr.get_password(KEYRING_SERVICE, name)
                except Exception:  # noqa: BLE001
                    value = None
                if value:
                    return str(value)
        try:
            value = self._token_file(name).read_text(encoding="utf-8").strip()
        except FileNotFoundError:
            return None
        return value or None

    def delete_token(self, name: str) -> None:
        validate_name(name)
        kr = _keyring()
        if kr is not None:
            with contextlib.suppress(Exception):
                kr.delete_password(KEYRING_SERVICE, name)
        with contextlib.suppress(FileNotFoundError):
            self._token_file(name).unlink()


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
    bootstrap_file: Path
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
            bootstrap_file=Path(values["BOOTSTRAP_FILE"]),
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
