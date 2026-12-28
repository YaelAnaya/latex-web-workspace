"""M6-01: bibliography index of saved ``.bib`` files (FR-11)."""

from __future__ import annotations

import os
import uuid
from pathlib import Path

import pytest
from api_helpers import CLI, assert_problem, mcp
from files_helpers import purl, register_thesis


@pytest.fixture
def settings(settings):
    return settings.model_copy(update={"watcher_enabled": False})


@pytest.fixture
def thesis(client, projects_root: Path) -> dict:
    return register_thesis(client, projects_root)


@pytest.fixture
def root(projects_root: Path, thesis) -> Path:
    return projects_root / "thesis"


def index(client, pid: str, headers: dict[str, str], **params):
    return client.get(purl(pid, "bibliography"), params=params, headers=headers)


def test_thesis_fixture_index(client, thesis, root: Path) -> None:
    r = index(client, thesis["id"], CLI)
    assert r.status_code == 200, r.text
    body = r.json()
    assert [e["key"] for e in body["entries"]] == ["doe2020", "knuth1984", "lamport1994"]
    assert body["warnings"] == [] and body["total"] == 3 and body["nextCursor"] is None
    assert [(f["path"], f["entryCount"]) for f in body["files"]] == [("refs.bib", 3)]
    by_key = {e["key"]: e for e in body["entries"]}
    doe = by_key["doe2020"]
    assert doe["type"] == "article" and doe["year"] == "2020" and doe["path"] == "refs.bib"
    assert doe["author"] == "Jane Doe and Juan Pérez"
    assert by_key["knuth1984"]["title"] == "The \\TeXbook"  # braces removed
    text = (root / "refs.bib").read_text(encoding="utf-8")
    for e in body["entries"]:
        assert text[e["range"]["start"] : e["range"]["end"]].startswith(
            f"@{e['type']}{{{e['key']},"
        )
        assert text[e["keyRange"]["start"] : e["keyRange"]["end"]] == e["key"]
    # Comments and the unknown field are untouched: indexing never rewrites the file.
    assert "x-custom" in text and text.startswith("% Fixture bibliography")
    assert body["files"][0]["diskHash"] == __import__("hashlib").sha256(text.encode()).hexdigest()


def test_query_and_pagination(client, thesis) -> None:
    h = CLI
    pid = thesis["id"]
    r = index(client, pid, h, query="LAMPORT latex")
    assert [e["key"] for e in r.json()["entries"]] == ["lamport1994"]
    assert index(client, pid, h, query="2020").json()["entries"][0]["key"] == "doe2020"
    assert index(client, pid, h, query="pérez").json()["total"] == 1
    assert index(client, pid, h, query="nothing-matches").json()["entries"] == []
    first = index(client, pid, h, limit=2).json()
    assert [e["key"] for e in first["entries"]] == ["doe2020", "knuth1984"]
    assert first["total"] == 3 and first["nextCursor"]
    second = index(client, pid, h, limit=2, cursor=first["nextCursor"]).json()
    assert [e["key"] for e in second["entries"]] == ["lamport1994"]
    assert second["nextCursor"] is None
    assert_problem(index(client, pid, h, cursor="not-a-cursor!"), 422, "CURSOR_INVALID")
    assert index(client, pid, h, limit=0).status_code == 422


def test_duplicate_keys_across_files(client, thesis, root: Path) -> None:
    (root / "chapters" / "extra.bib").write_text(
        "@article{KNUTH1984, title={Other}}\n"
        "@misc{newkey, title={New}}\n"
        "@misc{newkey, title={Again}}\n",
        encoding="utf-8",
    )
    body = index(client, thesis["id"], CLI).json()
    assert body["total"] == 6
    dups = [w for w in body["warnings"] if w["kind"] == "duplicate-key"]
    assert sorted((w["path"], w["key"]) for w in dups) == [
        ("chapters/extra.bib", "newkey"),  # second occurrence in the same file
        ("refs.bib", "knuth1984"),  # chapters/extra.bib sorts first and defines KNUTH1984
    ]
    cross = next(w for w in dups if w["key"] == "knuth1984")
    assert "chapters/extra.bib" in cross["message"]
    assert cross["range"] is not None
    assert [f["path"] for f in body["files"]] == ["chapters/extra.bib", "refs.bib"]


