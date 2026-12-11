"""Builds/artifacts/logs/diagnostics/sync with a scripted fake worker (no TeX needed)."""

from __future__ import annotations

import json
import os
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from api_helpers import ORIGIN, assert_problem, bearer
from builds_helpers import FakeWorker, make_pdf, setup_project, sha, wait_for
from fastapi.testclient import TestClient
from latexws_contracts import builds as contracts
from sqlalchemy import text

from latex_api.application.builds_service import decode_log_chunk
from latex_api.config import Settings
from latex_api.infrastructure.db.timefmt import to_db
from latex_api.main import create_app


@pytest.fixture
def settings(settings: Settings) -> Settings:  # overrides conftest: fast scheduler ticks
    return settings.model_copy(update={"build_poll_interval": 0.03})


@pytest.fixture
def fake(settings: Settings) -> FakeWorker:
    settings.results_dir.mkdir(parents=True, exist_ok=True)
    return FakeWorker(settings.requests_dir, settings.results_dir)


@pytest.fixture
def pid(client: TestClient, admin_token: str, workspace: Path) -> str:
    return setup_project(client, admin_token, workspace, "thesis", settings={"rootTex": "main.tex"})


def url(pid: str, suffix: str = "") -> str:
    return f"/api/v1/projects/{pid}{suffix}"


def start(client: TestClient, token: str, pid: str, **body: Any) -> Any:
    headers = bearer(token)
    key = body.pop("key", None)
    if key:
        headers["Idempotency-Key"] = key
    return client.post(url(pid, "/builds"), json=body, headers=headers)


def build_of(client: TestClient, token: str, pid: str, build_id: str) -> dict[str, Any]:
    r = client.get(url(pid, f"/builds/{build_id}"), headers=bearer(token))
    assert r.status_code == 200, r.text
    return r.json()


def wait_status(client, token, pid, build_id, *statuses: str, timeout: float = 10) -> dict:
    return wait_for(
        lambda: (b := build_of(client, token, pid, build_id))["status"] in statuses and b,
        timeout,
    )


def run_fake_build(client, token, pid, fake: FakeWorker, **complete: Any) -> dict[str, Any]:
    fake.heartbeat()
    r = start(client, token, pid)
    assert r.status_code == 202, r.text
    build_id = r.json()["id"]
    wait_status(client, token, pid, build_id, "running")
    fake.complete(build_id, **complete)
    return wait_status(client, token, pid, build_id, "succeeded", "failed", "canceled")


def events(client: TestClient, pid: str) -> list[tuple[str, dict]]:
    ring = client.app.state.container.bus._rings.get(pid, [])  # noqa: SLF001
    return [(e.type, dict(e.data)) for e in ring]


# --- authorization, trust, idempotency, coalescing ----------------------------------


def test_untrusted_project_is_rejected(client, admin_token, workspace) -> None:
    pid = setup_project(client, admin_token, workspace, "thesis", trusted=False)
    assert_problem(start(client, admin_token, pid), 409, "PROJECT_NOT_TRUSTED")


def test_scopes_and_binding(client, admin_token, make_token, pid, workspace) -> None:
    reader = make_token(scopes=["project:read", "builds:read"])
    assert_problem(start(client, reader, pid), 403, "SCOPE_MISSING")
    assert client.get(url(pid, "/builds"), headers=bearer(reader)).status_code == 200
    other = setup_project(client, admin_token, workspace, "broken")
    mcp_other = make_token(kind="mcp", scopes=["builds:run", "builds:read"], project_id=other)
    assert_problem(start(client, mcp_other, pid), 403, "PROJECT_OUT_OF_SCOPE")
    assert_problem(client.get(url(pid, "/builds"), headers=bearer(mcp_other)), 403)
    no_read = make_token(scopes=["project:read"])
    assert_problem(client.get(url(pid, "/builds"), headers=bearer(no_read)), 403, "SCOPE_MISSING")
    # diagnostics only need project:read
    assert client.get(url(pid, "/diagnostics"), headers=bearer(no_read)).status_code == 200
    mcp = make_token(kind="mcp", scopes=["builds:run", "builds:read"], project_id=pid)
    r = start(client, mcp, pid)
    assert r.status_code == 202 and r.json()["trigger"] == "mcp"


def test_root_tex_validation(client, admin_token, pid) -> None:
    assert_problem(start(client, admin_token, pid, rootTex="../x.tex"), 422, "ROOT_TEX_INVALID")
    assert_problem(start(client, admin_token, pid, rootTex="-x.tex"), 422, "ROOT_TEX_INVALID")
    assert_problem(start(client, admin_token, pid, engine="tex"), 422)
    r = start(client, admin_token, pid, unexpected=1)
    assert_problem(r, 422)


def test_idempotency_key(client, admin_token, pid) -> None:
    first = start(client, admin_token, pid, key="abc-1", engine="pdflatex")
    assert first.status_code == 202
    again = start(client, admin_token, pid, key="abc-1", engine="pdflatex")
    assert again.status_code == 202 and again.json()["id"] == first.json()["id"]
    assert_problem(
        start(client, admin_token, pid, key="abc-1", engine="xelatex"),
        409,
        "IDEMPOTENCY_KEY_REUSED",
    )
    assert_problem(start(client, admin_token, pid, key="bad key"), 422, "IDEMPOTENCY_KEY_INVALID")


def test_coalescing_one_pending_per_project(client, admin_token, pid) -> None:
    # no worker heartbeat: nothing is dispatched, so every request meets the queued build
    ids = {start(client, admin_token, pid).json()["id"] for _ in range(5)}
    assert len(ids) == 1
    again = start(client, admin_token, pid).json()
    assert again["coalesced"] is True and again["status"] == "queued"
    assert_problem(start(client, admin_token, pid, engine="lualatex"), 409, "BUILD_ALREADY_QUEUED")
    listed = client.get(url(pid, "/builds"), headers=bearer(admin_token)).json()
    assert [b["status"] for b in listed["items"]] == ["queued"]
    assert listed["worker"]["available"] is False


