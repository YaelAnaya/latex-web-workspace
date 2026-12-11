"""Worker test support: spool harness, fixture-project loader and process helpers.

Importable as ``worker_support`` (the ``tests`` directory is on ``pythonpath``); fixtures live
in ``conftest.py``.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import shutil
import uuid
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path

import pytest
from latex_worker.config import WorkerConfig
from latex_worker.service import Worker
from latexws_contracts import spool

REPO = Path(__file__).resolve().parents[3]
FIXTURES = REPO / "tests" / "fixtures" / "projects"
TEX_BIN = Path("/Library/TeX/texbin")


def _find_tool(name: str) -> str | None:
    found = shutil.which(name)
    if found:
        return found
    candidate = TEX_BIN / name
    return str(candidate) if candidate.exists() else None


HAVE_TEX = _find_tool("latexmk") is not None and _find_tool("synctex") is not None
needs_tex = pytest.mark.skipif(
    not HAVE_TEX, reason="latexmk/synctex not found: real TeX Live is required for this test"
)


@dataclass
class Spool:
    root: Path
    config: WorkerConfig

    @property
    def requests(self) -> Path:
        return self.config.requests_dir

    @property
    def results(self) -> Path:
        return self.config.results_dir

    def result_dir(self, job_id: str) -> Path:
        return self.results / job_id

    def read_result(self, job_id: str) -> spool.JobResult:
        directory = self.result_dir(job_id)
        raw = (directory / spool.RESULT_FILE).read_bytes()
        marker = (directory / spool.COMPLETE_MARKER).read_text().strip()
        assert marker == hashlib.sha256(raw).hexdigest(), "complete marker must match result.json"
        return spool.JobResult.model_validate_json(raw)

    def write_ready(self, job_id: str, document: Mapping[str, object] | bytes) -> Path:
        directory = self.requests / job_id
        directory.mkdir(parents=True, exist_ok=True)
        data = document if isinstance(document, bytes) else json.dumps(document).encode()
        tmp = directory / ".ready.json.tmp"
        tmp.write_bytes(data)
        os.replace(tmp, directory / spool.READY_MARKER)  # published by rename, like the API
        return directory

    def request_build(
        self,
        files: Mapping[str, bytes],
        *,
        job_id: str | None = None,
        root: str = "main.tex",
        engine: str = "pdflatex",
        timeout: int | None = 120,
        extra_ready: Mapping[str, object] | None = None,
        write_files: bool = True,
    ) -> str:
        job_id = job_id or uuid.uuid4().hex
        directory = self.requests / job_id
        entries = []
        for rel, data in files.items():
            if write_files:
                target = directory / spool.REQUEST_FILES_DIR / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
            entries.append(
                {"path": rel, "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)}
            )
        document: dict[str, object] = {
            "schemaVersion": 1,
            "jobId": job_id,
            "kind": "build",
            "projectId": "project-opaque-id",
            "timeoutSeconds": timeout,
            "rootTex": root,
            "engine": engine,
            "policyVersion": 1,
            "files": entries,
        }
        if timeout is None:
            del document["timeoutSeconds"]
        document.update(extra_ready or {})
        self.write_ready(job_id, document)
        return job_id

    def request_sync(
        self, build_job_id: str, sync: dict[str, object], job_id: str | None = None
    ) -> str:
        job_id = job_id or uuid.uuid4().hex
        self.write_ready(
            job_id,
            {
                "schemaVersion": 1,
                "jobId": job_id,
                "kind": "sync",
                "projectId": "project-opaque-id",
                "timeoutSeconds": 30,
                "policyVersion": 1,
                "buildJobId": build_job_id,
                "sync": sync,
            },
        )
        return job_id

    def cancel(self, job_id: str) -> None:
        (self.requests / job_id / spool.CANCEL_MARKER).write_text(
            json.dumps({"schemaVersion": 1, "jobId": job_id})
        )


def load_project(name: str, *, with_latexmkrc: bool = False) -> dict[str, bytes]:
    base = FIXTURES / name
    files: dict[str, bytes] = {}
    for path in sorted(base.rglob("*")):
        if not path.is_file() or path.is_symlink():
            continue
        rel = path.relative_to(base).as_posix()
        if path.suffix in {".aux", ".log", ".pdf", ".fls", ".fdb_latexmk", ".gz"}:
            continue
        if rel in {".latexmkrc", "latexmkrc"} and not with_latexmkrc:
            continue
        files[rel] = path.read_bytes()
    return files


async def run_all(w: Worker) -> None:
    """Process every pending request, then return."""
    while await w.process_next():
        pass


def ps_matching(needle: str) -> list[str]:
    """Processes whose command line contains ``needle`` (to prove a process group is gone)."""
    import subprocess

    out = subprocess.run(  # noqa: S603
        ["/bin/ps", "-axo", "pid=,command="],  # noqa: S607
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    me = str(os.getpid())
    return [
        line
        for line in out.splitlines()
        if needle in line and not line.strip().startswith(me + " ")
    ]


async def wait_for(predicate: Callable[[], bool], limit: float = 20.0, step: float = 0.05) -> None:
    deadline = asyncio.get_running_loop().time() + limit
    while not predicate():
        if asyncio.get_running_loop().time() > deadline:
            raise AssertionError("condition not met in time")
        await asyncio.sleep(step)
