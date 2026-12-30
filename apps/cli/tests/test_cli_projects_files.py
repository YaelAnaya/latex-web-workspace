"""project and file commands against a real API."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from cli_support import Cli, LiveApi, copy_fixture


def test_project_lifecycle_json(live_cli: Cli, live_api: LiveApi) -> None:
    created = live_cli.json("project", "create", "--name", "My Paper", "--path", "paper")
    assert created["displayName"] == "My Paper" and created["trusted"] is False
    assert (live_api.projects_root / "paper" / "main.tex").is_file()  # template was applied
    listed = live_cli.json("project", "list")
    assert [p["id"] for p in listed["items"]] == [created["id"]]
    info = live_cli.json("project", "info", "--project", created["id"])
    assert info["rootRelativePath"] == "paper" and info["settings"]["engine"] == "pdflatex"
    human = live_cli.run("project", "list")
    assert human.exit_code == 0 and "My Paper" in human.stdout and "paper" in human.stdout


def test_register_existing_directory(live_cli: Cli, live_api: LiveApi) -> None:
    copy_fixture(live_api, "thesis")
    created = live_cli.json("project", "create", "--path", "thesis", "--register")
    assert created["rootRelativePath"] == "thesis" and created["settings"]["rootTex"] == "main.tex"
    missing = live_cli.run("project", "create", "--path", "nonexistent", "--register")
    assert missing.exit_code == 4 and "error:" in missing.stderr


def test_project_reference_by_uuid_name_alias_and_ambiguity(
    live_cli: Cli, live_api: LiveApi
) -> None:
    (live_api.projects_root / "a").mkdir()
    (live_api.projects_root / "b").mkdir()
    a = live_cli.json("project", "create", "--name", "Alpha", "--path", "a/paper")

    b = live_cli.json("project", "create", "--name", "Beta", "--path", "b/paper")
    by_name = live_cli.json("project", "info", "--project", "alpha")
    by_path = live_cli.json("project", "info", "-p", "b/paper")
    by_uuid = live_cli.json("project", "info", "--project", b["id"])
    assert (by_name["id"], by_path["id"], by_uuid["id"]) == (a["id"], b["id"], b["id"])
    ambiguous = live_cli.run("project", "info", "--project", "paper")
    assert ambiguous.exit_code == 2 and "matches several projects" in ambiguous.stderr
    unknown = live_cli.run("project", "info", "--project", "ghost")
    assert unknown.exit_code == 4
    none = live_cli.run("project", "info")
    assert none.exit_code == 2 and "--project" in none.stderr
    env = live_cli.run("project", "info", "--json", env={"LATEXWS_PROJECT": "alpha"})
    assert json.loads(env.stdout)["id"] == a["id"]


def test_project_open_prints_the_web_url(live_cli: Cli, live_api: LiveApi) -> None:
    created = live_cli.json("project", "create", "--name", "p", "--path", "p")
    out = live_cli.json("project", "open", "--project", "p")
    assert out["url"] == f"{live_api.base_url}/projects/{created['id']}"
    assert live_cli.run("project", "open", "-p", "p").stdout.strip() == out["url"]


def test_trust_requires_confirmation_or_yes(live_cli: Cli) -> None:
    p = live_cli.json("project", "create", "--name", "p", "--path", "p")
    declined = live_cli.run("project", "trust", "-p", "p", input="n\n")
    assert declined.exit_code == 1 and "cancelled" in declined.stderr
    no_input = live_cli.run("project", "trust", "-p", "p")  # no tty, no answer
    assert no_input.exit_code == 2 and "--yes" in no_input.stderr
    assert live_cli.json("project", "info", "-p", "p")["trusted"] is False
    accepted = live_cli.run("project", "trust", "-p", "p", input="y\n")
    assert accepted.exit_code == 0 and "trusted" in accepted.stdout
    assert live_cli.json("project", "info", "-p", "p")["trusted"] is True
    revoked = live_cli.json("project", "trust", "-p", "p", "--revoke")  # no prompt to untrust
    assert revoked["trusted"] is False
    assert live_cli.json("project", "trust", "-p", p["id"], "--yes")["trusted"] is True


# -- files -----------------------------------------------------------------------------------


def read_json(cli: Cli, path: str, project: str = "paper") -> dict[str, Any]:
    return cli.json("file", "read", "-p", project, "--path", path)


def test_file_list_read_write_cycle(
    live_cli: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    listing = live_cli.json("file", "list", "-p", "paper")
    assert [e["path"] for e in listing["items"]] == ["main.tex"]
    doc = read_json(live_cli, "main.tex")
    assert doc["text"].startswith("\\documentclass") and len(doc["diskHash"]) == 64
    raw = live_cli.run("file", "read", "-p", "paper", "--path", "main.tex")
    assert raw.stdout == doc["text"] and doc["diskHash"] in raw.stderr  # raw text, hash on stderr

    new_text = doc["text"].replace("\\end{document}", "Hello wörld.\n\\end{document}")
    src = live_api.projects_root.parent / "new_main.tex"
    src.write_text(new_text, encoding="utf-8")
    wrote = live_cli.json(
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
    assert "Hello wörld." in (live_api.projects_root / "paper" / "main.tex").read_text("utf-8")


def test_write_compare_and_swap_conflict_is_exit_5_and_applies_nothing(
    live_cli: Cli, project: dict[str, Any], live_api: LiveApi, tmp_path: Path
) -> None:
    base = read_json(live_cli, "main.tex")["diskHash"]
    on_disk = live_api.projects_root / "paper" / "main.tex"
    on_disk.write_text("changed behind your back\n", encoding="utf-8")
    src = tmp_path / "mine.tex"
    src.write_text("my version\n", encoding="utf-8")
    result = live_cli.run(
        "file", "write", "-p", "paper", "--path", "main.tex", "--from", str(src), "--if-match", base
    )
    assert result.exit_code == 5, result.stderr
    assert "current hash:" in result.stderr
    assert on_disk.read_text() == "changed behind your back\n"  # never auto-applied
    as_json = live_cli.run(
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
    ok = live_cli.json(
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
    live_cli: Cli, project: dict[str, Any], tmp_path: Path
) -> None:
    src = tmp_path / "x.tex"
    src.write_text("x")
    neither = live_cli.run("file", "write", "-p", "paper", "--path", "a.tex", "--from", str(src))
    assert neither.exit_code == 2 and "--if-match" in neither.stderr
    both = live_cli.run(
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
    missing = live_cli.run(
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
    bad = live_cli.run(
        "file", "write", "-p", "paper", "--path", "a.tex", "--create", "--from", str(binary)
    )
    assert bad.exit_code == 2 and "UTF-8" in bad.stderr


def test_create_from_stdin_and_create_conflict(
    live_cli: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    out = live_cli.json(
        "file", "write", "-p", "paper", "--path", "notes.tex", "--create", input="\\section{A}\n"
    )
    assert out["created"] is True
    assert (live_api.projects_root / "paper" / "notes.tex").read_text() == "\\section{A}\n"
    again = live_cli.run(
        "file", "write", "-p", "paper", "--path", "notes.tex", "--create", "--from", "-", input="x"
    )
    assert again.exit_code == 5  # exists already: 412 on If-None-Match


def test_crlf_input_is_preserved_as_crlf(
    live_cli: Cli, project: dict[str, Any], live_api: LiveApi, tmp_path: Path
) -> None:
    src = tmp_path / "w.tex"
    src.write_bytes(b"line1\r\nline2\r\n")
    live_cli.json("file", "write", "-p", "paper", "--path", "w.tex", "--create", "--from", str(src))
    assert (live_api.projects_root / "paper" / "w.tex").read_bytes() == b"line1\r\nline2\r\n"
    doc = read_json(live_cli, "w.tex")
    assert doc["eol"] == "CRLF" and doc["text"] == "line1\nline2\n"


def test_unicode_paths_and_content(
    live_cli: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    live_cli.json("file", "mkdir", "-p", "paper", "--path", "capítulos")
    live_cli.json("file", "mkdir", "-p", "paper", "--path", "capítulos/日本語")
    path = "capítulos/日本語/ünï cödé 🙂.tex"
    text = "Grüße — 数学 ∑ ✓\n"
    live_cli.json("file", "write", "-p", "paper", "--path", path, "--create", input=text)
    assert (live_api.projects_root / "paper" / path).read_text("utf-8") == text
    assert read_json(live_cli, path)["text"] == text
    assert live_cli.run("file", "read", "-p", "paper", "--path", path).stdout == text
    listing = live_cli.json("file", "list", "-p", "paper", "--path", "capítulos/日本語")
    assert [e["path"] for e in listing["items"]] == [path]
    tree = live_cli.json("file", "list", "-p", "paper", "--recursive")
    assert path in [e["path"] for e in tree["items"]]
    renamed = live_cli.json(
        "file", "rename", "-p", "paper", "--from", path, "--to", "capítulos/ñandú.tex"
    )
    assert renamed["path"] == "capítulos/ñandú.tex"
    human = live_cli.run("file", "list", "-p", "paper", "--path", "capítulos")
    assert "ñandú.tex" in human.stdout


def test_mkdir_rename_directory_and_delete_flow(
    live_cli: Cli, project: dict[str, Any], live_api: LiveApi
) -> None:
    live_cli.json("file", "mkdir", "-p", "paper", "--path", "chapters")
    live_cli.json("file", "write", "-p", "paper", "--path", "chapters/a.tex", "--create", input="a")
    moved = live_cli.json("file", "rename", "-p", "paper", "--from", "chapters", "--to", "parts")
    assert (
        moved["kind"] == "dir" and (live_api.projects_root / "paper" / "parts" / "a.tex").exists()
    )
    clash = live_cli.run("file", "rename", "-p", "paper", "--from", "parts", "--to", "main.tex")
    assert clash.exit_code == 5
    nope = live_cli.run("file", "rename", "-p", "paper", "--from", "ghost.tex", "--to", "x.tex")
    assert nope.exit_code == 4

    target = live_api.projects_root / "paper" / "parts" / "a.tex"
    refused = live_cli.run("file", "delete", "-p", "paper", "--path", "parts/a.tex", input="n\n")
    assert refused.exit_code == 1 and target.exists()
    unattended = live_cli.run("file", "delete", "-p", "paper", "--path", "parts/a.tex")
    assert unattended.exit_code == 2 and target.exists()
    stale = live_cli.run(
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
    done = live_cli.json("file", "delete", "-p", "paper", "--path", "parts", "--yes")
    assert (
        done == {"deleted": "parts"} and not (live_api.projects_root / "paper" / "parts").exists()
    )


def test_upload_asset_and_traversal_is_rejected(
    live_cli: Cli, project: dict[str, Any], live_api: LiveApi, tmp_path: Path
) -> None:
    png = tmp_path / "pic.png"
    png.write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 100)
    live_cli.json("file", "mkdir", "-p", "paper", "--path", "figs")
    entry = live_cli.json(
        "file", "upload", "-p", "paper", "--path", "figs/pic.png", "--from", str(png)
    )
    assert entry["kind"] == "asset" and entry["size"] == 108
    big = tmp_path / "big.png"  # larger than the API's default 1 MiB body limit
    big.write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * (3 * 1024 * 1024))
    uploaded = live_cli.json(
        "file", "upload", "-p", "paper", "--path", "figs/big.png", "--from", str(big)
    )
    assert uploaded["size"] == big.stat().st_size
    assert (
        live_api.projects_root / "paper" / "figs" / "big.png"
    ).stat().st_size == big.stat().st_size
    evil = live_cli.run("file", "read", "-p", "paper", "--path", "../../etc/passwd")
    assert evil.exit_code == 2
    evil_write = live_cli.run(
        "file", "write", "-p", "paper", "--path", "../x.tex", "--create", input="x"
    )
    assert evil_write.exit_code == 2 and not (live_api.projects_root / "x.tex").exists()
    missing = live_cli.run("file", "read", "-p", "paper", "--path", "nope.tex")
    assert missing.exit_code == 4
