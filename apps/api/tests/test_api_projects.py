from __future__ import annotations

import os
import sqlite3
from pathlib import Path

import pytest
from api_helpers import assert_problem, bearer
from fastapi.testclient import TestClient


def _create(client, token, path, **extra):
    return client.post(
        "/api/v1/projects", json={"rootRelativePath": path, **extra}, headers=bearer(token)
    )


def test_create_from_template(client, admin_token, workspace: Path) -> None:
    r = _create(client, admin_token, "paper", template="minimal", displayName="My Paper")
    assert r.status_code == 201, r.text
    p = r.json()
    assert p["rootRelativePath"] == "paper"
    assert p["displayName"] == "My Paper"
    assert p["trusted"] is False and p["rootAvailable"] is True
    assert p["settings"] == {
        "rootTex": "main.tex",
        "engine": "pdflatex",
        "autoBuild": False,
        "autoSave": False,
        "debounceMs": 800,
        "timeoutSeconds": 120,
    }
    text = (workspace / "paper" / "main.tex").read_text()
    assert "\\documentclass{article}" in text and "\\end{document}" in text
    got = client.get(f"/api/v1/projects/{p['id']}", headers=bearer(admin_token)).json()
    assert got == p


def test_template_into_empty_existing_dir(client, admin_token, workspace: Path) -> None:
    (workspace / "empty").mkdir()
    assert _create(client, admin_token, "empty", template="minimal").status_code == 201
    assert (workspace / "empty" / "main.tex").is_file()


def test_template_into_non_empty_dir_rejected(client, admin_token, workspace: Path) -> None:
    (workspace / "full").mkdir()
    (workspace / "full" / "notes.txt").write_text("keep")
    assert_problem(
        _create(client, admin_token, "full", template="minimal"), 409, "DIRECTORY_NOT_EMPTY"
    )
    assert sorted(os.listdir(workspace / "full")) == ["notes.txt"]


def test_template_parent_must_exist(client, admin_token) -> None:
    assert_problem(_create(client, admin_token, "a/b", template="minimal"), 404, "PARENT_NOT_FOUND")


def test_register_existing_thesis_fixture(client, admin_token, workspace: Path) -> None:
    import shutil

    from api_helpers import REPO_ROOT

    shutil.copytree(REPO_ROOT / "tests/fixtures/projects/thesis", workspace / "thesis")
    before = {p: p.read_bytes() for p in (workspace / "thesis").rglob("*") if p.is_file()}
    r = _create(client, admin_token, "thesis")
    assert r.status_code == 201, r.text
    assert r.json()["settings"]["rootTex"] == "main.tex"
    after = {p: p.read_bytes() for p in (workspace / "thesis").rglob("*") if p.is_file()}
    assert before == after  # registration never writes into the project


def test_register_missing_dir(client, admin_token) -> None:
    assert_problem(_create(client, admin_token, "ghost"), 404, "DIRECTORY_NOT_FOUND")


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
def test_unsafe_paths_rejected(client, admin_token, path, code, workspace: Path) -> None:
    assert_problem(_create(client, admin_token, path), 422, code)
    assert_problem(_create(client, admin_token, path, template="minimal"), 422, code)
    assert not (workspace.parent / "outside").exists()


def test_symlink_roots_rejected(client, admin_token, workspace: Path, tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "main.tex").write_text("secret")
    os.symlink(outside, workspace / "link")
    (workspace / "real").mkdir()
    os.symlink(workspace / "real", workspace / "inner")
    for path in ("link", "inner", "link/sub"):
        for extra in ({}, {"template": "minimal"}):
            r = _create(client, admin_token, path, **extra)
            assert_problem(r, 422, "PATH_SYMLINK")
    assert os.listdir(outside) == ["main.tex"]


