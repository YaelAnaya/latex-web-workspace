"""Forward and inverse SyncTeX against real builds, checked against positions read from the PDF."""

from __future__ import annotations

import asyncio
import hashlib
import json
import shutil
import uuid
from pathlib import Path

import pytest
from latex_worker import synctex as sx
from latex_worker.pdfpage import PageBox, read_media_box, synctex_to_user_space
from latex_worker.service import Worker
from latexws_contracts import spool
from pypdf import PdfReader
from worker_support import Spool, load_project, needs_tex, run_all

TOLERANCE = 15.0  # TRD section 6: <= 15 pt or same box


def text_baselines(pdf: Path) -> list[tuple[int, float, float, str]]:
    """(page, x, y baseline in user space, text) for every text run in the PDF."""
    found: list[tuple[int, float, float, str]] = []
    reader = PdfReader(str(pdf))
    for number, page in enumerate(reader.pages, start=1):

        def visit(text, cm, tm, _fd, _fs, number=number):  # noqa: ANN001
            if text.strip():
                x = tm[4] * cm[0] + tm[5] * cm[2] + cm[4]
                y = tm[4] * cm[1] + tm[5] * cm[3] + cm[5]
                found.append((number, x, y, text))

        page.extract_text(visitor_text=visit)
    return found


def find_text(pdf: Path, snippet: str) -> tuple[int, float, float]:
    for page, x, y, text in text_baselines(pdf):
        if snippet in text:
            return page, x, y
    raise AssertionError(f"{snippet!r} not found in {pdf}")


async def build(sp: Spool, worker: Worker, files: dict[str, bytes] | None = None, **kw) -> str:
    job = sp.request_build(files or load_project("thesis"), **kw)
    await run_all(worker)
    result = sp.read_result(job)
    assert result.terminal_status is spool.TerminalStatus.SUCCEEDED, result.error_message
    return job


def pdf_of(sp: Spool, job: str) -> Path:
    return sp.result_dir(job) / "artifacts" / "main.pdf"


def forward(sp: Spool, build_job: str, path: str, line0: int, char: int = 0, **extra) -> str:
    return sp.request_sync(
        build_job,
        {
            "direction": "forward",
            "path": path,
            "position": {"line": line0, "character": char},
            **extra,
        },
    )


@needs_tex
async def test_forward_sync_lands_on_the_right_text(spool_dirs: Spool, worker: Worker) -> None:
    job = await build(spool_dirs, worker)
    pdf = pdf_of(spool_dirs, job)

    # chapters/intro.tex line 3 (1-based) = 0-based 2: "SyncTeX y navegación. Ver la Tabla"
    sync_job = forward(spool_dirs, job, "chapters/intro.tex", 2, 5)
    await run_all(worker)
    result = spool_dirs.read_result(sync_job)
    assert result.terminal_status is spool.TerminalStatus.SUCCEEDED, result.error_message
    assert result.kind is spool.JobKind.SYNC and result.build_job_id == job
    assert result.sync is not None and result.sync.kind == "boxes"
    boxes = result.sync.boxes
    assert boxes

    page, x, baseline = find_text(pdf, "SyncTeX y navegaci")
    hits = [b for b in boxes if b.page == page]
    assert hits, f"no box on page {page}: {boxes}"
    # The text baseline lies inside the returned box (bottom-left origin, PDF points).
    inside = [
        b
        for b in hits
        if b.x - 1 <= x <= b.x + b.width + 1 and b.y - 1 <= baseline <= b.y + b.height + 1
    ]
    assert inside, f"baseline ({x}, {baseline}) outside boxes {hits}"
    best = min(abs(b.y + b.height / 2 - baseline) for b in hits)
    assert best <= TOLERANCE
    # the box is a real text line, not the whole page
    assert all(0 < b.width < 612 and 0 < b.height < 40 for b in boxes)


