"""Execution of build and sync jobs. Each function returns the JobResult to publish."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import shutil
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

from latexws_contracts import spool
from latexws_contracts.spool import ErrorCode, TerminalStatus

from . import synctex as sx
from .config import WorkerConfig
from .logparse import parse_log
from .manifest import ManifestError, stage_snapshot
from .pdfpage import PdfGeometryError, read_media_box
from .process import CappedLog, run_capture, run_streaming
from .spoolio import (
    UnsafeFile,
    atomic_write_bytes,
    copy_regular_nofollow,
    make_public_dir,
    now_rfc3339,
    sha256_file,
)
from .toolchain import build_env, latexmk_argv, prepare_scratch_dirs

log = logging.getLogger("latex_worker.jobs")

MANIFEST_COPY = "manifest.json"
FINISHED_MARKER = "finished.json"


@dataclass(slots=True)
class JobContext:
    config: WorkerConfig
    stop_event: asyncio.Event

    def timeout_for(self, ready: spool.ReadyManifest) -> int:
        wanted = ready.timeout_seconds or self.config.default_timeout
        return max(1, min(wanted, self.config.max_timeout))


def scratch_path(config: WorkerConfig, job_id: str) -> Path:
    return config.jobs_dir / job_id


def _failed(
    ready_id: str,
    kind: spool.JobKind,
    code: ErrorCode,
    message: str,
    *,
    started: str | None,
    status: TerminalStatus = TerminalStatus.FAILED,
    **extra: object,
) -> spool.JobResult:
    return spool.JobResult(
        job_id=ready_id,
        kind=kind,
        terminal_status=status,
        error_code=code,
        error_message=message[:2000],
        started_at=started,
        finished_at=now_rfc3339(),
        **extra,  # type: ignore[arg-type]
    )


def failed_result(
    job_id: str, kind: spool.JobKind, code: ErrorCode, message: str, started: str | None = None
) -> spool.JobResult:
    return _failed(job_id, kind, code, message, started=started)


def interrupted_result(
    job_id: str, kind: spool.JobKind, message: str, started: str | None = None
) -> spool.JobResult:
    return _failed(
        job_id,
        kind,
        ErrorCode.WORKER_RESTARTED,
        message,
        started=started,
        status=TerminalStatus.INTERRUPTED,
    )


def canceled_result(job_id: str, kind: spool.JobKind, started: str | None) -> spool.JobResult:
    return spool.JobResult(
        job_id=job_id,
        kind=kind,
        terminal_status=TerminalStatus.CANCELED,
        started_at=started,
        finished_at=now_rfc3339(),
    )


# --- build -------------------------------------------------------------------


def _read_text(path: Path) -> str:
    try:
        return path.read_bytes().decode("utf-8", errors="replace")
    except OSError:
        return ""


def _collect_artifacts(
    config: WorkerConfig, scratch: Path, result_dir: Path, root_tex: str
) -> list[spool.Artifact]:
    """Copy the PDF and the SyncTeX file out of the scratch. Raises UnsafeFile / _TooLarge."""
    stem = PurePosixPath(root_tex).stem
    out = scratch / "out"
    artifacts_dir = result_dir / spool.ARTIFACTS_DIR
    artifacts_dir.mkdir(mode=0o755, exist_ok=True)
    make_public_dir(artifacts_dir)
    produced: list[spool.Artifact] = []
    pdf_src = out / f"{stem}.pdf"
    if not pdf_src.is_file() or pdf_src.is_symlink():
        raise FileNotFoundError(pdf_src.name)
    sha, size = copy_regular_nofollow(pdf_src, artifacts_dir / f"{stem}.pdf", config.max_pdf_bytes)
    with (artifacts_dir / f"{stem}.pdf").open("rb") as handle:
        if handle.read(5) != b"%PDF-":
            raise UnsafeFile("output is not a PDF")
    produced.append(
        spool.Artifact(
            kind="pdf",
            name=f"{stem}.pdf",
            path=f"{spool.ARTIFACTS_DIR}/{stem}.pdf",
            sha256=sha,
            size=size,
        )
    )
    sync_src = out / f"{stem}.synctex.gz"
    if sync_src.is_file() and not sync_src.is_symlink():
        try:
            sha, size = copy_regular_nofollow(
                sync_src, artifacts_dir / f"{stem}.synctex.gz", config.max_pdf_bytes
            )
        except UnsafeFile:
            log.warning("synctex output rejected for %s", scratch.name)
        else:
            produced.append(
                spool.Artifact(
                    kind="synctex",
                    name=f"{stem}.synctex.gz",
                    path=f"{spool.ARTIFACTS_DIR}/{stem}.synctex.gz",
                    sha256=sha,
                    size=size,
                )
            )
    return produced


def _log_artifact(result_dir: Path) -> tuple[spool.Artifact | None, int]:
    path = result_dir / spool.LOG_FILE
    if not path.is_file():
        return None, 0
    sha, size = sha256_file(path)
    return (
        spool.Artifact(kind="log", name=spool.LOG_FILE, path=spool.LOG_FILE, sha256=sha, size=size),
        size,
    )


def _write_scratch_marker(scratch: Path, name: str, payload: dict[str, object]) -> None:
    atomic_write_bytes(scratch / name, json.dumps(payload).encode("utf-8"), mode=0o600)


async def run_build(
    ctx: JobContext,
    ready: spool.ReadyManifest,
    request_dir: Path,
    result_dir: Path,
    cancel_marker: Path,
) -> spool.JobResult:
    config = ctx.config
    assert ready.root_tex is not None and ready.engine is not None
    job_id = ready.job_id
    started = now_rfc3339()
    scratch = scratch_path(config, job_id)
    kind = spool.JobKind.BUILD

    def canceled() -> bool:
        return cancel_marker.exists()

    try:
        scratch.mkdir(parents=True, mode=0o700)
        prepare_scratch_dirs(config, scratch, ready.project_id)
        if canceled():
            return canceled_result(job_id, kind, started)

        try:
            staged = await asyncio.to_thread(stage_snapshot, ready, request_dir, scratch / "src")
        except ManifestError as exc:
            return failed_result(job_id, kind, exc.code, exc.message, started)
        _write_scratch_marker(
            scratch,
            MANIFEST_COPY,
            json.loads(ready.model_dump_json(by_alias=True, exclude_none=True)),
        )
        if canceled():
            return canceled_result(job_id, kind, started)

        argv = latexmk_argv(ready.engine, ready.root_tex, scratch / "out")
        env = build_env(config, scratch, ready.project_id)
        build_log = CappedLog(result_dir / spool.LOG_FILE, config.max_log_bytes)
        try:
            outcome = await run_streaming(
                argv,
                cwd=staged.root,
                env=env,
                log=build_log,
                time_limit=ctx.timeout_for(ready),
                kill_grace=config.kill_grace,
                cancel_requested=canceled,
                stop_event=ctx.stop_event,
            )
        except FileNotFoundError:
            build_log.close()
            return failed_result(
                job_id, kind, ErrorCode.TOOLCHAIN_MISSING, "latexmk is not installed", started
            )
        finally:
            build_log.close()

        text = await asyncio.to_thread(_read_text, result_dir / spool.LOG_FILE)
        diagnostics = await asyncio.to_thread(
            parse_log, text, src_root=staged.root, manifest_paths=staged.paths
        )
        log_artifact, log_bytes = await asyncio.to_thread(_log_artifact, result_dir)
        common = {
            "started_at": started,
            "exit_code": outcome.returncode,
            "log_bytes": log_bytes,
            "log_truncated": build_log.truncated,
            "diagnostics": diagnostics,
            "artifacts": [log_artifact] if log_artifact else [],
        }

        def finish(
            status: TerminalStatus,
            code: ErrorCode | None = None,
            message: str | None = None,
            artifacts: list[spool.Artifact] | None = None,
        ) -> spool.JobResult:
            payload = dict(common)
            if artifacts is not None:
                payload["artifacts"] = [*artifacts, *common["artifacts"]]  # type: ignore[misc]
            return spool.JobResult(
                job_id=job_id,
                kind=kind,
                terminal_status=status,
                error_code=code,
                error_message=message,
                finished_at=now_rfc3339(),
                **payload,  # type: ignore[arg-type]
            )

        if outcome.reason == "canceled":
            return finish(TerminalStatus.CANCELED)
        if outcome.reason == "stopped":
            return finish(
                TerminalStatus.INTERRUPTED, ErrorCode.WORKER_RESTARTED, "worker was stopped"
            )
        if outcome.reason == "timeout":
            return finish(
                TerminalStatus.FAILED,
                ErrorCode.TIMEOUT,
                f"build exceeded {ctx.timeout_for(ready)} seconds",
            )
        if outcome.returncode != 0:
            return finish(
                TerminalStatus.FAILED,
                ErrorCode.BUILD_FAILED,
                f"latexmk exited with status {outcome.returncode}",
            )
        # Only a successful build publishes a PDF; a failed one keeps its log and diagnostics.
        try:
            artifacts = await asyncio.to_thread(
                _collect_artifacts, config, scratch, result_dir, ready.root_tex
            )
        except FileNotFoundError:
            return finish(
                TerminalStatus.FAILED, ErrorCode.NO_OUTPUT, "latexmk succeeded but wrote no PDF"
            )
        except UnsafeFile as exc:
            too_big = "exceeds" in str(exc)
            return finish(
                TerminalStatus.FAILED,
                ErrorCode.PDF_TOO_LARGE if too_big else ErrorCode.NO_OUTPUT,
                str(exc),
            )
        return finish(TerminalStatus.SUCCEEDED, artifacts=artifacts)
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        log.exception("build %s crashed", job_id)
        return failed_result(
            job_id, kind, ErrorCode.INTERNAL_ERROR, f"{type(exc).__name__}", started
        )


def mark_scratch_finished(scratch: Path, result: spool.JobResult) -> None:
    """Record that a build's scratch is complete and may serve sync queries."""
    if scratch.is_dir():
        _write_scratch_marker(
            scratch,
            FINISHED_MARKER,
            {"terminalStatus": result.terminal_status.value, "finishedAt": result.finished_at},
        )


