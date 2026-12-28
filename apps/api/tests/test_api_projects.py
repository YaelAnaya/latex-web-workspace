from __future__ import annotations

import os
import sqlite3
from pathlib import Path

import pytest
from api_helpers import CLI, assert_problem, mcp
from fastapi.testclient import TestClient

DELETE_HEADERS = {**CLI, "Content-Type": "application/json"}


def _create(client, path, **extra):
    return client.post("/api/v1/projects", json={"rootRelativePath": path, **extra}, headers=CLI)


def test_create_from_template(client, projects_root: Path) -> None:
    r = _create(client, "paper", template="minimal", displayName="My Paper")
    assert r.status_code == 201, r.text
    p = r.json()
    assert p["rootRelativePath"] == "paper"
    assert p["displayName"] == "My Paper"
    assert p["trusted"] is False and p["rootAvailable"] is True
    assert p["settings"] == {
        "rootTex": "main.tex",
        "engine": "pdflatex",
        "autoBuild": False,
        "autoSave": True,
        "debounceMs": 800,
        "timeoutSeconds": 120,
    }
    text = (projects_root / "paper" / "main.tex").read_text()
    assert "\\documentclass{article}" in text and "\\end{document}" in text
    got = client.get(f"/api/v1/projects/{p['id']}", headers=CLI).json()
    assert got == p


def test_template_into_empty_existing_dir(client, projects_root: Path) -> None:
    (projects_root / "empty").mkdir()
    assert _create(client, "empty", template="minimal").status_code == 201
    assert (projects_root / "empty" / "main.tex").is_file()


def test_template_into_non_empty_dir_rejected(client, projects_root: Path) -> None:
    (projects_root / "full").mkdir()
    (projects_root / "full" / "notes.txt").write_text("keep")
    assert_problem(_create(client, "full", template="minimal"), 409, "DIRECTORY_NOT_EMPTY")
    assert sorted(os.listdir(projects_root / "full")) == ["notes.txt"]


def test_template_parent_must_exist(client) -> None:
    assert_problem(_create(client, "a/b", template="minimal"), 404, "PARENT_NOT_FOUND")


def test_register_existing_thesis_fixture(client, projects_root: Path) -> None:
    import shutil

    from api_helpers import REPO_ROOT

    shutil.copytree(REPO_ROOT / "tests/fixtures/projects/thesis", projects_root / "thesis")
    before = {p: p.read_bytes() for p in (projects_root / "thesis").rglob("*") if p.is_file()}
    r = _create(client, "thesis")
    assert r.status_code == 201, r.text
    assert r.json()["settings"]["rootTex"] == "main.tex"
    after = {p: p.read_bytes() for p in (projects_root / "thesis").rglob("*") if p.is_file()}
    assert before == after  # registration never writes into the project


def test_register_missing_dir(client) -> None:
    assert_problem(_create(client, "ghost"), 404, "DIRECTORY_NOT_FOUND")


@pytest.mark.parametrize(
    ("path", "code"),
    [
        ("../outside", "PATH_TRAVERSAL"),
        ("/etc", "PATH_ABSOLUTE"),
        ("a/./b", "PATH_TRAVERSAL"),
        ("x\u0000y", "PATH_INVALID_CHARACTER"),
        (".git", "PATH_RESERVED"),
        ("p/.latexws", "PATH_RESERVED"),
        ("a\\b", "PATH_INVALID_CHARACTER"),
    ],
)
def test_unsafe_paths_rejected(client, path, code, projects_root: Path) -> None:
    assert_problem(_create(client, path), 422, code)
    assert_problem(_create(client, path, template="minimal"), 422, code)
    assert not (projects_root.parent / "outside").exists()


def test_symlink_roots_rejected(client, projects_root: Path, tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "main.tex").write_text("secret")
    os.symlink(outside, projects_root / "link")
    (projects_root / "real").mkdir()
    os.symlink(projects_root / "real", projects_root / "inner")
    for path in ("link", "inner", "link/sub"):
        for extra in ({}, {"template": "minimal"}):
            r = _create(client, path, **extra)
            assert_problem(r, 422, "PATH_SYMLINK")
    assert os.listdir(outside) == ["main.tex"]


