"""Validation of worker results before anything reaches the immutable cache (TRD §5).

The worker is not a trusted component. A result is accepted only when:

* ``<results>/<jobId>`` is a real directory (no symlink) and ``complete`` holds the sha256 of
  the exact ``result.json`` bytes;
* ``result.json`` parses as ``JobResult`` schema v1 for the expected job id and kind;
* every artifact path is one of the expected names, opened component by component with
  ``O_NOFOLLOW`` (no symlinks anywhere), is a regular file whose size matches the declared size
  and stays under the limit, and whose sha256 (computed over the bytes copied) matches;
* a succeeded build has exactly one PDF that starts with ``%PDF-``, ends with ``%%EOF`` and
  opens with pypdf (bounded page count). SyncTeX is optional: a bad one only disables sync.

Anything else turns the build into ``failed`` with ``RESULT_INVALID``/``ARTIFACT_INVALID`` and
the project's last good PDF is kept.
"""

from __future__ import annotations

import contextlib
import hashlib
import logging
import os
import re
import stat
from dataclasses import dataclass
from pathlib import Path

from latexws_contracts import spool
from pydantic import ValidationError

from latex_api.domain.builds import (
    BuildDiagnostic,
    BuildOutcome,
    IngestedArtifacts,
    ResultRejected,
    Snapshot,
    SyncAnswer,
    WorkerResult,
)

from .artifacts import LOG_NAME, PDF_NAME, SYNCTEX_NAME, LocalArtifactStore

log = logging.getLogger(__name__)

MiB = 1024 * 1024
CHUNK = 1024 * 1024
_SHA_RE = re.compile(r"^[0-9a-f]{64}$")
_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+ -]{0,254}$")
_DIR_FLAGS = (
    os.O_RDONLY
    | getattr(os, "O_DIRECTORY", 0)
    | getattr(os, "O_NOFOLLOW", 0)
    | getattr(os, "O_CLOEXEC", 0)
)
_FILE_FLAGS = (
    os.O_RDONLY
    | getattr(os, "O_NOFOLLOW", 0)
    | getattr(os, "O_NONBLOCK", 0)
    | getattr(os, "O_CLOEXEC", 0)
)
MAX_DIAGNOSTICS = 500


@dataclass(frozen=True, slots=True)
class ResultLimits:
    max_result_bytes: int = 16 * MiB
    max_pdf_bytes: int = 100 * MiB
    max_synctex_bytes: int = 100 * MiB
    # The worker's log cap (``LATEXWS_MAX_LOG_BYTES``, default 4 MiB). A truncated log carries
    # its truncation marker on top of the cap, so the API accepts ``max_log_bytes`` + marker.
    max_log_bytes: int = 4 * MiB
    max_pdf_pages: int = 20_000

    @property
    def max_log_file_bytes(self) -> int:
        return self.max_log_bytes + len(spool.LOG_TRUNCATION_MARKER)


def _reject(message: str, code: str = "RESULT_INVALID") -> ResultRejected:
    return ResultRejected(code, message)


@contextlib.contextmanager
def open_result_dir(results_dir: Path, job_id: str):  # type: ignore[no-untyped-def]
    if not spool.is_valid_job_id(job_id):
        raise _reject("invalid job id")
    try:
        base = os.open(results_dir, _DIR_FLAGS & ~getattr(os, "O_NOFOLLOW", 0))
    except OSError as exc:
        raise _reject("results directory is not available") from exc
    try:
        try:
            fd = os.open(job_id, _DIR_FLAGS, dir_fd=base)
        except OSError as exc:
            raise _reject("result directory is missing or is a symlink") from exc
    finally:
        os.close(base)
    try:
        yield fd
    finally:
        os.close(fd)


def _open_member(dir_fd: int, rel: str) -> int:
    parts = rel.split("/")
    current = os.dup(dir_fd)
    try:
        for name in parts[:-1]:
            nxt = os.open(name, _DIR_FLAGS, dir_fd=current)
            os.close(current)
            current = nxt
        return os.open(parts[-1], _FILE_FLAGS, dir_fd=current)
    finally:
        os.close(current)


def read_member(dir_fd: int, rel: str, max_bytes: int) -> bytes:
    try:
        fd = _open_member(dir_fd, rel)
    except OSError as exc:
        raise _reject(f"{rel} is missing or is a symlink") from exc
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise _reject(f"{rel} is not a regular file")
        if st.st_size > max_bytes:
            raise _reject(f"{rel} is too large")
        data = b""
        while len(data) <= max_bytes:
            chunk = os.read(fd, CHUNK)
            if not chunk:
                break
            data += chunk
        if len(data) > max_bytes:
            raise _reject(f"{rel} is too large")
        return data
    finally:
        os.close(fd)