# --- sync --------------------------------------------------------------------


def _unavailable(job_id: str, message: str, started: str, build_job_id: str) -> spool.JobResult:
    return _failed(
        job_id,
        spool.JobKind.SYNC,
        ErrorCode.SYNC_UNAVAILABLE,
        message,
        started=started,
        build_job_id=build_job_id,
    )


@dataclass(slots=True)
class SyncSource:
    """Everything a SyncTeX query needs: a cwd, the PDF/SyncTeX pair and the build manifest."""

    root: Path  # cwd of synctex (retained scratch, or the temporary rehydrated tree)
    pdf: Path
    synctex: Path
    root_tex: str
    hashes: dict[str, str]
    src_root: Path  # where the build's sources were (recorded in the SyncTeX file)
    src_roots: set[str]  # every spelling of it that may appear in ``Input:`` records


def _retained_source(config: WorkerConfig, scratch: Path, build_id: str) -> SyncSource | str:
    """The retained scratch of ``build_id`` as a SyncSource, or the reason it is unusable."""
    finished = scratch / FINISHED_MARKER
    manifest_file = scratch / MANIFEST_COPY
    if scratch.is_symlink() or not (finished.is_file() and manifest_file.is_file()):
        return "the build's scratch is no longer retained"
    try:
        marker = json.loads(finished.read_text(encoding="utf-8"))
        build = spool.ReadyManifest.model_validate_json(manifest_file.read_bytes())
    except (OSError, ValueError):
        return "retained build metadata is unreadable"
    if marker.get("terminalStatus") != TerminalStatus.SUCCEEDED.value:
        return "the build did not succeed"
    assert build.root_tex is not None
    stem = PurePosixPath(build.root_tex).stem
    pdf = scratch / "out" / f"{stem}.pdf"
    synctex_file = scratch / "out" / f"{stem}.synctex.gz"
    for needed in (pdf, synctex_file):
        if needed.is_symlink() or not needed.is_file():
            return f"{needed.name} is not retained"
    src_root = scratch / "src"
    return _source(scratch, pdf, synctex_file, build.root_tex, build.files, src_root)


