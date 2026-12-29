"""ADR-0007 §3 (phase 2): the reference library, project usage and the generated pliego.bib."""

from __future__ import annotations

import hashlib
from pathlib import Path

import pytest
from api_helpers import CLI, assert_problem, mcp

from latex_api.domain.library import LIBRARY_FILE_HEADER

JSON = {**CLI, "Content-Type": "application/json"}
LIB = "/api/v1/library"

KNUTH = (
    "@book{knuth1984,\n  author = {Donald E. Knuth},\n  title = {The {\\TeX}book},\n"
    "  year = 1984,\n}"
)
LAMPORT = (
    "@book{lamport1994, author = {Leslie Lamport}, title = {{\\LaTeX}: A Document Preparation "
    "System}, year = 1994, doi = {https://doi.org/10.5555/LAMPORT}}"
)
PEREZ = "@article{perez2020, author = {Juan Pérez}, title = {Álgebra}, year = 2020}"


@pytest.fixture
def settings(settings):
    return settings.model_copy(update={"watcher_enabled": False})


@pytest.fixture
def events(client) -> list[tuple[str, str, dict]]:
    seen: list[tuple[str, str, dict]] = []
    client.app.state.container.bus.add_listener(
        lambda e: seen.append((e.project_id, e.type, dict(e.data)))
    )
    return seen


def _project(client, path: str) -> dict:
    r = client.post(
        "/api/v1/projects", json={"rootRelativePath": path, "template": "minimal"}, headers=CLI
    )
    assert r.status_code == 201, r.text
    return r.json()


def _create(client, bibtex: str) -> dict:
    r = client.post(f"{LIB}/references", json={"bibtex": bibtex}, headers=JSON)
    assert r.status_code == 201, r.text
    return r.json()


def _use(client, pid: str, rid: str, used: bool = True) -> dict:
    url = f"/api/v1/projects/{pid}/references/{rid}"
    r = client.put(url, headers=JSON) if used else client.delete(url, headers=JSON)
    assert r.status_code == 200, r.text
    return r.json()


def _file(client, pid: str) -> dict:
    r = client.get(f"/api/v1/projects/{pid}/library-file", headers=CLI)
    assert r.status_code == 200, r.text
    return r.json()


def _keys(path: Path) -> list[str]:
    from latex_api.infrastructure.bibliography.parser import parse_bibtex

    return [e.key for e in parse_bibtex(path.read_text(encoding="utf-8")).entries]


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


# --- CRUD ------------------------------------------------------------------------------------


def test_reference_crud_and_validation(client) -> None:
    knuth = _create(client, KNUTH)
    assert knuth["citekey"] == "knuth1984" and knuth["entryType"] == "book"
    assert knuth["fields"] == [
        {"name": "author", "value": "{Donald E. Knuth}"},
        {"name": "title", "value": "{The {\\TeX}book}"},
        {"name": "year", "value": "1984"},
    ]
    assert (knuth["author"], knuth["title"], knuth["year"]) == (
        "Donald E. Knuth",
        "The \\TeXbook",
        "1984",
    )
    assert knuth["projectCount"] == 0 and knuth["doi"] is None
    lamport = _create(client, LAMPORT)
    assert lamport["doi"] == "10.5555/lamport"

    clash = client.post(
        f"{LIB}/references", json={"bibtex": "@misc{KNUTH1984, title={x}}"}, headers=JSON
    )
    assert assert_problem(clash, 409, "REFERENCE_CITEKEY_TAKEN")["existingId"] == knuth["id"]
    for bad in ("@misc{a, title={x}}\n@misc{b, title={y}}", "no entries here", "@misc{a, title=}"):
        r = client.post(f"{LIB}/references", json={"bibtex": bad}, headers=JSON)
        assert_problem(r, 422, "REFERENCE_BIBTEX_INVALID")
    long_key = "@misc{" + "k" * 201 + ", title={x}}"
    r = client.post(f"{LIB}/references", json={"bibtex": long_key}, headers=JSON)
    assert_problem(r, 422, "REFERENCE_INVALID")

    detail = client.get(f"{LIB}/references/{knuth['id']}", headers=CLI).json()
    assert detail["projects"] == [] and detail["citekey"] == "knuth1984"

    # Replace: the citekey may change when free; a taken one is a 409.
    url = f"{LIB}/references/{knuth['id']}"
    r = client.put(url, json={"bibtex": "@book{Knuth84, title = {TeX}}"}, headers=JSON)
    assert r.status_code == 200 and r.json()["citekey"] == "Knuth84", r.text
    r = client.put(url, json={"bibtex": "@book{LAMPORT1994, title = {x}}"}, headers=JSON)
    assert_problem(r, 409, "REFERENCE_CITEKEY_TAKEN")
    r = client.put(url, json={"bibtex": "@book{knuth84, title = {TeX 2}}"}, headers=JSON)
    assert r.status_code == 200, r.text  # its own key, other case

    assert client.delete(url, headers=JSON).status_code == 204
    assert_problem(client.get(url, headers=CLI), 404, "REFERENCE_NOT_FOUND")
    assert_problem(client.delete(url, headers=JSON), 404, "REFERENCE_NOT_FOUND")