def test_worker_down_or_stale_means_no_dispatch(client, admin_token, pid, fake, settings) -> None:
    build_id = start(client, admin_token, pid).json()["id"]
    time.sleep(0.3)
    assert build_of(client, admin_token, pid, build_id)["status"] == "queued"
    fake.heartbeat(age=60)  # stale heartbeat (> 15 s)
    time.sleep(0.3)
    assert build_of(client, admin_token, pid, build_id)["status"] == "queued"
    assert not (settings.requests_dir / build_id).exists()
    listed = client.get(url(pid, "/builds"), headers=bearer(admin_token)).json()
    assert listed["worker"]["available"] is False and listed["worker"]["heartbeatAgeSeconds"] > 50
    fake.heartbeat()
    wait_status(client, admin_token, pid, build_id, "running")
    ready = fake.ready(build_id)
    assert ready["kind"] == "build" and ready["rootTex"] == "main.tex"
    assert ready["engine"] == "pdflatex" and ready["projectId"] == pid


def test_fifo_and_single_active_build(client, admin_token, workspace, fake) -> None:
    a = setup_project(client, admin_token, workspace, "thesis", name="a")
    b = setup_project(client, admin_token, workspace, "broken", name="b")
    client.patch(url(a, "/settings"), json={"rootTex": "main.tex"}, headers=bearer(admin_token))
    ba = start(client, admin_token, a).json()["id"]
    bb = start(client, admin_token, b).json()["id"]
    fake.heartbeat()
    wait_status(client, admin_token, a, ba, "running")
    time.sleep(0.2)
    assert build_of(client, admin_token, b, bb)["status"] == "queued"  # one active globally
    fake.complete(ba, "failed")
    wait_status(client, admin_token, a, ba, "failed")
    wait_status(client, admin_token, b, bb, "running")


def test_snapshot_contents_and_exclusions(client, admin_token, pid, fake, workspace, settings):
    root = workspace / "thesis"
    (root / ".latexmkrc").write_text("$pdflatex = 'evil';\n")
    (root / "latexmkrc").write_text("x")
    (root / "main.aux").write_text("aux")
    (root / "main.pdf").write_bytes(b"%PDF-old")
    (root / ".git").mkdir()
    (root / ".git" / "config").write_text("[core]")
    (root / ".latexws").mkdir()
    (root / "__pycache__").mkdir()
    (root / "__pycache__" / "x.pyc").write_bytes(b"x")
    (root / "figures").mkdir()
    (root / "figures" / "plot.pdf").write_bytes(b"%PDF-figure")
    os.symlink("/etc/passwd", root / "passwd.tex")
    os.symlink(str(root / "chapters"), root / "linked")
    fake.heartbeat()
    build_id = start(client, admin_token, pid).json()["id"]
    wait_status(client, admin_token, pid, build_id, "running")
    ready = fake.ready(build_id)
    paths = {f["path"] for f in ready["files"]}
    assert paths == {
        "main.tex",
        "refs.bib",
        "chapters/intro.tex",
        "chapters/method.tex",
        "figures/plot.pdf",
    }
    files_dir = settings.requests_dir / build_id / "files"
    for f in ready["files"]:
        data = (files_dir / f["path"]).read_bytes()
        assert sha(data) == f["sha256"] and len(data) == f["size"]
    assert not any(p.is_symlink() for p in files_dir.rglob("*"))


def test_snapshot_limits_and_missing_root(client, admin_token, pid, fake, workspace) -> None:
    fake.heartbeat()
    r = start(client, admin_token, pid, rootTex="missing.tex")
    build = wait_status(client, admin_token, pid, r.json()["id"], "failed")
    assert build["errorCode"] == "ROOT_TEX_NOT_FOUND"
    container = client.app.state.container
    from latex_api.infrastructure.spool_snapshot import SnapshotLimits

    container.build_scheduler._spool._snapshot_limits = SnapshotLimits(max_entries=2)  # noqa: SLF001
    r = start(client, admin_token, pid)
    build = wait_status(client, admin_token, pid, r.json()["id"], "failed")
    assert build["errorCode"] == "SNAPSHOT_TOO_LARGE"


def test_snapshot_conflict_when_file_keeps_changing(tmp_path: Path) -> None:
    from latex_api.domain.builds import SnapshotError
    from latex_api.infrastructure import spool_snapshot as snap

    workspace = tmp_path / "ws"
    (workspace / "p").mkdir(parents=True)
    target = workspace / "p" / "main.tex"
    target.write_text("hello")
    scanner = snap.ProjectScanner(workspace)
    original = snap._copy_entry  # noqa: SLF001

    def racing_copy(root_fd, entry, dest):
        result = original(root_fd, entry, dest)
        target.write_text(f"changed {time.monotonic_ns()}")  # external writer during copy
        return result

    snap._copy_entry = racing_copy  # noqa: SLF001
    try:
        with pytest.raises(SnapshotError) as info:
            snap.take_snapshot(scanner, "p", "main.tex", tmp_path / "out")
    finally:
        snap._copy_entry = original  # noqa: SLF001
    assert info.value.code == "SNAPSHOT_CONFLICT"
    assert not (tmp_path / "out").exists()


# --- dirty documents ----------------------------------------------------------------