@needs_tex
async def test_forward_sync_on_a_later_page(spool_dirs: Spool, worker: Worker) -> None:
    job = await build(spool_dirs, worker)
    pdf = pdf_of(spool_dirs, job)
    files = load_project("thesis")
    lines = files["chapters/intro.tex"].decode().splitlines()
    line0 = next(i for i, ln in enumerate(lines) if "número 10 " in ln)

    sync_job = forward(spool_dirs, job, "chapters/intro.tex", line0)
    await run_all(worker)
    result = spool_dirs.read_result(sync_job)
    assert result.sync is not None and result.sync.kind == "boxes"
    page, x, baseline = find_text(pdf, "Párrafo de relleno número 10")
    assert page >= 2, "fixture should put paragraph 10 beyond page 1"
    # a paragraph on one source line produces one box per typeset line; the first line starts
    # with the paragraph indent so its x is the box start
    on_page = [b for b in result.sync.boxes if b.page == page]
    assert on_page
    assert any(
        b.y - 1 <= baseline <= b.y + b.height + 1 and b.x - 1 <= x <= b.x + b.width for b in on_page
    ), (on_page, x, baseline)


@needs_tex
async def test_inverse_sync_returns_to_the_same_source_line(
    spool_dirs: Spool, worker: Worker
) -> None:
    job = await build(spool_dirs, worker)
    pdf = pdf_of(spool_dirs, job)
    files = load_project("thesis")
    lines = files["chapters/intro.tex"].decode().splitlines()
    line0 = next(i for i, ln in enumerate(lines) if "número 10 " in ln)

    # forward ...
    f_job = forward(spool_dirs, job, "chapters/intro.tex", line0)
    await run_all(worker)
    boxes = spool_dirs.read_result(f_job).sync.boxes  # type: ignore[union-attr]
    box = boxes[0]
    # ... and inverse from the middle of that box
    i_job = spool_dirs.request_sync(
        job,
        {
            "direction": "inverse",
            "page": box.page,
            "x": box.x + box.width / 2,
            "y": box.y + box.height / 2,
        },
    )
    await run_all(worker)
    result = spool_dirs.read_result(i_job)
    assert result.terminal_status is spool.TerminalStatus.SUCCEEDED, result.error_message
    assert result.sync is not None and result.sync.kind == "locations"
    (location, *_) = result.sync.locations
    assert location.path == "chapters/intro.tex"
    assert abs(location.position.line - line0) <= 1
    assert location.disk_hash == __import__("hashlib").sha256(files[location.path]).hexdigest()

    # inverse from a PDF text position read independently of SyncTeX
    page, x, baseline = find_text(pdf, "SyncTeX y navegaci")
    j2 = spool_dirs.request_sync(
        job, {"direction": "inverse", "page": page, "x": x + 20, "y": baseline + 3}
    )
    await run_all(worker)
    got = spool_dirs.read_result(j2).sync.locations  # type: ignore[union-attr]
    assert got and got[0].path == "chapters/intro.tex"
    assert abs(got[0].position.line - 2) <= 1  # source lines 2-3 (0-based 1-2) hold that text


@needs_tex
async def test_inverse_sync_in_main_file_and_outside_text(
    spool_dirs: Spool, worker: Worker
) -> None:
    job = await build(spool_dirs, worker)
    page, x, baseline = find_text(pdf_of(spool_dirs, job), "Texto con Unicode")
    sync_job = spool_dirs.request_sync(
        job, {"direction": "inverse", "page": page, "x": x + 10, "y": baseline + 3}
    )
    await run_all(worker)
    locs = spool_dirs.read_result(sync_job).sync.locations  # type: ignore[union-attr]
    assert locs and locs[0].path == "main.tex"
    assert abs(locs[0].position.line - 40) <= 1  # "Texto con Unicode" is on line 41

    far = spool_dirs.request_sync(job, {"direction": "inverse", "page": 1, "x": 1.0, "y": 1.0})
    await run_all(worker)
    far_result = spool_dirs.read_result(far)
    assert far_result.terminal_status is spool.TerminalStatus.SUCCEEDED
    assert far_result.sync is not None and far_result.sync.kind == "locations"
    # whatever comes back (possibly nothing) is inside the manifest
    assert all(loc.path in load_project("thesis") for loc in far_result.sync.locations)