def test_writes_are_human_only_reads_are_open(client, project) -> None:
    ref = _create(client, KNUTH)
    agent = {**mcp(), "Content-Type": "application/json"}
    for method, url, body in (
        ("POST", f"{LIB}/references", {"bibtex": PEREZ}),
        ("PUT", f"{LIB}/references/{ref['id']}", {"bibtex": PEREZ}),
        ("DELETE", f"{LIB}/references/{ref['id']}", None),
        ("POST", f"{LIB}/import", {"bibtex": PEREZ}),
        ("PUT", f"/api/v1/projects/{project['id']}/references/{ref['id']}", None),
        (
            "POST",
            f"{LIB}/references/batch/usage",
            {"referenceIds": [ref["id"]], "projectId": project["id"], "used": True},
        ),
        ("POST", f"/api/v1/projects/{project['id']}/library-file/restore", None),
        ("POST", f"/api/v1/projects/{project['id']}/library-file/adopt-edits", None),
    ):
        r = client.request(method, url, json=body, headers=agent)
        assert_problem(r, 403, "HUMAN_REQUIRED")
    assert client.get(f"{LIB}/references", headers=mcp()).json()["total"] == 1
    assert client.get(f"{LIB}/references/{ref['id']}", headers=mcp()).status_code == 200
    r = client.post(f"{LIB}/import/preview", json={"bibtex": PEREZ}, headers=agent)
    assert r.status_code == 200, r.text


def test_search_paging_and_project_filter(client, project) -> None:
    for bib in (KNUTH, LAMPORT, PEREZ):
        _create(client, bib)
    for i in range(5):
        _create(client, f"@misc{{zz{i}, title = {{Filler {i}}}}}")

    def search(**params) -> dict:
        r = client.get(f"{LIB}/references", params=params, headers=CLI)
        assert r.status_code == 200, r.text
        return r.json()

    assert [i["citekey"] for i in search(query="LAMPORT latex")["items"]] == ["lamport1994"]
    assert [i["citekey"] for i in search(query="PÉREZ álgebra 2020")["items"]] == ["perez2020"]
    assert [i["citekey"] for i in search(query="10.5555/lamport")["items"]] == ["lamport1994"]
    assert search(query="book")["total"] == 2

    first = search(limit=3)
    assert first["total"] == 8 and len(first["items"]) == 3 and first["nextCursor"]
    keys = [i["citekey"] for i in first["items"]]
    cursor = first["nextCursor"]
    while cursor:
        page = search(limit=3, cursor=cursor)
        keys += [i["citekey"] for i in page["items"]]
        cursor = page["nextCursor"]
    assert keys == sorted(keys, key=str.casefold) and len(keys) == 8
    assert_problem(client.get(f"{LIB}/references", params={"cursor": "%%"}, headers=CLI), 422)

    lamport = search(query="lamport")["items"][0]
    _use(client, project["id"], lamport["id"])
    used = search(projectId=project["id"])
    assert [i["citekey"] for i in used["items"]] == ["lamport1994"]
    assert used["items"][0]["projectCount"] == 1
    mine = client.get(f"/api/v1/projects/{project['id']}/references", headers=CLI).json()
    assert mine == used
    unknown = {"projectId": "00000000-0000-4000-8000-000000000000"}
    assert_problem(client.get(f"{LIB}/references", params=unknown, headers=CLI), 404)


# --- usage and pliego.bib ---------------------------------------------------------------------


