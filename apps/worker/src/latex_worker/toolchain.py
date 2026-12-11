"""Toolchain environment, latexmk command lines and version probing."""

from __future__ import annotations

import asyncio
import hashlib
import re
from pathlib import Path

from latexws_contracts.spool import Engine

from .config import WorkerConfig
from .process import run_capture

SYSTEM_PATH = ["/usr/bin", "/bin"]

# engine -> (latexmk mode flag, engine command, shell-escape-off flag)
#
# Verified against latexmk 4.88 / TeX Live 2026: passing the full engine command
# with the flag overrides the shell_escape setting, even when the environment says
# shell_escape=t (see tests/test_shell_escape.py).
_ENGINES: dict[Engine, tuple[str, str, str]] = {
    Engine.PDFLATEX: ("-pdf", "pdflatex", "-no-shell-escape"),
    Engine.XELATEX: ("-xelatex", "xelatex", "-no-shell-escape"),
    Engine.LUALATEX: ("-lualatex", "lualatex", "--no-shell-escape"),
}


def latexmk_argv(engine: Engine, root_tex: str, outdir: Path) -> list[str]:
    """Fixed argv for latexmk. No caller-controlled option can appear in it."""
    mode, command, no_shell = _ENGINES[engine]
    mode_name = mode.lstrip("-") if mode != "-pdf" else "pdflatex"
    return [
        "latexmk",
        "-norc",
        mode,
        f"-{mode_name}={command} {no_shell} %O %S",
        "-synctex=1",
        "-interaction=nonstopmode",
        "-halt-on-error",
        "-file-line-error",
        f"-outdir={outdir}",
        root_tex,
    ]


def texmf_var_for(config: WorkerConfig, project_id: str | None) -> Path:
    """Per-project TEXMFVAR cache directory (keyed by a hash of the opaque project id).

    The cache (luaotfload font database, format files) is kept across builds for speed, but a
    project can write arbitrary content into it, so it is never shared between projects.
    """
    key = hashlib.sha256((project_id or "").encode("utf-8", "surrogatepass")).hexdigest()[:32]
    return config.texmf_var / (key if project_id else "_toolchain-probe")


def build_env(config: WorkerConfig, scratch: Path, project_id: str | None = None) -> dict[str, str]:
    """Allowlisted environment: nothing is inherited from the worker process."""
    home = scratch / "home"
    path = [*config.tool_path_prefix(), *SYSTEM_PATH]
    return {
        "PATH": ":".join(dict.fromkeys(path)),
        "HOME": str(home),
        "TMPDIR": str(scratch / "tmp"),
        # luaotfload keeps its font database here; cached per project so lualatex is not 10 s
        # slower per job, without letting one project poison another's cache.
        "TEXMFVAR": str(texmf_var_for(config, project_id)),
        "TEXMFCONFIG": str(scratch / "texmf-config"),
        "LC_ALL": "C",
        "USER": "latexws",  # latexmk on macOS interpolates $ENV{USER}; keep it quiet
        "openin_any": "p",
        "openout_any": "p",
        "shell_escape": "f",
        # Keep the log on one line per message so it can be parsed.
        "max_print_line": "1000",
        "error_line": "254",
        "half_error_line": "238",
    }


def prepare_scratch_dirs(
    config: WorkerConfig, scratch: Path, project_id: str | None = None
) -> None:
    for sub in ("home", "tmp", "texmf-config", "out"):
        (scratch / sub).mkdir(parents=True, exist_ok=True)
    texmf_var_for(config, project_id).mkdir(mode=0o700, parents=True, exist_ok=True)


_PROBES: dict[str, list[str]] = {
    "latexmk": ["latexmk", "-v"],
    "pdflatex": ["pdflatex", "--version"],
    "xelatex": ["xelatex", "--version"],
    "lualatex": ["lualatex", "--version"],
    "bibtex": ["bibtex", "--version"],
    "biber": ["biber", "--version"],
    "synctex": ["synctex", "help"],
}
_VERSION_RE = re.compile(r"(\d+(?:\.\d+)+(?:[-_.][0-9A-Za-z]+)*)")


def _parse_version(name: str, output: str) -> str | None:
    for line in output.splitlines():
        if name == "synctex" and "SyncTeX" not in line:
            continue
        match = _VERSION_RE.search(line)
        if match:
            return line.strip()[:120]
    return None


async def detect_toolchain(config: WorkerConfig, scratch: Path) -> dict[str, str | None]:
    """Probe tool versions once at startup. A missing tool is ``None``, not an error."""
    await asyncio.to_thread(scratch.mkdir, parents=True, exist_ok=True)
    env = build_env(config, scratch)
    found: dict[str, str | None] = {}

    async def probe(name: str, argv: list[str]) -> None:
        try:
            _code, out, _timed_out = await run_capture(
                argv, cwd=scratch, env=env, time_limit=20.0, max_bytes=16 * 1024
            )
        except (FileNotFoundError, PermissionError, OSError):
            found[name] = None
            return
        found[name] = _parse_version(name, out.decode("utf-8", errors="replace"))

    await asyncio.gather(*(probe(name, argv) for name, argv in _PROBES.items()))
    return dict(sorted(found.items()))
