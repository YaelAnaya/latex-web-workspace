"""Manifest validation: every malformed request ends as a failed result, never as a build."""

from __future__ import annotations

import hashlib
import os

import pytest
from latex_worker.manifest import ManifestError, validate_rel_path
from latex_worker.service import Worker
from latexws_contracts import spool
from worker_support import Spool, run_all

MAIN = b"\\documentclass{article}\\begin{document}x\\end{document}\n"


@pytest.mark.parametrize(
    "bad",
    [
        "",
        "/etc/passwd",
        "../x.tex",
        "a/../../x.tex",
        "a/./b.tex",
        "a//b.tex",
        "a/b/",
        "a\\b.tex",
        "C:/x.tex",
        "nul\x00.tex",
        "new\nline.tex",
        "x" * 300 + ".tex",
        "a/" * 600 + "b.tex",
    ],
)
def test_validate_rel_path_rejects(bad: str) -> None:
    with pytest.raises(ManifestError) as err:
        validate_rel_path(bad)
    assert err.value.code is spool.ErrorCode.INVALID_MANIFEST


def test_validate_rel_path_accepts_unicode_and_spaces() -> None:
    assert validate_rel_path("cap\u00edtulos/introducci\u00f3n final.tex") == (
        "cap\u00edtulos",
        "introducci\u00f3n final.tex",
    )


async def _fails_with(
    sp: Spool, worker: Worker, job_id: str, code: spool.ErrorCode
) -> spool.JobResult:
    await run_all(worker)
    result = sp.read_result(job_id)
    assert result.terminal_status is spool.TerminalStatus.FAILED
    assert result.error_code is code
    assert not (sp.result_dir(job_id) / spool.ARTIFACTS_DIR).exists()
    return result


@pytest.mark.parametrize(
    "path", ["../escape.tex", "/abs/escape.tex", "a/../../escape.tex", "x\x00y.tex"]
)
async def test_traversal_paths_rejected(spool_dirs: Spool, worker: Worker, path: str) -> None:
    job = spool_dirs.request_build({"main.tex": MAIN}, write_files=True)
    # Replace the manifest with one listing a hostile path next to the root.
    ready = spool_dirs.requests / job / spool.READY_MARKER
    import json

    doc = json.loads(ready.read_text())
    doc["files"].append({"path": path, "sha256": hashlib.sha256(b"x").hexdigest(), "size": 1})
    spool_dirs.write_ready(job, doc)
    result = await _fails_with(spool_dirs, worker, job, spool.ErrorCode.INVALID_MANIFEST)
    assert "path" in (result.error_message or "")
    assert not (spool_dirs.root / "escape.tex").exists()


async def test_symlinked_file_rejected(spool_dirs: Spool, worker: Worker, tmp_path) -> None:
    secret = tmp_path / "secret.txt"
    secret.write_bytes(b"top secret")
    job = spool_dirs.request_build({"main.tex": MAIN, "link.tex": b"top secret"})
    link = spool_dirs.requests / job / "files" / "link.tex"
    link.unlink()
    os.symlink(secret, link)
    result = await _fails_with(spool_dirs, worker, job, spool.ErrorCode.INVALID_MANIFEST)
    assert "symlink" in (result.error_message or "")
    assert not (spool_dirs.config.jobs_dir / job / "src" / "link.tex").exists()


async def test_symlinked_directory_rejected(spool_dirs: Spool, worker: Worker, tmp_path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "inc.tex").write_bytes(b"hello")
    job = spool_dirs.request_build({"main.tex": MAIN, "sub/inc.tex": b"hello"})
    sub = spool_dirs.requests / job / "files" / "sub"
    (sub / "inc.tex").unlink()
    sub.rmdir()
    os.symlink(outside, sub)
    result = await _fails_with(spool_dirs, worker, job, spool.ErrorCode.INVALID_MANIFEST)
    assert "symlink" in (result.error_message or "")


async def test_hash_mismatch_rejected(spool_dirs: Spool, worker: Worker) -> None:
    job = spool_dirs.request_build({"main.tex": MAIN, "a.tex": b"aaaa"})
    (spool_dirs.requests / job / "files" / "a.tex").write_bytes(b"bbbb")  # same size
    result = await _fails_with(spool_dirs, worker, job, spool.ErrorCode.INVALID_MANIFEST)
    assert "sha256" in (result.error_message or "")


async def test_size_mismatch_rejected(spool_dirs: Spool, worker: Worker) -> None:
    job = spool_dirs.request_build({"main.tex": MAIN, "a.tex": b"aaaa"})
    (spool_dirs.requests / job / "files" / "a.tex").write_bytes(b"aaaaa")
    result = await _fails_with(spool_dirs, worker, job, spool.ErrorCode.INVALID_MANIFEST)
    assert "size" in (result.error_message or "")


async def test_missing_file_rejected(spool_dirs: Spool, worker: Worker) -> None:
    job = spool_dirs.request_build({"main.tex": MAIN, "a.tex": b"aaaa"})
    (spool_dirs.requests / job / "files" / "a.tex").unlink()
    result = await _fails_with(spool_dirs, worker, job, spool.ErrorCode.INVALID_MANIFEST)
    assert "missing" in (result.error_message or "")