def _source(
    root: Path,
    pdf: Path,
    synctex_file: Path,
    root_tex: str,
    files: list[spool.SpoolFile],
    src_root: Path,
) -> SyncSource:
    recorded = sx.recorded_src_root(synctex_file, root_tex)
    src_roots = {str(src_root), str(src_root.resolve())}
    if recorded is not None:
        src_roots.add(recorded)
        src_root = Path(recorded)
    return SyncSource(
        root, pdf, synctex_file, root_tex, {f.path: f.sha256 for f in files}, src_root, src_roots
    )


def _stage_rehydration(
    config: WorkerConfig, ready: spool.ReadyManifest, request_dir: Path, tmp: Path
) -> SyncSource | str:
    """Rebuild the minimal tree for a build whose scratch is gone, from the sync request.

    Only ``out/<stem>.pdf`` and ``out/<stem>.synctex.gz`` are materialised: SyncTeX matches
    sources by the paths recorded in the ``.synctex.gz`` and never opens them, so the sources
    themselves are not needed. Hashes and sizes are verified against the request manifest.
    """
    rehydrate = ready.rehydrate
    assert rehydrate is not None and ready.build_job_id is not None
    source_dir = request_dir / spool.REHYDRATE_DIR
    if source_dir.is_symlink() or not source_dir.is_dir():
        return "the request has no rehydrate/ directory"
    out = tmp / "out"
    out.mkdir(parents=True, exist_ok=True)
    try:
        for entry in (rehydrate.pdf, rehydrate.synctex):
            sha, size = copy_regular_nofollow(
                source_dir / entry.path, out / entry.path, config.max_pdf_bytes
            )
            if sha != entry.sha256 or size != entry.size:
                return f"{entry.path} does not match the rehydration manifest"
    except UnsafeFile as exc:
        return f"rehydration file rejected: {exc}"
    with (out / rehydrate.pdf.path).open("rb") as handle:
        if handle.read(5) != b"%PDF-":
            return "the rehydrated PDF is not a PDF"
    src_root = scratch_path(config, ready.build_job_id) / "src"
    return _source(
        tmp,
        out / rehydrate.pdf.path,
        out / rehydrate.synctex.path,
        rehydrate.root_tex,
        rehydrate.files,
        src_root,
    )


