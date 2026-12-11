"""Fixture-repository helpers for the Git tests.

Test setup runs the real ``git`` with an isolated environment too: no system/global config,
a private HOME, a fixed identity. It never touches this repository or ``~/.gitconfig``.
"""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

GIT = shutil.which("git")
requires_git = pytest.mark.skipif(GIT is None, reason="git executable not available")


def fixture_env(home: Path) -> dict[str, str]:
    home.mkdir(parents=True, exist_ok=True)
    return {
        "PATH": "/usr/bin:/bin",
        "HOME": str(home),
        "XDG_CONFIG_HOME": str(home / ".config"),
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_AUTHOR_NAME": "Fixture",
        "GIT_AUTHOR_EMAIL": "fixture@example.invalid",
        "GIT_COMMITTER_NAME": "Fixture",
        "GIT_COMMITTER_EMAIL": "fixture@example.invalid",
        "LC_ALL": "C",
    }


def git(repo: Path, *args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    """Run setup git commands inside ``repo`` only (GIT_DIR pinned, hooks disabled)."""
    assert GIT is not None
    env = fixture_env(repo.parent / ".fixture-home")
    env["GIT_DIR"] = str(repo / ".git")
    env["GIT_WORK_TREE"] = str(repo)
    return subprocess.run(  # noqa: S603
        [GIT, "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", *args],
        cwd=repo,
        env=env,
        capture_output=True,
        text=True,
        check=check,
    )


def init_repo(repo: Path, *, commit: bool = True) -> None:
    repo.mkdir(parents=True, exist_ok=True)
    assert GIT is not None
    env = fixture_env(repo.parent / ".fixture-home")
    env["GIT_CEILING_DIRECTORIES"] = str(repo.parent)
    subprocess.run(  # noqa: S603
        [GIT, "init", "--quiet", "--initial-branch=main", "--template=", str(repo)],
        env=env,
        check=True,
        capture_output=True,
    )
    if commit:
        (repo / "main.tex").write_text("\\documentclass{article}\n", encoding="utf-8")
        git(repo, "add", "--", "main.tex")
        git(repo, "commit", "--quiet", "-m", "initial")


def write_hook(repo: Path, name: str, sentinel: Path) -> None:
    hook = repo / ".git" / "hooks" / name
    hook.parent.mkdir(parents=True, exist_ok=True)
    hook.write_text(f"#!/bin/sh\ntouch '{sentinel}'\n", encoding="utf-8")
    hook.chmod(0o755)


def append_config(repo: Path, text: str) -> None:
    with (repo / ".git" / "config").open("a", encoding="utf-8") as fh:
        fh.write(text)
