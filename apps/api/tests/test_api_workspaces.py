"""Workspaces (groups of projects, at most one per project) and project lifecycle."""

from __future__ import annotations

from pathlib import Path

from api_helpers import CLI, assert_problem, mcp

JSON = {**CLI, "Content-Type": "application/json"}


def _project(client, path: str) -> dict:
    r = client.post(
        "/api/v1/projects", json={"rootRelativePath": path, "template": "minimal"}, headers=CLI
    )
    assert r.status_code == 201, r.text
    return r.json()


def _workspace(client, name: str) -> dict:
    r = client.post("/api/v1/workspaces", json={"name": name}, headers=JSON)
    assert r.status_code == 201, r.text
    return r.json()


def _names(client, **query) -> list[str]:
    r = client.get("/api/v1/projects", params=query, headers=CLI)
    assert r.status_code == 200, r.text
    return sorted(p["displayName"] for p in r.json()["items"])


def test_workspace_crud_and_unique_names(client) -> None:
    thesis = _workspace(client, "  Tesis   de  maestría ")
    assert thesis["name"] == "Tesis de maestría" and thesis["projectCount"] == 0
    _workspace(client, "Artículos")
    assert_problem(
        client.post("/api/v1/workspaces", json={"name": "TESIS DE MAESTRÍA"}, headers=JSON),
        409,
        "WORKSPACE_EXISTS",
    )
    assert_problem(
        client.post("/api/v1/workspaces", json={"name": "   "}, headers=JSON),
        422,
    )
    names = [w["name"] for w in client.get("/api/v1/workspaces", headers=CLI).json()["items"]]
    assert names == ["Artículos", "Tesis de maestría"]  # sorted ignoring case

    renamed = client.patch(
        f"/api/v1/workspaces/{thesis['id']}", json={"name": "Tesis"}, headers=JSON
    )
    assert renamed.status_code == 200 and renamed.json()["name"] == "Tesis"
    clash = {"name": "artículos"}
    assert_problem(
        client.patch(f"/api/v1/workspaces/{thesis['id']}", json=clash, headers=JSON),
        409,
        "WORKSPACE_EXISTS",
    )
    assert client.delete(f"/api/v1/workspaces/{thesis['id']}", headers=JSON).status_code == 204
    assert_problem(client.get(f"/api/v1/workspaces/{thesis['id']}", headers=CLI), 404)


def _ws_of(client, project_id: str):
    return client.get(f"/api/v1/projects/{project_id}", headers=CLI).json()["workspaceId"]


def _count(client, workspace_id: str) -> int:
    return client.get(f"/api/v1/workspaces/{workspace_id}", headers=CLI).json()["projectCount"]


def test_a_project_belongs_to_at_most_one_workspace(client, workspace: Path) -> None:
    a, b = _project(client, "chapter-a"), _project(client, "chapter-b")
    thesis, drafts = _workspace(client, "Tesis"), _workspace(client, "Borradores")
    assert _ws_of(client, a["id"]) is None
    for ws_id, p in ((thesis["id"], a), (thesis["id"], b)):
        r = client.put(f"/api/v1/workspaces/{ws_id}/projects/{p['id']}", headers=JSON)
        assert r.status_code == 200, r.text
    # idempotent
    again = client.put(f"/api/v1/workspaces/{thesis['id']}/projects/{a['id']}", headers=JSON)
    assert again.json()["projectCount"] == 2
    assert _ws_of(client, a["id"]) == thesis["id"]
    assert "workspaceIds" not in client.get(f"/api/v1/projects/{a['id']}", headers=CLI).json()

    # PUT moves: the previous membership is replaced
    moved = client.put(f"/api/v1/workspaces/{drafts['id']}/projects/{a['id']}", headers=JSON)
    assert moved.json()["projectCount"] == 1
    assert _ws_of(client, a["id"]) == drafts["id"]
    assert _count(client, thesis["id"]) == 1
    assert _names(client, workspace=thesis["id"]) == ["chapter-b"]
    assert _names(client, workspace=drafts["id"]) == ["chapter-a"]

    # DELETE only removes it from the workspace it is in
    other = client.delete(f"/api/v1/workspaces/{thesis['id']}/projects/{a['id']}", headers=JSON)
    assert other.status_code == 200 and other.json()["projectCount"] == 1
    assert _ws_of(client, a["id"]) == drafts["id"]
    removed = client.delete(f"/api/v1/workspaces/{drafts['id']}/projects/{a['id']}", headers=JSON)
    assert removed.json()["projectCount"] == 0
    assert _ws_of(client, a["id"]) is None
    # idempotent
    assert (
        client.delete(
            f"/api/v1/workspaces/{drafts['id']}/projects/{a['id']}", headers=JSON
        ).status_code
        == 200
    )

    # deleting a workspace never touches projects or files: they just have no workspace
    client.delete(f"/api/v1/workspaces/{thesis['id']}", headers=JSON)
    assert _ws_of(client, b["id"]) is None
    assert (workspace / "chapter-b" / "main.tex").is_file()
    assert_problem(
        client.get("/api/v1/projects", params={"workspace": thesis["id"]}, headers=CLI),
        404,
        "WORKSPACE_NOT_FOUND",
    )
    assert_problem(
        client.put(f"/api/v1/workspaces/{drafts['id']}/projects/{drafts['id']}", headers=JSON),
        404,
        "PROJECT_NOT_FOUND",
    )