async def run_sync(
    ctx: JobContext, ready: spool.ReadyManifest, request_dir: Path | None = None
) -> spool.JobResult:
    config = ctx.config
    assert ready.sync is not None and ready.build_job_id is not None
    job_id = ready.job_id
    build_id = ready.build_job_id
    started = now_rfc3339()
    kind = spool.JobKind.SYNC

    def fail(code: ErrorCode, message: str) -> spool.JobResult:
        return _failed(job_id, kind, code, message, started=started, build_job_id=build_id)

    rehydrated: Path | None = None
    try:
        source = _retained_source(config, scratch_path(config, build_id), build_id)
        if isinstance(source, str) and ready.rehydrate is not None and request_dir is not None:
            # Scratch gone (or unusable): rebuild a minimal tree from what the API sent.
            # The temporary tree is private to this job and removed in ``finally``.
            rehydrated = config.jobs_dir / "_rehydrate" / job_id
            shutil.rmtree(rehydrated, ignore_errors=True)
            rehydrated.mkdir(parents=True, mode=0o700)
            source = await asyncio.to_thread(
                _stage_rehydration, config, ready, request_dir, rehydrated
            )
        if isinstance(source, str):
            return _unavailable(job_id, source, started, build_id)

        env = {
            "PATH": build_env(config, source.root)["PATH"],
            "HOME": str(source.root / "home"),
            "LC_ALL": "C",
        }
        # synctex runs with a fixed cwd (the tree above), never anything the caller names.
        sync_input = ready.sync
        if isinstance(sync_input, spool.ForwardSyncInput):
            return await _forward(ctx, ready, sync_input, source, env, started, build_id)
        return await _inverse(ctx, ready, sync_input, source, env, started, build_id)
    except sx.SyncQueryError as exc:
        return fail(exc.code, exc.message)
    except PdfGeometryError as exc:
        return fail(ErrorCode.SYNC_FAILED, str(exc))
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        log.exception("sync %s crashed", job_id)
        return fail(ErrorCode.INTERNAL_ERROR, type(exc).__name__)
    finally:
        if rehydrated is not None:
            shutil.rmtree(rehydrated, ignore_errors=True)


