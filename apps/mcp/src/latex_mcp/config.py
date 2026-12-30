"""Connection settings and the capability flags of one ``latexws-mcp`` process.

There is no authentication (ADR-0006). What a ``latexws-mcp`` process may do is decided here,
by command-line flags, and enforced by *not registering* the tools that were not allowed:

* ``--project`` is required: the process is bound to exactly one project; no tool takes a
  project argument.
* default = read-only tools; ``--allow-propose``, ``--allow-apply`` (needs ``--allow-propose``),
  ``--allow-build``, ``--allow-git-read``, ``--allow-research`` and
  ``--allow-library-proposals`` each add their own tools. There is never a tool to
  approve, reject, trust, write files or commit: approval is a human act in the web UI or with
  ``latexws proposal approve``.

Honest limitation: these flags constrain the agent's *tool surface*, not the machine. An agent
that also has shell access can call the local HTTP API directly, exactly as it can edit files on
disk. The client identity this process sends (``X-Latexws-Client: mcp``, a random per-process
client id and a label) is self-declared: it feeds audit, UX and best-effort guard rails in the
API, never a credential.

``--profile NAME`` resolves like the CLI (``latex_cli.config.ProfileStore``: base URL and default
project, no secrets). ``LATEXWS_PROJECT`` is not honoured; use ``--project`` or the profile's
project.
"""

from __future__ import annotations

import os
import re
from dataclasses import dataclass

from latex_cli.config import DEFAULT_PROFILE, Profile, ProfileStore
from latexws_client import DEFAULT_BASE_URL

PROFILE_ENV = "LATEXWS_PROFILE"
BASE_URL_ENV = "LATEXWS_BASE_URL"
DEFAULT_LABEL = "latexws-mcp"
_LABEL_RE = re.compile(r"^[\x20-\x7e]{1,100}$")


class ConfigError(Exception):
    """Startup configuration problem (reported on stderr; the process exits non-zero)."""


@dataclass(frozen=True)
class Settings:
    profile_name: str
    base_url: str
    project: str  # UUID or alias; resolved lazily on first use
    label: str = DEFAULT_LABEL
    allow_propose: bool = False
    allow_apply: bool = False
    allow_build: bool = False
    allow_git_read: bool = False
    allow_research: bool = False
    allow_library_proposals: bool = False
    timeout: float = 30.0


def validate_label(label: str) -> str:
    if not _LABEL_RE.match(label):
        raise ConfigError("--label must be 1-100 printable ASCII characters")
    return label


def load_settings(
    profile: str | None = None,
    base_url: str | None = None,
    project: str | None = None,
    *,
    label: str = DEFAULT_LABEL,
    allow_propose: bool = False,
    allow_apply: bool = False,
    allow_build: bool = False,
    allow_git_read: bool = False,
    allow_research: bool = False,
    allow_library_proposals: bool = False,
    store: ProfileStore | None = None,
    timeout: float = 30.0,
) -> Settings:
    if allow_apply and not allow_propose:
        raise ConfigError(
            "--allow-apply requires --allow-propose (a patch can only be applied after "
            "this server proposed it)"
        )
    validate_label(label)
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
    bound = (project or "").strip() or ((stored.project_id or "").strip() if stored else "")
    if not bound:
        raise ConfigError(
            "no project: pass --project <id|name> (or set a default project on the profile). "
            "latexws-mcp is bound to exactly one project"
        )
    return Settings(
        profile_name=name,
        base_url=resolved_url,
        project=bound,
        label=label,
        allow_propose=allow_propose,
        allow_apply=allow_apply,
        allow_build=allow_build,
        allow_git_read=allow_git_read,
        allow_research=allow_research,
        allow_library_proposals=allow_library_proposals,
        timeout=timeout,
    )