def test_workspace_none_filter_lists_projects_without_workspace(client) -> None:
    a, b, c = _project(client, "a"), _project(client, "b"), _project(client, "c")
    thesis = _workspace(client, "Tesis")
    client.put(f"/api/v1/workspaces/{thesis['id']}/projects/{a['id']}", headers=JSON)
    assert _names(client, workspace="none") == ["b", "c"]
    assert _names(client, workspace="none", status="active") == ["b", "c"]
    client.put(f"/api/v1/projects/{b['id']}/archive", json={"archived": True}, headers=JSON)
    assert _names(client, workspace="none", status="active") == ["c"]
    assert _names(client, workspace="none", status="archived") == ["b"]
    assert _names(client, workspace=thesis["id"]) == ["a"]
    assert_problem(client.get("/api/v1/projects", params={"workspace": "nope"}, headers=CLI), 422)
    assert c["workspaceId"] is None


def test_create_project_inside_a_workspace_is_atomic(client, workspace: Path) -> None:
    thesis = _workspace(client, "Tesis")
    r = client.post(
        "/api/v1/projects",
        json={"rootRelativePath": "fresh", "template": "minimal", "workspaceId": thesis["id"]},
        headers=CLI,
    )
    assert r.status_code == 201, r.text
    assert r.json()["workspaceId"] == thesis["id"]
    assert _ws_of(client, r.json()["id"]) == thesis["id"]
    assert _count(client, thesis["id"]) == 1

    # registering an existing directory works the same way
    (workspace / "existing").mkdir()
    r = client.post(
        "/api/v1/projects",
        json={"rootRelativePath": "existing", "workspaceId": thesis["id"]},
        headers=CLI,
    )
    assert r.status_code == 201 and r.json()["workspaceId"] == thesis["id"]

    # an unknown workspace: nothing is created, on the registry or on disk
    ghost = "00000000-0000-4000-8000-000000000000"
    for body in (
        {"rootRelativePath": "ghost-tpl", "template": "minimal", "workspaceId": ghost},
        {"rootRelativePath": "existing-2", "workspaceId": ghost},
    ):
        (workspace / "existing-2").mkdir(exist_ok=True)
        assert_problem(
            client.post("/api/v1/projects", json=body, headers=CLI), 404, "WORKSPACE_NOT_FOUND"
        )
    assert not (workspace / "ghost-tpl").exists()
    assert _names(client) == ["existing", "fresh"]
    assert_problem(
        client.post(
            "/api/v1/projects",
            json={"rootRelativePath": "x", "template": "minimal", "workspaceId": "bad"},
            headers=CLI,
        ),
        422,
        "WORKSPACE_ID_INVALID",
    )