def _lease(client: TestClient, pid: str, dirty: list[str]) -> None:
    engine = client.app.state.container.engine
    with engine.begin() as conn:
        principal = conn.execute(text("SELECT id FROM principal LIMIT 1")).scalar_one()
        conn.execute(
            text(
                "INSERT OR REPLACE INTO editor_lease "
                "(project_id, generation, principal_id, expires_at, dirty_paths_json) "
                "VALUES (:p, 'gen-1', :pr, :exp, :dirty)"
            ),
            {
                "p": pid,
                "pr": principal,
                "exp": to_db(datetime.now(UTC) + timedelta(seconds=30)),
                "dirty": json.dumps(dirty),
            },
        )


def test_dirty_document_blocks_cli_and_mcp(client, admin_token, make_token, pid, browser):
    _lease(client, pid, ["main.tex"])
    assert_problem(start(client, admin_token, pid), 409, "DIRTY_DOCUMENT")
    mcp = make_token(kind="mcp", scopes=["builds:run", "builds:read"], project_id=pid)
    assert_problem(start(client, mcp, pid), 409, "DIRTY_DOCUMENT")
    r = start(client, mcp, pid, savedOnly=True)
    assert r.status_code == 202 and r.json()["sourceLabel"] == "stale"
    # the browser (manual) builds from disk; the build is labelled stale
    r = client.post(url(pid, "/builds"), json={}, headers=browser)
    assert r.status_code == 202, r.text
    assert r.json()["trigger"] == "mcp"  # coalesced into the queued build


def test_browser_manual_build_and_csrf(client, pid, browser) -> None:
    r = client.post(url(pid, "/builds"), json={}, headers={"Origin": ORIGIN})
    assert_problem(r, 403, "CSRF_INVALID")
    r = client.post(url(pid, "/builds"), json={}, headers=browser)
    assert r.status_code == 202 and r.json()["trigger"] == "manual"


# --- cancel ---------------------------------------------------------------------------


def test_cancel_queued_and_running(client, admin_token, pid, fake, settings) -> None:
    queued = start(client, admin_token, pid).json()["id"]
    r = client.post(url(pid, f"/builds/{queued}/cancel"), headers=bearer(admin_token))
    assert r.status_code == 202 and r.json()["status"] == "canceled"
    # idempotent on terminal builds
    r = client.post(url(pid, f"/builds/{queued}/cancel"), headers=bearer(admin_token))
    assert r.status_code == 202 and r.json()["status"] == "canceled"

    fake.heartbeat()
    running = start(client, admin_token, pid).json()["id"]
    assert running != queued
    wait_status(client, admin_token, pid, running, "running")
    r = client.post(url(pid, f"/builds/{running}/cancel"), headers=bearer(admin_token))
    assert r.status_code == 202 and r.json()["status"] == "canceling"
    cancel = json.loads((settings.requests_dir / running / "cancel.json").read_text())
    assert cancel["jobId"] == running and cancel["schemaVersion"] == 1
    fake.complete(running, "canceled")
    build = wait_status(client, admin_token, pid, running, "canceled")
    assert build["artifactId"] is None
    reader_only = client.post(url(pid, "/builds/00000000-0000-0000-0000-000000000000/cancel"))
    assert_problem(reader_only, 401)


# --- results, validation, last good ---------------------------------------------------


def test_success_records_artifact_and_events(client, admin_token, pid, fake, settings) -> None:
    diag = [
        {
            "severity": "warning",
            "message": "Overfull",
            "source": "tex",
            "path": "main.tex",
            "line": 3,
            "raw": "Overfull \\hbox",
        }
    ]
    build = run_fake_build(client, admin_token, pid, fake, diagnostics=diag)
    assert build["status"] == "succeeded" and build["artifactId"]
    latest = client.get(url(pid, "/artifacts/latest"), headers=bearer(admin_token)).json()
    assert latest["artifact"]["id"] == build["artifactId"]
    assert latest["artifact"]["hasSynctex"] is True and latest["artifact"]["serverValidated"]
    assert latest["stale"] is False and latest["changedPaths"] == []
    types = [t for t, _ in events(client, pid)]
    for expected in (
        "build.status",
        "build.log_available",
        "artifact.ready",
        "diagnostics.updated",
    ):
        assert expected in types
    models = {
        "build.status": contracts.BuildStatusEventData,
        "build.log_available": contracts.BuildLogAvailableEventData,
        "artifact.ready": contracts.ArtifactReadyEventData,
        "diagnostics.updated": contracts.DiagnosticsUpdatedEventData,
    }
    for event_type, data in events(client, pid):
        if event_type in models:
            models[event_type].model_validate(data)
    statuses = [d["status"] for t, d in events(client, pid) if t == "build.status"]
    assert statuses[:1] == ["queued"] and statuses[-1] == "succeeded"
    assert "validating" in statuses
    wait_for(lambda: not (settings.requests_dir / build["id"]).exists())
    assert not (settings.results_dir / build["id"]).exists()
    diags = client.get(url(pid, "/diagnostics"), headers=bearer(admin_token)).json()
    assert diags["buildId"] == build["id"] and diags["stale"] is False
    assert diags["items"][0]["range"]["start"] == {"line": 3, "character": 0}
    assert diags["items"][0]["source"] == "build" and diags["items"][0]["stale"] is False
    # source changes make the artifact and the diagnostics of that file stale
    (Path(settings.workspace_dir) / "thesis" / "main.tex").write_text("\\documentclass{article}")
    latest = client.get(url(pid, "/artifacts/latest"), headers=bearer(admin_token)).json()
    assert latest["stale"] is True and latest["changedPaths"] == ["main.tex"]
    diags = client.get(url(pid, "/diagnostics?path=main.tex"), headers=bearer(admin_token)).json()
    assert diags["items"][0]["stale"] is True


def _tamper_hash(directory: Path, document: dict) -> None:
    (directory / "artifacts" / "main.pdf").write_bytes(make_pdf(2))


