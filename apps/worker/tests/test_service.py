"""Worker loop behaviour: ordering, heartbeat, restart reconciliation, retention, shutdown."""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from latex_worker.config import WorkerConfig
from latex_worker.service import AlreadyRunning, Worker
from latexws_contracts import spool
from worker_support import (
    REPO,
    TEX_BIN,
    Spool,
    load_project,
    needs_tex,
    ps_matching,
    run_all,
    wait_for,
)

MAIN = b"\\documentclass{article}\\begin{document}x\\end{document}\n"
LOOP = rb"""\documentclass{article}
\begin{document}
\def\forever{\forever}\forever
\end{document}
"""


async def test_heartbeat_is_written_and_describes_the_worker(
    spool_dirs: Spool, worker: Worker
) -> None:
    path = spool_dirs.results / spool.HEARTBEAT_RELATIVE_PATH
    first = spool.WorkerHeartbeat.model_validate_json(path.read_bytes())
    assert first.state == "idle" and first.busy_job_id is None
    assert first.pid == os.getpid()
    assert set(first.toolchain) >= {"latexmk", "pdflatex", "xelatex", "lualatex", "synctex"}
    if shutil_which("latexmk") or TEX_BIN.exists():
        assert first.toolchain["latexmk"] and "4." in first.toolchain["latexmk"]

    serve = asyncio.create_task(worker.serve())
    await wait_for(
        lambda: spool.WorkerHeartbeat.model_validate_json(path.read_bytes()).seq > first.seq + 1,
        limit=5,
    )
    worker.stop_event.set()
    await asyncio.wait_for(serve, timeout=5)
    assert spool.WorkerHeartbeat.model_validate_json(path.read_bytes()).state == "stopping"


@needs_tex
async def test_heartbeat_reports_busy_job_during_build(spool_dirs: Spool, worker: Worker) -> None:
    path = spool_dirs.results / spool.HEARTBEAT_RELATIVE_PATH
    job = spool_dirs.request_build({"main.tex": LOOP}, timeout=60)
    serve = asyncio.create_task(worker.serve())
    await wait_for(
        lambda: spool.WorkerHeartbeat.model_validate_json(path.read_bytes()).busy_job_id == job,
        limit=15,
    )
    beat_a = spool.WorkerHeartbeat.model_validate_json(path.read_bytes())
    assert beat_a.state == "busy"
    # the loop keeps beating while TeX runs
    await wait_for(
        lambda: spool.WorkerHeartbeat.model_validate_json(path.read_bytes()).seq > beat_a.seq,
        limit=5,
    )
    spool_dirs.cancel(job)
    await wait_for(lambda: (spool_dirs.result_dir(job) / spool.COMPLETE_MARKER).exists(), limit=15)
    worker.stop_event.set()
    await asyncio.wait_for(serve, timeout=5)
    assert spool_dirs.read_result(job).terminal_status is spool.TerminalStatus.CANCELED


def shutil_which(name: str) -> str | None:
    import shutil

    return shutil.which(name)


async def test_requests_are_processed_oldest_first_one_at_a_time(
    spool_dirs: Spool, worker: Worker
) -> None:
    ids = [
        spool_dirs.request_build({"main.tex": MAIN}, extra_ready={"schemaVersion": 7})
        for _ in range(3)
    ]
    base = 1_700_000_000
    for offset, job in enumerate(reversed(ids)):  # make the last-created request the oldest
        os.utime(spool_dirs.requests / job / spool.READY_MARKER, (base + offset, base + offset))
    order: list[str] = []
    while await worker.process_next():
        order.append(
            next(
                j
                for j in ids
                if (spool_dirs.result_dir(j) / spool.COMPLETE_MARKER).exists() and j not in order
            )
        )
    assert order == list(reversed(ids))


async def test_second_worker_on_same_jobs_dir_is_refused(spool_dirs: Spool, worker: Worker) -> None:
    other = Worker(spool_dirs.config)
    other.prepare_directories()
    with pytest.raises(AlreadyRunning):
        other.acquire_lock()