def test_duplicate_and_nested_roots(client, admin_token, workspace: Path) -> None:
    (workspace / "Thesis" / "chapters").mkdir(parents=True)
    (workspace / "Thesis2").mkdir()
    assert _create(client, admin_token, "Thesis").status_code == 201
    assert_problem(_create(client, admin_token, "Thesis"), 409, "PROJECT_ALREADY_REGISTERED")
    # same key after casefold (case-insensitive filesystems)
    assert_problem(_create(client, admin_token, "thesis"), 409, "PROJECT_ALREADY_REGISTERED")
    assert_problem(_create(client, admin_token, "Thesis/chapters"), 409, "PROJECT_ROOT_NESTED")
    assert _create(client, admin_token, "Thesis2").status_code == 201  # prefix but not nested
    (workspace / "group" / "inner").mkdir(parents=True)
    assert _create(client, admin_token, "group/inner").status_code == 201
    assert_problem(_create(client, admin_token, "group"), 409, "PROJECT_ROOT_NESTED")


def test_unicode_nfc_nfd_duplicate(client, admin_token, workspace: Path) -> None:
    nfc, nfd = "thèse", "thèse"
    (workspace / nfc).mkdir()
    assert _create(client, admin_token, nfc).status_code == 201
    if (workspace / nfd).exists():  # normalization-insensitive FS (macOS)
        assert_problem(_create(client, admin_token, nfd), 409, "PROJECT_ALREADY_REGISTERED")


def test_workspace_directories(client, admin_token, workspace: Path) -> None:
    for name in ("b", "a", "c", ".git", ".latexws"):
        (workspace / name).mkdir()
    (workspace / "a" / "child").mkdir()
    (workspace / "file.tex").write_text("")
    os.symlink(workspace / "a", workspace / "zlink")
    pid = _create(client, admin_token, "a").json()["id"]
    r = client.get("/api/v1/workspace/directories?limit=2", headers=bearer(admin_token))
    assert r.status_code == 200
    page = r.json()
    assert page["parent"] == ""
    assert [i["name"] for i in page["items"]] == ["a", "b"]
    assert page["items"][0]["projectId"] == pid and page["items"][1]["projectId"] is None
    r2 = client.get(
        f"/api/v1/workspace/directories?limit=2&cursor={page['nextCursor']}",
        headers=bearer(admin_token),
    ).json()
    assert [i["name"] for i in r2["items"]] == ["c"] and r2["nextCursor"] is None
    sub = client.get("/api/v1/workspace/directories?parent=a", headers=bearer(admin_token)).json()
    assert sub["items"] == [{"name": "child", "relativePath": "a/child", "projectId": None}]
    for bad, code in (
        ("../", "PATH_TRAVERSAL"),
        ("zlink", "PATH_SYMLINK"),
        (".git", "PATH_RESERVED"),
    ):
        r = client.get(
            "/api/v1/workspace/directories", params={"parent": bad}, headers=bearer(admin_token)
        )
        assert_problem(r, 422, code)
    assert_problem(
        client.get("/api/v1/workspace/directories?cursor=!!", headers=bearer(admin_token)),
        422,
        "CURSOR_INVALID",
    )


def test_workspace_missing_is_503_and_not_created(client, admin_token, workspace: Path) -> None:
    workspace.rmdir()
    assert_problem(
        client.get("/api/v1/workspace/directories", headers=bearer(admin_token)),
        503,
        "WORKSPACE_UNAVAILABLE",
    )
    assert_problem(
        _create(client, admin_token, "x", template="minimal"), 503, "WORKSPACE_UNAVAILABLE"
    )
    assert not workspace.exists()


def test_list_projects_pagination(client, admin_token) -> None:
    ids = [_create(client, admin_token, f"p{i}", template="minimal").json()["id"] for i in range(3)]
    first = client.get("/api/v1/projects?limit=2", headers=bearer(admin_token)).json()
    assert [p["id"] for p in first["items"]] == ids[:2]
    second = client.get(
        f"/api/v1/projects?limit=2&cursor={first['nextCursor']}", headers=bearer(admin_token)
    ).json()
    assert [p["id"] for p in second["items"]] == ids[2:] and second["nextCursor"] is None


