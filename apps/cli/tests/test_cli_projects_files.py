"""project and file commands against a real API."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from cli_support import Cli, LiveApi, copy_fixture


def test_project_lifecycle_json(logged_in: Cli, live_api: LiveApi) -> None:
    created = logged_in.json("project", "create", "--name", "My Paper", "--path", "paper")
    assert created["displayName"] == "My Paper" and created["trusted"] is False
    assert (live_api.workspace / "paper" / "main.tex").is_file()  # template was applied
    listed = logged_in.json("project", "list")
    assert [p["id"] for p in listed["items"]] == [created["id"]]
    info = logged_in.json("project", "info", "--project", created["id"])
    assert info["rootRelativePath"] == "paper" and info["settings"]["engine"] == "pdflatex"
    human = logged_in.run("project", "list")
    assert human.exit_code == 0 and "My Paper" in human.stdout and "paper" in human.stdout


def test_register_existing_directory(logged_in: Cli, live_api: LiveApi) -> None:
    copy_fixture(live_api, "thesis")
    created = logged_in.json("project", "create", "--path", "thesis", "--register")
    assert created["rootRelativePath"] == "thesis" and created["settings"]["rootTex"] == "main.tex"
    missing = logged_in.run("project", "create", "--path", "nonexistent", "--register")
    assert missing.exit_code == 4 and "error:" in missing.stderr


def test_project_reference_by_uuid_name_alias_and_ambiguity(
    logged_in: Cli, live_api: LiveApi
) -> None:
    (live_api.workspace / "a").mkdir()
    (live_api.workspace / "b").mkdir()
    a = logged_in.json("project", "create", "--name", "Alpha", "--path", "a/paper")

    b = logged_in.json("project", "create", "--name", "Beta", "--path", "b/paper")
    by_name = logged_in.json("project", "info", "--project", "alpha")
    by_path = logged_in.json("project", "info", "-p", "b/paper")
    by_uuid = logged_in.json("project", "info", "--project", b["id"])
    assert (by_name["id"], by_path["id"], by_uuid["id"]) == (a["id"], b["id"], b["id"])
    ambiguous = logged_in.run("project", "info", "--project", "paper")
    assert ambiguous.exit_code == 2 and "matches several projects" in ambiguous.stderr
    unknown = logged_in.run("project", "info", "--project", "ghost")
    assert unknown.exit_code == 4
    none = logged_in.run("project", "info")
    assert none.exit_code == 2 and "--project" in none.stderr
    env = logged_in.run("project", "info", "--json", env={"LATEXWS_PROJECT": "alpha"})
    assert json.loads(env.stdout)["id"] == a["id"]


def test_project_open_prints_the_web_url(logged_in: Cli, live_api: LiveApi) -> None:
    created = logged_in.json("project", "create", "--name", "p", "--path", "p")
    out = logged_in.json("project", "open", "--project", "p")
    assert out["url"] == f"{live_api.base_url}/projects/{created['id']}"
    assert logged_in.run("project", "open", "-p", "p").stdout.strip() == out["url"]


def test_trust_requires_confirmation_or_yes(logged_in: Cli) -> None:
    p = logged_in.json("project", "create", "--name", "p", "--path", "p")
    declined = logged_in.run("project", "trust", "-p", "p", input="n\n")
    assert declined.exit_code == 1 and "cancelled" in declined.stderr
    no_input = logged_in.run("project", "trust", "-p", "p")  # no tty, no answer
    assert no_input.exit_code == 2 and "--yes" in no_input.stderr
    assert logged_in.json("project", "info", "-p", "p")["trusted"] is False
    accepted = logged_in.run("project", "trust", "-p", "p", input="y\n")
    assert accepted.exit_code == 0 and "trusted" in accepted.stdout
    assert logged_in.json("project", "info", "-p", "p")["trusted"] is True
    revoked = logged_in.json("project", "trust", "-p", "p", "--revoke")  # no prompt to untrust
    assert revoked["trusted"] is False
    assert logged_in.json("project", "trust", "-p", p["id"], "--yes")["trusted"] is True


# -- files -----------------------------------------------------------------------------------


def read_json(cli: Cli, path: str, project: str = "paper") -> dict[str, Any]:
    return cli.json("file", "read", "-p", project, "--path", path)


def test_file_list_read_write_cycle(
    logged_in: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    listing = logged_in.json("file", "list", "-p", "paper")
    assert [e["path"] for e in listing["items"]] == ["main.tex"]
    doc = read_json(logged_in, "main.tex")
    assert doc["text"].startswith("\\documentclass") and len(doc["diskHash"]) == 64
    raw = logged_in.run("file", "read", "-p", "paper", "--path", "main.tex")
    assert raw.stdout == doc["text"] and doc["diskHash"] in raw.stderr  # raw text, hash on stderr

    new_text = doc["text"].replace("\\end{document}", "Hello wörld.\n\\end{document}")
    src = live_api.workspace.parent / "new_main.tex"
    src.write_text(new_text, encoding="utf-8")
    wrote = logged_in.json(
        "file",
        "write",
        "-p",
        "paper",
        "--path",
        "main.tex",
        "--from",
        str(src),
        "--if-match",
        doc["diskHash"],
    )
    assert wrote["created"] is False and wrote["diskHash"] != doc["diskHash"]
    assert "Hello wörld." in (live_api.workspace / "paper" / "main.tex").read_text("utf-8")


def test_write_compare_and_swap_conflict_is_exit_5_and_applies_nothing(
    logged_in: Cli, project: dict[str, Any], live_api: LiveApi, tmp_path: Path
) -> None:
    base = read_json(logged_in, "main.tex")["diskHash"]
    on_disk = live_api.workspace / "paper" / "main.tex"
    on_disk.write_text("changed behind your back\n", encoding="utf-8")
    src = tmp_path / "mine.tex"
    src.write_text("my version\n", encoding="utf-8")
    result = logged_in.run(
        "file", "write", "-p", "paper", "--path", "main.tex", "--from", str(src), "--if-match", base
    )
    assert result.exit_code == 5, result.stderr
    assert "current hash:" in result.stderr
    assert on_disk.read_text() == "changed behind your back\n"  # never auto-applied
    as_json = logged_in.run(
        "file",
        "write",
        "-p",
        "paper",
        "--path",
        "main.tex",
        "--from",
        str(src),
        "--if-match",
        base,
        "--json",
    )
    err = json.loads(as_json.stderr)
    assert as_json.exit_code == 5 and err["exitCode"] == 5
    assert err["error"]["status"] == 412 and len(err["error"]["currentHash"]) == 64
    assert as_json.stdout == ""
    # retry with the hash the error reported succeeds
    ok = logged_in.json(
        "file",
        "write",
        "-p",
        "paper",
        "--path",
        "main.tex",
        "--from",
        str(src),
        "--if-match",
        err["error"]["currentHash"],
    )
    assert on_disk.read_text() == "my version\n" and ok["created"] is False


def test_write_requires_exactly_one_precondition_and_an_input(
    logged_in: Cli, project: dict[str, Any], tmp_path: Path
) -> None:
    src = tmp_path / "x.tex"
    src.write_text("x")
    neither = logged_in.run("file", "write", "-p", "paper", "--path", "a.tex", "--from", str(src))
    assert neither.exit_code == 2 and "--if-match" in neither.stderr
    both = logged_in.run(
        "file",
        "write",
        "-p",
        "paper",
        "--path",
        "a.tex",
        "--from",
        str(src),
        "--create",
        "--if-match",
        "a" * 64,
    )
    assert both.exit_code == 2
    missing = logged_in.run(
        "file",
        "write",
        "-p",
        "paper",
        "--path",
        "a.tex",
        "--create",
        "--from",
        str(tmp_path / "no"),
    )
    assert missing.exit_code == 2
    binary = tmp_path / "b.bin"
    binary.write_bytes(b"\xff\xfe\x00bad")
    bad = logged_in.run(
        "file", "write", "-p", "paper", "--path", "a.tex", "--create", "--from", str(binary)
    )
    assert bad.exit_code == 2 and "UTF-8" in bad.stderr


def test_create_from_stdin_and_create_conflict(
    logged_in: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    out = logged_in.json(
        "file", "write", "-p", "paper", "--path", "notes.tex", "--create", input="\\section{A}\n"
    )
    assert out["created"] is True
    assert (live_api.workspace / "paper" / "notes.tex").read_text() == "\\section{A}\n"
    again = logged_in.run(
        "file", "write", "-p", "paper", "--path", "notes.tex", "--create", "--from", "-", input="x"
    )
    assert again.exit_code == 5  # exists already: 412 on If-None-Match


def test_crlf_input_is_preserved_as_crlf(
    logged_in: Cli, project: dict[str, Any], live_api: LiveApi, tmp_path: Path
) -> None:
    src = tmp_path / "w.tex"
    src.write_bytes(b"line1\r\nline2\r\n")
    logged_in.json(
        "file", "write", "-p", "paper", "--path", "w.tex", "--create", "--from", str(src)
    )
    assert (live_api.workspace / "paper" / "w.tex").read_bytes() == b"line1\r\nline2\r\n"
    doc = read_json(logged_in, "w.tex")
    assert doc["eol"] == "CRLF" and doc["text"] == "line1\nline2\n"


def test_unicode_paths_and_content(
    logged_in: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    logged_in.json("file", "mkdir", "-p", "paper", "--path", "capítulos")
    logged_in.json("file", "mkdir", "-p", "paper", "--path", "capítulos/日本語")
    path = "capítulos/日本語/ünï cödé 🙂.tex"
    text = "Grüße — 数学 ∑ ✓\n"
    logged_in.json("file", "write", "-p", "paper", "--path", path, "--create", input=text)
    assert (live_api.workspace / "paper" / path).read_text("utf-8") == text
    assert read_json(logged_in, path)["text"] == text
    assert logged_in.run("file", "read", "-p", "paper", "--path", path).stdout == text
    listing = logged_in.json("file", "list", "-p", "paper", "--path", "capítulos/日本語")
    assert [e["path"] for e in listing["items"]] == [path]
    tree = logged_in.json("file", "list", "-p", "paper", "--recursive")
    assert path in [e["path"] for e in tree["items"]]
    renamed = logged_in.json(
        "file", "rename", "-p", "paper", "--from", path, "--to", "capítulos/ñandú.tex"
    )
    assert renamed["path"] == "capítulos/ñandú.tex"
    human = logged_in.run("file", "list", "-p", "paper", "--path", "capítulos")
    assert "ñandú.tex" in human.stdout


def test_mkdir_rename_directory_and_delete_flow(
    logged_in: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    logged_in.json("file", "mkdir", "-p", "paper", "--path", "chapters")
    logged_in.json(
        "file", "write", "-p", "paper", "--path", "chapters/a.tex", "--create", input="a"
    )
    moved = logged_in.json("file", "rename", "-p", "paper", "--from", "chapters", "--to", "parts")
    assert moved["kind"] == "dir" and (live_api.workspace / "paper" / "parts" / "a.tex").exists()
    clash = logged_in.run("file", "rename", "-p", "paper", "--from", "parts", "--to", "main.tex")
    assert clash.exit_code == 5
    nope = logged_in.run("file", "rename", "-p", "paper", "--from", "ghost.tex", "--to", "x.tex")
    assert nope.exit_code == 4

    target = live_api.workspace / "paper" / "parts" / "a.tex"
    refused = logged_in.run("file", "delete", "-p", "paper", "--path", "parts/a.tex", input="n\n")
    assert refused.exit_code == 1 and target.exists()
    unattended = logged_in.run("file", "delete", "-p", "paper", "--path", "parts/a.tex")
    assert unattended.exit_code == 2 and target.exists()
    stale = logged_in.run(
        "file",
        "delete",
        "-p",
        "paper",
        "--path",
        "parts/a.tex",
        "--yes",
        "--expected-hash",
        "0" * 64,
    )
    assert stale.exit_code == 5 and target.exists()
    done = logged_in.json("file", "delete", "-p", "paper", "--path", "parts", "--yes")
    assert done == {"deleted": "parts"} and not (live_api.workspace / "paper" / "parts").exists()


def test_upload_asset_and_traversal_is_rejected(
    logged_in: Cli, project: dict[str, Any], live_api: LiveApi, tmp_path: Path
) -> None:
    png = tmp_path / "pic.png"
    png.write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 100)
    logged_in.json("file", "mkdir", "-p", "paper", "--path", "figs")
    entry = logged_in.json(
        "file", "upload", "-p", "paper", "--path", "figs/pic.png", "--from", str(png)
    )
    assert entry["kind"] == "asset" and entry["size"] == 108
    big = tmp_path / "big.png"  # larger than the API's default 1 MiB body limit
    big.write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * (3 * 1024 * 1024))
    uploaded = logged_in.json(
        "file", "upload", "-p", "paper", "--path", "figs/big.png", "--from", str(big)
    )
    assert uploaded["size"] == big.stat().st_size
    assert (live_api.workspace / "paper" / "figs" / "big.png").stat().st_size == big.stat().st_size
    evil = logged_in.run("file", "read", "-p", "paper", "--path", "../../etc/passwd")
    assert evil.exit_code == 2
    evil_write = logged_in.run(
        "file", "write", "-p", "paper", "--path", "../x.tex", "--create", input="x"
    )
    assert evil_write.exit_code == 2 and not (live_api.workspace / "x.tex").exists()
    missing = logged_in.run("file", "read", "-p", "paper", "--path", "nope.tex")
    assert missing.exit_code == 4