def test_batch_workspace_moves_clears_and_is_all_or_nothing(client) -> None:
    a, b, c = _project(client, "a"), _project(client, "b"), _project(client, "c")
    thesis, drafts = _workspace(client, "Tesis"), _workspace(client, "Borradores")
    client.put(f"/api/v1/workspaces/{drafts['id']}/projects/{b['id']}", headers=JSON)

    def batch(ids, ws, expect=200):
        r = client.post(
            "/api/v1/projects/batch/workspace",
            json={"projectIds": ids, "workspaceId": ws},
            headers=JSON,
        )
        assert r.status_code == expect, r.text
        return r

    r = batch([c["id"], a["id"], b["id"]], thesis["id"])
    items = r.json()["items"]
    assert [i["id"] for i in items] == [c["id"], a["id"], b["id"]]  # request order
    assert {i["workspaceId"] for i in items} == {thesis["id"]}
    assert "settings" in items[0] and "rootAvailable" in items[0]  # same shape as list items
    assert (_count(client, thesis["id"]), _count(client, drafts["id"])) == (3, 0)

    r = batch([a["id"], b["id"]], None)
    assert [i["workspaceId"] for i in r.json()["items"]] == [None, None]
    assert (_count(client, thesis["id"]), _count(client, drafts["id"])) == (1, 0)

    # all or nothing: an unknown project or workspace changes nothing
    ghost = "00000000-0000-4000-8000-000000000000"
    assert_problem(batch([a["id"], ghost], drafts["id"], 404), 404, "PROJECT_NOT_FOUND")
    assert_problem(batch([a["id"]], ghost, 404), 404, "WORKSPACE_NOT_FOUND")
    assert (_ws_of(client, a["id"]), _ws_of(client, c["id"])) == (None, thesis["id"])
    assert _count(client, drafts["id"]) == 0

    # validation: size, duplicates, explicit workspaceId
    assert_problem(batch([], None, 422), 422, "VALIDATION_FAILED")
    assert_problem(batch([a["id"], a["id"]], None, 422), 422, "VALIDATION_FAILED")
    assert_problem(batch([str(i) for i in range(501)], None, 422), 422, "VALIDATION_FAILED")
    assert_problem(
        client.post(
            "/api/v1/projects/batch/workspace", json={"projectIds": [a["id"]]}, headers=JSON
        ),
        422,
        "VALIDATION_FAILED",
    )


def test_batch_lifecycle(client) -> None:
    a, b, c = _project(client, "a"), _project(client, "b"), _project(client, "c")
    thesis = _workspace(client, "Tesis")
    for p in (a, b, c):
        client.put(f"/api/v1/workspaces/{thesis['id']}/projects/{p['id']}", headers=JSON)

    def batch(ids, change, value, expect=200):
        r = client.post(
            "/api/v1/projects/batch/lifecycle",
            json={"projectIds": ids, "change": change, "value": value},
            headers=JSON,
        )
        assert r.status_code == expect, r.text
        return r

    items = batch([b["id"], a["id"]], "archive", True).json()["items"]
    assert [i["id"] for i in items] == [b["id"], a["id"]]
    assert all(i["archivedAt"] and not i["trashedAt"] for i in items)
    assert _names(client, status="archived") == ["a", "b"]
    assert _count(client, thesis["id"]) == 1  # active only

    items = batch([a["id"], c["id"]], "trash", True).json()["items"]
    assert all(i["trashedAt"] for i in items)
    assert _names(client, status="trashed") == ["a", "c"]
    assert _names(client, status="archived") == ["b"]  # trashed wins over archived
    assert _count(client, thesis["id"]) == 0

    batch([a["id"], c["id"]], "trash", False)
    batch([a["id"], b["id"]], "archive", False)
    assert _names(client, status="active") == ["a", "b", "c"]
    assert _count(client, thesis["id"]) == 3  # membership survived archive and trash

    # all or nothing
    ghost = "00000000-0000-4000-8000-000000000000"
    assert_problem(batch([a["id"], ghost], "trash", True, 404), 404, "PROJECT_NOT_FOUND")
    assert _names(client, status="trashed") == []
    assert_problem(batch([a["id"]], "delete", True, 422), 422, "VALIDATION_FAILED")
    assert_problem(batch([a["id"], a["id"]], "trash", True, 422), 422, "VALIDATION_FAILED")


def test_workspace_name_limit_matches_the_domain(client) -> None:
    assert _workspace(client, "x" * 80)["name"] == "x" * 80
    assert_problem(
        client.post("/api/v1/workspaces", json={"name": "y" * 81}, headers=JSON),
        422,
        "VALIDATION_FAILED",
    )