def test_settings_patch(client, admin_token, project, workspace: Path) -> None:
    pid = project["id"]
    url = f"/api/v1/projects/{pid}/settings"
    (workspace / "paper" / "chapters").mkdir()
    (workspace / "paper" / "chapters" / "alt.tex").write_text("x")
    r = client.patch(
        url,
        json={
            "engine": "xelatex",
            "autoBuild": True,
            "debounceMs": 1000,
            "rootTex": "chapters/alt.tex",
        },
        headers=bearer(admin_token),
    )
    assert r.status_code == 200, r.text
    s = r.json()["settings"]
    assert s["engine"] == "xelatex" and s["autoBuild"] is True and s["debounceMs"] == 1000
    assert s["rootTex"] == "chapters/alt.tex" and s["timeoutSeconds"] == 120
    r = client.patch(url, json={"rootTex": None}, headers=bearer(admin_token))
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
        assert_problem(client.patch(url, json=body, headers=bearer(admin_token)), 422, code)


def test_root_tex_symlink_rejected(client, admin_token, project, workspace, tmp_path) -> None:
    target = tmp_path / "evil.tex"
    target.write_text("x")
    os.symlink(target, workspace / "paper" / "evil.tex")
    r = client.patch(
        f"/api/v1/projects/{project['id']}/settings",
        json={"rootTex": "evil.tex"},
        headers=bearer(admin_token),
    )
    assert_problem(r, 422, "ROOT_TEX_NOT_FOUND")


def test_trust_admin_human_only(client, admin_token, make_token, project, settings) -> None:
    pid = project["id"]
    url = f"/api/v1/projects/{pid}/trust"
    writer = make_token(scopes=["project:read", "files:write", "builds:run"])
    assert_problem(
        client.put(url, json={"trusted": True}, headers=bearer(writer)), 403, "ADMIN_REQUIRED"
    )
    r = client.put(url, json={"trusted": True}, headers=bearer(admin_token))
    assert r.status_code == 200 and r.json()["trusted"] is True
    audit = (
        sqlite3.connect(settings.database_path)
        .execute(
            "SELECT action, outcome, project_id, metadata_json FROM audit_event "
            "WHERE action='project.trust'"
        )
        .fetchall()
    )
    assert ("project.trust", "denied", pid, '{"code": "ADMIN_REQUIRED"}') in audit
    assert ("project.trust", "success", pid, '{"trusted": true}') in audit


def test_browser_can_trust(client: TestClient, browser, project) -> None:
    r = client.put(
        f"/api/v1/projects/{project['id']}/trust", json={"trusted": True}, headers=browser
    )
    assert r.status_code == 200 and r.json()["trusted"] is True


def test_delete_unregisters_without_touching_files(
    client, admin_token, make_token, project, workspace: Path
) -> None:
    pid = project["id"]
    mcp = make_token(kind="mcp", project_id=pid, scopes=["project:read"])
    r = client.delete(f"/api/v1/projects/{pid}", headers=bearer(admin_token))
    assert r.status_code == 204
    assert (workspace / "paper" / "main.tex").is_file()
    assert_problem(
        client.get(f"/api/v1/projects/{pid}", headers=bearer(admin_token)), 404, "PROJECT_NOT_FOUND"
    )
    # project-bound tokens die with the project (ON DELETE CASCADE)
    assert_problem(client.get("/api/v1/projects", headers=bearer(mcp)), 401, "TOKEN_INVALID")
    # can be registered again
    assert _create(client, admin_token, "paper").status_code == 201
    assert_problem(client.delete(f"/api/v1/projects/{pid}", headers=bearer(admin_token)), 404)


def test_root_available_false_when_dir_removed(client, admin_token, project, workspace) -> None:
    import shutil

    shutil.rmtree(workspace / "paper")
    got = client.get(f"/api/v1/projects/{project['id']}", headers=bearer(admin_token)).json()
    assert got["rootAvailable"] is False


def test_invalid_project_id(client, admin_token) -> None:
    assert_problem(
        client.get("/api/v1/projects/not-a-uuid", headers=bearer(admin_token)),
        422,
        "VALIDATION_FAILED",
    )
