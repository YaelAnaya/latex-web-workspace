"""Helpers for build/artifact tests: project fixtures, a scriptable fake worker, a real one."""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
import os
import shutil
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from api_helpers import REPO_ROOT, bearer
from fastapi.testclient import TestClient
from latexws_contracts import spool

FIXTURES = REPO_ROOT / "tests" / "fixtures" / "projects"
TEX_BIN = Path("/Library/TeX/texbin")


def find_tool(name: str) -> str | None:
    found = shutil.which(name)
    if found:
        return found
    candidate = TEX_BIN / name
    return str(candidate) if candidate.exists() else None


HAVE_TEX = find_tool("latexmk") is not None and find_tool("synctex") is not None


def wait_for(predicate: Callable[[], Any], timeout: float = 10.0, interval: float = 0.02) -> Any:
    deadline = time.monotonic() + timeout
    while True:
        value = predicate()
        if value:
            return value
        if time.monotonic() > deadline:
            raise AssertionError("condition not met in time")
        time.sleep(interval)


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def make_pdf(pages: int = 1) -> bytes:
    from pypdf import PdfWriter

    writer = PdfWriter()
    for _ in range(pages):
        writer.add_blank_page(width=612, height=792)
    buffer = io.BytesIO()
    writer.write(buffer)
    return buffer.getvalue()


def setup_project(
    client: TestClient,
    admin_token: str,
    workspace: Path,
    fixture: str = "thesis",
    *,
    name: str | None = None,
    trusted: bool = True,
    settings: dict[str, Any] | None = None,
) -> str:
    name = name or fixture
    shutil.copytree(FIXTURES / fixture, workspace / name)
    r = client.post(
        "/api/v1/projects", json={"rootRelativePath": name}, headers=bearer(admin_token)
    )
    assert r.status_code == 201, r.text
    project_id = r.json()["id"]
    if trusted:
        r = client.put(
            f"/api/v1/projects/{project_id}/trust",
            json={"trusted": True},
            headers=bearer(admin_token),
        )
        assert r.status_code == 200, r.text
    if settings:
        r = client.patch(
            f"/api/v1/projects/{project_id}/settings", json=settings, headers=bearer(admin_token)
        )
        assert r.status_code == 200, r.text
    return project_id