def test_duplicate_and_nested_roots(client, projects_root: Path) -> None:
    (projects_root / "Thesis" / "chapters").mkdir(parents=True)
    (projects_root / "Thesis2").mkdir()
    assert _create(client, "Thesis").status_code == 201
    assert_problem(_create(client, "Thesis"), 409, "PROJECT_ALREADY_REGISTERED")
    # same key after casefold (case-insensitive filesystems)
    assert_problem(_create(client, "thesis"), 409, "PROJECT_ALREADY_REGISTERED")
    assert_problem(_create(client, "Thesis/chapters"), 409, "PROJECT_ROOT_NESTED")
    assert _create(client, "Thesis2").status_code == 201  # prefix but not nested
    (projects_root / "group" / "inner").mkdir(parents=True)
    assert _create(client, "group/inner").status_code == 201
    assert_problem(_create(client, "group"), 409, "PROJECT_ROOT_NESTED")


def test_unicode_nfc_nfd_duplicate(client, projects_root: Path) -> None:
    nfc, nfd = "thèse", "thèse"
    (projects_root / nfc).mkdir()
    assert _create(client, nfc).status_code == 201
    if (projects_root / nfd).exists():  # normalization-insensitive FS (macOS)
        assert_problem(_create(client, nfd), 409, "PROJECT_ALREADY_REGISTERED")


def test_projects_root_directories(client, projects_root: Path) -> None:
    for name in ("b", "a", "c", ".git", ".latexws"):
        (projects_root / name).mkdir()
    (projects_root / "a" / "child").mkdir()
    (projects_root / "file.tex").write_text("")
    os.symlink(projects_root / "a", projects_root / "zlink")
    pid = _create(client, "a").json()["id"]
    r = client.get("/api/v1/projects-root/directories?limit=2", headers=CLI)
    assert r.status_code == 200
    page = r.json()
    assert page["parent"] == ""
    assert [i["name"] for i in page["items"]] == ["a", "b"]
    assert page["items"][0]["projectId"] == pid and page["items"][1]["projectId"] is None
    r2 = client.get(
        f"/api/v1/projects-root/directories?limit=2&cursor={page['nextCursor']}",
        headers=CLI,
    ).json()
    assert [i["name"] for i in r2["items"]] == ["c"] and r2["nextCursor"] is None
    sub = client.get("/api/v1/projects-root/directories?parent=a", headers=CLI).json()
    assert sub["items"] == [{"name": "child", "relativePath": "a/child", "projectId": None}]
    for bad, code in (
        ("../", "PATH_TRAVERSAL"),
        ("zlink", "PATH_SYMLINK"),
        (".git", "PATH_RESERVED"),
    ):
        r = client.get("/api/v1/projects-root/directories", params={"parent": bad}, headers=CLI)
        assert_problem(r, 422, code)
    assert_problem(
        client.get("/api/v1/projects-root/directories?cursor=!!", headers=CLI),
        422,
        "CURSOR_INVALID",
    )


def test_projects_root_missing_is_503_and_not_created(client, projects_root: Path) -> None:
    projects_root.rmdir()
    assert_problem(
        client.get("/api/v1/projects-root/directories", headers=CLI),
        503,
        "PROJECTS_ROOT_UNAVAILABLE",
    )
    assert_problem(_create(client, "x", template="minimal"), 503, "PROJECTS_ROOT_UNAVAILABLE")
    assert not projects_root.exists()


def test_list_projects_pagination(client) -> None:
    ids = [_create(client, f"p{i}", template="minimal").json()["id"] for i in range(3)]
    first = client.get("/api/v1/projects?limit=2", headers=CLI).json()
    assert [p["id"] for p in first["items"]] == ids[:2]
    second = client.get(
        f"/api/v1/projects?limit=2&cursor={first['nextCursor']}", headers=CLI
    ).json()
    assert [p["id"] for p in second["items"]] == ids[2:] and second["nextCursor"] is None


def test_settings_patch(client, project, projects_root: Path) -> None:
    pid = project["id"]
    url = f"/api/v1/projects/{pid}/settings"
    (projects_root / "paper" / "chapters").mkdir()
    (projects_root / "paper" / "chapters" / "alt.tex").write_text("x")
    r = client.patch(
        url,
        json={
            "engine": "xelatex",
            "autoBuild": True,
            "debounceMs": 1000,
            "rootTex": "chapters/alt.tex",
        },
        headers=CLI,
    )
    assert r.status_code == 200, r.text
    s = r.json()["settings"]
    assert s["engine"] == "xelatex" and s["autoBuild"] is True and s["debounceMs"] == 1000
    assert s["rootTex"] == "chapters/alt.tex" and s["timeoutSeconds"] == 120
    r = client.patch(url, json={"rootTex": None}, headers=CLI)
    assert r.json()["settings"]["rootTex"] is None
    assert r.json()["settings"]["engine"] == "xelatex"  # untouched
    for body, code in [
        ({"rootTex": "missing.tex"}, "ROOT_TEX_NOT_FOUND"),
        ({"rootTex": "chapters"}, "ROOT_TEX_INVALID"),
        ({"rootTex": "../paper/main.tex"}, "PATH_TRAVERSAL"),
        ({"engine": None}, "INVALID_INPUT"),
        ({"engine": "luatex"}, "VALIDATION_FAILED"),
        ({"debounceMs": 10}, "VALIDATION_FAILED"),
        ({"timeoutSeconds": 601}, "VALIDATION_FAILED"),
        ({"shellEscape": True}, "VALIDATION_FAILED"),
    ]:
        assert_problem(client.patch(url, json=body, headers=CLI), 422, code)