def test_usage_generates_pliego_bib_and_keeps_it_header_only(
    client, project, projects_root: Path, events
) -> None:
    pid = project["id"]
    path = projects_root / "paper" / "pliego.bib"
    assert _file(client, pid) == {
        "path": "pliego.bib",
        "state": "absent",
        "stale": False,
        "referenceCount": 0,
        "loaded": False,
        "rootTex": "main.tex",
    }
    lamport, knuth = _create(client, LAMPORT), _create(client, KNUTH)

    assert _use(client, pid, lamport["id"])["projectCount"] == 1
    text = path.read_text(encoding="utf-8")
    assert text.startswith(LIBRARY_FILE_HEADER + "\n@book{lamport1994,\n")
    assert "  doi = {https://doi.org/10.5555/LAMPORT},\n" in text  # raw value verbatim
    created = [e for e in events if e[1] == "file.created"]
    assert created == [
        (
            pid,
            "file.created",
            {"path": "pliego.bib", "kind": "file", "diskHash": _sha(path), "origin": "cli"},
        )
    ]
    assert (pid, "project.changed", {"change": "library"}) in events

    _use(client, pid, knuth["id"])
    _use(client, pid, knuth["id"])  # idempotent
    assert _keys(path) == ["knuth1984", "lamport1994"]
    changed = [e for e in events if e[1] == "document.changed"]
    assert changed[-1][2] == {"path": "pliego.bib", "diskHash": _sha(path), "origin": "cli"}
    status = _file(client, pid)
    assert status["state"] == "synced" and status["referenceCount"] == 2
    assert not status["loaded"]

    main = projects_root / "paper" / "main.tex"
    main.write_text(
        main.read_text().replace("\\end{document}", "\\addbibresource{pliego.bib}\n\\end{document}")
    )
    assert _file(client, pid)["loaded"] is True

    _use(client, pid, knuth["id"], used=False)
    _use(client, pid, lamport["id"], used=False)
    _use(client, pid, lamport["id"], used=False)  # idempotent
    assert path.read_text(encoding="utf-8") == LIBRARY_FILE_HEADER  # kept, header only
    assert _file(client, pid)["state"] == "synced"

    actions = [
        a["action"]
        for a in client.get(
            f"/api/v1/projects/{pid}/activity", params={"limit": 50}, headers=CLI
        ).json()["items"]
    ]
    assert actions.count("library.usage.add") == 2 and actions.count("library.usage.remove") == 2


def test_replace_and_delete_regenerate_every_project_using_it(client, projects_root: Path) -> None:
    a, b = _project(client, "a"), _project(client, "b")
    knuth, lamport = _create(client, KNUTH), _create(client, LAMPORT)
    for p in (a, b):
        _use(client, p["id"], knuth["id"])
    _use(client, a["id"], lamport["id"])
    detail = client.get(f"{LIB}/references/{knuth['id']}", headers=CLI).json()
    assert sorted(p["displayName"] for p in detail["projects"]) == ["a", "b"]
    assert detail["projectCount"] == 2
    # The list names the projects too: the library filters by them.
    listed = client.get(f"{LIB}/references", headers=CLI).json()["items"]
    names = {i["id"]: [p["displayName"] for p in i["projects"]] for i in listed}
    assert names == {knuth["id"]: ["a", "b"], lamport["id"]: ["a"]}

    r = client.put(
        f"{LIB}/references/{knuth['id']}",
        json={"bibtex": "@book{knuthTeX, title = {The TeXbook, 2nd}}"},
        headers=JSON,
    )
    assert r.status_code == 200, r.text
    assert _keys(projects_root / "a" / "pliego.bib") == ["knuthTeX", "lamport1994"]
    assert _keys(projects_root / "b" / "pliego.bib") == ["knuthTeX"]

    assert client.delete(f"{LIB}/references/{knuth['id']}", headers=JSON).status_code == 204
    assert _keys(projects_root / "a" / "pliego.bib") == ["lamport1994"]
    assert (projects_root / "b" / "pliego.bib").read_text() == LIBRARY_FILE_HEADER
    assert _file(client, b["id"])["referenceCount"] == 0