def read_complete_result(dir_fd: int, limits: ResultLimits) -> spool.JobResult:
    marker = read_member(dir_fd, spool.COMPLETE_MARKER, 256).decode("ascii", "replace").strip()
    if not _SHA_RE.match(marker):
        raise _reject("complete marker is malformed")
    raw = read_member(dir_fd, spool.RESULT_FILE, limits.max_result_bytes)
    if hashlib.sha256(raw).hexdigest() != marker:
        raise _reject("result.json does not match the complete marker")
    try:
        return spool.JobResult.model_validate_json(raw)
    except ValidationError as exc:
        raise _reject("result.json does not match schema v1") from exc


def copy_member(
    dir_fd: int, rel: str, dest: Path, *, size: int, sha256: str, max_bytes: int
) -> None:
    """Copy ``rel`` to ``dest`` verifying type, size and digest of the bytes written."""
    if size > max_bytes:
        raise _reject(f"{rel} exceeds the size limit")
    try:
        fd = _open_member(dir_fd, rel)
    except OSError as exc:
        raise _reject(f"{rel} is missing or is a symlink") from exc
    tmp = dest.with_name(f".{dest.name}.tmp")
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise _reject(f"{rel} is not a regular file")
        if st.st_size != size:
            raise _reject(f"{rel} size does not match result.json")
        dest.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        out_fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
        digest = hashlib.sha256()
        total = 0
        with os.fdopen(out_fd, "wb") as out:
            while True:
                chunk = os.read(fd, CHUNK)
                if not chunk:
                    break
                total += len(chunk)
                if total > size:
                    raise _reject(f"{rel} grew while being copied")
                digest.update(chunk)
                out.write(chunk)
            out.flush()
            os.fsync(out.fileno())
        if total != size:
            raise _reject(f"{rel} size does not match result.json")
        if digest.hexdigest() != sha256:
            raise _reject(f"{rel} sha256 does not match result.json")
        os.replace(tmp, dest)
    except BaseException:
        with contextlib.suppress(OSError):
            tmp.unlink()
        raise
    finally:
        os.close(fd)


def validate_pdf(path: Path, limits: ResultLimits) -> None:
    """Header/trailer check plus a bounded pypdf parse. Raises ResultRejected."""
    try:
        size = path.stat().st_size
        with path.open("rb") as handle:
            head = handle.read(1024)
            handle.seek(max(0, size - 2048))
            tail = handle.read()
    except OSError as exc:
        raise _reject("PDF cannot be read", "ARTIFACT_INVALID") from exc
    if not head.startswith(b"%PDF-"):
        raise _reject("output is not a PDF", "ARTIFACT_INVALID")
    if b"%%EOF" not in tail:
        raise _reject("PDF has no end-of-file marker", "ARTIFACT_INVALID")
    try:
        from pypdf import PdfReader

        reader = PdfReader(str(path), strict=False)
        pages = len(reader.pages)
        if pages < 1 or pages > limits.max_pdf_pages:
            raise _reject("PDF page count is out of range", "ARTIFACT_INVALID")
        box = reader.pages[0].mediabox
        if float(box.width) <= 0 or float(box.height) <= 0:
            raise _reject("PDF first page has no size", "ARTIFACT_INVALID")
    except ResultRejected:
        raise
    except Exception as exc:  # pypdf raises many types on malformed input
        raise _reject("PDF could not be parsed", "ARTIFACT_INVALID") from exc


def _expected_name(path: str, prefix: str) -> str | None:
    if not path.startswith(prefix):
        return None
    name = path[len(prefix) :]
    return name if _NAME_RE.match(name) and "/" not in name and ".." not in name else None


def _diagnostics(result: spool.JobResult, manifest: Snapshot) -> tuple[BuildDiagnostic, ...]:
    paths = {f.path for f in manifest.files}
    out: list[BuildDiagnostic] = []
    for diag in result.diagnostics[:MAX_DIAGNOSTICS]:
        path = diag.path if diag.path in paths else None
        out.append(
            BuildDiagnostic(
                severity=diag.severity,
                message=diag.message[:2000],
                tool=diag.source,
                path=path,
                line=diag.line if path is not None else None,
                raw=diag.raw[:4000],
            )
        )
    return tuple(out)


