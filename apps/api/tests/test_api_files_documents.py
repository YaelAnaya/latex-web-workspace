"""M2-02: lazy tree, documents with ETag/CAS, EOL/BOM/encoding, file operations, assets,
path safety on every endpoint."""

from __future__ import annotations

import os
from pathlib import Path

import pytest
from api_helpers import CLI, WEB, assert_problem, mcp
from fastapi.testclient import TestClient
from files_helpers import bus_events, get_doc, purl, put_doc, register_thesis, sha

from latex_api.main import create_app


@pytest.fixture
def settings(settings):
    return settings.model_copy(update={"watcher_enabled": False})


@pytest.fixture
def thesis(client, projects_root: Path) -> dict:
    return register_thesis(client, projects_root)


@pytest.fixture
def root(projects_root: Path, thesis) -> Path:
    return projects_root / "thesis"


@pytest.fixture
def cli() -> dict[str, str]:
    return dict(CLI)


def delete_(client, url, **kwargs):
    """DELETE carries no body, but every mutation must still declare ``application/json``."""
    headers = {**kwargs.pop("headers", {}), "Content-Type": "application/json"}
    return client.delete(url, headers=headers, **kwargs)


def _dir(path: str) -> dict:
    """Multipart parts that create a directory (mutations never use form-urlencoded)."""
    return {"path": (None, path), "kind": (None, "directory")}


# --- tree ----------------------------------------------------------------------------------


def test_tree_dirs_first_natural_order_hidden_entries(client, thesis, root) -> None:
    for name in ("ch10.tex", "ch2.tex", "Ch1.tex", "fig.png", "main.aux", "notes"):
        (root / name).write_bytes(b"\x89PNG" if name.endswith(".png") else b"x")
    (root / "b").mkdir()
    (root / "A").mkdir()
    (root / ".git").mkdir()
    (root / ".latexws").mkdir()
    (root / ".~lws-0123456789abcdef.tmp").write_bytes(b"temp")
    os.symlink(root / "main.tex", root / "link.tex")
    r = client.get(purl(thesis["id"], "files"), headers=CLI)
    assert r.status_code == 200, r.text
    body = r.json()
    names = [i["name"] for i in body["items"]]
    assert names == [
        "A", "b", "chapters",
        "Ch1.tex", "ch2.tex", "ch10.tex", "fig.png", "main.tex", "notes", "refs.bib",
    ]  # fmt: skip
    items = {i["name"]: i for i in body["items"]}
    assert items["chapters"]["kind"] == "dir" and items["chapters"]["size"] is None
    assert items["fig.png"]["kind"] == "asset" and items["fig.png"]["textual"] is False
    assert items["main.tex"]["kind"] == "file" and items["main.tex"]["textual"] is True
    assert items["notes"]["textual"] is True  # sniffed
    assert body["parent"] == "" and body["nextCursor"] is None

    with_aux = client.get(
        purl(thesis["id"], "files"), params={"includeAux": "true"}, headers=CLI
    ).json()
    assert "main.aux" in [i["name"] for i in with_aux["items"]]

    sub = client.get(purl(thesis["id"], "files"), params={"parent": "chapters"}, headers=CLI).json()
    assert [i["path"] for i in sub["items"]] == ["chapters/intro.tex", "chapters/method.tex"]


def test_tree_pagination_cursor(client, thesis, root) -> None:
    for i in range(1, 8):
        (root / f"s{i}.tex").write_text("x")
    seen: list[str] = []
    cursor = None
    while True:
        params = {"limit": 3} | ({"cursor": cursor} if cursor else {})
        body = client.get(purl(thesis["id"], "files"), params=params, headers=CLI).json()
        seen += [i["name"] for i in body["items"]]
        cursor = body["nextCursor"]
        if cursor is None:
            break
    assert seen[0] == "chapters" and len(seen) == len(set(seen)) == 10
    bad = client.get(purl(thesis["id"], "files"), params={"cursor": "!!"}, headers=CLI)
    assert_problem(bad, 422, "CURSOR_INVALID")


