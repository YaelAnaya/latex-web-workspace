"""M3-01 / TRD §4: validate the pinned TexLab's behaviour against our hardening.

Logging shims named like the tools TexLab can spawn record every execution. With the
*opposite* configuration values TexLab spawns them (positive control: the config keys are
right); with ``TEXLAB_SETTINGS`` it does not; and with the production environment (PATH = an
empty private directory) nothing is spawned at all, even the ``latexmk -dir-report`` probe that
TexLab 5.26 runs for any project containing a ``latexmkrc`` regardless of configuration.
"""

from __future__ import annotations

import asyncio
import os
import shutil
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import pytest
from lsp_helpers import TEXLAB, TEXLAB_SKIP_REASON, THESIS

from latex_api.infrastructure.lsp.texlab import TEXLAB_SETTINGS, RuntimeDirs, TexLabServer

pytestmark = pytest.mark.skipif(TEXLAB is None, reason=TEXLAB_SKIP_REASON)

SHIMMED = ["latexmk", "chktex", "latexindent", "tex-fmt", "kpsewhich", "pdflatex", "biber", "sh"]

UNSAFE: Mapping[str, Any] = {
    "build": {"onSave": True},
    "chktex": {"onOpenAndSave": True, "onEdit": True},
    "latexFormatter": "latexindent",
}


@pytest.fixture
def project(tmp_path: Path) -> Path:
    root = tmp_path / "proj"
    shutil.copytree(THESIS, root)
    (root / ".latexmkrc").write_text('$out_dir = "build";\n')
    return Path(os.path.realpath(root))


@pytest.fixture
def shims(tmp_path: Path) -> tuple[Path, Path]:
    directory = tmp_path / "shims"
    directory.mkdir()
    log = tmp_path / "shim.log"
    for name in SHIMMED:
        script = directory / name
        script.write_text(f'#!/bin/sh\necho "{name} $*" >> "{log}"\nexit 0\n')
        script.chmod(0o755)
    return directory, log


async def _exercise(
    project: Path, tmp_path: Path, settings: Mapping[str, Any], env: Mapping[str, str]
) -> TexLabServer:
    diagnostics: list[str] = []
    server = TexLabServer(
        executable=TEXLAB,  # type: ignore[arg-type]
        root=project,
        dirs=RuntimeDirs(tmp_path / "runtime"),
        on_diagnostics=lambda path, raw: diagnostics.append(path),
        on_exit=lambda srv: None,
        settings=settings,
        extra_env=env,
    )
    RuntimeDirs(tmp_path / "runtime").prepare()
    await server.start()
    try:
        text = (project / "main.tex").read_text()
        await server.sync("main.tex", text)
        await asyncio.sleep(1.0)
        await server.sync("main.tex", text + "\n% edit\n")
        await asyncio.sleep(0.8)
        await server.save("main.tex")
        await asyncio.sleep(1.5)
        formatted = await server.request(
            "textDocument/formatting",
            {
                "textDocument": {"uri": server.uris.to_uri("main.tex")},
                "options": {"tabSize": 2, "insertSpaces": True},
            },
        )
        server.formatting_result = formatted  # type: ignore[attr-defined]
        assert diagnostics, "TexLab published no diagnostics"
    finally:
        await server.stop()
    return server


def _log_lines(log: Path) -> list[str]:
    return log.read_text().splitlines() if log.exists() else []


async def test_positive_control_config_keys_are_honoured(project, tmp_path, shims) -> None:
    shim_dir, log = shims
    server = await _exercise(project, tmp_path, UNSAFE, {"PATH": str(shim_dir)})
    lines = _log_lines(log)
    assert any(line.startswith("chktex ") for line in lines), lines  # chktex.* keys
    assert any(line.startswith("latexmk -pdf") for line in lines), lines  # build.onSave
    assert any(line.startswith("latexindent ") for line in lines), lines  # latexFormatter
    assert not server.config_invalid


async def test_fixed_settings_disable_external_tools(project, tmp_path, shims) -> None:
    shim_dir, log = shims
    server = await _exercise(project, tmp_path, TEXLAB_SETTINGS, {"PATH": str(shim_dir)})
    assert server.stats.config_requests >= 1
    assert not server.config_invalid  # TexLab parsed every key/value we send
    assert server.formatting_result is None  # type: ignore[attr-defined]
    lines = _log_lines(log)
    # Only TexLab's unconditional latexmkrc probe remains (neutralized by PATH below).
    assert all(line.startswith("latexmk --version") or "-dir-report" in line for line in lines), (
        lines
    )


async def test_production_environment_spawns_nothing(project, tmp_path, shims) -> None:
    _, log = shims  # shims exist but are not on PATH
    server = await _exercise(project, tmp_path, TEXLAB_SETTINGS, {})
    assert _log_lines(log) == []
    assert server.server_version == "5.26.0"


async def test_invalid_configuration_is_detected(project, tmp_path) -> None:
    bad = {**TEXLAB_SETTINGS, "latexFormatter": "bogus"}
    server = TexLabServer(
        executable=TEXLAB,  # type: ignore[arg-type]
        root=project,
        dirs=RuntimeDirs(tmp_path / "runtime"),
        on_diagnostics=lambda path, raw: None,
        on_exit=lambda srv: None,
        settings=bad,
    )
    RuntimeDirs(tmp_path / "runtime").prepare()
    await server.start()
    try:
        await asyncio.wait_for(server.exited.wait(), 5)  # killed by the client
        assert server.config_invalid
    finally:
        await server.stop()