async def _run_synctex(ctx: JobContext, argv: list[str], scratch: Path, env: dict[str, str]) -> str:
    try:
        code, out, timed_out = await run_capture(
            argv, cwd=scratch, env=env, time_limit=ctx.config.sync_timeout
        )
    except FileNotFoundError as exc:
        raise sx.SyncQueryError(ErrorCode.TOOLCHAIN_MISSING, "synctex is not installed") from exc
    if timed_out:
        raise sx.SyncQueryError(ErrorCode.SYNC_FAILED, "synctex timed out")
    if code != 0:
        raise sx.SyncQueryError(ErrorCode.SYNC_FAILED, f"synctex exited with status {code}")
    return out.decode("utf-8", errors="replace")


async def _forward(
    ctx: JobContext,
    ready: spool.ReadyManifest,
    query: spool.ForwardSyncInput,
    source: SyncSource,
    env: dict[str, str],
    started: str,
    build_id: str,
) -> spool.JobResult:
    from .manifest import validate_rel_path

    try:
        parts = validate_rel_path(query.path, what="sync path")
    except ManifestError as exc:
        raise sx.SyncQueryError(ErrorCode.INVALID_SYNC_REQUEST, exc.message) from exc
    manifest_hash = source.hashes
    if query.path not in manifest_hash:
        raise sx.SyncQueryError(ErrorCode.INVALID_SYNC_REQUEST, "path is not part of the build")
    if query.disk_hash is not None and query.disk_hash != manifest_hash[query.path]:
        return _failed(
            ready.job_id,
            spool.JobKind.SYNC,
            ErrorCode.SYNC_STALE,
            "the file changed since this build",
            started=started,
            build_job_id=build_id,
        )
    pdf = source.pdf
    target = source.src_root.joinpath(*parts)
    argv = sx.forward_argv(query.position.line + 1, query.position.character, target, pdf)
    output = await _run_synctex(ctx, argv, source.root, env)
    media: dict[int, object] = {}
    for page in sx.view_pages(output):
        box, _count = await asyncio.to_thread(
            read_media_box, pdf, page, max_bytes=ctx.config.max_pdf_bytes
        )
        media[page] = box
    boxes = sx.parse_view_output(output, media)  # type: ignore[arg-type]
    return spool.JobResult(
        job_id=ready.job_id,
        kind=spool.JobKind.SYNC,
        terminal_status=TerminalStatus.SUCCEEDED,
        started_at=started,
        finished_at=now_rfc3339(),
        build_job_id=build_id,
        sync=spool.SyncBoxesResult(boxes=boxes),
    )


async def _inverse(
    ctx: JobContext,
    ready: spool.ReadyManifest,
    query: spool.InverseSyncInput,
    source: SyncSource,
    env: dict[str, str],
    started: str,
    build_id: str,
) -> spool.JobResult:
    pdf = source.pdf
    manifest_hash = source.hashes
    media, _count = await asyncio.to_thread(
        read_media_box, pdf, query.page, max_bytes=ctx.config.max_pdf_bytes
    )
    # user space (bottom-left) -> SyncTeX page space (top-left, relative to the MediaBox corner)
    sync_x = query.x - media.llx
    sync_y = media.ury - query.y
    argv = sx.inverse_argv(query.page, sync_x, sync_y, pdf)
    output = await _run_synctex(ctx, argv, source.root, env)
    locations: list[spool.SyncLocation] = []
    for record in sx.parse_edit_output(output):
        path = sx.map_input_to_manifest(record.input, source.src_roots, manifest_hash)
        if path is None or record.line < 1:
            continue  # outside the manifest (packages, output dir): never exposed
        location = spool.SyncLocation(
            path=path,
            position=spool.Position(line=record.line - 1, character=max(record.column, 0)),
            disk_hash=manifest_hash[path],
        )
        if location not in locations:
            locations.append(location)
    return spool.JobResult(
        job_id=ready.job_id,
        kind=spool.JobKind.SYNC,
        terminal_status=TerminalStatus.SUCCEEDED,
        started_at=started,
        finished_at=now_rfc3339(),
        build_job_id=build_id,
        sync=spool.SyncLocationsResult(locations=locations),
    )


def remove_tree(path: Path) -> None:
    with contextlib.suppress(OSError):
        shutil.rmtree(path)
