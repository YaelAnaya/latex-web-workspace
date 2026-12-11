"""Real builds through the whole worker pipeline (needs TeX Live)."""

from __future__ import annotations

import asyncio
import hashlib
import json
import time
from pathlib import Path

import pytest
from latex_worker.service import Worker
from latexws_contracts import spool
from worker_support import Spool, load_project, needs_tex, ps_matching, run_all, wait_for

pytestmark = needs_tex

LOOP = rb"""\documentclass{article}
\begin{document}
\def\forever{\forever}\forever
\end{document}
"""


def artifact(result: spool.JobResult, kind: str) -> spool.Artifact:
    (found,) = [a for a in result.artifacts if a.kind == kind]
    return found


async def test_thesis_builds_with_pdf_and_synctex(spool_dirs: Spool, worker: Worker) -> None:
    job = spool_dirs.request_build(load_project("thesis"))
    await run_all(worker)
    result = spool_dirs.read_result(job)

    assert result.terminal_status is spool.TerminalStatus.SUCCEEDED, result.error_message
    assert result.error_code is None
    assert result.exit_code == 0
    assert result.log_bytes > 0 and not result.log_truncated
    pdf, synctex, log = (
        artifact(result, "pdf"),
        artifact(result, "synctex"),
        artifact(result, "log"),
    )
    assert {a.name for a in result.artifacts} == {"main.pdf", "main.synctex.gz", "build.log"}
    result_dir = spool_dirs.result_dir(job)
    for a in (pdf, synctex, log):
        data = (result_dir / a.path).read_bytes()
        assert len(data) == a.size and hashlib.sha256(data).hexdigest() == a.sha256
    assert (result_dir / pdf.path).read_bytes().startswith(b"%PDF-")
    # only the allowlisted outputs leave the scratch
    assert sorted(p.name for p in (result_dir / spool.ARTIFACTS_DIR).iterdir()) == [
        "main.pdf",
        "main.synctex.gz",
    ]
    # bibliography was processed (natbib + bibtex) so there are no unresolved citations
    assert not [d for d in result.diagnostics if "undefined" in d.message.lower()]
    assert not [p for p in result_dir.rglob("*") if p.name.endswith(spool.TMP_SUFFIX)]


async def test_xelatex_build(spool_dirs: Spool, worker: Worker) -> None:
    job = spool_dirs.request_build(load_project("thesis"), engine="xelatex")
    await run_all(worker)
    result = spool_dirs.read_result(job)
    assert result.terminal_status is spool.TerminalStatus.SUCCEEDED, result.error_message
    assert artifact(result, "synctex")


async def test_broken_fixture_fails_with_positioned_diagnostic(
    spool_dirs: Spool, worker: Worker
) -> None:
    job = spool_dirs.request_build(load_project("broken"))
    await run_all(worker)
    result = spool_dirs.read_result(job)

    assert result.terminal_status is spool.TerminalStatus.FAILED
    assert result.error_code is spool.ErrorCode.BUILD_FAILED
    assert result.exit_code not in (0, None)
    errors = [d for d in result.diagnostics if d.severity == "error"]
    assert errors, result.diagnostics
    first = errors[0]
    assert first.path == "main.tex"
    assert first.line == 3  # \undefinedcommand is on line 4, 1-based
    assert "Undefined control sequence" in first.message
    assert "undefinedcommand" in first.raw
    # a failed build never publishes a PDF, only its log
    assert [a.kind for a in result.artifacts] == ["log"]
    assert not (spool_dirs.result_dir(job) / spool.ARTIFACTS_DIR).exists()


async def test_warnings_map_to_included_files(spool_dirs: Spool, worker: Worker) -> None:
    files = load_project("thesis")
    intro = files["chapters/intro.tex"].decode().splitlines()
    intro[2] += r" Vea \ref{no-such-label}."  # line 3 (1-based)
    files["chapters/intro.tex"] = ("\n".join(intro) + "\n").encode()
    job = spool_dirs.request_build(files)
    await run_all(worker)
    result = spool_dirs.read_result(job)
    assert result.terminal_status is spool.TerminalStatus.SUCCEEDED
    refs = [d for d in result.diagnostics if "no-such-label" in d.message]
    assert refs
    assert refs[0].severity == "warning"
    assert (refs[0].path, refs[0].line) == ("chapters/intro.tex", 2)
    # every reported position names a manifest file
    manifest = set(files)
    assert all(d.path in manifest for d in result.diagnostics if d.path)