def test_batch_usage_is_all_or_nothing(client, project, projects_root: Path) -> None:
    pid = project["id"]
    ids = [_create(client, bib)["id"] for bib in (KNUTH, LAMPORT, PEREZ)]
    url = f"{LIB}/references/batch/usage"
    missing = "00000000-0000-4000-8000-000000000000"
    r = client.post(
        url, json={"referenceIds": [ids[0], missing], "projectId": pid, "used": True}, headers=JSON
    )
    assert_problem(r, 404, "REFERENCE_NOT_FOUND")
    assert not (projects_root / "paper" / "pliego.bib").exists()
    r = client.post(
        url, json={"referenceIds": [ids[0], ids[0]], "projectId": pid, "used": True}, headers=JSON
    )
    assert_problem(r, 422)
    r = client.post(
        url, json={"referenceIds": ids, "projectId": missing, "used": True}, headers=JSON
    )
    assert_problem(r, 404, "PROJECT_NOT_FOUND")

    r = client.post(
        url, json={"referenceIds": ids[::-1], "projectId": pid, "used": True}, headers=JSON
    )
    assert r.status_code == 200, r.text
    assert [i["id"] for i in r.json()["items"]] == ids[::-1]
    assert all(i["projectCount"] == 1 for i in r.json()["items"])
    assert _keys(projects_root / "paper" / "pliego.bib") == [
        "knuth1984",
        "lamport1994",
        "perez2020",
    ]
    r = client.post(
        url, json={"referenceIds": ids[:2], "projectId": pid, "used": False}, headers=JSON
    )
    assert r.status_code == 200
    assert _keys(projects_root / "paper" / "pliego.bib") == ["perez2020"]


def test_edited_file_is_never_overwritten_until_restored(
    client, project, projects_root: Path
) -> None:
    pid = project["id"]
    path = projects_root / "paper" / "pliego.bib"
    knuth, lamport = _create(client, KNUTH), _create(client, LAMPORT)
    _use(client, pid, knuth["id"])
    path.write_text(path.read_text() + "\n@misc{mine, title = {Hand made}}\n")
    edited = path.read_text()
    _use(client, pid, lamport["id"])  # usage is recorded, the file is left alone
    assert path.read_text() == edited
    assert _file(client, pid)["state"] == "modified"

    r = client.post(f"/api/v1/projects/{pid}/library-file/restore", headers=JSON)
    assert r.status_code == 200, r.text
    assert r.json()["state"] == "synced" and not r.json()["stale"]
    assert _keys(path) == ["knuth1984", "lamport1994"]

    path.unlink()
    assert _file(client, pid)["state"] == "missing"
    _use(client, pid, lamport["id"], used=False)  # re-created while references are used
    assert _keys(path) == ["knuth1984"] and _file(client, pid)["state"] == "synced"


def test_a_users_own_pliego_bib_is_not_taken_over(client, project, projects_root: Path) -> None:
    pid = project["id"]
    path = projects_root / "paper" / "pliego.bib"
    path.write_text("@misc{handmade, title = {Mine}}\n")
    assert _file(client, pid)["state"] == "modified"
    _use(client, pid, _create(client, KNUTH)["id"])
    assert path.read_text() == "@misc{handmade, title = {Mine}}\n"
    assert _file(client, pid)["state"] == "modified"


def test_trashed_and_unavailable_projects_are_skipped(client, project, projects_root: Path) -> None:
    pid = project["id"]
    ref = _create(client, KNUTH)
    assert (
        client.put(
            f"/api/v1/projects/{pid}/trash", json={"trashed": True}, headers=JSON
        ).status_code
        == 200
    )
    _use(client, pid, ref["id"])
    assert not (projects_root / "paper" / "pliego.bib").exists()
    assert _file(client, pid)["state"] == "unavailable"
    r = client.post(f"/api/v1/projects/{pid}/library-file/restore", headers=JSON)
    assert_problem(r, 409, "PROJECT_TRASHED")

    assert (
        client.put(
            f"/api/v1/projects/{pid}/trash", json={"trashed": False}, headers=JSON
        ).status_code
        == 200
    )
    assert _file(client, pid)["state"] == "absent"
    r = client.post(f"/api/v1/projects/{pid}/library-file/restore", headers=JSON)
    assert r.status_code == 200 and r.json()["state"] == "synced"

    # Root gone: the usage change is recorded, the file is skipped and reported as stale later.
    lamport = _create(client, LAMPORT)
    (projects_root / "paper").rename(projects_root / "paper-away")
    _use(client, pid, lamport["id"])
    assert _file(client, pid)["state"] == "unavailable"
    (projects_root / "paper-away").rename(projects_root / "paper")
    status = _file(client, pid)
    assert status["state"] == "synced" and status["stale"] is True
    client.post(f"/api/v1/projects/{pid}/library-file/restore", headers=JSON)
    assert _keys(projects_root / "paper" / "pliego.bib") == ["knuth1984", "lamport1994"]