def test_malformed_entries_warn_and_continue(client, thesis, root: Path) -> None:
    (root / "bad.bib").write_text(
        "@article{ok1, title={Fine}}\n@article{broken,\n  title = {A}\n  year = {2000}\n}\n"
        "@article{ok2, title={Also fine}}\n",
        encoding="utf-8",
    )
    body = index(client, thesis["id"], CLI).json()
    keys = {e["key"] for e in body["entries"]}
    assert {"ok1", "ok2"} <= keys and "broken" not in keys
    (warning,) = body["warnings"]
    assert warning["kind"] == "malformed" and warning["reason"] == "expected-comma"
    assert warning["path"] == "bad.bib" and warning["line"] == 4
    text = (root / "bad.bib").read_text(encoding="utf-8")
    assert text[warning["range"]["start"]] == "y"


def test_unreadable_and_unsafe_files(client, thesis, root: Path, tmp_path) -> None:
    (root / "latin1.bib").write_bytes(b"@misc{x, title={caf\xe9}}")
    outside = tmp_path / "outside.bib"
    outside.write_text("@misc{secret, title={nope}}", encoding="utf-8")
    os.symlink(outside, root / "link.bib")
    (tmp_path / "elsewhere").mkdir()
    (tmp_path / "elsewhere" / "deep.bib").write_text("@misc{deep, title={x}}", encoding="utf-8")
    os.symlink(tmp_path / "elsewhere", root / "linkdir")
    (root / ".git").mkdir()
    (root / ".git" / "hidden.bib").write_text("@misc{hidden, title={x}}", encoding="utf-8")
    body = index(client, thesis["id"], CLI).json()
    assert {e["key"] for e in body["entries"]} == {"doe2020", "knuth1984", "lamport1994"}
    (warning,) = body["warnings"]
    assert warning["kind"] == "unreadable" and warning["reason"] == "NOT_UTF8"
    assert warning["path"] == "latin1.bib"
    assert "latin1.bib" in [f["path"] for f in body["files"]]


def test_offsets_match_editor_text_for_bom_and_crlf(client, thesis, root: Path) -> None:
    raw = "﻿@misc{a,\r\n  title = {T}\r\n}\r\n@misc{b, title={\U0001f600}}\r\n"
    (root / "crlf.bib").write_bytes(raw.encode("utf-8"))
    body = index(client, thesis["id"], CLI, query="misc").json()
    editor_text = raw[1:].replace("\r\n", "\n")
    utf16 = editor_text.encode("utf-16-le")

    def at(start: int, end: int) -> str:
        return utf16[start * 2 : end * 2].decode("utf-16-le")

    entries = {e["key"]: e for e in body["entries"]}
    assert (
        at(entries["a"]["range"]["start"], entries["a"]["range"]["end"])
        == "@misc{a,\n  title = {T}\n}"
    )
    assert at(entries["b"]["range"]["start"], entries["b"]["range"]["end"]).endswith(
        "{\U0001f600}}"
    )


def test_cache_by_file_hash(client, thesis, root: Path) -> None:
    service = client.app.state.container.bibliography
    calls: list[int] = []
    real = service._parse

    def counting(text: str):
        calls.append(1)
        return real(text)

    service._parse = counting
    h, pid = CLI, thesis["id"]
    index(client, pid, h)
    index(client, pid, h)
    assert len(calls) == 1  # unchanged bytes are never parsed twice
    (root / "refs.bib").write_text("@misc{changed, title={x}}", encoding="utf-8")
    body = index(client, pid, h).json()
    assert len(calls) == 2 and [e["key"] for e in body["entries"]] == ["changed"]


def test_mcp_read_and_unknown_project(client, thesis) -> None:
    pid = thesis["id"]
    r = index(client, pid, mcp())  # read-only agents may read the index
    assert r.status_code == 200 and r.json()["total"] == 3
    assert index(client, pid, {}).status_code == 200  # no identity headers: same-machine caller
    assert_problem(index(client, str(uuid.uuid4()), CLI), 404, "PROJECT_NOT_FOUND")


def test_project_without_bib_files(client, project) -> None:
    body = index(client, project["id"], CLI).json()
    assert body == {"entries": [], "warnings": [], "files": [], "total": 0, "nextCursor": None}