async def test_malicious_fixture_cannot_run_commands(spool_dirs: Spool, worker: Worker) -> None:
    pwned = [Path("/tmp/latexws-pwned"), Path("/tmp/latexws-latexmkrc-pwned")]  # noqa: S108
    for p in pwned:
        p.unlink(missing_ok=True)
    # The .latexmkrc is deliberately included in the manifest so it lands in the scratch:
    # only `-norc` stands between it and execution.
    files = load_project("malicious", with_latexmkrc=True)
    assert ".latexmkrc" in files
    job = spool_dirs.request_build(files)
    await run_all(worker)
    result = spool_dirs.read_result(job)
    try:
        assert not pwned[0].exists(), "\\write18 executed"
        assert not pwned[1].exists(), ".latexmkrc executed"
    finally:
        for p in pwned:
            p.unlink(missing_ok=True)
    assert result.terminal_status is spool.TerminalStatus.SUCCEEDED
    scratch_rc = spool_dirs.config.jobs_dir / job / "src" / ".latexmkrc"
    assert scratch_rc.exists()  # it was present, and was ignored
    tex_log = (spool_dirs.config.jobs_dir / job / "out" / "main.log").read_text()
    assert "runsystem(touch /tmp/latexws-pwned)...disabled" in tex_log
    build_log = (spool_dirs.result_dir(job) / spool.LOG_FILE).read_text()
    assert "Rc files read" in build_log and "NONE" in build_log


