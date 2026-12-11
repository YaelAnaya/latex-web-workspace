"""Run one subprocess under a deadline with cancel support, never through a shell."""

from __future__ import annotations

import asyncio
import contextlib
import os
import signal
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from latexws_contracts import spool

READ_CHUNK = 64 * 1024

Reason = Literal["canceled", "timeout", "stopped"]


class CappedLog:
    """Append-only log file with a byte cap and a truncation marker.

    Written and flushed incrementally so readers can follow a running build.
    """

    def __init__(self, path: Path, cap: int) -> None:
        self.path = path
        self.cap = cap
        self.bytes_written = 0
        self.truncated = False
        self._dropped = False
        self._closed = False
        self._file = path.open("wb", buffering=0)
        os.chmod(path, 0o644)

    def write(self, data: bytes) -> None:
        if self._dropped:
            return
        room = self.cap - self.bytes_written
        if len(data) <= room:
            self._file.write(data)
            self.bytes_written += len(data)
            return
        head = data[: max(room, 0)]
        # Do not cut a UTF-8 sequence in half.
        head = head[: _utf8_safe_length(head)]
        if head:
            self._file.write(head)
            self.bytes_written += len(head)
        self._dropped = True
        self.truncated = True

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        if self.truncated:
            marker = spool.LOG_TRUNCATION_MARKER.encode("ascii")
            self._file.write(marker)
            self.bytes_written += len(marker)
            self.truncated = True
        with contextlib.suppress(OSError):
            os.fsync(self._file.fileno())
        self._file.close()


def _utf8_safe_length(data: bytes) -> int:
    """Length of the longest prefix of ``data`` that does not end inside a UTF-8 sequence."""
    end = len(data)
    # Look back over at most 3 continuation bytes for an unfinished sequence.
    for back in range(1, min(4, end) + 1):
        byte = data[end - back]
        if byte & 0xC0 == 0x80:
            continue
        if byte < 0x80:
            return end
        need = 2 if byte >> 5 == 0b110 else 3 if byte >> 4 == 0b1110 else 4
        return end if back >= need else end - back
    return end


@dataclass(slots=True)
class ProcessOutcome:
    returncode: int | None
    reason: Reason | None = None  # set when we killed the process ourselves


def _signal_group(pgid: int, sig: int) -> None:
    with contextlib.suppress(ProcessLookupError, PermissionError):
        os.killpg(pgid, sig)


async def terminate_group(proc: asyncio.subprocess.Process, grace: float) -> None:
    """SIGTERM the process group, SIGKILL after ``grace`` seconds, then reap."""
    pgid = proc.pid  # start_new_session=True makes the child its own group leader
    _signal_group(pgid, signal.SIGTERM)
    try:
        await asyncio.wait_for(proc.wait(), timeout=grace)
    except TimeoutError:
        pass
    # The leader may have exited on SIGTERM while helpers ignored it: always finish the group.
    _signal_group(pgid, signal.SIGKILL)
    await proc.wait()


async def run_streaming(
    argv: Sequence[str],
    *,
    cwd: Path,
    env: Mapping[str, str],
    log: CappedLog | None,
    time_limit: float,
    kill_grace: float,
    cancel_requested: Callable[[], bool] = lambda: False,
    stop_event: asyncio.Event | None = None,
    poll: float = 0.1,
) -> ProcessOutcome:
    """Run ``argv`` (never via a shell) and stream merged stdout+stderr into ``log``.

    stderr is merged into stdout on one pipe, so there is a single reader and no
    way for a full pipe to deadlock the child. The child leads its own session; on
    timeout, cancel or stop the whole group is terminated.
    """
    proc = await asyncio.create_subprocess_exec(
        *argv,
        cwd=str(cwd),
        env=dict(env),
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
        start_new_session=True,
    )
    assert proc.stdout is not None
    stream = proc.stdout

    async def pump() -> None:
        while chunk := await stream.read(READ_CHUNK):
            if log is not None:
                log.write(chunk)

    pump_task = asyncio.create_task(pump())
    wait_task = asyncio.create_task(proc.wait())
    loop = asyncio.get_running_loop()
    deadline = loop.time() + time_limit
    reason: Reason | None = None
    try:
        while True:
            done, _ = await asyncio.wait({wait_task}, timeout=poll)
            if done:
                break
            if cancel_requested():
                reason = "canceled"
            elif stop_event is not None and stop_event.is_set():
                reason = "stopped"
            elif loop.time() >= deadline:
                reason = "timeout"
            if reason is not None:
                await terminate_group(proc, kill_grace)
                break
        await wait_task
        # Anything the leader left behind (bibtex, dvips, a daemonised helper) dies with the job.
        _signal_group(proc.pid, signal.SIGKILL)
        try:
            await asyncio.wait_for(pump_task, timeout=2.0)
        except TimeoutError:
            pump_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await pump_task
    except BaseException:
        # Our own task is being cancelled (shutdown): do not leak the build.
        _signal_group(proc.pid, signal.SIGKILL)
        pump_task.cancel()
        with contextlib.suppress(Exception):
            await proc.wait()
        raise
    return ProcessOutcome(returncode=proc.returncode, reason=reason)


async def run_capture(
    argv: Sequence[str],
    *,
    cwd: Path,
    env: Mapping[str, str],
    time_limit: float,
    max_bytes: int = 1024 * 1024,
    kill_grace: float = 1.0,
) -> tuple[int | None, bytes, bool]:
    """Run a short helper (synctex, version probes); return (code, stdout, timed_out)."""
    proc = await asyncio.create_subprocess_exec(
        *argv,
        cwd=str(cwd),
        env=dict(env),
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
        start_new_session=True,
    )
    assert proc.stdout is not None
    buffer = bytearray()

    async def pump() -> None:
        assert proc.stdout is not None
        while chunk := await proc.stdout.read(READ_CHUNK):
            if len(buffer) < max_bytes:
                buffer.extend(chunk[: max_bytes - len(buffer)])

    pump_task = asyncio.create_task(pump())
    timed_out = False
    try:
        await asyncio.wait_for(proc.wait(), timeout=time_limit)
    except TimeoutError:
        timed_out = True
        await terminate_group(proc, kill_grace)
    finally:
        _signal_group(proc.pid, signal.SIGKILL)
    try:
        await asyncio.wait_for(pump_task, timeout=2.0)
    except TimeoutError:
        pump_task.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await pump_task
    return proc.returncode, bytes(buffer), timed_out