@needs_tex
async def test_sync_is_unavailable_once_scratch_is_cleaned(spool_dirs: Spool, make_config) -> None:
    w = Worker(make_config(retention=1))
    await w.startup()
    try:
        first = await build(spool_dirs, w)
        # while retained: works
        ok = forward(spool_dirs, first, "main.tex", 19)
        await run_all(w)
        assert spool_dirs.read_result(ok).terminal_status is spool.TerminalStatus.SUCCEEDED

        second = await build(spool_dirs, w)  # retention=1 evicts the first build's scratch
        assert not (spool_dirs.config.jobs_dir / first).exists()
        assert (spool_dirs.config.jobs_dir / second).exists()

        gone = forward(spool_dirs, first, "main.tex", 19)
        await run_all(w)
        result = spool_dirs.read_result(gone)
        assert result.terminal_status is spool.TerminalStatus.FAILED
        assert result.error_code is spool.ErrorCode.SYNC_UNAVAILABLE
        assert result.sync is None  # nothing faked

        still = forward(spool_dirs, second, "main.tex", 19)
        await run_all(w)
        assert spool_dirs.read_result(still).terminal_status is spool.TerminalStatus.SUCCEEDED
    finally:
        w.release_lock()


@needs_tex
async def test_sync_unavailable_for_unknown_or_failed_build(
    spool_dirs: Spool, worker: Worker
) -> None:
    unknown = forward(spool_dirs, "no-such-build", "main.tex", 0)
    broken = spool_dirs.request_build(load_project("broken"))
    await run_all(worker)
    failed_build = forward(spool_dirs, broken, "main.tex", 0)
    await run_all(worker)
    for job in (unknown, failed_build):
        result = spool_dirs.read_result(job)
        assert result.error_code is spool.ErrorCode.SYNC_UNAVAILABLE


@needs_tex
async def test_sync_rejects_bad_requests(spool_dirs: Spool, worker: Worker) -> None:
    job = await build(spool_dirs, worker)
    stale = forward(spool_dirs, job, "main.tex", 19, diskHash="0" * 64)
    outside = forward(spool_dirs, job, "chapters/missing.tex", 0)
    traversal = forward(spool_dirs, job, "../../etc/passwd", 0)
    await run_all(worker)
    assert spool_dirs.read_result(stale).error_code is spool.ErrorCode.SYNC_STALE
    assert spool_dirs.read_result(outside).error_code is spool.ErrorCode.INVALID_SYNC_REQUEST
    assert spool_dirs.read_result(traversal).error_code is spool.ErrorCode.INVALID_SYNC_REQUEST
    bad_page = spool_dirs.request_sync(
        job, {"direction": "inverse", "page": 9999, "x": 10, "y": 10}
    )
    await run_all(worker)
    assert spool_dirs.read_result(bad_page).error_code is spool.ErrorCode.SYNC_FAILED


@needs_tex
async def test_matching_disk_hash_is_accepted(spool_dirs: Spool, worker: Worker) -> None:
    import hashlib

    files = load_project("thesis")
    job = await build(spool_dirs, worker, files)
    ok = forward(
        spool_dirs, job, "main.tex", 19, diskHash=hashlib.sha256(files["main.tex"]).hexdigest()
    )
    await run_all(worker)
    assert spool_dirs.read_result(ok).terminal_status is spool.TerminalStatus.SUCCEEDED