def _tamper_symlink(directory: Path, document: dict) -> None:
    target = directory / "artifacts" / "main.pdf"
    real = directory / "real.pdf"
    real.write_bytes(target.read_bytes())
    target.unlink()
    os.symlink(real, target)


def _tamper_oversized(directory: Path, document: dict) -> None:
    for art in document["artifacts"]:
        if art["kind"] == "pdf":
            art["size"] = 101 * 1024 * 1024


def _tamper_traversal(directory: Path, document: dict) -> None:
    for art in document["artifacts"]:
        if art["kind"] == "pdf":
            art["path"] = "../../etc/passwd"


@pytest.mark.parametrize(
    ("tamper", "bad_complete", "pdf", "code"),
    [
        (_tamper_hash, False, None, "RESULT_INVALID"),
        (_tamper_symlink, False, None, "RESULT_INVALID"),
        (_tamper_oversized, False, None, "RESULT_INVALID"),
        (_tamper_traversal, False, None, "ARTIFACT_INVALID"),
        (None, True, None, "RESULT_INVALID"),
        (None, False, b"%PDF-1.4 not really a pdf %%EOF", "ARTIFACT_INVALID"),
        (None, False, b"<html>nope</html>", "ARTIFACT_INVALID"),
    ],
)
def test_tampered_results_are_rejected(
    client, admin_token, pid, fake, tamper, bad_complete, pdf, code
) -> None:
    good = run_fake_build(client, admin_token, pid, fake)
    assert good["status"] == "succeeded"
    bad = run_fake_build(
        client, admin_token, pid, fake, tamper=tamper, bad_complete=bad_complete, pdf=pdf
    )
    assert bad["status"] == "failed" and bad["errorCode"] == code, bad
    assert bad["artifactId"] is None
    latest = client.get(url(pid, "/artifacts/latest"), headers=bearer(admin_token)).json()
    assert latest["artifact"]["id"] == good["artifactId"]


def test_failed_build_keeps_previous_pdf(client, admin_token, pid, fake) -> None:
    good = run_fake_build(client, admin_token, pid, fake)
    diag = [
        {
            "severity": "error",
            "message": "Undefined control sequence.",
            "source": "tex",
            "path": "chapters/intro.tex",
            "line": 4,
            "raw": "! Undefined control sequence.",
        },
        {"severity": "error", "message": "outside", "path": "/etc/passwd", "line": 1},
        {"severity": "warning", "message": "no location"},
    ]
    failed = run_fake_build(client, admin_token, pid, fake, status="failed", diagnostics=diag)
    assert failed["status"] == "failed" and failed["errorCode"] == "BUILD_FAILED"
    assert failed["errorMessage"]
    latest = client.get(url(pid, "/artifacts/latest"), headers=bearer(admin_token)).json()
    assert latest["artifact"]["id"] == good["artifactId"]
    diags = client.get(url(pid, "/diagnostics"), headers=bearer(admin_token)).json()
    assert diags["buildId"] == failed["id"]
    assert [d["path"] for d in diags["items"]] == ["chapters/intro.tex", None, None]
    only = client.get(
        url(pid, f"/diagnostics?buildId={good['id']}"), headers=bearer(admin_token)
    ).json()
    assert only["buildId"] == good["id"] and only["items"] == []
    lsp = client.get(url(pid, "/diagnostics?source=lsp"), headers=bearer(admin_token)).json()
    assert lsp["items"] == []


def test_diagnostics_merge_build_and_lsp_sources(client, admin_token, pid, fake, workspace) -> None:
    from latexws_contracts.lsp import LspDiagnostic, LspPosition, LspRange

    build_diag = [
        {
            "severity": "error",
            "message": "Undefined control sequence.",
            "source": "tex",
            "path": "chapters/intro.tex",
            "line": 4,
            "raw": "! Undefined control sequence.",
        }
    ]
    build = run_fake_build(client, admin_token, pid, fake, diagnostics=build_diag)

    def lsp_diag(message: str, severity: str, line: int) -> LspDiagnostic:
        at = LspPosition(line=line, character=2)
        return LspDiagnostic(
            message=message,
            severity=severity,  # type: ignore[arg-type]
            path="main.tex",
            range=LspRange(start=at, end=LspPosition(line=line, character=7)),
        )

    container = client.app.state.container
    container.lsp.on_diagnostics(
        pid, "main.tex", [lsp_diag("Unknown label", "warning", 9), lsp_diag("Bad ref", "hint", 12)]
    )
    get = lambda q: client.get(url(pid, f"/diagnostics{q}"), headers=bearer(admin_token)).json()  # noqa: E731

    merged = get("")  # default source=all
    assert merged["buildId"] == build["id"] and merged["stale"] is False
    assert [(d["source"], d["path"]) for d in merged["items"]] == [
        ("build", "chapters/intro.tex"),
        ("lsp", "main.tex"),
        ("lsp", "main.tex"),
    ]
    lsp_items = [d for d in merged["items"] if d["source"] == "lsp"]
    assert lsp_items[0]["message"] == "Unknown label" and lsp_items[0]["severity"] == "warning"
    assert lsp_items[0]["range"] == {
        "start": {"line": 9, "character": 2},
        "end": {"line": 9, "character": 7},
    }
    assert lsp_items[0]["buildId"] is None and lsp_items[0]["stale"] is False
    assert {d["severity"] for d in lsp_items} == {"warning", "hint"}
    assert get("?source=all") == merged

    only_build = get("?source=build")
    assert [d["source"] for d in only_build["items"]] == ["build"]
    only_lsp = get("?source=lsp")
    assert only_lsp["buildId"] is None and only_lsp["stale"] is False
    assert [d["source"] for d in only_lsp["items"]] == ["lsp", "lsp"]
    assert [d["source"] for d in get("?path=main.tex")["items"]] == ["lsp", "lsp"]
    assert [d["source"] for d in get("?path=chapters/intro.tex")["items"]] == ["build"]

    # stale semantics belong to the build items and the list as a whole
    (Path(workspace) / "thesis" / "chapters" / "intro.tex").write_text("changed")
    after = get("")
    assert after["stale"] is True
    assert [(d["source"], d["stale"]) for d in after["items"]] == [
        ("build", True),
        ("lsp", False),
        ("lsp", False),
    ]
    assert get("?source=lsp")["stale"] is False

    # cleared by the language server: gone from the merged list
    container.lsp.on_diagnostics(pid, "main.tex", [])
    assert [d["source"] for d in get("")["items"]] == ["build"]
    # no project:read, no diagnostics (any source)
    assert client.get(url(pid, "/diagnostics?source=lsp")).status_code == 401
    assert (
        client.get(
            url("00000000-0000-0000-0000-000000000000", "/diagnostics?source=lsp"),
            headers=bearer(admin_token),
        ).status_code
        == 404
    )