def test_root_tex_symlink_rejected(client, project, projects_root, tmp_path) -> None:
    target = tmp_path / "evil.tex"
    target.write_text("x")
    os.symlink(target, projects_root / "paper" / "evil.tex")
    r = client.patch(
        f"/api/v1/projects/{project['id']}/settings",
        json={"rootTex": "evil.tex"},
        headers=CLI,
    )
    assert_problem(r, 422, "ROOT_TEX_NOT_FOUND")


def test_trust_human_only(client, project, settings) -> None:
    pid = project["id"]
    url = f"/api/v1/projects/{pid}/trust"
    assert_problem(client.put(url, json={"trusted": True}, headers=mcp()), 403, "HUMAN_REQUIRED")
    assert client.get(f"/api/v1/projects/{pid}", headers=CLI).json()["trusted"] is False
    r = client.put(url, json={"trusted": True}, headers=CLI)
    assert r.status_code == 200 and r.json()["trusted"] is True
    audit = (
        sqlite3.connect(settings.database_path)
        .execute(
            "SELECT action, outcome, project_id, metadata_json FROM audit_event "
            "WHERE action='project.trust'"
        )
        .fetchall()
    )
    assert ("project.trust", "denied", pid, '{"code": "HUMAN_REQUIRED"}') in audit
    assert ("project.trust", "success", pid, '{"trusted": true}') in audit


def test_browser_can_trust(client: TestClient, browser, project) -> None:
    r = client.put(
        f"/api/v1/projects/{project['id']}/trust", json={"trusted": True}, headers=browser
    )
    assert r.status_code == 200 and r.json()["trusted"] is True


def test_human_only_project_operations_refuse_mcp(client, project) -> None:
    pid = project["id"]
    assert_problem(
        client.post(
            "/api/v1/projects",
            json={"rootRelativePath": "other", "template": "minimal"},
            headers=mcp(),
        ),
        403,
        "HUMAN_REQUIRED",
    )
    assert_problem(
        client.patch(f"/api/v1/projects/{pid}/settings", json={"engine": "xelatex"}, headers=mcp()),
        403,
        "HUMAN_REQUIRED",
    )
    assert_problem(
        client.delete(
            f"/api/v1/projects/{pid}", headers={**mcp(), "Content-Type": "application/json"}
        ),
        403,
        "HUMAN_REQUIRED",
    )
    assert_problem(
        client.get("/api/v1/projects-root/directories", headers=mcp()), 403, "HUMAN_REQUIRED"
    )
    # reads stay available to agents, and nothing was changed
    got = client.get(f"/api/v1/projects/{pid}", headers=mcp())
    assert got.status_code == 200 and got.json()["settings"]["engine"] == "pdflatex"
    assert client.get("/api/v1/projects", headers=mcp()).status_code == 200


def test_delete_unregisters_without_touching_files(client, project, projects_root: Path) -> None:
    pid = project["id"]
    r = client.delete(f"/api/v1/projects/{pid}", headers=DELETE_HEADERS)
    assert r.status_code == 204
    assert (projects_root / "paper" / "main.tex").is_file()
    assert_problem(client.get(f"/api/v1/projects/{pid}", headers=CLI), 404, "PROJECT_NOT_FOUND")
    # can be registered again
    assert _create(client, "paper").status_code == 201
    assert_problem(client.delete(f"/api/v1/projects/{pid}", headers=DELETE_HEADERS), 404)


def test_root_available_false_when_dir_removed(client, project, projects_root) -> None:
    import shutil

    shutil.rmtree(projects_root / "paper")
    got = client.get(f"/api/v1/projects/{project['id']}", headers=CLI).json()
    assert got["rootAvailable"] is False


def test_invalid_project_id(client) -> None:
    assert_problem(
        client.get("/api/v1/projects/not-a-uuid", headers=CLI),
        422,
        "VALIDATION_FAILED",
    )
