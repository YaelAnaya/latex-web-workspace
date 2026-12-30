"""ADR-0014: temporary PDFs of library references."""

from __future__ import annotations

from datetime import timedelta
from pathlib import Path

import pytest
from api_helpers import CLI, assert_problem, mcp
from fastapi.testclient import TestClient

from latex_api.main import create_app

JSON = {**CLI, "Content-Type": "application/json"}
LIB = "/api/v1/library"
PDF = b"%PDF-1.7\n" + b"x" * 200 + b"\n%%EOF"


@pytest.fixture
def settings(settings):
    return settings.model_copy(update={"watcher_enabled": False, "max_asset_bytes": 4096})


@pytest.fixture
def folder(settings) -> Path:
    return settings.reference_files_path


def _create(client, key: str = "knuth1984") -> str:
    bibtex = f"@book{{{key}, title = {{T {key}}}, year = 1984}}"
    r = client.post(f"{LIB}/references", json={"bibtex": bibtex}, headers=JSON)
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _put(client, rid: str, data: bytes = PDF, name: str = "paper.pdf", headers=CLI):
    files = {"file": (name, data, "application/pdf")}
    return client.put(f"{LIB}/references/{rid}/file", files=files, headers=headers)


def _file(client, rid: str):
    return client.get(f"{LIB}/references/{rid}", headers=CLI).json()["file"]


def _advance(client, monkeypatch, days: float) -> None:
    service = client.app.state.container.reference_files
    now = service._clock.now() + timedelta(days=days)
    clock = type("Clock", (), {"now": lambda self: now})()
    monkeypatch.setattr(service, "_clock", clock)


def test_save_open_replace_and_delete(client, folder: Path, settings) -> None:
    rid = _create(client)
    assert _file(client, rid) is None
    r = _put(client, rid)
    assert r.status_code == 200, r.text
    assert r.json()["file"]["originalName"] == "paper.pdf"
    assert r.json()["file"]["sizeBytes"] == len(PDF)
    assert [p.name for p in folder.iterdir()] == [f"{rid}.pdf"]
    assert not folder.is_relative_to(settings.state_dir)  # database backups never carry it

    got = client.get(f"{LIB}/references/{rid}/file", headers=CLI)
    assert got.content == PDF and got.headers["content-type"] == "application/pdf"
    assert got.headers["content-disposition"].startswith('inline; filename="knuth1984.pdf"')
    part = client.get(f"{LIB}/references/{rid}/file", headers={**CLI, "Range": "bytes=0-4"})
    assert (part.status_code, part.content) == (206, b"%PDF-")

    # Editing the BibTeX, key included, keeps the PDF.
    bibtex = "@book{renamed, title = {Other}}"
    client.put(f"{LIB}/references/{rid}", json={"bibtex": bibtex}, headers=JSON)
    got = client.get(f"{LIB}/references/{rid}/file", headers=CLI)
    assert 'filename="renamed.pdf"' in got.headers["content-disposition"]

    assert _put(client, rid, PDF + b"2", "v2.pdf").json()["file"]["originalName"] == "v2.pdf"
    assert len(list(folder.iterdir())) == 1

    for _ in range(2):  # idempotent
        assert client.delete(f"{LIB}/references/{rid}/file", headers=JSON).status_code == 204
    assert _file(client, rid) is None and list(folder.iterdir()) == []
    r = client.get(f"{LIB}/references/{rid}/file", headers=CLI)
    assert_problem(r, 404, "REFERENCE_FILE_NOT_FOUND")


def test_refused_uploads_leave_nothing(client, folder: Path) -> None:
    rid = _create(client)
    assert_problem(_put(client, rid, b"<html>sign in</html>"), 422, "REFERENCE_FILE_NOT_PDF")
    assert_problem(_put(client, rid, b""), 422, "REFERENCE_FILE_NOT_PDF")
    assert_problem(_put(client, rid, PDF + b"x" * 5000), 413, "REFERENCE_FILE_TOO_LARGE")
    assert_problem(_put(client, rid, headers=mcp()), 403, "HUMAN_REQUIRED")
    missing = "00000000-0000-4000-8000-000000000000"
    assert_problem(_put(client, missing), 404, "REFERENCE_NOT_FOUND")
    assert _file(client, rid) is None
    assert not folder.exists() or list(folder.iterdir()) == []


def test_deleting_the_reference_or_everything(client, folder: Path) -> None:
    first, second = _create(client, "a1"), _create(client, "b2")
    _put(client, first)
    _put(client, second)
    assert client.delete(f"{LIB}/references/{first}", headers=JSON).status_code == 204
    assert [p.name for p in folder.iterdir()] == [f"{second}.pdf"]
    assert_problem(client.delete(f"{LIB}/files", headers={**JSON, **mcp()}), 403, "HUMAN_REQUIRED")
    assert client.delete(f"{LIB}/files", headers=JSON).status_code == 204
    assert list(folder.iterdir()) == [] and _file(client, second) is None


def test_expiry_counts_from_the_last_opening(client, folder: Path, monkeypatch) -> None:
    sweep = client.app.state.container.reference_files.sweep
    read, unread = _create(client, "read"), _create(client, "unread")
    _put(client, read)
    _put(client, unread)
    _advance(client, monkeypatch, 20)
    assert client.get(f"{LIB}/references/{read}/file", headers=CLI).status_code == 200
    assert sweep() == 0
    _advance(client, monkeypatch, 11)
    assert sweep() == 1
    assert [p.name for p in folder.iterdir()] == [f"{read}.pdf"]
    assert _file(client, unread) is None and _file(client, read) is not None


def test_lost_and_orphan_files(client, settings, folder: Path) -> None:
    lost, swept = _create(client, "lost"), _create(client, "swept")
    for rid in (lost, swept):
        _put(client, rid)
        (folder / f"{rid}.pdf").unlink()
    r = client.get(f"{LIB}/references/{lost}/file", headers=CLI)
    assert_problem(r, 404, "REFERENCE_FILE_NOT_FOUND")
    assert _file(client, lost) is None
    (folder / "00000000-0000-4000-8000-000000000000.pdf").write_bytes(PDF)
    (folder / "notes.txt").write_text("not ours")
    client.app.state.container.reference_files.sweep()
    assert _file(client, swept) is None
    assert [p.name for p in folder.iterdir()] == ["notes.txt"]


def test_the_startup_sweep_runs(settings, folder: Path) -> None:
    folder.mkdir(parents=True)
    orphan = folder / "00000000-0000-4000-8000-000000000000.pdf"
    orphan.write_bytes(PDF)
    with TestClient(create_app(settings)) as c:
        for _ in range(100):
            if not orphan.exists():
                break
            c.get("/api/v1/health", headers=CLI)
    assert not orphan.exists()