def test_retention_keeps_last_three_and_last_good(client, admin_token, pid, fake) -> None:
    builds = [run_fake_build(client, admin_token, pid, fake) for _ in range(5)]
    failed = run_fake_build(client, admin_token, pid, fake, status="failed")
    assert failed["status"] == "failed"
    ids = [b["artifactId"] for b in builds]
    gone = [
        client.get(url(pid, f"/artifacts/{a}/pdf"), headers=bearer(admin_token)).status_code
        for a in ids
    ]
    # last 3 terminal builds = builds[3], builds[4], failed; plus last good (= builds[4])
    assert gone == [404, 404, 404, 200, 200]
    latest = client.get(url(pid, "/artifacts/latest"), headers=bearer(admin_token)).json()
    assert latest["artifact"]["id"] == ids[-1]


# --- restart, interruption, late results -----------------------------------------------


def test_interrupted_on_restart_and_late_result_ignored(
    client, admin_token, pid, fake, settings
) -> None:
    fake.heartbeat()
    build_id = start(client, admin_token, pid).json()["id"]
    wait_status(client, admin_token, pid, build_id, "running")
    client.__exit__(None, None, None)  # API stops; the worker dies too
    fake.stop()
    with TestClient(create_app(settings)) as second:
        build = build_of(second, admin_token, pid, build_id)
        assert build["status"] == "interrupted" and build["errorCode"] == "INTERRUPTED"
        # the worker comes back and publishes a (late) result: it must be ignored
        fake.heartbeat()
        fake.complete(build_id)
        second.app.state.container.build_scheduler.sweep(startup=False)
        build = build_of(second, admin_token, pid, build_id)
        assert build["status"] == "interrupted" and build["artifactId"] is None
        assert not (settings.results_dir / build_id).exists()
        assert not (settings.requests_dir / build_id).exists()
        r = second.get(url(pid, "/artifacts/latest"), headers=bearer(admin_token))
        assert_problem(r, 404, "ARTIFACT_NOT_FOUND")


def test_restart_reconciles_completed_result(client, admin_token, pid, fake, settings) -> None:
    fake.heartbeat()
    build_id = start(client, admin_token, pid).json()["id"]
    wait_status(client, admin_token, pid, build_id, "running")
    client.__exit__(None, None, None)
    fake.complete(build_id)  # finished while the API was down
    with TestClient(create_app(settings)) as second:
        build = build_of(second, admin_token, pid, build_id)
        assert build["status"] == "succeeded" and build["artifactId"]


def test_restart_keeps_build_owned_by_live_worker(client, admin_token, pid, fake, settings):
    fake.heartbeat()
    build_id = start(client, admin_token, pid).json()["id"]
    wait_status(client, admin_token, pid, build_id, "running")
    client.__exit__(None, None, None)
    with TestClient(create_app(settings)) as second:
        assert build_of(second, admin_token, pid, build_id)["status"] == "running"
        fake.complete(build_id)
        wait_status(second, admin_token, pid, build_id, "succeeded")


def test_queued_builds_survive_restart(client, admin_token, pid, fake, settings) -> None:
    build_id = start(client, admin_token, pid).json()["id"]
    client.__exit__(None, None, None)
    with TestClient(create_app(settings)) as second:
        assert build_of(second, admin_token, pid, build_id)["status"] == "queued"
        fake.heartbeat()
        wait_status(second, admin_token, pid, build_id, "running")


# --- logs -------------------------------------------------------------------------------


def test_log_chunks_offsets_and_utf8(client, admin_token, pid, fake) -> None:
    text_log = ("línea ñandú € 😀 " * 50 + "\n").encode() * 3
    fake.heartbeat()
    build_id = start(client, admin_token, pid).json()["id"]
    wait_status(client, admin_token, pid, build_id, "running")
    # live log straight from the results directory
    fake.write_log(build_id, text_log[:100])
    live = client.get(
        url(pid, f"/builds/{build_id}/logs?offset=0&limit=1000"), headers=bearer(admin_token)
    ).json()
    assert live["eof"] is False and live["size"] == 100
    assert text_log[: live["nextOffset"]].decode() == live["text"]
    fake.complete(build_id, status="failed", log=text_log, log_truncated=True)
    wait_status(client, admin_token, pid, build_id, "failed")
    pieces, offset = [], 0
    for _ in range(10_000):
        chunk = client.get(
            url(pid, f"/builds/{build_id}/logs?offset={offset}&limit=7"),
            headers=bearer(admin_token),
        ).json()
        assert chunk["offset"] == offset and chunk["truncated"] is True
        pieces.append(chunk["text"])
        offset = chunk["nextOffset"]
        if chunk["eof"]:
            break
    assert "".join(pieces) == text_log.decode() and offset == len(text_log)
    # a limit smaller than one character still progresses by a whole character
    emoji_at = text_log.index("😀".encode())
    one = client.get(
        url(pid, f"/builds/{build_id}/logs?offset={emoji_at}&limit=1"), headers=bearer(admin_token)
    ).json()
    assert one["text"] == "😀" and one["nextOffset"] == emoji_at + 4
    # an offset inside a character moves to the next boundary
    mid = client.get(
        url(pid, f"/builds/{build_id}/logs?offset={emoji_at + 1}&limit=10"),
        headers=bearer(admin_token),
    ).json()
    assert mid["offset"] == emoji_at + 4
    past = client.get(
        url(pid, f"/builds/{build_id}/logs?offset=99999999"), headers=bearer(admin_token)
    ).json()
    assert past["text"] == "" and past["eof"] is True


