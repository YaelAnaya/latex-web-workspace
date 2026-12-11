"""End-to-end builds and SyncTeX against the real worker and TeX Live (skipped without TeX)."""

from __future__ import annotations

import shutil
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from api_helpers import bearer
from builds_helpers import FIXTURES, HAVE_TEX, RealWorker, setup_project, sha, wait_for
from fastapi.testclient import TestClient

from latex_api.config import Settings

pytestmark = pytest.mark.skipif(
    not HAVE_TEX, reason="latexmk/synctex not found: real TeX Live is required"
)


@pytest.fixture
def settings(settings: Settings) -> Settings:
    return settings.model_copy(update={"build_poll_interval": 0.05})


@pytest.fixture
def worker(settings: Settings, tmp_path: Path) -> Iterator[RealWorker]:
    settings.requests_dir.mkdir(parents=True, exist_ok=True)
    real = RealWorker(settings.requests_dir, settings.results_dir, tmp_path / "jobs")
    real.start()
    try:
        yield real
    finally:
        real.stop()


def url(pid: str, suffix: str = "") -> str:
    return f"/api/v1/projects/{pid}{suffix}"


def build(client: TestClient, token: str, pid: str) -> dict[str, Any]:
    r = client.post(url(pid, "/builds"), json={}, headers=bearer(token))
    assert r.status_code == 202, r.text
    build_id = r.json()["id"]

    def done() -> dict[str, Any] | None:
        b = client.get(url(pid, f"/builds/{build_id}"), headers=bearer(token)).json()
        return b if b["status"] in ("succeeded", "failed", "canceled", "interrupted") else None

    return wait_for(done, timeout=180, interval=0.1)


def test_thesis_build_and_synctex_roundtrip(
    client: TestClient, admin_token: str, workspace: Path, worker: RealWorker
) -> None:
    pid = setup_project(client, admin_token, workspace, "thesis", settings={"rootTex": "main.tex"})
    result = build(client, admin_token, pid)
    assert result["status"] == "succeeded", result
    artifact_id = result["artifactId"]
    pdf = client.get(url(pid, f"/artifacts/{artifact_id}/pdf"), headers=bearer(admin_token))
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF-")
    latest = client.get(url(pid, "/artifacts/latest"), headers=bearer(admin_token)).json()
    assert latest["artifact"]["hasSynctex"] is True and latest["stale"] is False
    logs = client.get(url(pid, f"/builds/{result['id']}/logs"), headers=bearer(admin_token)).json()
    assert logs["size"] > 0 and logs["text"] and logs["eof"] is (logs["nextOffset"] == logs["size"])

    intro = workspace / "thesis" / "chapters" / "intro.tex"
    disk = sha(intro.read_bytes())
    sync_url = url(pid, f"/artifacts/{artifact_id}/sync")
    forward = {
        "direction": "forward",
        "path": "chapters/intro.tex",
        "position": {"line": 5, "character": 0},
        "diskHash": disk,
    }
    r = client.post(sync_url, json=forward, headers=bearer(admin_token))
    assert r.status_code == 200, r.text
    boxes = r.json()["boxes"]
    assert r.json()["kind"] == "boxes" and boxes
    box = boxes[0]
    assert box["page"] >= 1 and box["width"] > 0

    inverse = {
        "direction": "inverse",
        "page": box["page"],
        "x": box["x"] + min(box["width"], 50) / 2,
        "y": box["y"] + box["height"] / 2,
    }
    r = client.post(sync_url, json=inverse, headers=bearer(admin_token))
    assert r.status_code == 200, r.text
    locations = r.json()["locations"]
    assert locations, r.json()
    top = locations[0]
    assert top["path"] == "chapters/intro.tex" and top["diskHash"] == disk
    assert abs(top["position"]["line"] - 5) <= 2

    forward["diskHash"] = "0" * 64
    r = client.post(sync_url, json=forward, headers=bearer(admin_token))
    assert r.status_code == 409 and r.json()["code"] == "SYNC_STALE"

    # a later failing build keeps the previous PDF and reports located diagnostics
    shutil.copy(FIXTURES / "broken" / "main.tex", workspace / "thesis" / "main.tex")
    failed = build(client, admin_token, pid)
    assert failed["status"] == "failed" and failed["errorCode"] == "BUILD_FAILED"
    latest = client.get(url(pid, "/artifacts/latest"), headers=bearer(admin_token)).json()
    assert latest["artifact"]["id"] == artifact_id and latest["stale"] is True
    diags = client.get(url(pid, "/diagnostics"), headers=bearer(admin_token)).json()
    assert diags["buildId"] == failed["id"]
    errors = [d for d in diags["items"] if d["severity"] == "error"]
    assert any(d["path"] == "main.tex" and d["range"] for d in errors), diags
    # the old artifact still serves sync (its scratch is retained by the worker)
    r = client.post(sync_url, json={**forward, "diskHash": disk}, headers=bearer(admin_token))
    assert r.status_code == 200, r.text
    retained = r.json()["boxes"]

    # ... and once the scratch is gone too, the API ships the cached PDF + SyncTeX (ADR-0004)
    shutil.rmtree(worker.jobs / result["id"])
    assert not (worker.jobs / result["id"]).exists()
    r = client.post(sync_url, json={**forward, "diskHash": disk}, headers=bearer(admin_token))
    assert r.status_code == 200, r.text
    assert r.json()["boxes"] == retained
    r = client.post(sync_url, json=inverse, headers=bearer(admin_token))
    assert r.status_code == 200 and r.json()["locations"], r.text
    assert r.json()["locations"][0]["path"] == "chapters/intro.tex"
    assert not (worker.jobs / result["id"]).exists()  # nothing was resurrected
    assert not list((worker.jobs / "_rehydrate").glob("*"))


def test_cancel_running_build_stops_tex(
    client: TestClient, admin_token: str, workspace: Path, worker: RealWorker
) -> None:
    root = workspace / "loop"
    root.mkdir()
    (root / "main.tex").write_text(
        "\\documentclass{article}\n\\begin{document}\n\\def\\x{\\x}\\x\n\\end{document}\n"
    )
    r = client.post(
        "/api/v1/projects", json={"rootRelativePath": "loop"}, headers=bearer(admin_token)
    )
    pid = r.json()["id"]
    client.put(url(pid, "/trust"), json={"trusted": True}, headers=bearer(admin_token))
    build_id = client.post(url(pid, "/builds"), json={}, headers=bearer(admin_token)).json()["id"]

    def status() -> str:
        return client.get(url(pid, f"/builds/{build_id}"), headers=bearer(admin_token)).json()[
            "status"
        ]

    wait_for(lambda: status() == "running", timeout=30)
    wait_for(lambda: (Path(worker.results) / build_id / "build.log").exists(), timeout=30)
    r = client.post(url(pid, f"/builds/{build_id}/cancel"), headers=bearer(admin_token))
    assert r.json()["status"] == "canceling"
    wait_for(lambda: status() == "canceled", timeout=30, interval=0.1)