@needs_tex
@pytest.mark.parametrize(
    "page_attr",
    [
        "",
        r"\pdfpageattr{/CropBox [20 30 400 560]}",
        r"\pdfpageattr{/Rotate 90}",
        r"\pdfpageattr{/Rotate 180}\pdfpageattr{/CropBox [40 50 380 500]}",
    ],
    ids=["plain", "cropbox", "rotate90", "rotate180-cropbox"],
)
async def test_cropbox_and_rotation_do_not_move_user_space(
    spool_dirs: Spool, worker: Worker, page_attr: str
) -> None:
    src = (
        "\\documentclass{article}\n\\usepackage[a5paper]{geometry}\n\\begin{document}\n"
        f"{page_attr}\n"
        "\\vspace*{3cm}Alpha beta gamma delta\\par\n\\vspace{5cm}Epsilon zeta eta theta\\par\n"
        "\\end{document}\n"
    ).encode()
    job = await build(spool_dirs, worker, {"main.tex": src})
    pdf = pdf_of(spool_dirs, job)
    reader = PdfReader(str(pdf))
    for snippet, line0 in (("Alpha beta", 4), ("Epsilon zeta", 5)):
        page, x, baseline = find_text(pdf, snippet)
        sync_job = forward(spool_dirs, job, "main.tex", line0)
        await run_all(worker)
        boxes = spool_dirs.read_result(sync_job).sync.boxes  # type: ignore[union-attr]
        match = [
            b
            for b in boxes
            if b.page == page
            and b.y - 1 <= baseline <= b.y + b.height + 1
            and b.x - 1 <= x <= b.x + b.width + 1
        ]
        assert match, (snippet, boxes, x, baseline, reader.pages[0].cropbox)
        # round trip through inverse
        inv = spool_dirs.request_sync(
            job,
            {"direction": "inverse", "page": page, "x": x + 2, "y": baseline + 2},
        )
        await run_all(worker)
        got = spool_dirs.read_result(inv).sync.locations  # type: ignore[union-attr]
        assert got and got[0].path == "main.tex" and abs(got[0].position.line - line0) <= 1


def test_coordinate_conversion_is_exact_with_offset_mediabox() -> None:
    media = PageBox(llx=10.0, lly=20.0, urx=310.0, ury=420.0)  # 300 x 400, not at the origin
    # a SyncTeX box 50 from the left, bottom edge 100 below the top, 12 high
    x, y, w, h = synctex_to_user_space(50, 100, 80, 12, media)
    assert (x, y, w, h) == (60.0, 320.0, 80, 12)
    # top-left of the page in SyncTeX space is the top-left of the MediaBox in user space
    assert synctex_to_user_space(0, 0, 0, 0, media)[:2] == (10.0, 420.0)
    assert synctex_to_user_space(300, 400, 0, 0, media)[:2] == (310.0, 20.0)


def test_read_media_box_inherits_and_validates(tmp_path: Path) -> None:
    from pypdf import PdfWriter

    writer = PdfWriter()
    page = writer.add_blank_page(width=300, height=400)
    page.mediabox.lower_left = (10, 20)
    page.mediabox.upper_right = (310, 420)
    out = tmp_path / "x.pdf"
    with out.open("wb") as fh:
        writer.write(fh)
    box, count = read_media_box(out, 1, max_bytes=1_000_000)
    assert (box.llx, box.lly, box.urx, box.ury, count) == (10, 20, 310, 420, 1)
    from latex_worker.pdfpage import PdfGeometryError

    with pytest.raises(PdfGeometryError):
        read_media_box(out, 2, max_bytes=1_000_000)
    with pytest.raises(PdfGeometryError):
        read_media_box(out, 1, max_bytes=10)
    garbage = tmp_path / "g.pdf"
    garbage.write_bytes(b"not a pdf")
    with pytest.raises(PdfGeometryError):
        read_media_box(garbage, 1, max_bytes=1_000_000)


def test_map_input_to_manifest_filters_outside_paths() -> None:
    roots = {"/jobs/a/src", "/private/jobs/a/src"}
    manifest = {"main.tex", "chapters/intro.tex"}
    m = sx.map_input_to_manifest
    assert m("/jobs/a/src/./chapters/intro.tex", roots, manifest) == "chapters/intro.tex"
    assert m("/private/jobs/a/src/main.tex", roots, manifest) == "main.tex"
    assert m("./main.tex", roots, manifest) == "main.tex"
    assert m("/usr/share/texlive/article.cls", roots, manifest) is None
    assert m("/jobs/a/out/main.aux", roots, manifest) is None
    assert m("/jobs/a/src/../out/main.tex", roots, manifest) is None
    assert m("/jobs/a/src/missing.tex", roots, manifest) is None
    assert m("../x.tex", roots, manifest) is None