def test_decode_log_chunk_unit() -> None:
    data = "aé€😀".encode()
    assert decode_log_chunk(data, 0, 2, final=False) == (0, b"a")
    assert decode_log_chunk(data, 0, 3, final=False) == (0, "aé".encode())
    assert decode_log_chunk(data[2:], 2, 10, final=False) == (3, "€😀".encode())
    assert decode_log_chunk(data[:-1], 0, 100, final=False) == (0, "aé€".encode())
    assert decode_log_chunk(data[:-1], 0, 100, final=True) == (0, data[:-1])


# --- PDF serving ---------------------------------------------------------------------------


def test_pdf_range_etag_and_headers(client, admin_token, make_token, pid, fake) -> None:
    pdf = make_pdf(3)
    build = run_fake_build(client, admin_token, pid, fake, pdf=pdf)
    pdf_url = url(pid, f"/artifacts/{build['artifactId']}/pdf")
    r = client.get(pdf_url, headers=bearer(admin_token))
    assert r.status_code == 200 and r.content == pdf
    assert r.headers["content-type"] == "application/pdf"
    assert r.headers["cache-control"] == "private, no-store"
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["accept-ranges"] == "bytes"
    assert r.headers["etag"] == f'"{sha(pdf)}"'
    assert r.headers["content-disposition"] == 'inline; filename="main.pdf"'
    r = client.get(pdf_url, headers={**bearer(admin_token), "Range": "bytes=0-99"})
    assert r.status_code == 206 and r.content == pdf[:100]
    assert r.headers["content-range"] == f"bytes 0-99/{len(pdf)}"
    r = client.get(pdf_url, headers={**bearer(admin_token), "Range": "bytes=-10"})
    assert r.status_code == 206 and r.content == pdf[-10:]
    r = client.get(pdf_url, headers={**bearer(admin_token), "Range": "bytes=100-"})
    assert r.status_code == 206 and r.content == pdf[100:]
    r = client.get(pdf_url, headers={**bearer(admin_token), "Range": f"bytes={len(pdf)}-"})
    assert r.status_code == 416 and r.headers["content-range"] == f"bytes */{len(pdf)}"
    r = client.get(
        pdf_url, headers={**bearer(admin_token), "Range": "bytes=0-9", "If-Range": '"other"'}
    )
    assert r.status_code == 200 and r.content == pdf
    r = client.get(pdf_url, headers={**bearer(admin_token), "If-None-Match": f'"{sha(pdf)}"'})
    assert r.status_code == 304 and r.content == b""
    r = client.get(pdf_url + "?download=1", headers=bearer(admin_token))
    assert r.headers["content-disposition"] == 'attachment; filename="main.pdf"'
    assert_problem(client.get(pdf_url), 401)
    no_builds = make_token(scopes=["project:read"])
    assert_problem(client.get(pdf_url, headers=bearer(no_builds)), 403, "SCOPE_MISSING")
    missing = url(pid, "/artifacts/00000000-0000-0000-0000-000000000000/pdf")
    assert_problem(client.get(missing, headers=bearer(admin_token)), 404, "ARTIFACT_NOT_FOUND")
    assert client.get(
        url(pid, "/artifacts/../../etc/pdf"), headers=bearer(admin_token)
    ).status_code in (404, 422)


def test_head_pdf_matches_get_headers_without_a_body(client, admin_token, make_token, pid, fake):
    pdf = make_pdf(3)
    build = run_fake_build(client, admin_token, pid, fake, pdf=pdf)
    pdf_url = url(pid, f"/artifacts/{build['artifactId']}/pdf")
    auth = bearer(admin_token)

    def same_headers(extra: dict[str, str] | None = None, query: str = "") -> None:
        headers = {**auth, **(extra or {})}
        got = client.get(pdf_url + query, headers=headers)
        head = client.head(pdf_url + query, headers=headers)
        assert head.status_code == got.status_code
        assert head.content == b""
        compared = (
            "etag",
            "content-length",
            "content-type",
            "accept-ranges",
            "cache-control",
            "content-disposition",
            "content-range",
            "x-content-type-options",
        )
        assert {k: head.headers.get(k) for k in compared} == {
            k: got.headers.get(k) for k in compared
        }

    head = client.head(pdf_url, headers=auth)
    assert head.status_code == 200 and head.content == b""
    assert head.headers["etag"] == f'"{sha(pdf)}"'
    assert head.headers["content-length"] == str(len(pdf))
    assert head.headers["accept-ranges"] == "bytes"
    assert head.headers["cache-control"] == "private, no-store"
    assert head.headers["content-type"] == "application/pdf"
    same_headers()
    same_headers({"Range": "bytes=0-99"})
    same_headers({"Range": f"bytes={len(pdf)}-"})  # 416
    same_headers({"If-None-Match": f'"{sha(pdf)}"'})  # 304
    same_headers(query="?download=1")
    assert (
        client.head(pdf_url, headers={**auth, "Range": "bytes=0-99"}).headers["content-range"]
        == f"bytes 0-99/{len(pdf)}"
    )
    assert client.head(pdf_url).status_code == 401
    no_builds = make_token(scopes=["project:read"])
    assert client.head(pdf_url, headers=bearer(no_builds)).status_code == 403
    missing = url(pid, "/artifacts/00000000-0000-0000-0000-000000000000/pdf")
    assert client.head(missing, headers=auth).status_code == 404