async def test_restart_marks_started_jobs_interrupted_and_never_reruns_them(
    spool_dirs: Spool,
) -> None:
    sp = spool_dirs
    started = sp.request_build({"main.tex": MAIN})  # a worker died while running this one
    never_started = sp.request_build({"main.tex": MAIN}, extra_ready={"schemaVersion": 5})
    finished = sp.request_build({"main.tex": MAIN})  # already has a published result
    # simulate the crashed run: partial log, artifacts dir, scratch with sources
    rd = sp.result_dir(started)
    (rd / "artifacts").mkdir(parents=True)
    (rd / "artifacts" / "main.pdf").write_bytes(b"%PDF-partial")
    (rd / spool.LOG_FILE).write_bytes(b"partial log\n")
    (sp.config.jobs_dir / started / "src").mkdir(parents=True)
    done_dir = sp.result_dir(finished)
    done_dir.mkdir(parents=True)
    (done_dir / spool.RESULT_FILE).write_text('{"keep":"me"}')
    (done_dir / spool.COMPLETE_MARKER).write_text("x\n")

    w = Worker(sp.config)
    await w.startup()
    try:
        interrupted = sp.read_result(started)
        assert interrupted.terminal_status is spool.TerminalStatus.INTERRUPTED
        assert interrupted.error_code is spool.ErrorCode.WORKER_RESTARTED
        assert [a.kind for a in interrupted.artifacts] == ["log"]  # partial pdf is not published
        assert not (rd / "artifacts").exists()
        assert not (sp.config.jobs_dir / started).exists()
        assert (done_dir / spool.RESULT_FILE).read_text() == '{"keep":"me"}'
        # the never-started request is still queued, not interrupted
        assert not sp.result_dir(never_started).exists()
        await run_all(w)
        assert sp.read_result(never_started).error_code is spool.ErrorCode.UNSUPPORTED_SCHEMA
        # nothing runs the interrupted job again
        assert await w.process_next() is False
    finally:
        w.release_lock()


@needs_tex
async def test_scratch_retention_keeps_the_last_n_builds(spool_dirs: Spool, make_config) -> None:
    w = Worker(make_config(retention=2))
    await w.startup()
    try:
        ids = []
        for _ in range(4):
            ids.append(spool_dirs.request_build({"main.tex": MAIN}))
            await run_all(w)
            assert spool_dirs.read_result(ids[-1]).terminal_status is spool.TerminalStatus.SUCCEEDED
        retained = sorted(
            p.name for p in spool_dirs.config.jobs_dir.iterdir() if not p.name.startswith("_")
        )
        assert retained == sorted(ids[-2:])
        # results are not subject to scratch retention
        assert all((spool_dirs.result_dir(i) / spool.COMPLETE_MARKER).exists() for i in ids)
    finally:
        w.release_lock()


async def test_result_ttl_cleanup_keeps_a_tombstone_while_the_request_exists(
    spool_dirs: Spool, make_config
) -> None:
    w = Worker(make_config(result_ttl=1))
    await w.startup()
    try:
        old = spool_dirs.request_build({"main.tex": MAIN}, extra_ready={"schemaVersion": 3})
        await run_all(w)
        directory = spool_dirs.result_dir(old)
        (directory / "artifacts").mkdir()
        (directory / "artifacts" / "main.pdf").write_bytes(b"%PDF-")
        (directory / spool.LOG_FILE).write_bytes(b"log")
        os.utime(directory / spool.COMPLETE_MARKER, (1, 1))
        w.cleanup()
        # heavy files expired, tombstone kept so the request cannot be run again
        assert not (directory / "artifacts").exists() and not (directory / spool.LOG_FILE).exists()
        assert (directory / spool.RESULT_FILE).exists()
        assert await w.process_next() is False
        # once the API removed the request, the whole result goes
        shutil.rmtree(spool_dirs.requests / old)
        w.cleanup()
        assert not directory.exists()
        assert (spool_dirs.results / spool.WORKER_STATE_DIR).exists()
    finally:
        w.release_lock()


