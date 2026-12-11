"""Connection settings: the same profile store as the ``latexws`` CLI.

``--profile NAME`` resolves exactly like the CLI (``latex_cli.config.ProfileStore``: profile
JSON + keyring/0600 token file under the XDG config directory). Differences, on purpose:

* ``LATEXWS_TOKEN`` is **not** honoured. An admin token lingering in the environment of the
  agent host must never silently replace the least-privilege MCP profile. Use
  ``LATEXWS_MCP_TOKEN`` to inject an MCP token explicitly (containers, CI).
* ``LATEXWS_PROJECT`` is not honoured; use ``--project`` or the profile's project.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field

from latex_cli.config import DEFAULT_PROFILE, Profile, ProfileStore
from latexws_client import DEFAULT_BASE_URL

MCP_TOKEN_ENV = "LATEXWS_MCP_TOKEN"  # noqa: S105 - name of an environment variable
PROFILE_ENV = "LATEXWS_PROFILE"
BASE_URL_ENV = "LATEXWS_BASE_URL"


class ConfigError(Exception):
    """Startup configuration problem (reported on stderr; the process exits non-zero)."""


@dataclass(frozen=True)
class Settings:
    profile_name: str
    base_url: str
    token: str | None = field(repr=False)  # never printed
    default_project: str | None = None
    timeout: float = 30.0
    profile_scopes: tuple[str, ...] = ()


def load_settings(
    profile: str | None = None,
    base_url: str | None = None,
    project: str | None = None,
    *,
    store: ProfileStore | None = None,
    timeout: float = 30.0,
) -> Settings:
    store = store or ProfileStore()
    try:
        name = profile or os.environ.get(PROFILE_ENV) or store.default_name() or DEFAULT_PROFILE
        stored: Profile | None = store.get(name)
    except Exception as exc:  # CliError (invalid name/config) or OSError
        message = getattr(exc, "message", None) or type(exc).__name__
        raise ConfigError(f"cannot load profile {profile or '(default)'!r}: {message}") from None
    resolved_url = (
        base_url
        or os.environ.get(BASE_URL_ENV)
        or (stored.base_url if stored else None)
        or DEFAULT_BASE_URL
    )
    token = (os.environ.get(MCP_TOKEN_ENV) or "").strip() or None
    if token is None and stored is not None:
        try:
            token = store.get_token(name, stored.token_storage)
        except Exception:  # noqa: BLE001 - locked keyring etc.; reported as "no token"
            token = None
    return Settings(
        profile_name=name,
        base_url=resolved_url,
        token=token,
        default_project=project or (stored.project_id if stored else None),
        timeout=timeout,
        profile_scopes=tuple(stored.scopes) if stored else (),
    )