def test_tree_missing_parent_and_file_parent(client, thesis) -> None:
    h = CLI
    assert_problem(
        client.get(purl(thesis["id"], "files"), params={"parent": "nope"}, headers=h),
        404,
        "PATH_NOT_FOUND",
    )
    r = client.get(purl(thesis["id"], "files"), params={"parent": "main.tex"}, headers=h)
    assert_problem(r, 422, "PATH_NOT_DIRECTORY")


# --- documents ----------------------------------------------------------------------------


def test_get_document_snapshot_etag_and_304(client, thesis, root) -> None:
    raw = (root / "main.tex").read_bytes()
    r = get_doc(client, thesis["id"], "main.tex", CLI)
    assert r.status_code == 200, r.text
    assert r.headers["etag"] == f'"{sha(raw)}"'
    assert r.json() == {
        "path": "main.tex",
        "text": raw.decode(),
        "diskHash": sha(raw),
        "eol": "LF",
        "bom": False,
    }
    again = get_doc(client, thesis["id"], "main.tex", CLI | {"If-None-Match": r.headers["etag"]})
    assert again.status_code == 304
    assert_problem(get_doc(client, thesis["id"], "nope.tex", CLI), 404)


def test_put_requires_precondition_and_detects_conflicts(client, cli, thesis, root) -> None:
    pid = thesis["id"]
    original = (root / "main.tex").read_bytes()
    assert_problem(put_doc(client, pid, "main.tex", "x", cli), 428, "PRECONDITION_REQUIRED")
    stale = put_doc(client, pid, "main.tex", "x", cli, if_match="0" * 64)
    body = assert_problem(stale, 412, "PRECONDITION_FAILED")
    assert body["currentHash"] == sha(original)
    bad = client.put(
        purl(pid, "document"),
        json={"path": "main.tex", "text": "x"},
        headers=cli | {"If-Match": 'W/"abc"'},
    )
    assert_problem(bad, 422, "PRECONDITION_INVALID")
    both = client.put(
        purl(pid, "document"),
        json={"path": "main.tex", "text": "x"},
        headers=cli | {"If-Match": f'"{sha(original)}"', "If-None-Match": "*"},
    )
    assert_problem(both, 422, "PRECONDITION_INVALID")
    assert (root / "main.tex").read_bytes() == original

    ok = put_doc(client, pid, "main.tex", "hello\nworld\n", cli, if_match=sha(original))
    assert ok.status_code == 200, ok.text
    new = b"hello\nworld\n"
    assert (root / "main.tex").read_bytes() == new
    assert ok.json()["diskHash"] == sha(new) and ok.headers["etag"] == f'"{sha(new)}"'
    assert ok.json()["created"] is False
    # the old hash is now stale
    assert_problem(put_doc(client, pid, "main.tex", "again", cli, if_match=sha(original)), 412)
    # no temp files left behind
    assert not [p for p in os.listdir(root) if p.startswith(".~lws-")]
    events = [e for e in bus_events(client, pid) if e["type"] == "document.changed"]
    assert events[-1]["data"] == {"path": "main.tex", "diskHash": sha(new), "origin": "cli"}


def test_create_with_if_none_match(client, cli, thesis, root) -> None:
    pid = thesis["id"]
    r = put_doc(client, pid, "chapters/new.tex", "Néw\n", cli, create=True)
    assert r.status_code == 201, r.text
    assert (root / "chapters" / "new.tex").read_bytes() == "Néw\n".encode()
    assert r.json()["created"] is True and r.json()["eol"] == "LF"
    again = put_doc(client, pid, "chapters/new.tex", "other", cli, create=True)
    body = assert_problem(again, 412, "PRECONDITION_FAILED")
    assert body["currentHash"] == sha("Néw\n".encode())
    missing = put_doc(client, pid, "nodir/x.tex", "x", cli, create=True)
    assert_problem(missing, 404, "PARENT_NOT_FOUND")
    created = [e for e in bus_events(client, pid) if e["type"] == "file.created"]
    assert created[-1]["data"]["path"] == "chapters/new.tex"
    assert created[-1]["data"]["origin"] == "cli" and created[-1]["data"]["kind"] == "file"


