"""Workspaces (many-to-many groups of projects) and project lifecycle (archive, trash)."""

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


def test_projects_belong_to_many_workspaces(client, workspace: Path) -> None:
    a, b = _project(client, "chapter-a"), _project(client, "chapter-b")
    thesis, drafts = _workspace(client, "Tesis"), _workspace(client, "Borradores")
    for ws_id, p in ((thesis["id"], a), (thesis["id"], b), (drafts["id"], a)):
        r = client.put(f"/api/v1/workspaces/{ws_id}/projects/{p['id']}", headers=JSON)
        assert r.status_code == 200, r.text
    # idempotent
    again = client.put(f"/api/v1/workspaces/{thesis['id']}/projects/{a['id']}", headers=JSON)
    assert again.json()["projectCount"] == 2

    got = client.get(f"/api/v1/projects/{a['id']}", headers=CLI).json()
    assert sorted(got["workspaceIds"]) == sorted([thesis["id"], drafts["id"]])
    assert _names(client, workspace=thesis["id"]) == ["chapter-a", "chapter-b"]
    assert _names(client, workspace=drafts["id"]) == ["chapter-a"]

    removed = client.delete(f"/api/v1/workspaces/{thesis['id']}/projects/{b['id']}", headers=JSON)
    assert removed.json()["projectCount"] == 1
    assert _names(client, workspace=thesis["id"]) == ["chapter-a"]

    # deleting a workspace never touches projects or files
    client.delete(f"/api/v1/workspaces/{drafts['id']}", headers=JSON)
    assert client.get(f"/api/v1/projects/{a['id']}", headers=CLI).json()["workspaceIds"] == [
        thesis["id"]
    ]
    assert (workspace / "chapter-a" / "main.tex").is_file()
    assert_problem(
        client.get("/api/v1/projects", params={"workspace": drafts["id"]}, headers=CLI),
        404,
        "WORKSPACE_NOT_FOUND",
    )
    assert_problem(
        client.put(f"/api/v1/workspaces/{thesis['id']}/projects/{drafts['id']}", headers=JSON),
        404,
        "PROJECT_NOT_FOUND",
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
    # trashed members do not count
    assert client.get(f"/api/v1/workspaces/{thesis['id']}", headers=CLI).json()["projectCount"] == 2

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
        ("put", f"/api/v1/projects/{pid}/archive", {"archived": True}),
        ("put", f"/api/v1/projects/{pid}/trash", {"trashed": True}),
    ):
        r = getattr(client, method)(url, headers=agent, **({"json": body} if body else {}))
        assert_problem(r, 403, "HUMAN_REQUIRED")
    # reading is fine
    assert client.get("/api/v1/workspaces", headers=mcp()).status_code == 200