@dataclass
class FakeWorker:
    """Plays the worker's side of the spool by hand (heartbeat and results)."""

    requests: Path
    results: Path
    seq: int = 0
    toolchain: dict[str, str | None] = field(
        default_factory=lambda: {"latexmk": "4.86", "pdflatex": "3.141592653"}
    )

    def heartbeat(self, *, age: float = 0.0, state: str = "idle") -> None:
        self.seq += 1
        now = datetime.now(UTC) - timedelta(seconds=age)
        stamp = now.isoformat(timespec="milliseconds").replace("+00:00", "Z")
        beat = spool.WorkerHeartbeat(
            worker_version="0.2.0-fake",
            pid=os.getpid(),
            started_at=stamp,
            updated_at=stamp,
            seq=self.seq,
            state=state,  # type: ignore[arg-type]
            toolchain=self.toolchain,
        )
        target = self.results / spool.WORKER_STATE_DIR / spool.HEARTBEAT_FILE
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(beat.model_dump_json(by_alias=True))

    def stop(self) -> None:
        (self.results / spool.WORKER_STATE_DIR / spool.HEARTBEAT_FILE).unlink(missing_ok=True)

    def ready(self, job_id: str) -> dict[str, Any]:
        return json.loads((self.requests / job_id / spool.READY_MARKER).read_text())

    def write_log(self, job_id: str, data: bytes) -> None:
        directory = self.results / job_id
        directory.mkdir(parents=True, exist_ok=True)
        (directory / spool.LOG_FILE).write_bytes(data)

    def complete(
        self,
        job_id: str,
        status: str = "succeeded",
        *,
        pdf: bytes | None = None,
        synctex: bytes | None = b"\x1f\x8b fake synctex",
        log: bytes = b"This is pdfTeX\nOutput written on main.pdf\n",
        diagnostics: list[dict[str, Any]] | None = None,
        error_code: str | None = None,
        log_truncated: bool = False,
        tamper: Callable[[Path, dict[str, Any]], None] | None = None,
        bad_complete: bool = False,
    ) -> None:
        directory = self.results / job_id
        (directory / spool.ARTIFACTS_DIR).mkdir(parents=True, exist_ok=True)
        artifacts: list[dict[str, Any]] = []
        if status == "succeeded":
            pdf = pdf if pdf is not None else make_pdf()
            (directory / "artifacts" / "main.pdf").write_bytes(pdf)
            artifacts.append(
                {
                    "kind": "pdf",
                    "name": "main.pdf",
                    "path": "artifacts/main.pdf",
                    "sha256": sha(pdf),
                    "size": len(pdf),
                }
            )
            if synctex is not None:
                (directory / "artifacts" / "main.synctex.gz").write_bytes(synctex)
                artifacts.append(
                    {
                        "kind": "synctex",
                        "name": "main.synctex.gz",
                        "path": "artifacts/main.synctex.gz",
                        "sha256": sha(synctex),
                        "size": len(synctex),
                    }
                )
        (directory / spool.LOG_FILE).write_bytes(log)
        artifacts.append(
            {
                "kind": "log",
                "name": "build.log",
                "path": "build.log",
                "sha256": sha(log),
                "size": len(log),
            }
        )
        document: dict[str, Any] = {
            "schemaVersion": 1,
            "jobId": job_id,
            "kind": "build",
            "terminalStatus": status,
            "exitCode": 0 if status == "succeeded" else 12,
            "finishedAt": "2026-12-10T00:00:00.000Z",
            "logBytes": len(log),
            "logTruncated": log_truncated,
            "artifacts": artifacts,
            "diagnostics": diagnostics or [],
        }
        if error_code or status == "failed":
            document["errorCode"] = error_code or "BUILD_FAILED"
            document["errorMessage"] = "latexmk exited with status 12"
        if tamper is not None:
            tamper(directory, document)
        raw = json.dumps(document).encode()
        (directory / spool.RESULT_FILE).write_bytes(raw)
        digest = "0" * 64 if bad_complete else sha(raw)
        (directory / spool.COMPLETE_MARKER).write_text(digest + "\n")


@dataclass
class RealWorker:
    """The real ``latex_worker`` running in a background thread with its own event loop."""

    requests: Path
    results: Path
    jobs: Path
    _thread: threading.Thread | None = None
    _loop: asyncio.AbstractEventLoop | None = None
    _worker: Any = None
    _error: BaseException | None = None

    def start(self) -> None:
        from latex_worker.config import WorkerConfig
        from latex_worker.service import Worker

        config = WorkerConfig(
            requests_dir=self.requests,
            results_dir=self.results,
            jobs_dir=self.jobs,
            tex_bin_dir=TEX_BIN if TEX_BIN.exists() else None,
            poll_interval=0.05,
            heartbeat_interval=0.3,
            kill_grace=0.5,
        )
        started = threading.Event()

        def run() -> None:
            async def main() -> None:
                self._loop = asyncio.get_running_loop()
                self._worker = Worker(config)
                await self._worker.startup()
                started.set()
                await self._worker.serve()

            try:
                asyncio.run(main())
            except BaseException as exc:  # pragma: no cover - surfaced by the test
                self._error = exc
                started.set()

        self._thread = threading.Thread(target=run, name="latex-worker", daemon=True)
        self._thread.start()
        assert started.wait(60), "worker did not start"
        if self._error is not None:
            raise self._error

    def stop(self) -> None:
        if self._loop is not None and self._worker is not None:
            self._loop.call_soon_threadsafe(self._worker.stop_event.set)
        if self._thread is not None:
            self._thread.join(30)
