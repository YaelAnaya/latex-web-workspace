"""Subprocess handling without TeX: deadlocks, signals, groups, log caps."""

from __future__ import annotations

import asyncio
import os
import shutil
import sys
import time
from pathlib import Path

from latex_worker.process import CappedLog, run_capture, run_streaming
from latexws_contracts import spool
from worker_support import ps_matching

ENV = {"PATH": "/usr/bin:/bin"}
# `exec -a` (named processes for ps matching) is a bash feature; /bin/sh is dash on Debian/Ubuntu.
BASH = shutil.which("bash") or "/bin/bash"


async def test_large_output_on_both_streams_does_not_deadlock(tmp_path: Path) -> None:
    script = (
        "import sys\n"
        "for _ in range(200):\n"
        "    sys.stdout.write('o' * 4096 + '\\n'); sys.stderr.write('e' * 4096 + '\\n')\n"
    )
    log = CappedLog(tmp_path / "log", cap=10 * 1024 * 1024)
    outcome = await asyncio.wait_for(
        run_streaming(
            [sys.executable, "-I", "-c", script],
            cwd=tmp_path,
            env=ENV,
            log=log,
            time_limit=30,
            kill_grace=1,
        ),
        timeout=30,
    )
    log.close()
    assert outcome.returncode == 0 and outcome.reason is None
    assert log.bytes_written == 200 * 2 * 4097


async def test_sigterm_ignoring_group_is_killed_after_grace(tmp_path: Path) -> None:
    marker = f"latexws-test-{os.getpid()}-{time.monotonic_ns()}"
    # A leader and a child that both ignore SIGTERM, in the same new session.
    script = (
        f"trap '' TERM; (trap '' TERM; exec -a {marker}-child sleep 300) & "
        f"exec -a {marker}-leader sleep 300"
    )
    canceled = False

    def cancel() -> bool:
        return canceled

    async def trigger() -> None:
        nonlocal canceled
        await asyncio.sleep(0.5)
        canceled = True

    task = asyncio.create_task(trigger())
    started = time.monotonic()
    outcome = await run_streaming(
        [BASH, "-c", script],
        cwd=tmp_path,
        env=ENV,
        log=None,
        time_limit=60,
        kill_grace=1.0,
        cancel_requested=cancel,
    )
    await task
    elapsed = time.monotonic() - started
    assert outcome.reason == "canceled"
    assert outcome.returncode is not None and outcome.returncode < 0  # killed by a signal
    assert 1.4 <= elapsed < 6  # 0.5 s until cancel + 1 s grace before SIGKILL
    await asyncio.sleep(0.2)
    assert ps_matching(marker) == []


async def test_orphan_left_after_normal_exit_is_reaped(tmp_path: Path) -> None:
    marker = f"latexws-orphan-{os.getpid()}-{time.monotonic_ns()}"
    outcome = await run_streaming(
        [BASH, "-c", f"(exec -a {marker} sleep 300 >/dev/null 2>&1 &) ; exit 0"],
        cwd=tmp_path,
        env=ENV,
        log=None,
        time_limit=30,
        kill_grace=0.5,
    )
    assert outcome.returncode == 0
    await asyncio.sleep(0.2)
    assert ps_matching(marker) == []


async def test_stop_event_interrupts(tmp_path: Path) -> None:
    stop = asyncio.Event()
    asyncio.get_running_loop().call_later(0.3, stop.set)
    outcome = await run_streaming(
        ["/bin/sleep", "60"],
        cwd=tmp_path,
        env=ENV,
        log=None,
        time_limit=60,
        kill_grace=0.5,
        stop_event=stop,
    )
    assert outcome.reason == "stopped"


async def test_run_capture_times_out(tmp_path: Path) -> None:
    code, _out, timed_out = await run_capture(
        ["/bin/sleep", "60"], cwd=tmp_path, env=ENV, time_limit=0.3, kill_grace=0.3
    )
    assert timed_out and code is not None and code < 0


def test_capped_log_truncates_on_utf8_boundary(tmp_path: Path) -> None:
    log = CappedLog(tmp_path / "log", cap=7)
    log.write("abcdé".encode())  # 6 bytes, fits
    log.write("é!".encode())  # first byte would fit, the second would split the character
    log.write(b"more")
    log.close()
    log.close()  # idempotent
    data = (tmp_path / "log").read_bytes()
    assert log.truncated
    assert data == b"abcd\xc3\xa9" + spool.LOG_TRUNCATION_MARKER.encode()
    data.decode("utf-8")
    assert log.bytes_written == len(data)


def test_capped_log_untruncated(tmp_path: Path) -> None:
    log = CappedLog(tmp_path / "log", cap=100)
    log.write(b"hello")
    log.close()
    assert not log.truncated
    assert (tmp_path / "log").read_bytes() == b"hello"
