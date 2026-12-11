"""Docker Compose lifecycle: fixed argv lists, explicit cwd and project name, never a shell."""

from __future__ import annotations

import os
import shutil
import subprocess
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from .config import InstanceConfig
from .exit_codes import CliError, ExitCode

_SCRUBBED_ENV = ("LATEXWS_TOKEN",)


def find_install_dir(explicit: Path | None, remembered: Path | None = None) -> Path:
    """The directory that contains ``compose.yaml``, from trusted sources only.

    Order: ``--install-dir``, ``LATEXWS_INSTALL_DIR``, the path remembered by ``instance init``.
    The working directory and its parents are deliberately **not** searched: running
    ``latexws instance up`` inside an untrusted checkout must never execute that checkout's
    compose file. With no configured source this exits 2 and asks for ``--install-dir``.
    """
    if explicit is not None:
        candidate = explicit
    elif os.environ.get("LATEXWS_INSTALL_DIR"):
        candidate = Path(os.environ["LATEXWS_INSTALL_DIR"])
    elif remembered is not None:
        candidate = remembered
    else:
        raise CliError(
            "no install directory configured",
            ExitCode.USAGE,
            code="INSTALL_DIR_REQUIRED",
            hint="pass --install-dir DIR (the repository or release directory with "
            "compose.yaml); `--install-dir .` is accepted when you are inside it on purpose",
        )
    candidate = candidate.expanduser().resolve()
    if not (candidate / "compose.yaml").is_file():
        raise CliError(
            f"compose.yaml not found in {candidate}",
            ExitCode.NOT_FOUND,
            code="INSTALL_DIR_NOT_FOUND",
            hint="pass --install-dir DIR (the repository or release directory with compose.yaml)",
        )
    return candidate


def docker_binary() -> str:
    path = shutil.which("docker")
    if path is None:
        raise CliError(
            "docker not found on PATH",
            ExitCode.UNAVAILABLE,
            code="DOCKER_MISSING",
            hint="install Docker Desktop / Engine with the Compose plugin",
        )
    return path


@dataclass
class ComposeResult:
    returncode: int
    output: str


class Compose:
    """``docker compose`` for one instance. Only the argv assembled here is ever executed."""

    def __init__(
        self, cfg: InstanceConfig, *, dev: bool = False, docker: str | None = None
    ) -> None:
        self.cfg = cfg
        self.dev = dev
        self.docker = docker or docker_binary()

    def argv(self, *args: str) -> list[str]:
        files = ["-f", str(self.cfg.install_dir / "compose.yaml")]
        dev_file = self.cfg.install_dir / "compose.dev.yaml"
        if self.dev and dev_file.is_file():
            files += ["-f", str(dev_file)]
        return [
            self.docker,
            "compose",
            "--project-name",
            self.cfg.project_name,
            "--project-directory",
            str(self.cfg.install_dir),
            "--env-file",
            str(self.cfg.env_file),
            *files,
            *args,
        ]

    def env(self) -> dict[str, str]:
        env = {k: v for k, v in os.environ.items() if k not in _SCRUBBED_ENV}
        # Shell variables beat --env-file in Compose: pin the instance values explicitly.
        env.update(
            WORKSPACE_DIR=str(self.cfg.workspace_dir),
            BOOTSTRAP_FILE=str(self.cfg.bootstrap_file),
            WEB_PORT=str(self.cfg.web_port),
        )
        return env

    def run(
        self,
        *args: str,
        sink: Callable[[str], None] | None = None,
        timeout: float | None = None,
    ) -> ComposeResult:
        """Run to completion, relaying merged stdout/stderr line by line to ``sink``."""
        argv = self.argv(*args)
        proc = subprocess.Popen(  # noqa: S603 - fixed argv list, no shell
            argv,
            cwd=self.cfg.install_dir,
            env=self.env(),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        lines: list[str] = []

        def pump() -> None:
            assert proc.stdout is not None
            for line in proc.stdout:
                lines.append(line)
                if sink is not None:
                    sink(line.rstrip("\n"))

        reader = threading.Thread(target=pump, daemon=True)
        reader.start()
        try:
            proc.wait(timeout)
        except subprocess.TimeoutExpired:
            proc.terminate()
            try:
                proc.wait(10)
            except subprocess.TimeoutExpired:
                proc.kill()
            reader.join(2)
            raise CliError(
                f"docker compose {args[0]} did not finish in {timeout:g}s",
                ExitCode.TIMEOUT,
                code="TIMEOUT",
            ) from None
        except KeyboardInterrupt:
            proc.terminate()
            raise
        reader.join(5)
        return ComposeResult(proc.returncode, "".join(lines))


def check_docker_compose(docker: str | None = None) -> str:
    """Return the Compose version string, or raise exit-8 ``CliError``."""
    binary = docker or docker_binary()
    try:
        done = subprocess.run(  # noqa: S603 - fixed argv
            [binary, "compose", "version", "--short"],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CliError(
            f"cannot run docker compose: {type(exc).__name__}",
            ExitCode.UNAVAILABLE,
            code="DOCKER_UNAVAILABLE",
        ) from None
    if done.returncode != 0:
        raise CliError(
            "docker compose is not available (daemon stopped or Compose plugin missing?)",
            ExitCode.UNAVAILABLE,
            code="DOCKER_UNAVAILABLE",
        )
    return done.stdout.strip()


def wait_until_ready(probe: Callable[[], bool], *, timeout: float, interval: float = 1.0) -> bool:
    deadline = time.monotonic() + timeout
    while True:
        if probe():
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(interval)