def test_crlf_bom_unicode_round_trip_byte_exact(client, cli, thesis, root) -> None:
    pid = thesis["id"]
    text = "% Ünïcödé 😀 e\u0301\r\n\\section{Intro}\r\n\r\nΑλφα\r\n"
    raw = b"\xef\xbb\xbf" + text.encode("utf-8")
    (root / "crlf.tex").write_bytes(raw)
    snap = get_doc(client, pid, "crlf.tex", cli).json()
    assert snap["eol"] == "CRLF" and snap["bom"] is True
    assert snap["text"] == text.replace("\r\n", "\n") and "\r" not in snap["text"]
    assert snap["diskHash"] == sha(raw)
    # saving the unchanged buffer is byte-exact (and a no-op)
    same = put_doc(client, pid, "crlf.tex", snap["text"], cli, if_match=snap["diskHash"])
    assert same.status_code == 200 and same.json()["diskHash"] == sha(raw)
    assert (root / "crlf.tex").read_bytes() == raw
    # an edit keeps CRLF and the BOM
    edited = snap["text"] + "new line 🙂\n"
    r = put_doc(client, pid, "crlf.tex", edited, cli, if_match=snap["diskHash"])
    assert r.status_code == 200, r.text
    expected = b"\xef\xbb\xbf" + edited.replace("\n", "\r\n").encode("utf-8")
    assert (root / "crlf.tex").read_bytes() == expected
    assert r.json() | {"diskHash": None} == {
        "path": "crlf.tex",
        "diskHash": None,
        "eol": "CRLF",
        "bom": True,
        "created": False,
        "generation": None,
        "version": None,
    }
    # explicit conversion to LF without BOM
    r2 = put_doc(client, pid, "crlf.tex", edited, cli, if_match=sha(expected), eol="LF", bom=False)
    assert r2.status_code == 200
    assert (root / "crlf.tex").read_bytes() == edited.encode("utf-8")


def test_mixed_eol_requires_explicit_choice(client, cli, thesis, root) -> None:
    pid = thesis["id"]
    raw = b"a\r\nb\nc\rd\n"
    (root / "mixed.tex").write_bytes(raw)
    snap = get_doc(client, pid, "mixed.tex", cli).json()
    assert snap["eol"] == "MIXED" and snap["text"] == "a\nb\nc\nd\n"
    refused = put_doc(client, pid, "mixed.tex", snap["text"], cli, if_match=sha(raw))
    assert_problem(refused, 422, "EOL_CHOICE_REQUIRED")
    assert (root / "mixed.tex").read_bytes() == raw
    bad = put_doc(client, pid, "mixed.tex", "x", cli, if_match=sha(raw), eol="MIXED")
    assert_problem(bad, 422)
    ok = put_doc(client, pid, "mixed.tex", snap["text"], cli, if_match=sha(raw), eol="CRLF")
    assert ok.status_code == 200
    assert (root / "mixed.tex").read_bytes() == b"a\r\nb\r\nc\r\nd\r\n"


@pytest.mark.parametrize(
    "raw", [b"caf\xe9\n", b"\x89PNG\r\n\x1a\n\x00\x00", b"ok\x00binary", b"\xef\xbb\xbf\xff"]
)
def test_invalid_utf8_or_binary_refused_never_rewritten(client, cli, thesis, root, raw) -> None:
    pid = thesis["id"]
    (root / "legacy.tex").write_bytes(raw)
    assert_problem(get_doc(client, pid, "legacy.tex", cli), 422, "UNSUPPORTED_ENCODING")
    r = put_doc(client, pid, "legacy.tex", "replaced", cli, if_match=sha(raw))
    assert_problem(r, 422, "UNSUPPORTED_ENCODING")
    assert (root / "legacy.tex").read_bytes() == raw


def test_text_with_nul_rejected(client, cli, thesis) -> None:
    r = put_doc(client, thesis["id"], "nul.tex", "a\x00b", cli, create=True)
    assert_problem(r, 422, "TEXT_INVALID")


def test_document_size_limits(client, cli, thesis, root) -> None:
    pid = thesis["id"]
    big = b"%" * (5 * 1024 * 1024 + 1)
    (root / "big.tex").write_bytes(big)
    assert_problem(get_doc(client, pid, "big.tex", cli), 413, "FILE_TOO_LARGE")
    r = put_doc(client, pid, "big2.tex", "%" * (5 * 1024 * 1024 + 1), cli, create=True)
    assert_problem(r, 413, "FILE_TOO_LARGE")
    assert not (root / "big2.tex").exists()
    # a body above the global 1 MiB limit is accepted on this route
    ok = put_doc(client, pid, "big3.tex", "%" * (2 * 1024 * 1024), cli, create=True)
    assert ok.status_code == 201, ok.text