@needs_tex
async def test_stop_signal_interrupts_the_running_build(spool_dirs: Spool, worker: Worker) -> None:
    job = spool_dirs.request_build({"main.tex": LOOP}, timeout=120)
    marker = str(spool_dirs.config.jobs_dir / job)
    serve = asyncio.create_task(worker.serve())
    await wait_for(lambda: len(ps_matching(marker)) >= 2, limit=30)
    worker.stop_event.set()
    await asyncio.wait_for(serve, timeout=15)
    result = spool_dirs.read_result(job)
    assert result.terminal_status is spool.TerminalStatus.INTERRUPTED
    assert result.error_code is spool.ErrorCode.WORKER_RESTARTED
    assert ps_matching(marker) == []


def test_config_from_env(tmp_path: Path) -> None:
    env = {
        "LATEXWS_REQUESTS_DIR": str(tmp_path / "rq"),
        "LATEXWS_RESULTS_DIR": str(tmp_path / "rs"),
        "LATEXWS_JOBS_DIR": str(tmp_path / "jb"),
        "LATEXWS_TEX_BIN_DIR": "/opt/tex/bin",
        "LATEXWS_MAX_LOG_BYTES": "1000",
        "LATEXWS_MAX_PDF_BYTES": "2000",
        "LATEXWS_DEFAULT_TIMEOUT": "7",
        "LATEXWS_MAX_TIMEOUT": "9",
        "LATEXWS_RETENTION": "5",
    }
    cfg = WorkerConfig.from_env(env)
    assert cfg.requests_dir == tmp_path / "rq" and cfg.jobs_dir == tmp_path / "jb"
    assert cfg.tex_bin_dir == Path("/opt/tex/bin")
    assert (cfg.max_log_bytes, cfg.max_pdf_bytes) == (1000, 2000)
    assert (cfg.default_timeout, cfg.max_timeout, cfg.retention) == (7, 9, 5)


def test_config_defaults() -> None:
    cfg = WorkerConfig.from_env({})
    assert cfg.max_log_bytes == 4 * 1024 * 1024 and cfg.max_pdf_bytes == 100 * 1024 * 1024
    assert (cfg.default_timeout, cfg.max_timeout, cfg.retention) == (120, 600, 3)
    assert cfg.requests_dir == REPO / ".data" / "requests"
    assert cfg.results_dir == REPO / ".data" / "results"
    assert cfg.jobs_dir == REPO / ".data" / "jobs"


def test_config_rejects_garbage() -> None:
    with pytest.raises(ValueError, match="MAX_LOG_BYTES"):
        WorkerConfig.from_env({"LATEXWS_MAX_LOG_BYTES": "lots"})
    with pytest.raises(ValueError, match="DEFAULT_TIMEOUT"):
        WorkerConfig.from_env({"LATEXWS_DEFAULT_TIMEOUT": "0"})