def test_adopt_edits_updates_creates_and_drops_usage(client, projects_root: Path) -> None:
    a, b = _project(client, "a"), _project(client, "b")
    knuth, lamport, perez = (_create(client, bib) for bib in (KNUTH, LAMPORT, PEREZ))
    for ref in (knuth, lamport):
        _use(client, a["id"], ref["id"])
    _use(client, b["id"], knuth["id"])
    path = projects_root / "a" / "pliego.bib"
    path.write_text(
        "@book{knuth1984, author = {D. Knuth}, title = {The TeXbook (edited)}, year = 1986}\n"
        "@misc{brandnew, title = {Typed in the file}}\n"
        "@article{PEREZ2020, author = {Juan Pérez}, title = {Álgebra}, year = 2020}\n"
    )
    assert _file(client, a["id"])["state"] == "modified"
    url = f"/api/v1/projects/{a['id']}/library-file/adopt-edits"
    r = client.post(url, headers=JSON)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["created"] == ["brandnew"]
    assert sorted(body["updated"]) == ["PEREZ2020", "knuth1984"]  # perez: key case changed
    assert body["removed"] == ["lamport1994"] and body["unchanged"] == 0
    assert body["file"]["state"] == "synced" and body["file"]["referenceCount"] == 3
    assert _keys(path) == ["brandnew", "knuth1984", "PEREZ2020"]
    knuth_now = client.get(f"{LIB}/references/{knuth['id']}", headers=CLI).json()
    assert knuth_now["year"] == "1986"
    # Another project using an updated reference is regenerated too.
    assert "The TeXbook (edited)" in (projects_root / "b" / "pliego.bib").read_text()
    assert client.get(f"{LIB}/references/{perez['id']}", headers=CLI).json()["projectCount"] == 1
    assert client.get(f"{LIB}/references/{lamport['id']}", headers=CLI).json()["projectCount"] == 0

    path.unlink()
    assert_problem(client.post(url, headers=JSON), 404, "LIBRARY_FILE_NOT_FOUND")
    path.write_bytes(b"@misc{x, title = {\xff}}")
    assert_problem(client.post(url, headers=JSON), 422, "LIBRARY_FILE_UNREADABLE")


# --- import / export -------------------------------------------------------------------------


def test_import_preview_resolutions_and_regeneration(client, project, projects_root: Path) -> None:
    pid = project["id"]
    knuth, lamport = _create(client, KNUTH), _create(client, LAMPORT)
    _use(client, pid, lamport["id"])
    payload = (
        KNUTH + "\n"  # identical
        "@book{lamport1994, title = {LaTeX, 2nd ed.}, year = 1994}\n"  # conflict by citekey
        "@book{lamport-dup, doi = {doi:10.5555/lamport}}\n"  # conflict by DOI
         + PEREZ + "\n"  # new
        "@misc{PEREZ2020, title = {again}}\n"  # duplicate inside the payload
        "@misc{bad, title = }\n"  # malformed
    )
    r = client.post(f"{LIB}/import/preview", json={"bibtex": payload}, headers=JSON)
    assert r.status_code == 200, r.text
    preview = r.json()
    got = [(i["citekey"], i["status"], i["existingId"], i["reason"]) for i in preview["items"]]
    assert got == [
        ("knuth1984", "identical", knuth["id"], None),
        ("lamport1994", "conflict", lamport["id"], "citekey"),
        ("lamport-dup", "conflict", lamport["id"], "doi"),
        ("perez2020", "new", None, None),
        ("PEREZ2020", "conflict", None, "citekey"),
    ]
    assert {w["kind"] for w in preview["warnings"]} == {"malformed", "duplicate-key"}
    assert client.get(f"{LIB}/references", headers=CLI).json()["total"] == 2  # nothing written

    r = client.post(
        f"{LIB}/import",
        json={"bibtex": payload, "resolutions": {"LAMPORT1994": "replace", "lamport-dup": "skip"}},
        headers=JSON,
    )
    assert r.status_code == 200, r.text
    assert r.json() == {"created": 1, "replaced": 1, "skipped": 3}
    assert client.get(f"{LIB}/references", headers=CLI).json()["total"] == 3
    assert "LaTeX, 2nd ed." in (projects_root / "paper" / "pliego.bib").read_text()

    # The replaced lamport1994 no longer carries the DOI: the same entry is now new.
    r = client.post(
        f"{LIB}/import/preview",
        json={"bibtex": "@book{lamport-dup, doi = {10.5555/LAMPORT}}"},
        headers=JSON,
    )
    assert r.json()["items"][0]["status"] == "new"
    actions = [
        a["action"]
        for a in client.get(f"/api/v1/projects/{pid}/activity", headers=CLI).json()["items"]
    ]
    assert "library.usage.add" in actions