def ingest_build_result(
    results_dir: Path,
    store: LocalArtifactStore,
    *,
    job_id: str,
    artifact_id: str,
    manifest: Snapshot,
    limits: ResultLimits,
) -> WorkerResult:
    """Validate a complete build result and copy its files into the cache.

    Never raises for a bad result: a rejected result comes back as ``failed``.
    """
    log_key: str | None = None
    try:
        with open_result_dir(results_dir, job_id) as dir_fd:
            result = read_complete_result(dir_fd, limits)
            if result.job_id != job_id or result.kind is not spool.JobKind.BUILD:
                raise _reject("result.json belongs to another job")
            by_kind: dict[str, spool.Artifact] = {}
            for art in result.artifacts:
                if art.kind in by_kind:
                    raise _reject(f"duplicate {art.kind} artifact")
                by_kind[art.kind] = art
            log_art = by_kind.get("log")
            if log_art is not None:
                if log_art.path != spool.LOG_FILE:
                    raise _reject("unexpected log path")
                copy_member(
                    dir_fd,
                    log_art.path,
                    store.build_dir(job_id) / LOG_NAME,
                    size=log_art.size,
                    sha256=log_art.sha256,
                    max_bytes=limits.max_log_file_bytes,
                )
                log_key = store.log_key(job_id)
            outcome = BuildOutcome(
                error_message=result.error_message,
                log_bytes=log_art.size if log_art else 0,
                diagnostics=_diagnostics(result, manifest),
            )
            pdf_key = synctex_key = pdf_sha = None
            pdf_size = 0
            status = result.terminal_status.value
            if result.terminal_status is spool.TerminalStatus.SUCCEEDED:
                pdf = by_kind.get("pdf")
                prefix = f"{spool.ARTIFACTS_DIR}/"
                if pdf is None or _expected_name(pdf.path, prefix) is None:
                    raise _reject("succeeded build has no valid PDF entry", "ARTIFACT_INVALID")
                target = store.artifact_dir(artifact_id) / PDF_NAME
                copy_member(
                    dir_fd,
                    pdf.path,
                    target,
                    size=pdf.size,
                    sha256=pdf.sha256,
                    max_bytes=limits.max_pdf_bytes,
                )
                validate_pdf(target, limits)
                pdf_key, pdf_sha, pdf_size = store.pdf_key(artifact_id), pdf.sha256, pdf.size
                sync = by_kind.get("synctex")
                if sync is not None and _expected_name(sync.path, prefix) is not None:
                    sync_target = store.artifact_dir(artifact_id) / SYNCTEX_NAME
                    copy_member(
                        dir_fd,
                        sync.path,
                        sync_target,
                        size=sync.size,
                        sha256=sync.sha256,
                        max_bytes=limits.max_synctex_bytes,
                    )
                    with sync_target.open("rb") as handle:
                        gzip_ok = handle.read(2) == b"\x1f\x8b"
                    if gzip_ok:
                        synctex_key = store.synctex_key(artifact_id)
                    else:  # sync unavailable, the PDF stays valid (TRD §5)
                        sync_target.unlink(missing_ok=True)
            return WorkerResult(
                terminal_status=status,
                exit_code=result.exit_code,
                error_code=result.error_code.value if result.error_code else None,
                error_message=result.error_message,
                log_truncated=result.log_truncated,
                outcome=outcome,
                files=IngestedArtifacts(pdf_key, synctex_key, pdf_sha, pdf_size, log_key),
            )
    except ResultRejected as exc:
        store.delete_artifact(artifact_id)
        log.warning("rejected worker result", extra={"buildId": job_id, "reason": exc.message})
        return WorkerResult(
            terminal_status="failed",
            exit_code=None,
            error_code=exc.code,
            error_message=f"Worker result rejected: {exc.message}",
            log_truncated=False,
            outcome=BuildOutcome(error_message=f"Worker result rejected: {exc.message}"),
            files=IngestedArtifacts(None, None, None, 0, log_key),
        )


def read_sync_result(results_dir: Path, job_id: str, limits: ResultLimits) -> SyncAnswer:
    try:
        with open_result_dir(results_dir, job_id) as dir_fd:
            result = read_complete_result(dir_fd, limits)
    except ResultRejected as exc:
        return SyncAnswer(error_code="SYNC_FAILED", error_message=exc.message)
    if result.job_id != job_id or result.kind is not spool.JobKind.SYNC:
        return SyncAnswer(error_code="SYNC_FAILED", error_message="result belongs to another job")
    if result.terminal_status is not spool.TerminalStatus.SUCCEEDED or result.sync is None:
        code = result.error_code.value if result.error_code else "SYNC_FAILED"
        return SyncAnswer(error_code=code, error_message=result.error_message)
    if isinstance(result.sync, spool.SyncBoxesResult):
        return SyncAnswer(
            boxes=tuple((b.page, b.x, b.y, b.width, b.height) for b in result.sync.boxes[:1000])
        )
    return SyncAnswer(
        locations=tuple(
            (loc.path, loc.position.line, loc.position.character, loc.disk_hash)
            for loc in result.sync.locations[:1000]
        )
    )