def test_document_writes_are_human_only(client, thesis, root) -> None:
    pid = thesis["id"]
    # agents (self-declared mcp) may read, never write
    assert get_doc(client, pid, "main.tex", mcp()).status_code == 200
    assert_problem(put_doc(client, pid, "x.tex", "x", mcp(), create=True), 403, "HUMAN_REQUIRED")
    disk = sha((root / "main.tex").read_bytes())
    assert_problem(
        put_doc(client, pid, "main.tex", "x", mcp(), if_match=disk), 403, "HUMAN_REQUIRED"
    )
    assert not (root / "x.tex").exists()
    # web and CLI clients may
    assert put_doc(client, pid, "x.tex", "x", WEB, create=True).status_code == 201
    assert put_doc(client, pid, "y.tex", "y", CLI, create=True).status_code == 201


def test_document_changed_origin_follows_the_declared_client(client, thesis, root) -> None:
    pid = thesis["id"]
    for name, headers, origin in (("ui.tex", WEB, "ui"), ("cli.tex", CLI, "cli")):
        assert put_doc(client, pid, name, "x\n", headers, create=True).status_code == 201
        assert put_doc(client, pid, name, "y\n", headers, if_match=sha(b"x\n")).status_code == 200
        events = [e["data"] for e in bus_events(client, pid) if e["type"] == "document.changed"]
        assert events[-1] == {"path": name, "diskHash": sha(b"y\n"), "origin": origin}
        created = [e["data"] for e in bus_events(client, pid) if e["type"] == "file.created"]
        assert created[-1]["path"] == name and created[-1]["origin"] == origin


# --- file operations -----------------------------------------------------------------------