def test_import_replace_by_doi_and_limits(client) -> None:
    lamport = _create(client, LAMPORT)
    r = client.post(
        f"{LIB}/import",
        json={
            "bibtex": "@book{lamport-new, title = {LaTeX}, doi = {10.5555/lamport}}",
            "resolutions": {"LAMPORT-NEW": "replace"},
        },
        headers=JSON,
    )
    assert r.json() == {"created": 0, "replaced": 1, "skipped": 0}
    assert (
        client.get(f"{LIB}/references/{lamport['id']}", headers=CLI).json()["citekey"]
        == "lamport-new"
    )

    many = "".join(f"@misc{{k{i},}}\n" for i in range(5001))
    r = client.post(f"{LIB}/import/preview", json={"bibtex": many}, headers=JSON)
    assert_problem(r, 413, "LIBRARY_IMPORT_TOO_LARGE")
    r = client.post(
        f"{LIB}/import", json={"bibtex": "@misc{x, note = {" + "é" * 2_700_000 + "}}"}, headers=JSON
    )
    assert_problem(r, 413, "LIBRARY_IMPORT_TOO_LARGE")
    big_field = "@misc{big, note = {" + "x" * 20_001 + "}}\n@misc{fine, title = {ok}}"
    r = client.post(f"{LIB}/import", json={"bibtex": big_field}, headers=JSON)
    assert r.json() == {"created": 1, "replaced": 0, "skipped": 1}


def test_export_is_deterministic_and_round_trips(client, project) -> None:
    ids = {bib: _create(client, bib)["id"] for bib in (PEREZ, LAMPORT, KNUTH)}
    _use(client, project["id"], ids[KNUTH])
    r = client.get(f"{LIB}/export", headers=CLI)
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/x-bibtex")
    from latex_api.infrastructure.bibliography.parser import parse_bibtex

    entries = parse_bibtex(r.text).entries
    assert [e.key for e in entries] == ["knuth1984", "lamport1994", "perez2020"]
    assert client.get(f"{LIB}/export", headers=CLI).text == r.text
    only = client.get(f"{LIB}/export", params={"projectId": project["id"]}, headers=CLI).text
    assert [e.key for e in parse_bibtex(only).entries] == ["knuth1984"]
    some = client.get(f"{LIB}/export", params={"ids": f"{ids[PEREZ]},{ids[LAMPORT]}"}, headers=CLI)
    assert [e.key for e in parse_bibtex(some.text).entries] == ["lamport1994", "perez2020"]
    assert_problem(client.get(f"{LIB}/export", params={"ids": "nope"}, headers=CLI), 422)

    # Exported text imports back as identical entries.
    preview = client.post(f"{LIB}/import/preview", json={"bibtex": r.text}, headers=JSON).json()
    assert {i["status"] for i in preview["items"]} == {"identical"}


# --- project bibliography index -----------------------------------------------------------------


def test_bibliography_marks_library_entries_and_conflicts(
    client, project, projects_root: Path
) -> None:
    pid = project["id"]
    (projects_root / "paper" / "refs.bib").write_text(
        "@book{knuth1984, title = {Mine}}\n@misc{own,}\n"
    )
    _use(client, pid, _create(client, KNUTH)["id"])
    _use(client, pid, _create(client, LAMPORT)["id"])
    body = client.get(f"/api/v1/projects/{pid}/bibliography", headers=CLI).json()
    sources = {(e["key"], e["path"]): e["source"] for e in body["entries"]}
    assert sources == {
        ("knuth1984", "pliego.bib"): "library",
        ("knuth1984", "refs.bib"): "project",
        ("lamport1994", "pliego.bib"): "library",
        ("own", "refs.bib"): "project",
    }
    assert {(f["path"], f["source"]) for f in body["files"]} == {
        ("pliego.bib", "library"),
        ("refs.bib", "project"),
    }
    conflicts = [w for w in body["warnings"] if w["kind"] == "library-conflict"]
    assert len(conflicts) == 1 and conflicts[0]["path"] == "refs.bib"
    assert conflicts[0]["key"] == "knuth1984"
    assert not [w for w in body["warnings"] if w["kind"] == "duplicate-key"]
