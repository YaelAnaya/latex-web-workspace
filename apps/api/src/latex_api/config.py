"""Runtime configuration (environment prefix ``LATEXWS_``).

List settings accept a JSON array or a comma-separated string, e.g.
``LATEXWS_ALLOWED_ORIGINS=http://127.0.0.1:8080,http://localhost:8080``.
"""

from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import Annotated, Any
from urllib.parse import urlsplit

from pydantic import AliasChoices, Field, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


def _default_data_dir() -> Path:
    """``<repo>/.data`` in a source checkout (gitignored), else ``./.data``."""
    here = Path(__file__).resolve()
    if len(here.parents) > 4:
        repo = here.parents[4]
        if (repo / "pyproject.toml").is_file() and (repo / "apps" / "api").is_dir():
            return repo / ".data"
    return Path.cwd() / ".data"


_DATA = _default_data_dir()

DEFAULT_ALLOWED_HOSTS = [
    "127.0.0.1:8000",
    "localhost:8000",
    "127.0.0.1:5173",
    "localhost:5173",
    "127.0.0.1:8080",
    "localhost:8080",
]
# The app's own origins (ADR-0006): the Vite dev server (which proxies /api) and the Docker
# web proxy. A browser request from any other origin is refused; there is no CORS.
DEFAULT_ALLOWED_ORIGINS = [
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    "http://127.0.0.1:8080",
    "http://localhost:8080",
]


def _split_list(value: Any) -> Any:
    if isinstance(value, str):
        stripped = value.strip()
        if stripped.startswith("["):
            return json.loads(stripped)
        return [item.strip() for item in stripped.split(",") if item.strip()]
    return value


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="LATEXWS_", extra="ignore", populate_by_name=True)

    # The directory that contains every project folder (bind-mounted at /workspace in Docker).
    # ``LATEXWS_WORKSPACE_DIR`` is the pre-0.3 name, still accepted as a fallback alias.
    projects_root: Path = Field(
        default=_DATA / "workspace",
        validation_alias=AliasChoices("LATEXWS_PROJECTS_ROOT", "LATEXWS_WORKSPACE_DIR"),
    )
    state_dir: Path = _DATA / "state"
    artifacts_dir: Path = _DATA / "artifacts"
    requests_dir: Path = _DATA / "requests"
    results_dir: Path = _DATA / "results"
    # Temporary PDFs of library references (ADR-0014). None = ``tmp/library-files`` next to the
    # state directory: outside it on purpose, since these copies expire and are not backed up.
    reference_files_dir: Path | None = None
    reference_file_ttl_days: float = Field(default=30.0, gt=0, le=3650)
    allowed_hosts: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: list(DEFAULT_ALLOWED_HOSTS)
    )
    allowed_origins: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: list(DEFAULT_ALLOWED_ORIGINS)
    )
    dev_mode: bool = False
    texlab_path: Path | None = None  # TexLab 5.26.0 (scripts/fetch-texlab.sh); None = LSP off
    git_path: Path | None = None  # None = resolve `git` on the API's own PATH at startup

    host: str = "127.0.0.1"
    port: int = Field(default=8000, ge=1, le=65535)
    log_level: str = "INFO"
    ws_heartbeat_seconds: float = Field(default=20.0, gt=0)
    # global caps on concurrent event and LSP WebSockets (there are no principals, ADR-0006)
    ws_max_event_connections: int = Field(default=32, ge=1, le=1024)
    ws_max_lsp_connections: int = Field(default=16, ge=1, le=256)
    max_body_bytes: int = Field(default=1024 * 1024, ge=1024)
    # builds (M4/M5)
    build_poll_interval: float = Field(default=0.5, gt=0, le=10)
    worker_stale_seconds: float = Field(default=15.0, gt=0)
    artifact_quota_bytes: int = Field(default=1024 * 1024 * 1024, ge=1024 * 1024)
    sync_timeout_seconds: float = Field(default=10.0, gt=0, le=120)
    # Snapshot sent to the worker: the API refuses larger projects (SNAPSHOT_TOO_LARGE). The
    # worker enforces its own limits (LATEXWS_MAX_SNAPSHOT_BYTES / _ENTRIES): keep them >= these.
    snapshot_max_bytes: int = Field(default=250 * 1024 * 1024, ge=1024, le=64 * 1024**3)
    snapshot_max_entries: int = Field(default=10_000, ge=1, le=1_000_000)
    # Largest build log the API reads from the worker. Must match the worker's
    # LATEXWS_MAX_LOG_BYTES (default 4 MiB); the worker's truncation marker is allowed on top.
    build_log_max_bytes: int = Field(default=4 * 1024 * 1024, ge=1024, le=256 * 1024 * 1024)
    # files, documents, watcher (M2-02/04)
    max_source_bytes: int = Field(default=5 * 1024 * 1024, ge=1024, le=64 * 1024 * 1024)
    max_asset_bytes: int = Field(default=50 * 1024 * 1024, ge=1024, le=1024 * 1024 * 1024)
    # patch proposals (M10-02): lifetime of a pending/approved proposal and sweep period
    proposal_ttl_seconds: float = Field(default=15 * 60.0, gt=0, le=24 * 3600)
    proposal_sweep_seconds: float = Field(default=30.0, gt=0, le=3600)
    watcher_enabled: bool = True
    watcher_force_polling: bool = False
    watcher_idle_seconds: float = Field(default=30.0, ge=0)
    watcher_tick_seconds: float = Field(default=1.0, gt=0, le=60)

    @field_validator("allowed_hosts", mode="before")
    @classmethod
    def _parse_hosts(cls, value: Any) -> Any:
        return _split_list(value)

    @field_validator("allowed_origins", mode="before")
    @classmethod
    def _parse_origins(cls, value: Any) -> Any:
        return _split_list(value)

    @field_validator("allowed_hosts")
    @classmethod
    def _check_hosts(cls, value: list[str]) -> list[str]:
        out = []
        for host in value:
            host = host.strip().lower()
            if not host or "*" in host or "/" in host or " " in host:
                raise ValueError(f"invalid allowed host: {host!r}")
            out.append(host)
        return out

    @field_validator("allowed_origins")
    @classmethod
    def _check_origins(cls, value: list[str]) -> list[str]:
        out = []
        for origin in value:
            origin = origin.strip().rstrip("/")
            parts = urlsplit(origin)
            if (
                "*" in origin
                or parts.scheme not in ("http", "https")
                or not parts.netloc
                or parts.path
                or parts.query
                or parts.fragment
            ):
                raise ValueError(f"invalid allowed origin (scheme://host[:port]): {origin!r}")
            out.append(f"{parts.scheme}://{parts.netloc.lower()}")
        return out

    @property
    def database_path(self) -> Path:
        return self.state_dir / "latexws.sqlite"

    @property
    def reference_files_path(self) -> Path:
        return self.reference_files_dir or self.state_dir.parent / "tmp" / "library-files"

    def resolved_git_path(self) -> Path | None:
        """Absolute git executable (projects never influence this lookup)."""
        if self.git_path is not None:
            return self.git_path
        found = shutil.which("git")
        return Path(found).resolve() if found else None