async def test_environment_is_allowlisted(
    spool_dirs: Spool, worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LATEXWS_SECRET_TOKEN", "hunter2")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "hunter2")
    # LuaTeX can read its own environment, so it shows what the build process really sees.
    source = rb"""\documentclass{article}
\begin{document}
\directlua{
  for _, k in ipairs{"LATEXWS_SECRET_TOKEN", "AWS_SECRET_ACCESS_KEY", "HOME", "openout_any",
                     "shell_escape", "openin_any"} do
    texio.write_nl("ENVPROBE " .. k .. "=" .. tostring(os.getenv(k)))
  end
}
x
\end{document}
"""
    job = spool_dirs.request_build({"main.tex": source}, engine="lualatex")
    await run_all(worker)
    result = spool_dirs.read_result(job)
    assert result.terminal_status is spool.TerminalStatus.SUCCEEDED, result.error_message
    log = (spool_dirs.result_dir(job) / spool.LOG_FILE).read_text()
    assert "ENVPROBE LATEXWS_SECRET_TOKEN=nil" in log
    assert "ENVPROBE AWS_SECRET_ACCESS_KEY=nil" in log
    assert f"ENVPROBE HOME={spool_dirs.config.jobs_dir / job / 'home'}" in log
    assert "ENVPROBE openout_any=p" in log and "ENVPROBE openin_any=p" in log
    assert "ENVPROBE shell_escape=f" in log
    assert "hunter2" not in log

    from latex_worker.toolchain import build_env

    env = build_env(spool_dirs.config, spool_dirs.config.jobs_dir / job)
    assert set(env) <= {
        "PATH", "HOME", "USER", "TMPDIR", "TEXMFVAR", "TEXMFCONFIG", "LC_ALL", "openin_any",
        "openout_any", "shell_escape", "max_print_line", "error_line", "half_error_line",
    }  # fmt: skip


async def test_cancel_kills_process_group(spool_dirs: Spool, worker: Worker) -> None:
    job = spool_dirs.request_build({"main.tex": LOOP})
    scratch_marker = str(spool_dirs.config.jobs_dir / job)
    task = asyncio.create_task(worker.process_next())
    await wait_for(lambda: len(ps_matching(scratch_marker)) >= 2, limit=30)  # latexmk + pdflatex
    assert worker.busy_job_id == job
    started = time.monotonic()
    spool_dirs.cancel(job)
    assert await asyncio.wait_for(task, timeout=15) is True
    assert time.monotonic() - started < 10
    result = spool_dirs.read_result(job)
    assert result.terminal_status is spool.TerminalStatus.CANCELED
    assert ps_matching(scratch_marker) == [], "build processes survived the cancel"
    assert not [a for a in result.artifacts if a.kind == "pdf"]


async def test_cancel_before_start(spool_dirs: Spool, worker: Worker) -> None:
    job = spool_dirs.request_build(load_project("thesis"))
    spool_dirs.cancel(job)
    await run_all(worker)
    result = spool_dirs.read_result(job)
    assert result.terminal_status is spool.TerminalStatus.CANCELED
    assert not (spool_dirs.config.jobs_dir / job / "src").exists()


async def test_timeout(spool_dirs: Spool, worker: Worker) -> None:
    job = spool_dirs.request_build({"main.tex": LOOP}, timeout=2)
    scratch_marker = str(spool_dirs.config.jobs_dir / job)
    started = time.monotonic()
    await run_all(worker)
    elapsed = time.monotonic() - started
    result = spool_dirs.read_result(job)
    assert result.terminal_status is spool.TerminalStatus.FAILED
    assert result.error_code is spool.ErrorCode.TIMEOUT
    assert 2 <= elapsed < 12
    assert ps_matching(scratch_marker) == []


async def test_timeout_is_clamped_to_maximum(spool_dirs: Spool, make_config) -> None:
    w = Worker(make_config(max_timeout=2))
    await w.startup()
    try:
        job = spool_dirs.request_build({"main.tex": LOOP}, timeout=3000)
        await run_all(w)
        assert spool_dirs.read_result(job).error_code is spool.ErrorCode.TIMEOUT
    finally:
        w.release_lock()


async def test_log_is_truncated_with_marker(spool_dirs: Spool, make_config) -> None:
    w = Worker(make_config(max_log_bytes=1500))
    await w.startup()
    try:
        job = spool_dirs.request_build(load_project("thesis"))
        await run_all(w)
        result = spool_dirs.read_result(job)
        data = (spool_dirs.result_dir(job) / spool.LOG_FILE).read_bytes()
        assert result.log_truncated is True
        assert data.endswith(spool.LOG_TRUNCATION_MARKER.encode())
        assert len(data) == result.log_bytes <= 1500 + len(spool.LOG_TRUNCATION_MARKER)
        data.decode("utf-8")  # still valid UTF-8
        assert artifact(result, "log").size == len(data)
        # truncation of the log must not change the build outcome
        assert result.terminal_status is spool.TerminalStatus.SUCCEEDED
    finally:
        w.release_lock()


async def test_pdf_over_limit_fails_without_publishing(spool_dirs: Spool, make_config) -> None:
    w = Worker(make_config(max_pdf_bytes=2000))
    await w.startup()
    try:
        job = spool_dirs.request_build(load_project("thesis"))
        await run_all(w)
        result = spool_dirs.read_result(job)
        assert result.error_code is spool.ErrorCode.PDF_TOO_LARGE
        assert not [a for a in result.artifacts if a.kind == "pdf"]
        assert not list((spool_dirs.result_dir(job) / spool.ARTIFACTS_DIR).glob("*.pdf"))
    finally:
        w.release_lock()


async def test_result_json_is_written_last_and_atomically(
    spool_dirs: Spool, worker: Worker
) -> None:
    job = spool_dirs.request_build(load_project("thesis"))
    result_dir = spool_dirs.result_dir(job)
    observed: list[str] = []
    violations: list[str] = []

    async def observer() -> None:
        # A consumer polling as fast as it can must never see result.json without everything else.
        while not (result_dir / spool.COMPLETE_MARKER).exists():
            result_file = result_dir / spool.RESULT_FILE
            if result_file.exists():
                observed.append("result")
                try:
                    doc = json.loads(result_file.read_bytes())  # never a partial file
                except ValueError:
                    violations.append("partial result.json")
                    return
                for item in doc["artifacts"]:
                    p = result_dir / item["path"]
                    if not p.is_file() or p.stat().st_size != item["size"]:
                        violations.append(f"artifact not final: {item['path']}")
            await asyncio.sleep(0.0005)

    obs = asyncio.create_task(observer())
    await run_all(worker)
    await asyncio.wait_for(obs, timeout=5)
    assert violations == []
    result = spool_dirs.read_result(job)  # also checks the complete marker digest
    result_stat = (result_dir / spool.RESULT_FILE).stat().st_mtime_ns
    for item in result.artifacts:
        assert (result_dir / item.path).stat().st_mtime_ns <= result_stat
    assert (result_dir / spool.COMPLETE_MARKER).stat().st_mtime_ns >= result_stat
    assert not [p for p in result_dir.rglob("*") if p.name.endswith(spool.TMP_SUFFIX)]


async def test_log_streams_while_build_runs(spool_dirs: Spool, worker: Worker) -> None:
    job = spool_dirs.request_build({"main.tex": LOOP}, timeout=60)
    log_path = spool_dirs.result_dir(job) / spool.LOG_FILE
    task = asyncio.create_task(worker.process_next())
    await wait_for(lambda: log_path.exists() and b"main.tex" in log_path.read_bytes(), limit=30)
    assert not (spool_dirs.result_dir(job) / spool.RESULT_FILE).exists()  # still running
    spool_dirs.cancel(job)
    await asyncio.wait_for(task, timeout=15)


async def test_unlisted_files_in_request_are_not_copied(spool_dirs: Spool, worker: Worker) -> None:
    job = spool_dirs.request_build(load_project("thesis"))
    (spool_dirs.requests / job / "files" / "extra.tex").write_text("unlisted")
    await run_all(worker)
    assert not (spool_dirs.config.jobs_dir / job / "src" / "extra.tex").exists()


async def test_root_with_spaces_and_unicode(spool_dirs: Spool, worker: Worker) -> None:
    src = rb"""\documentclass{article}
\begin{document}
Hola \input{mi tesis/cap/uno}
\end{document}
"""
    # includes resolve from the snapshot root (the cwd), as in a normal project
    job = spool_dirs.request_build(
        {"mi tesis/proyecto final.tex": src, "mi tesis/cap/uno.tex": b"mundo"},
        root="mi tesis/proyecto final.tex",
    )
    await run_all(worker)
    result = spool_dirs.read_result(job)
    assert result.terminal_status is spool.TerminalStatus.SUCCEEDED, result.diagnostics
    assert artifact(result, "pdf").name == "proyecto final.pdf"
