"""Worker configuration, read from ``LATEXWS_*`` environment variables."""

from __future__ import annotations

import os
import shutil
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

MiB = 1024 * 1024


def _find_repo_root() -> Path:
    """Locate the uv workspace root for dev defaults, else fall back to the cwd."""
    for start in (Path.cwd(), Path(__file__).resolve().parent):
        for candidate in (start, *start.parents):
            pyproject = candidate / "pyproject.toml"
            try:
                if pyproject.is_file() and "[tool.uv.workspace]" in pyproject.read_text(
                    encoding="utf-8"
                ):
                    return candidate
            except OSError:
                continue
    return Path.cwd()


def _int(env: Mapping[str, str], key: str, default: int, *, minimum: int = 1) -> int:
    raw = env.get(f"LATEXWS_{key}")
    if raw is None or raw.strip() == "":
        return default
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError(f"LATEXWS_{key} must be an integer, got {raw!r}") from exc
    if value < minimum:
        raise ValueError(f"LATEXWS_{key} must be >= {minimum}, got {value}")
    return value


def _float(env: Mapping[str, str], key: str, default: float) -> float:
    raw = env.get(f"LATEXWS_{key}")
    if raw is None or raw.strip() == "":
        return default
    try:
        value = float(raw)
    except ValueError as exc:
        raise ValueError(f"LATEXWS_{key} must be a number, got {raw!r}") from exc
    if value <= 0:
        raise ValueError(f"LATEXWS_{key} must be > 0, got {value}")
    return value


@dataclass(frozen=True, slots=True)
class WorkerConfig:
    requests_dir: Path
    results_dir: Path
    jobs_dir: Path
    tex_bin_dir: Path | None = None
    max_log_bytes: int = 4 * MiB
    max_pdf_bytes: int = 100 * MiB
    default_timeout: int = 120
    max_timeout: int = 600
    retention: int = 3
    max_snapshot_bytes: int = 250 * MiB
    max_snapshot_entries: int = 10_000
    poll_interval: float = 0.5
    heartbeat_interval: float = 2.0
    kill_grace: float = 2.0
    sync_timeout: float = 15.0
    texmf_var_dir: Path | None = None
    result_ttl: int = 24 * 3600  # seconds a finished result dir is kept for the API to ingest

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> WorkerConfig:
        env = os.environ if env is None else env
        repo = None

        def dev_default(*parts: str) -> Path:
            nonlocal repo
            if repo is None:
                repo = _find_repo_root()
            return repo.joinpath(".data", *parts)

        def path(key: str, *default: str) -> Path:
            raw = env.get(f"LATEXWS_{key}")
            return Path(raw) if raw else dev_default(*default)

        tex_bin = env.get("LATEXWS_TEX_BIN_DIR")
        return cls(
            requests_dir=path("REQUESTS_DIR", "requests"),
            results_dir=path("RESULTS_DIR", "results"),
            jobs_dir=path("JOBS_DIR", "jobs"),
            tex_bin_dir=Path(tex_bin) if tex_bin else None,
            max_log_bytes=_int(env, "MAX_LOG_BYTES", 4 * MiB),
            max_pdf_bytes=_int(env, "MAX_PDF_BYTES", 100 * MiB),
            default_timeout=_int(env, "DEFAULT_TIMEOUT", 120),
            max_timeout=_int(env, "MAX_TIMEOUT", 600),
            retention=_int(env, "RETENTION", 3, minimum=0),
            max_snapshot_bytes=_int(env, "MAX_SNAPSHOT_BYTES", 250 * MiB),
            max_snapshot_entries=_int(env, "MAX_SNAPSHOT_ENTRIES", 10_000),
            poll_interval=_float(env, "POLL_INTERVAL", 0.5),
            heartbeat_interval=_float(env, "HEARTBEAT_INTERVAL", 2.0),
            kill_grace=_float(env, "KILL_GRACE", 2.0),
            sync_timeout=_float(env, "SYNC_TIMEOUT", 15.0),
            result_ttl=_int(env, "RESULT_TTL", 24 * 3600),
            texmf_var_dir=Path(env["LATEXWS_TEXMF_VAR_DIR"])
            if env.get("LATEXWS_TEXMF_VAR_DIR")
            else None,
        )

    @property
    def cache_dir(self) -> Path:
        """Worker-private cache (shared TEXMFVAR so luaotfload does not rebuild fonts per job)."""
        return self.jobs_dir / "_cache"

    @property
    def texmf_var(self) -> Path:
        return self.texmf_var_dir or self.cache_dir / "texmf-var"

    def tool_path_prefix(self) -> list[str]:
        """Directories prepended to PATH for every TeX process."""
        if self.tex_bin_dir is not None:
            return [str(self.tex_bin_dir)]
        found = shutil.which("latexmk")
        return [str(Path(found).parent)] if found else []