def test_archive_and_trash_lifecycle(client, workspace: Path) -> None:
    keep, old, gone = _project(client, "keep"), _project(client, "old"), _project(client, "gone")
    thesis = _workspace(client, "Tesis")
    for p in (keep, old, gone):
        client.put(f"/api/v1/workspaces/{thesis['id']}/projects/{p['id']}", headers=JSON)

    r = client.put(f"/api/v1/projects/{old['id']}/archive", json={"archived": True}, headers=JSON)
    assert r.status_code == 200 and r.json()["archivedAt"] is not None
    r = client.put(f"/api/v1/projects/{gone['id']}/trash", json={"trashed": True}, headers=JSON)
    assert r.status_code == 200 and r.json()["trashedAt"] is not None

    assert _names(client) == ["gone", "keep", "old"]  # default status=all (CLI/MCP unchanged)
    assert _names(client, status="active") == ["keep"]
    assert _names(client, status="archived") == ["old"]
    assert _names(client, status="trashed") == ["gone"]
    assert _names(client, status="active", workspace=thesis["id"]) == ["keep"]
    # projectCount counts active members only (what the workspace page lists)
    assert _count(client, thesis["id"]) == 1

    # trashing an archived project and restoring it brings it back to the archive
    client.put(f"/api/v1/projects/{old['id']}/trash", json={"trashed": True}, headers=JSON)
    assert _names(client, status="archived") == []
    client.put(f"/api/v1/projects/{old['id']}/trash", json={"trashed": False}, headers=JSON)
    assert _names(client, status="archived") == ["old"]
    client.put(f"/api/v1/projects/{old['id']}/archive", json={"archived": False}, headers=JSON)
    assert _names(client, status="active") == ["keep", "old"]

    # emptying the trash only unregisters: files stay on disk
    assert client.delete(f"/api/v1/projects/{gone['id']}", headers=JSON).status_code == 204
    assert _names(client, status="trashed") == []
    assert (workspace / "gone" / "main.tex").is_file()
    assert_problem(
        client.put(f"/api/v1/projects/{gone['id']}/trash", json={"trashed": False}, headers=JSON),
        404,
        "PROJECT_NOT_FOUND",
    )


def test_invalid_status_filter(client) -> None:
    assert_problem(client.get("/api/v1/projects", params={"status": "deleted"}, headers=CLI), 422)


def test_agents_cannot_change_workspaces_or_lifecycle(client, project) -> None:
    thesis = _workspace(client, "Tesis")
    agent = {**mcp(), "Content-Type": "application/json"}
    pid = project["id"]
    for method, url, body in (
        ("post", "/api/v1/workspaces", {"name": "x"}),
        ("patch", f"/api/v1/workspaces/{thesis['id']}", {"name": "y"}),
        ("delete", f"/api/v1/workspaces/{thesis['id']}", None),
        ("put", f"/api/v1/workspaces/{thesis['id']}/projects/{pid}", None),
        ("post", "/api/v1/projects/batch/workspace", {"projectIds": [pid], "workspaceId": None}),
        (
            "post",
            "/api/v1/projects/batch/lifecycle",
            {"projectIds": [pid], "change": "trash", "value": True},
        ),
        ("put", f"/api/v1/projects/{pid}/archive", {"archived": True}),
        ("put", f"/api/v1/projects/{pid}/trash", {"trashed": True}),
    ):
        r = getattr(client, method)(url, headers=agent, **({"json": body} if body else {}))
        assert_problem(r, 403, "HUMAN_REQUIRED")
    # reading is fine
    assert client.get("/api/v1/workspaces", headers=mcp()).status_code == 200


def test_projects_root_setting_and_legacy_env_alias(tmp_path: Path, monkeypatch) -> None:
    from latex_api.config import Settings

    new, old = tmp_path / "new", tmp_path / "old"
    for name in ("LATEXWS_PROJECTS_ROOT", "LATEXWS_WORKSPACE_DIR"):
        monkeypatch.delenv(name, raising=False)
    assert Settings().projects_root.name == "workspace"  # default: <data>/workspace
    assert Settings(projects_root=new).projects_root == new

    monkeypatch.setenv("LATEXWS_WORKSPACE_DIR", str(old))
    assert Settings().projects_root == old  # legacy alias still honoured
    monkeypatch.setenv("LATEXWS_PROJECTS_ROOT", str(new))
    assert Settings().projects_root == new  # the new name wins when both are set
    monkeypatch.delenv("LATEXWS_WORKSPACE_DIR")
    assert Settings().projects_root == new