@needs_tex
def test_console_script_end_to_end(tmp_path: Path) -> None:
    """The installed entry point, as a separate process, builds a request and exits (--once)."""
    sp_root = tmp_path / "spool"
    requests, results, jobs = sp_root / "requests", sp_root / "results", tmp_path / "jobs"
    sp = Spool(tmp_path, WorkerConfig(requests_dir=requests, results_dir=results, jobs_dir=jobs))
    requests.mkdir(parents=True)
    job = sp.request_build(load_project("thesis"))
    env = {
        "PATH": os.environ["PATH"],
        "LATEXWS_REQUESTS_DIR": str(requests),
        "LATEXWS_RESULTS_DIR": str(results),
        "LATEXWS_JOBS_DIR": str(jobs),
        "LATEXWS_TEX_BIN_DIR": str(TEX_BIN) if TEX_BIN.exists() else "",
    }
    script = Path(sys.executable).with_name("latexws-worker")
    assert script.exists(), "console script latexws-worker is not installed"
    proc = subprocess.run(  # noqa: S603
        [str(script), "run", "--once"],
        env=env,
        capture_output=True,
        text=True,
        timeout=180,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    assert sp.read_result(job).terminal_status is spool.TerminalStatus.SUCCEEDED
    beat = json.loads((results / spool.HEARTBEAT_RELATIVE_PATH).read_text())
    assert beat["schemaVersion"] == 1 and beat["workerVersion"]


def test_health_command_reflects_heartbeat_freshness(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from latex_worker.cli import main
    from latex_worker.spoolio import now_rfc3339

    results = tmp_path / "rs"
    monkeypatch.setenv("LATEXWS_RESULTS_DIR", str(results))
    monkeypatch.setenv("LATEXWS_REQUESTS_DIR", str(tmp_path / "rq"))
    monkeypatch.setenv("LATEXWS_JOBS_DIR", str(tmp_path / "jb"))
    assert main(["health"]) == 1  # no heartbeat yet
    (results / spool.WORKER_STATE_DIR).mkdir(parents=True)
    beat = spool.WorkerHeartbeat(
        worker_version="x",
        pid=1,
        started_at=now_rfc3339(),
        updated_at=now_rfc3339(),
        seq=1,
        state="idle",
    )
    target = results / spool.HEARTBEAT_RELATIVE_PATH
    target.write_text(beat.model_dump_json(by_alias=True))
    assert main(["health"]) == 0
    stale = beat.model_copy(update={"updated_at": "2020-01-01T00:00:00Z"})
    target.write_text(stale.model_dump_json(by_alias=True))
    assert main(["health"]) == 1


BAD_READY = b'{"schemaVersion": 1, "jobId": "x"'  # fails validation: a result is still published


async def test_failure_to_publish_a_result_does_not_crash_serve(
    spool_dirs: Spool, worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    import latex_worker.service as service

    real = service.publish_result
    calls: list[str] = []

    def vanishing(result_dir: Path, result: spool.JobResult) -> None:
        calls.append(result.job_id)
        if len(calls) == 1:
            result_dir.chmod(0o500)  # became unwritable under the worker's feet
        real(result_dir, result)

    monkeypatch.setattr(service, "publish_result", vanishing)
    first = spool_dirs.write_ready("a-first", BAD_READY).name
    serve = asyncio.create_task(worker.serve())
    try:
        await wait_for(lambda: len(calls) == 1)
        await wait_for(lambda: worker.state == "idle")
        second = spool_dirs.write_ready("b-second", BAD_READY).name
        await wait_for(lambda: (spool_dirs.result_dir(second) / spool.COMPLETE_MARKER).exists())
        assert not serve.done()  # still serving
        assert not (spool_dirs.result_dir(first) / spool.COMPLETE_MARKER).exists()
        assert worker.state == "idle" and worker.busy_job_id is None
    finally:
        worker.stop_event.set()
        await asyncio.wait_for(serve, timeout=5)
        spool_dirs.result_dir(first).chmod(0o755)


async def test_missing_results_directory_does_not_crash_serve(
    spool_dirs: Spool, worker: Worker
) -> None:
    shutil.rmtree(spool_dirs.results)
    spool_dirs.write_ready("c-orphan", BAD_READY)
    assert await worker.process_next() is False  # logged, not raised
    serve = asyncio.create_task(worker.serve())
    try:
        await asyncio.sleep(0.3)
        assert not serve.done()
        (spool_dirs.results / spool.WORKER_STATE_DIR).mkdir(parents=True)  # operator repairs it
        await wait_for(lambda: (spool_dirs.result_dir("c-orphan") / spool.COMPLETE_MARKER).exists())
    finally:
        worker.stop_event.set()
        await asyncio.wait_for(serve, timeout=5)