async def test_non_regular_file_rejected(spool_dirs: Spool, worker: Worker) -> None:
    job = spool_dirs.request_build({"main.tex": MAIN, "a.tex": b"aaaa"})
    target = spool_dirs.requests / job / "files" / "a.tex"
    target.unlink()
    os.mkfifo(target)
    await _fails_with(spool_dirs, worker, job, spool.ErrorCode.INVALID_MANIFEST)


async def test_root_must_be_listed(spool_dirs: Spool, worker: Worker) -> None:
    job = spool_dirs.request_build({"other.tex": MAIN}, root="main.tex")
    result = await _fails_with(spool_dirs, worker, job, spool.ErrorCode.INVALID_MANIFEST)
    assert "rootTex" in (result.error_message or "")


@pytest.mark.parametrize(
    "root", ["-e.tex", "a;touch pwned.tex", "$(id).tex", "a`id`.tex", "x.sty", 'a"b.tex', "a%b.tex"]
)
async def test_root_tex_charset(spool_dirs: Spool, worker: Worker, root: str) -> None:
    job = spool_dirs.request_build({root: MAIN}, root=root)
    await _fails_with(spool_dirs, worker, job, spool.ErrorCode.INVALID_MANIFEST)


async def test_engine_allowlist(spool_dirs: Spool, worker: Worker) -> None:
    job = spool_dirs.request_build({"main.tex": MAIN}, engine="latex -shell-escape")
    await _fails_with(spool_dirs, worker, job, spool.ErrorCode.INVALID_MANIFEST)


async def test_unknown_fields_rejected(spool_dirs: Spool, worker: Worker) -> None:
    job = spool_dirs.request_build(
        {"main.tex": MAIN}, extra_ready={"latexmkArgs": ["-shell-escape"]}
    )
    await _fails_with(spool_dirs, worker, job, spool.ErrorCode.INVALID_MANIFEST)


async def test_unsupported_schema_version(spool_dirs: Spool, worker: Worker) -> None:
    job = spool_dirs.request_build({"main.tex": MAIN}, extra_ready={"schemaVersion": 2})
    await _fails_with(spool_dirs, worker, job, spool.ErrorCode.UNSUPPORTED_SCHEMA)


async def test_malformed_json(spool_dirs: Spool, worker: Worker) -> None:
    job = "garbage-request"
    spool_dirs.write_ready(job, b"{not json")
    await _fails_with(spool_dirs, worker, job, spool.ErrorCode.INVALID_MANIFEST)


async def test_job_id_must_match_directory(spool_dirs: Spool, worker: Worker) -> None:
    job = spool_dirs.request_build({"main.tex": MAIN}, extra_ready={"jobId": "someone-else"})
    await _fails_with(spool_dirs, worker, job, spool.ErrorCode.INVALID_MANIFEST)


async def test_entry_limit(spool_dirs: Spool, make_config) -> None:
    sp = spool_dirs
    w = Worker(make_config(max_snapshot_entries=3))
    await w.startup()
    try:
        files = {f"f{i}.tex": MAIN for i in range(4)} | {"main.tex": MAIN}
        job = sp.request_build(files)
        await _fails_with(sp, w, job, spool.ErrorCode.LIMIT_EXCEEDED)
    finally:
        w.release_lock()


async def test_total_size_limit(spool_dirs: Spool, make_config) -> None:
    w = Worker(make_config(max_snapshot_bytes=100))
    await w.startup()
    try:
        job = spool_dirs.request_build({"main.tex": MAIN, "big.bin": b"x" * 200})
        await _fails_with(spool_dirs, w, job, spool.ErrorCode.LIMIT_EXCEEDED)
    finally:
        w.release_lock()


async def test_duplicate_paths_rejected(spool_dirs: Spool, worker: Worker) -> None:
    job = spool_dirs.request_build({"main.tex": MAIN})
    import json

    ready = spool_dirs.requests / job / spool.READY_MARKER
    doc = json.loads(ready.read_text())
    doc["files"].append(doc["files"][0])
    spool_dirs.write_ready(job, doc)
    await _fails_with(spool_dirs, worker, job, spool.ErrorCode.INVALID_MANIFEST)


async def test_request_without_ready_marker_is_ignored(spool_dirs: Spool, worker: Worker) -> None:
    """A directory still being written (no ready.json yet) must not be picked up."""
    incomplete = spool_dirs.requests / "half-written"
    (incomplete / "files").mkdir(parents=True)
    (incomplete / "files" / "main.tex").write_bytes(MAIN)
    assert await worker.process_next() is False
    assert not spool_dirs.result_dir("half-written").exists()


async def test_result_is_never_overwritten_for_same_job_id(
    spool_dirs: Spool, worker: Worker
) -> None:
    job = spool_dirs.request_build({"main.tex": MAIN}, extra_ready={"schemaVersion": 9})
    await run_all(worker)
    first = (spool_dirs.result_dir(job) / spool.RESULT_FILE).read_bytes()
    # Same id published again (API bug or replay): ignored, result untouched.
    spool_dirs.request_build({"main.tex": MAIN}, job_id=job)
    assert await worker.process_next() is False
    assert (spool_dirs.result_dir(job) / spool.RESULT_FILE).read_bytes() == first
