"""Evidence that the exact latexmk command line disables shell escape for every engine.

Each case runs real TeX twice with a *permissive* environment (``shell_escape=t``, the worst
case for us):

* the worker's argv must not execute the command (the engine flag wins over the environment);
* the same argv with only the ``-no-shell-escape`` engine option removed must execute it,
  which proves the probe can detect a shell escape at all.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from latex_worker.config import WorkerConfig
from latex_worker.process import run_streaming
from latex_worker.toolchain import build_env, latexmk_argv
from latexws_contracts.spool import Engine
from worker_support import HAVE_TEX, TEX_BIN, needs_tex

pytestmark = needs_tex

DOC = r"""\documentclass{article}
\begin{document}
\immediate\write18{touch SENTINEL}
\ifdefined\directlua\directlua{os.execute("touch SENTINEL")}\fi
x
\end{document}
"""


async def _run(
    config: WorkerConfig, root: Path, engine: Engine, *, with_flag: bool, sentinel: Path
) -> str:
    (root / "src").mkdir(parents=True)
    (root / "src" / "main.tex").write_text(DOC.replace("SENTINEL", str(sentinel)))
    for sub in ("home", "tmp", "out"):
        (root / sub).mkdir()
    argv = latexmk_argv(engine, "main.tex", root / "out")
    if not with_flag:
        argv = [a for a in argv if "no-shell-escape" not in a]
        assert any(a.startswith("-") and a in ("-pdf", "-xelatex", "-lualatex") for a in argv)
    env = build_env(config, root)
    env["shell_escape"] = "t"  # hostile environment
    log = root / "run.log"
    from latex_worker.process import CappedLog

    capped = CappedLog(log, 4 * 1024 * 1024)
    outcome = await run_streaming(
        argv, cwd=root / "src", env=env, log=capped, time_limit=120, kill_grace=1
    )
    capped.close()
    assert outcome.returncode == 0, log.read_text()[-2000:]
    return (root / "out" / "main.log").read_text()


@pytest.mark.skipif(not HAVE_TEX, reason="needs TeX Live")
@pytest.mark.parametrize("engine", list(Engine))
async def test_engine_flag_overrides_permissive_environment(
    tmp_path: Path, engine: Engine, shared_texmf_var: Path
) -> None:
    config = WorkerConfig(
        requests_dir=tmp_path / "rq",
        results_dir=tmp_path / "rs",
        jobs_dir=tmp_path / "jobs",
        tex_bin_dir=TEX_BIN if TEX_BIN.exists() else None,
        texmf_var_dir=shared_texmf_var,
    )
    safe_sentinel = tmp_path / "safe-sentinel"
    control_sentinel = tmp_path / "control-sentinel"

    safe_log = await _run(config, tmp_path / "safe", engine, with_flag=True, sentinel=safe_sentinel)
    assert not safe_sentinel.exists(), f"{engine}: shell escape executed despite the flag"
    if engine is not Engine.LUALATEX:
        assert f"runsystem(touch {safe_sentinel})...disabled." in safe_log

    await _run(config, tmp_path / "control", engine, with_flag=False, sentinel=control_sentinel)
    assert control_sentinel.exists(), f"{engine}: control did not execute; the probe is blind"


def test_argv_has_fixed_shape() -> None:
    argv = latexmk_argv(Engine.PDFLATEX, "main.tex", Path("/jobs/x/out"))
    assert argv == [
        "latexmk",
        "-norc",
        "-pdf",
        "-pdflatex=pdflatex -no-shell-escape %O %S",
        "-synctex=1",
        "-interaction=nonstopmode",
        "-halt-on-error",
        "-file-line-error",
        "-outdir=/jobs/x/out",
        "main.tex",
    ]
    assert "-xelatex=xelatex -no-shell-escape %O %S" in latexmk_argv(
        Engine.XELATEX, "main.tex", Path("/o")
    )
    assert "-lualatex=lualatex --no-shell-escape %O %S" in latexmk_argv(
        Engine.LUALATEX, "main.tex", Path("/o")
    )