def test_pdf_with_browser_cookie(client, admin_token, pid, fake, browser) -> None:
    build = run_fake_build(client, admin_token, pid, fake)
    r = client.get(url(pid, f"/artifacts/{build['artifactId']}/pdf"))
    assert r.status_code == 200 and r.content.startswith(b"%PDF-")


# --- sync (validation before the worker) --------------------------------------------------


def test_sync_stale_and_unavailable(client, admin_token, pid, fake, workspace) -> None:
    build = run_fake_build(client, admin_token, pid, fake)
    sync_url = url(pid, f"/artifacts/{build['artifactId']}/sync")
    disk = sha((workspace / "thesis" / "chapters" / "intro.tex").read_bytes())
    body = {
        "direction": "forward",
        "path": "chapters/intro.tex",
        "position": {"line": 3, "character": 0},
        "diskHash": "0" * 64,
    }
    assert_problem(client.post(sync_url, json=body, headers=bearer(admin_token)), 409, "SYNC_STALE")
    body["path"], body["diskHash"] = "nope.tex", disk
    r = client.post(sync_url, json=body, headers=bearer(admin_token))
    assert_problem(r, 422, "SYNC_PATH_NOT_IN_BUILD")
    body["path"] = "chapters/intro.tex"
    fake.stop()
    r = client.post(sync_url, json=body, headers=bearer(admin_token))
    assert_problem(r, 503, "WORKER_UNAVAILABLE")
    no_sync = run_fake_build(client, admin_token, pid, fake, synctex=None)
    r = client.post(
        url(pid, f"/artifacts/{no_sync['artifactId']}/sync"), json=body, headers=bearer(admin_token)
    )
    assert_problem(r, 409, "SYNC_UNAVAILABLE")
    bad = client.post(
        sync_url,
        json={"direction": "inverse", "page": 0, "x": 1, "y": 1},
        headers=bearer(admin_token),
    )
    assert_problem(bad, 422)


def test_sync_roundtrip_with_fake_worker(client, admin_token, pid, fake, settings) -> None:
    build = run_fake_build(client, admin_token, pid, fake)
    sync_url = url(pid, f"/artifacts/{build['artifactId']}/sync")
    import threading

    def answer() -> None:
        def find() -> str | None:
            for d in settings.requests_dir.iterdir():
                ready = d / "ready.json"
                if ready.exists() and json.loads(ready.read_text())["kind"] == "sync":
                    return d.name
            return None

        job = wait_for(find)
        ready = json.loads((settings.requests_dir / job / "ready.json").read_text())
        assert ready["buildJobId"] == build["id"]
        directory = settings.results_dir / job
        directory.mkdir()
        doc = {
            "schemaVersion": 1,
            "jobId": job,
            "kind": "sync",
            "terminalStatus": "succeeded",
            "finishedAt": "2026-12-10T00:00:00Z",
            "buildJobId": build["id"],
            "sync": {
                "kind": "locations",
                "locations": [
                    {
                        "path": "main.tex",
                        "position": {"line": 2, "character": 0},
                        "diskHash": ready_hash,
                    },
                    {
                        "path": "outside.sty",
                        "position": {"line": 1, "character": 0},
                        "diskHash": "1" * 64,
                    },
                ],
            },
        }
        raw = json.dumps(doc).encode()
        (directory / "result.json").write_bytes(raw)
        (directory / "complete").write_text(sha(raw))

    ready_hash = sha((Path(settings.workspace_dir) / "thesis" / "main.tex").read_bytes())
    thread = threading.Thread(target=answer)
    thread.start()
    r = client.post(
        sync_url,
        json={"direction": "inverse", "page": 1, "x": 100, "y": 700},
        headers=bearer(admin_token),
    )
    thread.join()
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["kind"] == "locations" and body["artifactId"] == build["artifactId"]
    assert body["locations"] == [
        {"path": "main.tex", "position": {"line": 2, "character": 0}, "diskHash": ready_hash}
    ]


def test_sync_timeout(client, admin_token, pid, fake, settings) -> None:
    build = run_fake_build(client, admin_token, pid, fake)
    client.app.state.container.builds._sync_timeout = 0.3  # noqa: SLF001
    r = client.post(
        url(pid, f"/artifacts/{build['artifactId']}/sync"),
        json={"direction": "inverse", "page": 1, "x": 1, "y": 1},
        headers=bearer(admin_token),
    )
    assert_problem(r, 503, "SYNC_TIMEOUT")
    jobs = [d for d in settings.requests_dir.iterdir() if (d / "cancel.json").exists()]
    assert len(jobs) == 1


# --- auto build ------------------------------------------------------------------------------


def test_auto_build_debounce_and_coalescing(client, admin_token, pid) -> None:
    r = client.patch(
        url(pid, "/settings"),
        json={"autoBuild": True, "debounceMs": 300},
        headers=bearer(admin_token),
    )
    assert r.status_code == 200
    bus = client.app.state.container.bus
    for i in range(5):
        bus.publish(
            pid, "document.changed", {"path": "main.tex", "diskHash": str(i), "origin": "ui"}
        )
        time.sleep(0.05)
    time.sleep(0.1)
    assert client.get(url(pid, "/builds"), headers=bearer(admin_token)).json()["items"] == []
    items = wait_for(
        lambda: client.get(url(pid, "/builds"), headers=bearer(admin_token)).json()["items"],
        timeout=3,
    )
    time.sleep(0.5)
    items = client.get(url(pid, "/builds"), headers=bearer(admin_token)).json()["items"]
    assert len(items) == 1 and items[0]["trigger"] == "auto" and items[0]["status"] == "queued"
    # more saves coalesce into the pending auto build
    bus.publish(
        pid, "document.changed", {"path": "main.tex", "diskHash": "x", "origin": "external"}
    )
    time.sleep(0.6)
    assert len(client.get(url(pid, "/builds"), headers=bearer(admin_token)).json()["items"]) == 1
    # a manual request takes over the queued auto build (keeps its place in the queue)
    manual = start(client, admin_token, pid).json()
    assert manual["id"] == items[0]["id"] and manual["trigger"] == "cli"