def _manifest(client, pid, path, h) -> str:
    r = client.get(purl(pid, "files/manifest"), params={"path": path}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()["hash"]


def test_create_directory_never_overwrites(client, cli, thesis, root) -> None:
    pid = thesis["id"]
    r = client.post(purl(pid, "files"), files=_dir("figures"), headers=cli)
    assert r.status_code == 201, r.text
    assert r.json()["kind"] == "dir" and (root / "figures").is_dir()
    again = client.post(purl(pid, "files"), files=_dir("figures"), headers=cli)
    assert_problem(again, 409, "FILE_EXISTS")
    clash = client.post(purl(pid, "files"), files=_dir("main.tex"), headers=cli)
    assert_problem(clash, 409, "FILE_EXISTS")
    nested = client.post(purl(pid, "files"), files=_dir("x/y"), headers=cli)
    assert_problem(nested, 404, "PARENT_NOT_FOUND")


def test_rename_file_and_directory_preconditions(client, cli, thesis, root) -> None:
    pid = thesis["id"]
    main = (root / "main.tex").read_bytes()
    url = purl(pid, "files/rename")
    assert_problem(
        client.post(url, json={"from": "main.tex", "to": "thesis.tex"}, headers=cli),
        428,
        "PRECONDITION_REQUIRED",
    )
    wrong = client.post(
        url, json={"from": "main.tex", "to": "thesis.tex", "baseHash": "1" * 64}, headers=cli
    )
    assert assert_problem(wrong, 412)["currentHash"] == sha(main)
    exists = client.post(
        url, json={"from": "main.tex", "to": "refs.bib", "baseHash": sha(main)}, headers=cli
    )
    assert_problem(exists, 409, "FILE_EXISTS")
    ok = client.post(
        url, json={"from": "main.tex", "to": "thesis.tex", "baseHash": sha(main)}, headers=cli
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["path"] == "thesis.tex"
    assert (root / "thesis.tex").read_bytes() == main and not (root / "main.tex").exists()

    manifest = _manifest(client, pid, "chapters", cli)
    no_manifest = client.post(url, json={"from": "chapters", "to": "parts"}, headers=cli)
    assert_problem(no_manifest, 428)
    into_self = client.post(
        url, json={"from": "chapters", "to": "chapters/sub", "manifestHash": manifest}, headers=cli
    )
    assert_problem(into_self, 422, "RENAME_INTO_SELF")
    (root / "chapters" / "extra.tex").write_text("changed")
    stale = client.post(
        url, json={"from": "chapters", "to": "parts", "manifestHash": manifest}, headers=cli
    )
    assert assert_problem(stale, 412)["currentHash"] == _manifest(client, pid, "chapters", cli)
    fresh = _manifest(client, pid, "chapters", cli)
    moved = client.post(
        url, json={"from": "chapters", "to": "parts", "manifestHash": fresh}, headers=cli
    )
    assert moved.status_code == 200, moved.text
    assert (root / "parts" / "intro.tex").is_file() and not (root / "chapters").exists()
    renamed = [e["data"] for e in bus_events(client, pid) if e["type"] == "file.renamed"]
    assert renamed[0] | {"diskHash": None} == {
        "from": "main.tex", "to": "thesis.tex", "kind": "file", "diskHash": None, "origin": "cli"
    }  # fmt: skip
    assert renamed[1]["from"] == "chapters" and renamed[1]["kind"] == "dir"


def test_case_only_rename(client, cli, thesis, root) -> None:
    pid = thesis["id"]
    refs = (root / "refs.bib").read_bytes()
    r = client.post(
        purl(pid, "files/rename"),
        json={"from": "refs.bib", "to": "Refs.bib", "baseHash": sha(refs)},
        headers=cli,
    )
    assert r.status_code == 200, r.text
    assert "Refs.bib" in os.listdir(root)


def test_delete_file_and_directory(client, cli, thesis, root) -> None:
    pid = thesis["id"]
    url = purl(pid, "files")
    refs = (root / "refs.bib").read_bytes()
    assert_problem(
        delete_(client, url, params={"path": "refs.bib", "expectedHash": sha(refs)}, headers=cli),
        422,
        "CONFIRMATION_REQUIRED",
    )
    assert_problem(
        delete_(client, url, params={"path": "refs.bib", "confirm": "true"}, headers=cli), 428
    )
    wrong = delete_(
        client,
        url,
        params={"path": "refs.bib", "expectedHash": "2" * 64, "confirm": "true"},
        headers=cli,
    )
    assert assert_problem(wrong, 412)["currentHash"] == sha(refs)
    ok = delete_(
        client,
        url,
        params={"path": "refs.bib", "expectedHash": sha(refs), "confirm": "true"},
        headers=cli,
    )
    assert ok.status_code == 204 and not (root / "refs.bib").exists()
    # directory (with a nested hidden dir) needs its manifest hash
    (root / "chapters" / ".cache").mkdir()
    (root / "chapters" / ".cache" / "x").write_text("x")
    manifest = _manifest(client, pid, "chapters", cli)
    ok = delete_(
        client,
        url,
        params={"path": "chapters", "expectedHash": manifest, "confirm": "true"},
        headers=cli,
    )
    assert ok.status_code == 204 and not (root / "chapters").exists()
    missing = delete_(
        client,
        url,
        params={"path": "chapters", "expectedHash": manifest, "confirm": "true"},
        headers=cli,
    )
    assert_problem(missing, 404)
    deleted = [e["data"] for e in bus_events(client, pid) if e["type"] == "file.deleted"]
    assert deleted == [
        {"path": "refs.bib", "kind": "file", "origin": "cli"},
        {"path": "chapters", "kind": "dir", "origin": "cli"},
    ]


def test_delete_directory_does_not_follow_inner_symlinks(
    client, cli, thesis, root, tmp_path
) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep.txt").write_text("keep")
    os.symlink(outside, root / "chapters" / "escape")
    manifest = _manifest(client, thesis["id"], "chapters", cli)
    r = delete_(
        client,
        purl(thesis["id"], "files"),
        params={"path": "chapters", "expectedHash": manifest, "confirm": "true"},
        headers=cli,
    )
    assert r.status_code == 204
    assert (outside / "keep.txt").read_text() == "keep"


# --- assets ---------------------------------------------------------------------------------

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


def test_asset_upload_and_download(client, cli, thesis, root) -> None:
    pid = thesis["id"]
    up = client.post(
        purl(pid, "files"),
        data={"path": "fig.png", "kind": "asset"},
        files={"file": ("ignored.png", PNG, "image/png")},
        headers=cli,
    )
    assert up.status_code == 201, up.text
    assert up.json()["kind"] == "asset" and up.json()["size"] == len(PNG)
    assert (root / "fig.png").read_bytes() == PNG
    again = client.post(
        purl(pid, "files"),
        data={"path": "fig.png", "kind": "asset"},
        files={"file": ("x.png", b"other", "image/png")},
        headers=cli,
    )
    assert_problem(again, 409, "FILE_EXISTS")
    assert (root / "fig.png").read_bytes() == PNG

    r = client.get(purl(pid, "assets"), params={"path": "fig.png"}, headers=cli)
    assert r.status_code == 200 and r.content == PNG
    assert r.headers["content-type"] == "image/png"
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["content-disposition"].startswith("inline;")
    assert r.headers["etag"] == f'"{sha(PNG)}"'
    assert "sandbox" in r.headers["content-security-policy"]
    cached = client.get(
        purl(pid, "assets"),
        params={"path": "fig.png"},
        headers=cli | {"If-None-Match": r.headers["etag"]},
    )
    assert cached.status_code == 304

    (root / "evil.svg").write_text("<svg><script>alert(1)</script></svg>")
    svg = client.get(purl(pid, "assets"), params={"path": "evil.svg"}, headers=cli)
    assert svg.headers["content-type"] == "application/octet-stream"
    assert svg.headers["content-disposition"].startswith("attachment;")
    (root / "résumé.pdf").write_bytes(b"%PDF-1.4\n")
    pdf = client.get(purl(pid, "assets"), params={"path": "résumé.pdf"}, headers=cli)
    assert pdf.headers["content-type"] == "application/pdf"
    assert "filename*=UTF-8''r%C3%A9sum%C3%A9.pdf" in pdf.headers["content-disposition"]
    upload_events = [e["data"] for e in bus_events(client, pid) if e["type"] == "file.created"]
    assert upload_events[-1] == {
        "path": "fig.png", "kind": "asset", "diskHash": sha(PNG), "origin": "cli"
    }  # fmt: skip


@pytest.fixture
def small_limits_client(settings, projects_root):
    """An app configured (as an admin would) with 1 KiB source and asset limits."""
    small = settings.model_copy(update={"max_source_bytes": 1024, "max_asset_bytes": 1024})
    with TestClient(create_app(small)) as c:
        yield c


def test_configured_size_limits_are_enforced(small_limits_client, projects_root) -> None:
    client = small_limits_client
    pid = register_thesis(client, projects_root)["id"]
    root = projects_root / "thesis"
    assert put_doc(client, pid, "ok.tex", "%" * 1024, CLI, create=True).status_code == 201
    r = put_doc(client, pid, "big.tex", "%" * 1025, CLI, create=True)
    assert_problem(r, 413, "FILE_TOO_LARGE")
    assert not (root / "big.tex").exists()
    (root / "ext.tex").write_bytes(b"%" * 1025)
    assert_problem(get_doc(client, pid, "ext.tex", CLI), 413, "FILE_TOO_LARGE")

    def upload(name: str, size: int):
        return client.post(
            purl(pid, "files"),
            data={"path": name, "kind": "asset"},
            files={"file": (name, b"x" * size, "application/octet-stream")},
            headers=CLI,
        )

    assert upload("ok.bin", 1024).status_code == 201
    assert_problem(upload("big.bin", 1025), 413, "ASSET_TOO_LARGE")
    # far above the limit (plus the multipart allowance): refused by the route's body limit
    assert_problem(upload("huge.bin", 2 * 1024 * 1024), 413, "PAYLOAD_TOO_LARGE")
    assert not (root / "big.bin").exists() and not (root / "huge.bin").exists()
    assert not [p for p in os.listdir(root) if p.startswith(".~lws-")]


def test_asset_upload_limits(client, cli, thesis, root) -> None:
    pid = thesis["id"]
    # above the global 1 MiB body limit: allowed on the upload route
    big = os.urandom(2 * 1024 * 1024)
    r = client.post(
        purl(pid, "files"),
        data={"path": "big.bin", "kind": "asset"},
        files={"file": ("big.bin", big, "application/octet-stream")},
        headers=cli,
    )
    assert r.status_code == 201, r.text
    client.app.state.container.files._max_asset = 1024
    r = client.post(
        purl(pid, "files"),
        data={"path": "big2.bin", "kind": "asset"},
        files={"file": ("big2.bin", b"x" * 2048, "application/octet-stream")},
        headers=cli,
    )
    assert_problem(r, 413, "ASSET_TOO_LARGE")
    assert not (root / "big2.bin").exists()
    assert not [p for p in os.listdir(root) if p.startswith(".~lws-")]
    assert_problem(client.get(purl(pid, "assets"), params={"path": "big.bin"}, headers=cli), 413)
    no_file = client.post(
        purl(pid, "files"),
        files={"path": (None, "a.png"), "kind": (None, "asset")},
        headers=cli,
    )
    assert_problem(no_file, 422, "FILE_PART_REQUIRED")


def test_file_mutations_require_human_writer(client, thesis) -> None:
    pid = thesis["id"]
    agent = mcp()
    r = client.post(purl(pid, "files"), files=_dir("d"), headers=agent)
    assert_problem(r, 403, "HUMAN_REQUIRED")
    r = client.post(
        purl(pid, "files"),
        data={"path": "a.png", "kind": "asset"},
        files={"file": ("a.png", PNG, "image/png")},
        headers=agent,
    )
    assert_problem(r, 403, "HUMAN_REQUIRED")
    r = client.post(
        purl(pid, "files/rename"),
        json={"from": "main.tex", "to": "m.tex", "baseHash": "0" * 64},
        headers=agent,
    )
    assert_problem(r, 403, "HUMAN_REQUIRED")
    r = delete_(
        client,
        purl(pid, "files"),
        params={"path": "main.tex", "expectedHash": "0" * 64, "confirm": "true"},
        headers=agent,
    )
    assert_problem(r, 403, "HUMAN_REQUIRED")
    assert client.get(purl(pid, "files"), headers=agent).status_code == 200
    # web and CLI clients are accepted
    assert client.post(purl(pid, "files"), files=_dir("d"), headers=WEB).status_code == 201
    assert client.post(purl(pid, "files"), files=_dir("e"), headers=CLI).status_code == 201


# --- path safety on every endpoint -------------------------------------------------------------

JSON = {"Content-Type": "application/json"}

BAD_PATHS = [
    ("../outside.tex", "PATH_TRAVERSAL"),
    ("chapters/../../x", "PATH_TRAVERSAL"),
    ("/etc/passwd", "PATH_ABSOLUTE"),
    ("C:/x.tex", "PATH_ABSOLUTE"),
    ("chapters\\intro.tex", "PATH_INVALID_CHARACTER"),
    (".git/config", "PATH_RESERVED"),
    (".LATEXWS/state", "PATH_RESERVED"),
    ("a//b", "PATH_INVALID"),
    ("a\x01b", "PATH_INVALID_CHARACTER"),
]


def _calls(pid: str, path: str):
    return [
        ("GET", purl(pid, "document"), {"params": {"path": path}}),
        (
            "PUT",
            purl(pid, "document"),
            {"json": {"path": path, "text": "x"}, "headers": {"If-None-Match": "*"}},
        ),
        ("GET", purl(pid, "assets"), {"params": {"path": path}}),
        ("GET", purl(pid, "files"), {"params": {"parent": path}}),
        ("GET", purl(pid, "files/manifest"), {"params": {"path": path}}),
        ("POST", purl(pid, "files"), {"files": _dir(path)}),
        (
            "POST",
            purl(pid, "files"),
            {"data": {"path": path, "kind": "asset"}, "files": {"file": ("a", b"a")}},
        ),
        (
            "POST",
            purl(pid, "files/rename"),
            {"json": {"from": path, "to": "x.tex", "baseHash": "0" * 64}},
        ),
        (
            "POST",
            purl(pid, "files/rename"),
            {"json": {"from": "main.tex", "to": path, "baseHash": "0" * 64}},
        ),
        (
            "DELETE",
            purl(pid, "files"),
            {
                "params": {"path": path, "expectedHash": "0" * 64, "confirm": "true"},
                "headers": JSON,
            },
        ),
    ]


@pytest.mark.parametrize(("path", "code"), BAD_PATHS)
def test_unsafe_paths_rejected_everywhere(client, cli, thesis, root, path, code) -> None:
    before = sorted(p.relative_to(root) for p in root.rglob("*"))
    for method, url, kwargs in _calls(thesis["id"], path):
        headers = cli | kwargs.pop("headers", {})
        r = client.request(method, url, headers=headers, **kwargs)
        assert_problem(r, 422, code)
    assert sorted(p.relative_to(root) for p in root.rglob("*")) == before


def test_symlinks_never_followed(client, cli, thesis, root, tmp_path) -> None:
    pid = thesis["id"]
    outside = tmp_path / "outside"
    outside.mkdir()
    secret = outside / "secret.tex"
    secret.write_text("secret")
    os.symlink(secret, root / "leak.tex")
    os.symlink(outside, root / "linkdir")
    refs = sha((root / "refs.bib").read_bytes())
    checks = [
        ("GET", purl(pid, "document"), {"params": {"path": "leak.tex"}}),
        ("GET", purl(pid, "document"), {"params": {"path": "linkdir/secret.tex"}}),
        (
            "PUT",
            purl(pid, "document"),
            {
                "json": {"path": "leak.tex", "text": "pwn"},
                "headers": {"If-Match": f'"{sha(b"secret")}"'},
            },
        ),
        (
            "PUT",
            purl(pid, "document"),
            {"json": {"path": "linkdir/new.tex", "text": "pwn"}, "headers": {"If-None-Match": "*"}},
        ),
        ("GET", purl(pid, "assets"), {"params": {"path": "leak.tex"}}),
        ("GET", purl(pid, "files"), {"params": {"parent": "linkdir"}}),
        ("GET", purl(pid, "files/manifest"), {"params": {"path": "linkdir"}}),
        ("POST", purl(pid, "files"), {"files": _dir("linkdir/d")}),
        (
            "POST",
            purl(pid, "files"),
            {"data": {"path": "linkdir/a.png", "kind": "asset"}, "files": {"file": ("a", b"a")}},
        ),
        (
            "POST",
            purl(pid, "files/rename"),
            {"json": {"from": "leak.tex", "to": "x.tex", "baseHash": sha(b"secret")}},
        ),
        (
            "POST",
            purl(pid, "files/rename"),
            {"json": {"from": "refs.bib", "to": "linkdir/refs.bib", "baseHash": refs}},
        ),
        (
            "DELETE",
            purl(pid, "files"),
            {
                "params": {"path": "linkdir", "expectedHash": "0" * 64, "confirm": "true"},
                "headers": JSON,
            },
        ),
    ]
    for method, url, kwargs in checks:
        headers = cli | kwargs.pop("headers", {})
        r = client.request(method, url, headers=headers, **kwargs)
        assert_problem(r, 422, "PATH_SYMLINK")
    assert secret.read_text() == "secret" and sorted(os.listdir(outside)) == ["secret.tex"]
    names = [i["name"] for i in client.get(purl(pid, "files"), headers=cli).json()["items"]]
    assert "leak.tex" not in names and "linkdir" not in names


def test_project_root_missing(client, cli, thesis, root) -> None:
    import shutil

    shutil.rmtree(root)
    r = get_doc(client, thesis["id"], "main.tex", cli)
    assert_problem(r, 503, "PROJECT_FOLDER_UNAVAILABLE")


def test_openapi_operation_ids_for_files() -> None:
    from latex_api.openapi import build_schema

    schema = build_schema()
    ops = {op["operationId"] for path in schema["paths"].values() for op in path.values()}
    assert {
        "listFiles",
        "getFileManifest",
        "createFile",
        "renameFile",
        "deleteFile",
        "getAsset",
        "getDocument",
        "putDocument",
        "getLease",
        "acquireLease",
        "renewLease",
        "releaseLease",
        "listDrafts",
        "putDraft",
        "deleteDraft",
        "getEditorSession",
        "putEditorSession",
    } <= ops
    for path in schema["paths"]:
        assert "{path}" not in path  # file paths never travel in the URL path
