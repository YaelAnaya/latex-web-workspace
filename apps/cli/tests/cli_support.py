"""CLI test support: the live API handle, scripted worker and Typer runner wrapper.

Importable as ``cli_support``; fixtures live in ``conftest.py``. The API's own helpers
(``apps/api/tests``) are on ``pythonpath`` (see the pytest configuration).
"""

from __future__ import annotations

import json
import shutil
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import uvicorn
from api_helpers import SECRET
from builds_helpers import FIXTURES, HAVE_TEX, FakeWorker, RealWorker
from latex_api.config import Settings
from typer.testing import CliRunner

from latex_cli.app import app

__all__ = [
    "FIXTURES",
    "HAVE_TEX",
    "SECRET",
    "AutoWorker",
    "Cli",
    "LiveApi",
    "RealWorker",
    "copy_fixture",
]


@dataclass
class LiveApi:
    base_url: str
    port: int
    settings: Settings
    workspace: Path
    secret_file: Path
    server: uvicorn.Server
    thread: threading.Thread


class AutoWorker:
    """Completes every build request found in the spool, like a (scripted) worker would."""

    def __init__(self, settings: Settings, mode: str = "succeeded", delay: float = 0.3) -> None:
        settings.results_dir.mkdir(parents=True, exist_ok=True)
        settings.requests_dir.mkdir(parents=True, exist_ok=True)
        self.settings = settings
        self.fake = FakeWorker(settings.requests_dir, settings.results_dir)
        self.mode = mode  # "succeeded" | "failed" | "hang"
        self.delay = delay
        self.seen: dict[str, float] = {}
        self.done: set[str] = set()
        self._stop = threading.Event()
        self.fake.heartbeat()
        self._thread = threading.Thread(target=self._loop, daemon=True)
        self._thread.start()

    def _loop(self) -> None:
        while not self._stop.is_set():
            self.fake.heartbeat()
            for job in self.settings.requests_dir.iterdir():
                if job.name in self.done or not (job / "ready.json").exists():
                    continue
                first = self.seen.setdefault(job.name, time.monotonic())
                if (job / "cancel.json").exists():
                    self.fake.complete(job.name, "canceled")
                    self.done.add(job.name)
                elif self.mode != "hang" and time.monotonic() - first >= self.delay:
                    if self.mode == "failed":
                        self.fake.complete(
                            job.name,
                            "failed",
                            diagnostics=[
                                {
                                    "severity": "error",
                                    "message": "Undefined control sequence.",
                                    "source": "tex",
                                    "path": "main.tex",
                                    "line": 4,
                                    "raw": "! Undefined control sequence.",
                                }
                            ],
                        )
                    else:
                        self.fake.complete(job.name)
                    self.done.add(job.name)
            self._stop.wait(0.05)

    def stop(self) -> None:
        self._stop.set()
        self._thread.join(5)


@dataclass
class Cli:
    xdg: Path
    home: Path
    runner: CliRunner = field(default_factory=CliRunner)

    @property
    def config(self) -> Path:
        return self.xdg / "latexws"

    def run(self, *args: str, input: str | None = None, env: dict[str, str] | None = None) -> Any:
        return self.runner.invoke(app, list(args), input=input, env=env, catch_exceptions=False)

    def json(self, *args: str, expect: int = 0, **kw: Any) -> Any:
        result = self.run(*args, "--json", **kw)
        assert result.exit_code == expect, (result.stdout, result.stderr)
        return json.loads(result.stdout)


def copy_fixture(live_api: LiveApi, name: str, dest: str | None = None) -> Path:
    target = live_api.workspace / (dest or name)
    shutil.copytree(FIXTURES / name, target)
    return target