def test_synctex_argv_validation() -> None:
    with pytest.raises(sx.SyncQueryError):
        sx.forward_argv(0, 0, Path("/a/b.tex"), Path("/a/b.pdf"))
    with pytest.raises(sx.SyncQueryError):
        sx.inverse_argv(1, float("nan"), 1.0, Path("/a/b.pdf"))
    with pytest.raises(sx.SyncQueryError):
        sx.inverse_argv(1, 1e12, 1.0, Path("/a/b.pdf"))
    assert sx.inverse_argv(2, 1.5, 2.5, Path("/a/b.pdf"))[0:2] == ["synctex", "edit"]


def test_parse_synctex_view_output_converts_to_user_space() -> None:
    output = (
        "This is SyncTeX command line utility, version 1.5\nSyncTeX result begin\n"
        "Output:/x/main.pdf\nPage:2\nx:1\ny:2\nh:100.5\nv:200.25\nW:300\nH:10\n"
        "before:\noffset:-1\nmiddle:\nafter:\n"
        "Output:/x/main.pdf\nPage:2\nx:1\ny:2\nh:100.5\nv:200.25\nW:300\nH:10\n"  # duplicate
        "before:\noffset:-1\nmiddle:\nafter:\nSyncTeX result end\n"
    )
    media = {2: PageBox(0, 0, 612, 792)}
    (box,) = sx.parse_view_output(output, media)
    assert (box.page, box.x, box.y, box.width, box.height) == (2, 100.5, 591.75, 300, 10)
    assert sx.parse_view_output(output, {}) == []  # unknown page -> dropped, not guessed


_ = (asyncio, shutil)


# --- rehydration (ADR-0004) ----------------------------------------------------------------