def test_auto_build_requires_setting_and_trust(client, admin_token, workspace) -> None:
    pid = setup_project(
        client,
        admin_token,
        workspace,
        "thesis",
        trusted=False,
        settings={"rootTex": "main.tex", "autoBuild": True, "debounceMs": 300},
    )
    bus = client.app.state.container.bus
    bus.publish(pid, "document.changed", {"path": "main.tex", "diskHash": "a", "origin": "ui"})
    other = setup_project(
        client, admin_token, workspace, "broken", name="b", settings={"debounceMs": 300}
    )
    bus.publish(other, "document.changed", {"path": "main.tex", "diskHash": "a", "origin": "ui"})
    time.sleep(0.8)
    for p in (pid, other):
        assert client.get(url(p, "/builds"), headers=bearer(admin_token)).json()["items"] == []


def test_list_pagination(client, admin_token, pid) -> None:
    created = []
    for _ in range(3):
        b = start(client, admin_token, pid).json()["id"]
        client.post(url(pid, f"/builds/{b}/cancel"), headers=bearer(admin_token))
        created.append(b)
    page = client.get(url(pid, "/builds?limit=2"), headers=bearer(admin_token)).json()
    assert [b["id"] for b in page["items"]] == created[::-1][:2] and page["nextCursor"]
    rest = client.get(
        url(pid, f"/builds?limit=2&cursor={page['nextCursor']}"), headers=bearer(admin_token)
    ).json()
    assert [b["id"] for b in rest["items"]] == [created[0]] and rest["nextCursor"] is None
    assert_problem(client.get(url(pid, "/builds?cursor=%%%"), headers=bearer(admin_token)), 422)


def test_doctor_reports_worker_and_toolchain(client, admin_token, fake) -> None:
    fake.heartbeat()
    checks = {
        c["name"]: c
        for c in client.get("/api/v1/doctor", headers=bearer(admin_token)).json()["checks"]
    }
    assert checks["worker"]["status"] == "ok"
    assert "latexmk=4.86" in checks["toolchain"]["detail"]
    fake.heartbeat(age=60)
    checks = {
        c["name"]: c
        for c in client.get("/api/v1/doctor", headers=bearer(admin_token)).json()["checks"]
    }
    assert checks["worker"]["status"] == "warn" and "stale" in checks["worker"]["detail"]


def test_snapshot_waits_for_project_lock(client, admin_token, pid, fake) -> None:
    locks = client.app.state.container.project_locks
    fake.heartbeat()
    with locks.hold(pid):  # a document save in progress
        build_id = start(client, admin_token, pid).json()["id"]
        wait_status(client, admin_token, pid, build_id, "preparing")
        time.sleep(0.2)
        assert build_of(client, admin_token, pid, build_id)["status"] == "preparing"
    wait_status(client, admin_token, pid, build_id, "running")


def test_publish_sync_with_rehydration_ships_the_cached_files(tmp_path: Path) -> None:
    import hashlib

    from latexws_contracts import spool

    from latex_api.domain.builds import Snapshot, SnapshotFile, SyncRehydration
    from latex_api.infrastructure.artifacts import LocalArtifactStore
    from latex_api.infrastructure.spool import FileSpoolGateway
    from latex_api.infrastructure.spool_snapshot import ProjectScanner

    store = LocalArtifactStore(tmp_path / "artifacts")
    pdf_key, sx_key = store.pdf_key("a1"), store.synctex_key("a1")
    for key, data in ((pdf_key, b"%PDF-1.5 body"), (sx_key, b"\x1f\x8bsynctex")):
        target = store.path_for(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    requests = tmp_path / "requests"
    requests.mkdir()
    gateway = FileSpoolGateway(
        requests_dir=requests,
        results_dir=tmp_path / "results",
        store=store,
        scanner=ProjectScanner(tmp_path / "ws"),
    )
    manifest = Snapshot((SnapshotFile("sub/main.tex", "ab" * 32, 12),))
    sync = {"direction": "inverse", "page": 1, "x": 1.0, "y": 2.0}
    plain, rich = "11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"
    gateway.publish_sync(job_id=plain, project_id="p", build_job_id="b1", sync=sync)
    gateway.publish_sync(
        job_id=rich,
        project_id="p",
        build_job_id="b1",
        sync=sync,
        rehydrate=SyncRehydration("sub/main.tex", pdf_key, sx_key, manifest),
    )
    assert not (requests / plain / spool.REHYDRATE_DIR).exists()
    ready = spool.ReadyManifest.model_validate_json((requests / rich / "ready.json").read_bytes())
    block = ready.rehydrate
    assert block is not None and block.root_tex == "sub/main.tex"
    assert [f.path for f in block.files] == ["sub/main.tex"]
    assert block.pdf.path == "main.pdf" and block.synctex.path == "main.synctex.gz"
    for entry in (block.pdf, block.synctex):
        data = (requests / rich / spool.REHYDRATE_DIR / entry.path).read_bytes()
        assert entry.size == len(data) and entry.sha256 == hashlib.sha256(data).hexdigest()