def rehydrating_sync(
    sp: Spool,
    build_job: str,
    sync: dict[str, object],
    *,
    files: dict[str, bytes] | None = None,
    root: str = "main.tex",
    tamper: bool = False,
) -> str:
    """A sync request that carries the build's PDF, SyncTeX file and manifest, like the API's."""
    files = files or load_project("thesis")
    stem = Path(root).stem
    artifacts = sp.result_dir(build_job) / "artifacts"
    job_id = uuid.uuid4().hex
    directory = sp.requests / job_id
    target = directory / spool.REHYDRATE_DIR
    target.mkdir(parents=True)
    block: dict[str, object] = {
        "rootTex": root,
        "files": [
            {"path": p, "sha256": hashlib.sha256(d).hexdigest(), "size": len(d)}
            for p, d in files.items()
        ],
    }
    for field, name in (("pdf", f"{stem}.pdf"), ("synctex", f"{stem}.synctex.gz")):
        data = (artifacts / name).read_bytes()
        block[field] = {"path": name, "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)}
        (target / name).write_bytes(data[:-1] + b"X" if tamper and field == "synctex" else data)
    sp.write_ready(
        job_id,
        {
            "schemaVersion": 1,
            "jobId": job_id,
            "kind": "sync",
            "projectId": "project-opaque-id",
            "policyVersion": 1,
            "buildJobId": build_job,
            "sync": sync,
            "rehydrate": block,
        },
    )
    return job_id


async def query(sp: Spool, w: Worker, job_id: str) -> spool.JobResult:
    await run_all(w)
    return sp.read_result(job_id)


@needs_tex
async def test_sync_rehydrates_after_the_scratch_is_deleted(
    spool_dirs: Spool, worker: Worker
) -> None:
    job = await build(spool_dirs, worker)
    files = load_project("thesis")
    lines = files["chapters/intro.tex"].decode().splitlines()
    line0 = next(i for i, ln in enumerate(lines) if "número 10 " in ln)
    fwd = {
        "direction": "forward",
        "path": "chapters/intro.tex",
        "position": {"line": line0, "character": 0},
    }

    # reference answer while the scratch is still there
    reference = await query(
        spool_dirs, worker, forward(spool_dirs, job, "chapters/intro.tex", line0)
    )
    assert reference.sync is not None and reference.sync.kind == "boxes" and reference.sync.boxes

    shutil.rmtree(spool_dirs.config.jobs_dir / job)
    plain = await query(spool_dirs, worker, forward(spool_dirs, job, "chapters/intro.tex", line0))
    assert plain.error_code is spool.ErrorCode.SYNC_UNAVAILABLE  # no rehydrate block: still honest

    rehydrated = await query(spool_dirs, worker, rehydrating_sync(spool_dirs, job, fwd))
    assert rehydrated.terminal_status is spool.TerminalStatus.SUCCEEDED, rehydrated.error_message
    assert rehydrated.sync is not None and rehydrated.sync.kind == "boxes"
    assert rehydrated.sync.boxes == reference.sync.boxes

    # inverse from the middle of that box lands on the same source line
    box = rehydrated.sync.boxes[0]
    inverse = {
        "direction": "inverse",
        "page": box.page,
        "x": box.x + box.width / 2,
        "y": box.y + box.height / 2,
    }
    back = await query(spool_dirs, worker, rehydrating_sync(spool_dirs, job, inverse))
    assert back.terminal_status is spool.TerminalStatus.SUCCEEDED, back.error_message
    assert back.sync is not None and back.sync.kind == "locations" and back.sync.locations
    location = back.sync.locations[0]
    assert location.path == "chapters/intro.tex" and abs(location.position.line - line0) <= 1
    assert location.disk_hash == hashlib.sha256(files[location.path]).hexdigest()

    # the temporary tree is gone and the build's scratch was not resurrected
    assert not (spool_dirs.config.jobs_dir / job).exists()
    assert not list((spool_dirs.config.jobs_dir / "_rehydrate").glob("*"))


@needs_tex
async def test_sync_rehydrates_in_a_worker_with_a_different_jobs_dir(
    spool_dirs: Spool, worker: Worker, make_config, tmp_path: Path
) -> None:
    """The recorded absolute paths no longer exist anywhere: they are read from the SyncTeX file."""
    job = await build(spool_dirs, worker)
    other = Worker(make_config(jobs_dir=tmp_path / "moved-jobs"))
    await other.startup()
    try:
        inverse = {"direction": "inverse", "page": 1, "x": 1.0, "y": 1.0}
        page, x, baseline = find_text(pdf_of(spool_dirs, job), "Texto con Unicode")
        inverse.update(page=page, x=x + 10, y=baseline + 3)
        got = await query(spool_dirs, other, rehydrating_sync(spool_dirs, job, inverse))
        assert got.terminal_status is spool.TerminalStatus.SUCCEEDED, got.error_message
        assert got.sync is not None and got.sync.kind == "locations" and got.sync.locations
        assert got.sync.locations[0].path == "main.tex"
        assert abs(got.sync.locations[0].position.line - 40) <= 1
        fwd = {"direction": "forward", "path": "main.tex", "position": {"line": 40, "character": 0}}
        boxes = await query(spool_dirs, other, rehydrating_sync(spool_dirs, job, fwd))
        assert boxes.sync is not None and boxes.sync.kind == "boxes" and boxes.sync.boxes
    finally:
        other.release_lock()


@needs_tex
async def test_rehydration_keeps_staleness_and_path_checks(
    spool_dirs: Spool, worker: Worker
) -> None:
    job = await build(spool_dirs, worker)
    shutil.rmtree(spool_dirs.config.jobs_dir / job)
    base = {"direction": "forward", "position": {"line": 19, "character": 0}}
    stale = rehydrating_sync(spool_dirs, job, {**base, "path": "main.tex", "diskHash": "0" * 64})
    outside = rehydrating_sync(spool_dirs, job, {**base, "path": "nope.tex"})
    assert (await query(spool_dirs, worker, stale)).error_code is spool.ErrorCode.SYNC_STALE
    assert (
        await query(spool_dirs, worker, outside)
    ).error_code is spool.ErrorCode.INVALID_SYNC_REQUEST


@needs_tex
async def test_rehydration_with_a_tampered_file_stays_unavailable(
    spool_dirs: Spool, worker: Worker
) -> None:
    job = await build(spool_dirs, worker)
    shutil.rmtree(spool_dirs.config.jobs_dir / job)
    fwd = {"direction": "forward", "path": "main.tex", "position": {"line": 19, "character": 0}}
    bad = await query(spool_dirs, worker, rehydrating_sync(spool_dirs, job, fwd, tamper=True))
    assert bad.error_code is spool.ErrorCode.SYNC_UNAVAILABLE and bad.sync is None
    assert not (spool_dirs.config.jobs_dir / "_rehydrate" / "x").exists()


@pytest.mark.parametrize(
    ("limits", "files", "pdf_size"),
    [
        ({"max_pdf_bytes": 100}, 1, 101),  # the PDF to rehydrate is over the PDF cap
        ({"max_snapshot_entries": 1}, 2, 1),
        ({"max_snapshot_bytes": 10}, 1, 1),  # main.tex below declares 11 bytes
    ],
)
async def test_rehydrate_block_respects_the_configured_limits(
    spool_dirs: Spool, make_config, limits: dict[str, int], files: int, pdf_size: int
) -> None:
    w = Worker(make_config(**limits))
    await w.startup()
    try:
        job_id = uuid.uuid4().hex
        entries = [{"path": f"f{i}.tex", "sha256": "0" * 64, "size": 1} for i in range(files)]
        entries[0] = {"path": "main.tex", "sha256": "0" * 64, "size": 11}
        spool_dirs.write_ready(
            job_id,
            {
                "schemaVersion": 1,
                "jobId": job_id,
                "kind": "sync",
                "projectId": "p",
                "policyVersion": 1,
                "buildJobId": "b",
                "sync": {"direction": "inverse", "page": 1, "x": 1, "y": 1},
                "rehydrate": {
                    "rootTex": "main.tex",
                    "files": entries,
                    "pdf": {"path": "main.pdf", "sha256": "0" * 64, "size": pdf_size},
                    "synctex": {"path": "main.synctex.gz", "sha256": "0" * 64, "size": 1},
                },
            },
        )
        await run_all(w)
        result = spool_dirs.read_result(job_id)
        assert result.terminal_status is spool.TerminalStatus.FAILED
        assert result.error_code is spool.ErrorCode.LIMIT_EXCEEDED
    finally:
        w.release_lock()


async def test_rehydrate_block_is_validated_and_only_for_sync(
    spool_dirs: Spool, worker: Worker
) -> None:
    job_id = uuid.uuid4().hex
    entry = {"path": "main.tex", "sha256": "0" * 64, "size": 1}
    block = {
        "rootTex": "main.tex",
        "files": [entry],
        "pdf": {"path": "wrong.pdf", "sha256": "0" * 64, "size": 1},
        "synctex": {"path": "main.synctex.gz", "sha256": "0" * 64, "size": 1},
    }
    spool_dirs.write_ready(
        job_id,
        {
            "schemaVersion": 1,
            "jobId": job_id,
            "kind": "sync",
            "projectId": "p",
            "policyVersion": 1,
            "buildJobId": "b",
            "sync": {"direction": "inverse", "page": 1, "x": 1, "y": 1},
            "rehydrate": block,
        },
    )
    await run_all(worker)
    result = spool_dirs.read_result(job_id)
    assert result.error_code is spool.ErrorCode.INVALID_MANIFEST  # names must follow rootTex

    with pytest.raises(ValueError, match="sync fields"):
        spool.ReadyManifest.model_validate(
            {
                "schemaVersion": 1,
                "jobId": "x",
                "kind": "build",
                "projectId": "p",
                "policyVersion": 1,
                "rootTex": "main.tex",
                "engine": "pdflatex",
                "files": [entry],
                "rehydrate": json.loads(json.dumps(block)),
            }
        )
