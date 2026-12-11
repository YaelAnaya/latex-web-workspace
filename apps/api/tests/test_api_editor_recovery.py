"""M2-05: editor lease, drafts, UI session; CLI writes blocked by dirty state/drafts."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from api_helpers import assert_problem, bearer
from files_helpers import bus_events, get_doc, purl, put_doc, register_thesis, sha
from sqlalchemy import update

from latex_api.application import recovery_service
from latex_api.infrastructure.db import tables as t
from latex_api.infrastructure.db.timefmt import to_db


@pytest.fixture
def settings(settings):
    return settings.model_copy(update={"watcher_enabled": False})


@pytest.fixture
def thesis(client, admin_token, workspace: Path) -> dict:
    return register_thesis(client, admin_token, workspace)


@pytest.fixture
def root(workspace: Path, thesis) -> Path:
    return workspace / "thesis"


@pytest.fixture
def cli(make_token) -> dict[str, str]:
    return bearer(make_token(kind="cli", scopes=["project:read", "files:write"]))


def acquire(client, pid, browser, **body):
    return client.post(purl(pid, "lease"), json=body, headers=browser)


def renew(client, pid, browser, generation, dirty=()):
    return client.put(
        purl(pid, "lease"),
        json={"generation": generation, "dirtyPaths": list(dirty)},
        headers=browser,
    )


def expire_lease(client, pid) -> None:
    engine = client.app.state.container.engine
    past = to_db(datetime.now(UTC) - timedelta(seconds=1))
    with engine.begin() as conn:
        conn.execute(
            update(t.editor_lease).where(t.editor_lease.c.project_id == pid).values(expires_at=past)
        )


def draft_body(path="main.tex", text="draft", generation="gen-1", version=1, **extra):
    return {
        "path": path,
        "text": text,
        "baseHash": extra.pop("baseHash", None),
        "eol": extra.pop("eol", "LF"),
        "bom": extra.pop("bom", False),
        "generation": generation,
        "bufferVersion": version,
        **extra,
    }


# --- lease -----------------------------------------------------------------------------


def test_lease_acquire_conflict_takeover_release(client, browser, thesis) -> None:
    pid = thesis["id"]
    assert client.get(purl(pid, "lease")).json() == {
        "active": False,
        "expiresAt": None,
        "dirtyPaths": [],
    }
    first = acquire(client, pid, browser, dirtyPaths=["main.tex"])
    assert first.status_code == 200, first.text
    lease = first.json()
    assert lease["heartbeatSeconds"] == 10 and lease["ttlSeconds"] == 30
    assert lease["dirtyPaths"] == ["main.tex"]
    status = client.get(purl(pid, "lease")).json()
    assert status["active"] is True and "generation" not in status

    assert_problem(acquire(client, pid, browser), 409, "LEASE_HELD")
    taken = acquire(client, pid, browser, takeover=True)
    assert taken.status_code == 200
    new_gen = taken.json()["generation"]
    assert new_gen != lease["generation"]
    # the old tab learns it lost the lease on its next heartbeat
    assert_problem(renew(client, pid, browser, lease["generation"]), 409, "LEASE_LOST")
    renewed = renew(client, pid, browser, new_gen, ["chapters/intro.tex"])
    assert renewed.status_code == 200 and renewed.json()["dirtyPaths"] == ["chapters/intro.tex"]
    assert_problem(
        client.delete(
            purl(pid, "lease"), params={"generation": lease["generation"]}, headers=browser
        ),
        409,
        "LEASE_LOST",
    )
    rel = client.delete(purl(pid, "lease"), params={"generation": new_gen}, headers=browser)
    assert rel.status_code == 204
    again = client.delete(purl(pid, "lease"), params={"generation": new_gen}, headers=browser)
    assert again.status_code == 204  # idempotent
    changes = [e["data"]["change"] for e in bus_events(client, pid) if e["type"] == "lease.changed"]
    assert changes == ["acquired", "taken_over", "updated", "released"]


def test_lease_expiry_allows_acquire_and_own_renewal(client, browser, thesis) -> None:
    pid = thesis["id"]
    gen = acquire(client, pid, browser).json()["generation"]
    expire_lease(client, pid)
    assert client.get(purl(pid, "lease")).json()["active"] is False
    # the same tab can come back if nobody took over
    assert renew(client, pid, browser, gen).status_code == 200
    expire_lease(client, pid)
    other = acquire(client, pid, browser)  # no takeover needed once expired
    assert other.status_code == 200 and other.json()["generation"] != gen
    assert_problem(renew(client, pid, browser, gen), 409, "LEASE_LOST")


def test_lease_validates_paths(client, browser, thesis) -> None:
    r = acquire(client, thesis["id"], browser, dirtyPaths=["../x"])
    assert_problem(r, 422, "PATH_TRAVERSAL")
    r = acquire(client, thesis["id"], browser, dirtyPaths=[".git/HEAD"])
    assert_problem(r, 422, "PATH_RESERVED")


def test_browser_only_endpoints_deny_cli_and_mcp(client, make_token, thesis) -> None:
    pid = thesis["id"]
    cli = bearer(make_token(kind="cli", scopes=["project:read", "files:write"]))
    mcp = bearer(make_token(kind="mcp", scopes=["project:read", "files:write"], project_id=pid))
    draft_delete = {"path": "main.tex", "generation": "g", "bufferVersion": 1}
    calls = [
        ("GET", purl(pid, "lease"), {}),
        ("POST", purl(pid, "lease"), {"json": {}}),
        ("PUT", purl(pid, "lease"), {"json": {"generation": "g"}}),
        ("DELETE", purl(pid, "lease"), {"params": {"generation": "g"}}),
        ("GET", purl(pid, "drafts"), {}),
        ("PUT", purl(pid, "drafts"), {"json": draft_body()}),
        ("DELETE", purl(pid, "drafts"), {"params": draft_delete}),
        ("GET", purl(pid, "session"), {}),
        ("PUT", purl(pid, "session"), {"json": {}}),
    ]  # fmt: skip
    for method, url, kwargs in calls:
        assert_problem(client.request(method, url, headers=mcp, **kwargs), 403, "HUMAN_REQUIRED")
        assert_problem(client.request(method, url, headers=cli, **kwargs), 403, "BROWSER_REQUIRED")


def test_browser_mutations_need_csrf(client, browser, thesis) -> None:
    r = client.post(purl(thesis["id"], "lease"), json={}, headers={"Origin": browser["Origin"]})
    assert_problem(r, 403, "CSRF_INVALID")


# --- drafts ----------------------------------------------------------------------------------


def test_draft_versioning_and_delete_semantics(client, browser, thesis, root) -> None:
    pid = thesis["id"]
    disk = sha((root / "main.tex").read_bytes())
    url = purl(pid, "drafts")
    r = client.put(url, json=draft_body(version=1, baseHash=disk), headers=browser)
    assert r.status_code == 200, r.text
    assert r.json()["diskHash"] == disk and r.json()["sizeBytes"] == 5 and r.json()["text"] is None
    assert (
        client.put(url, json=draft_body(text="v2", version=2), headers=browser).status_code == 200
    )
    assert_problem(
        client.put(url, json=draft_body(text="old", version=1), headers=browser),
        409,
        "DRAFT_VERSION_STALE",
    )
    same = client.put(url, json=draft_body(text="v2", version=2), headers=browser)
    assert same.status_code == 200  # idempotent retry
    assert_problem(
        client.put(url, json=draft_body(text="v2-other", version=2), headers=browser), 409
    )
    listing = client.get(url).json()["items"]
    assert [(d["path"], d["bufferVersion"], d["text"]) for d in listing] == [("main.tex", 2, None)]
    single = client.get(url, params={"path": "main.tex"}).json()["items"]
    assert single[0]["text"] == "v2" and single[0]["diskHash"] == disk
    assert client.get(url, params={"path": "refs.bib"}).json() == {"items": []}

    def delete(generation, version):
        return client.delete(
            url,
            params={"path": "main.tex", "generation": generation, "bufferVersion": version},
            headers=browser,
        )

    assert_problem(delete("gen-1", 1), 409, "DRAFT_VERSION_MISMATCH")
    assert_problem(delete("gen-other", 9), 409, "DRAFT_VERSION_MISMATCH")
    assert delete("gen-1", 2).status_code == 204
    assert delete("gen-1", 2).status_code == 204  # idempotent
    assert client.get(url).json() == {"items": []}
    # drafts are never published on the event bus
    assert not [e for e in bus_events(client, pid) if "draft" in e["type"]]


def test_draft_unicode_eol_bom_round_trip(client, browser, thesis) -> None:
    url = purl(thesis["id"], "drafts")
    text = "Ωmega 😀\n\tindent\n"
    r = client.put(url, json=draft_body(text=text, eol="CRLF", bom=True), headers=browser)
    assert r.status_code == 200
    got = client.get(url, params={"path": "main.tex"}).json()["items"][0]
    assert (got["text"], got["eol"], got["bom"]) == (text, "CRLF", True)
    assert got["sizeBytes"] == len(text.encode())


def test_draft_quota_and_size(client, browser, thesis, monkeypatch) -> None:
    url = purl(thesis["id"], "drafts")
    huge = "x" * (5 * 1024 * 1024 + 1)
    assert_problem(
        client.put(url, json=draft_body(text=huge), headers=browser), 413, "DRAFT_TOO_LARGE"
    )
    monkeypatch.setattr(recovery_service, "MAX_PROJECT_DRAFT_BYTES", 10)
    assert (
        client.put(url, json=draft_body(path="a.tex", text="12345"), headers=browser).status_code
        == 200
    )
    # replacing the same path does not double count
    assert (
        client.put(
            url, json=draft_body(path="a.tex", text="1234567", version=2), headers=browser
        ).status_code
        == 200
    )
    r = client.put(url, json=draft_body(path="b.tex", text="12345"), headers=browser)
    assert_problem(r, 409, "DRAFT_QUOTA_EXCEEDED")
    monkeypatch.setattr(recovery_service, "MAX_DRAFTS_PER_PROJECT", 1)
    monkeypatch.setattr(recovery_service, "MAX_PROJECT_DRAFT_BYTES", 10**9)
    r = client.put(url, json=draft_body(path="c.tex", text="1"), headers=browser)
    assert_problem(r, 409, "DRAFT_QUOTA_EXCEEDED")


def test_draft_requires_lease_generation_when_lease_active(client, browser, thesis) -> None:
    pid = thesis["id"]
    gen = acquire(client, pid, browser).json()["generation"]
    url = purl(pid, "drafts")
    assert_problem(
        client.put(url, json=draft_body(generation="stale-tab"), headers=browser),
        409,
        "LEASE_CONFLICT",
    )
    assert client.put(url, json=draft_body(generation=gen), headers=browser).status_code == 200


def test_draft_validation(client, browser, thesis) -> None:
    url = purl(thesis["id"], "drafts")
    assert_problem(
        client.put(url, json=draft_body(path="../x"), headers=browser), 422, "PATH_TRAVERSAL"
    )
    assert_problem(client.put(url, json=draft_body(baseHash="nothex"), headers=browser), 422)
    assert_problem(client.put(url, json=draft_body(version=-1), headers=browser), 422)
    assert_problem(client.put(url, json=draft_body(extra=1), headers=browser), 422)


def test_save_with_generation_removes_confirmed_draft_only(client, browser, thesis, root) -> None:
    pid = thesis["id"]
    gen = acquire(client, pid, browser).json()["generation"]
    disk = sha((root / "main.tex").read_bytes())
    client.put(purl(pid, "drafts"), json=draft_body(generation=gen, version=5), headers=browser)
    # a save of an older buffer version keeps the newer draft
    r = put_doc(client, pid, "main.tex", "v4\n", browser, if_match=disk, generation=gen, version=4)
    assert r.status_code == 200, r.text
    assert len(client.get(purl(pid, "drafts")).json()["items"]) == 1
    r = put_doc(
        client, pid, "main.tex", "v5\n", browser, if_match=sha(b"v4\n"), generation=gen, version=5
    )
    assert r.status_code == 200 and r.json()["generation"] == gen and r.json()["version"] == 5
    assert client.get(purl(pid, "drafts")).json() == {"items": []}
    event = [e for e in bus_events(client, pid) if e["type"] == "document.changed"][-1]
    assert event["data"] == {"path": "main.tex", "diskHash": sha(b"v5\n"), "origin": "ui"}


def test_browser_save_needs_the_lease_when_one_is_active(client, browser, thesis, root) -> None:
    pid = thesis["id"]
    gen = acquire(client, pid, browser).json()["generation"]
    disk = sha((root / "main.tex").read_bytes())
    r = put_doc(client, pid, "main.tex", "x\n", browser, if_match=disk)
    assert_problem(r, 409, "LEASE_CONFLICT")
    r = put_doc(
        client, pid, "main.tex", "x\n", browser, if_match=disk, generation="other", version=1
    )
    assert_problem(r, 409, "LEASE_CONFLICT")
    r = put_doc(client, pid, "main.tex", "x\n", browser, if_match=disk, generation=gen, version=1)
    assert r.status_code == 200


# --- non-browser writes blocked by editor state ---------------------------------------------


def test_cli_write_blocked_by_dirty_lease_then_draft(client, browser, cli, thesis, root) -> None:
    pid = thesis["id"]
    disk = sha((root / "main.tex").read_bytes())
    gen = acquire(client, pid, browser, dirtyPaths=["main.tex"]).json()["generation"]
    blocked = put_doc(client, pid, "main.tex", "cli\n", cli, if_match=disk)
    assert_problem(blocked, 409, "DIRTY_DOCUMENT")
    # other files are fine
    refs = sha((root / "refs.bib").read_bytes())
    assert put_doc(client, pid, "refs.bib", "@misc{x}\n", cli, if_match=refs).status_code == 200
    # an expired lease no longer blocks, but a pending draft does
    client.put(purl(pid, "drafts"), json=draft_body(generation=gen, version=3), headers=browser)
    expire_lease(client, pid)
    assert_problem(
        put_doc(client, pid, "main.tex", "cli\n", cli, if_match=disk), 409, "DIRTY_DOCUMENT"
    )
    # rename/delete of a parent of a drafted path are blocked too
    (root / "chapters" / "intro.tex").write_text("x")
    client.put(
        purl(pid, "drafts"),
        json=draft_body(path="chapters/intro.tex", generation=gen),
        headers=browser,
    )
    manifest = client.get(
        purl(pid, "files/manifest"), params={"path": "chapters"}, headers=cli
    ).json()
    r = client.delete(
        purl(pid, "files"),
        params={"path": "chapters", "expectedHash": manifest["hash"], "confirm": "true"},
        headers=cli,
    )
    assert_problem(r, 409, "DIRTY_DOCUMENT")
    r = client.post(
        purl(pid, "files/rename"),
        json={"from": "chapters", "to": "parts", "manifestHash": manifest["hash"]},
        headers=cli,
    )
    assert_problem(r, 409, "DIRTY_DOCUMENT")
    # the drafts are resolved in the editor → the CLI may write
    for path in ("main.tex", "chapters/intro.tex"):
        client.delete(
            purl(pid, "drafts"),
            params={"path": path, "generation": gen, "bufferVersion": 99},
            headers=browser,
        )
    assert put_doc(client, pid, "main.tex", "cli\n", cli, if_match=disk).status_code == 200
    assert get_doc(client, pid, "main.tex", cli).json()["text"] == "cli\n"


def test_dirty_check_is_case_insensitive(client, browser, cli, thesis, root) -> None:
    pid = thesis["id"]
    acquire(client, pid, browser, dirtyPaths=["MAIN.tex"])
    disk = sha((root / "main.tex").read_bytes())
    assert_problem(put_doc(client, pid, "main.tex", "x", cli, if_match=disk), 409, "DIRTY_DOCUMENT")


# --- session ------------------------------------------------------------------------------------


def test_session_round_trip_and_validation(client, browser, thesis) -> None:
    pid = thesis["id"]
    url = purl(pid, "session")
    empty = client.get(url).json()
    assert empty == {"activePath": None, "tabs": [], "layout": {}, "viewer": {}, "updatedAt": None}
    body = {
        "activePath": "chapters/intro.tex",
        "tabs": [
            {"path": "main.tex", "cursor": {"line": 3, "character": 7}, "scrollTop": 120.5},
            {"path": "chapters/intro.tex", "cursor": {"line": 0, "character": 0}},
        ],
        "layout": {"sidebar": 240, "panels": ["tree", "pdf"]},
        "viewer": {"page": 3, "zoom": 1.25},
    }
    r = client.put(url, json=body, headers=browser)
    assert r.status_code == 200, r.text
    got = client.get(url).json()
    assert got["activePath"] == "chapters/intro.tex"
    assert [t["path"] for t in got["tabs"]] == ["main.tex", "chapters/intro.tex"]
    assert got["tabs"][0] == {
        "path": "main.tex",
        "cursor": {"line": 3, "character": 7},
        "scrollTop": 120.5,
    }
    assert got["layout"] == body["layout"] and got["viewer"] == body["viewer"]
    assert got["updatedAt"] is not None
    # reordering replaces the tab order
    body["tabs"].reverse()
    client.put(url, json=body, headers=browser)
    assert [t["path"] for t in client.get(url).json()["tabs"]] == ["chapters/intro.tex", "main.tex"]

    dup = dict(body, tabs=[body["tabs"][0], body["tabs"][0]])
    assert_problem(client.put(url, json=dup, headers=browser), 422, "SESSION_INVALID")
    big = dict(body, layout={"x": "y" * 20_000})
    assert_problem(client.put(url, json=big, headers=browser), 413, "SESSION_TOO_LARGE")
    bad_path = dict(body, activePath="../etc")
    assert_problem(client.put(url, json=bad_path, headers=browser), 422, "PATH_TRAVERSAL")
    negative = dict(body, tabs=[{"path": "a.tex", "cursor": {"line": -1, "character": 0}}])
    assert_problem(client.put(url, json=negative, headers=browser), 422)
    too_many = dict(
        body,
        tabs=[{"path": f"f{i}.tex", "cursor": {"line": 0, "character": 0}} for i in range(101)],
    )
    assert_problem(client.put(url, json=too_many, headers=browser), 422)
    assert_problem(client.put(url, json=dict(body, unknown=1), headers=browser), 422)


def test_unregister_cascades_editor_state(client, browser, admin_token, thesis) -> None:
    pid = thesis["id"]
    gen = acquire(client, pid, browser).json()["generation"]
    assert client.put(
        purl(pid, "drafts"), json=draft_body(generation=gen), headers=browser
    ).is_success
    client.put(purl(pid, "session"), json={"activePath": "main.tex"}, headers=browser)
    r = client.delete(f"/api/v1/projects/{pid}", headers=bearer(admin_token))
    assert r.status_code == 204
    engine = client.app.state.container.engine
    from sqlalchemy import func, select

    with engine.connect() as conn:
        for table in (t.editor_lease, t.draft, t.session, t.session_tab):
            assert conn.execute(select(func.count()).select_from(table)).scalar() == 0


# --- FR-12: a pending recovery draft of another generation is never silently replaced ---------


def _pending_draft(client, pid, path="main.tex") -> dict:
    items = client.get(purl(pid, "drafts"), params={"path": path}).json()["items"]
    assert len(items) == 1
    return items[0]


def test_new_generation_cannot_overwrite_pending_recovery_draft(
    client, browser, thesis, root
) -> None:
    """Crash with unsaved work (gen A) → reopen (gen B) → "Later" → type → A's text survives."""
    pid = thesis["id"]
    url = purl(pid, "drafts")
    disk = sha((root / "main.tex").read_bytes())
    gen_a = acquire(client, pid, browser).json()["generation"]
    body_a = draft_body(text="A: unsaved work", generation=gen_a, version=5, baseHash=disk)
    assert client.put(url, json=body_a, headers=browser).status_code == 200
    expire_lease(client, pid)  # the browser crashed: no release, the lease lapses

    gen_b = acquire(client, pid, browser).json()["generation"]
    # The user chose "Later", opened main.tex from disk and typed one character.
    typed = draft_body(text="disk+x", generation=gen_b, version=1, baseHash=disk)
    problem = assert_problem(client.put(url, json=typed, headers=browser), 409)
    assert problem["code"] == "DRAFT_RECOVERY_PENDING"
    pending = problem["pendingDraft"]
    assert pending["path"] == "main.tex" and pending["baseHash"] == disk
    assert (pending["generation"], pending["bufferVersion"]) == (gen_a, 5)
    assert pending["updatedAt"] == _pending_draft(client, pid)["updatedAt"]
    # Restore still offers the original text.
    stored = _pending_draft(client, pid)
    assert (stored["text"], stored["generation"], stored["bufferVersion"]) == (
        "A: unsaved work",
        gen_a,
        5,
    )

    # A supersede must name that exact draft.
    for supersede in ({"generation": gen_a, "version": 4}, {"generation": "other", "version": 5}):
        r = client.put(url, json=dict(typed, supersede=supersede), headers=browser)
        assert_problem(r, 409, "DRAFT_RECOVERY_PENDING")
    assert _pending_draft(client, pid)["text"] == "A: unsaved work"

    # Restore → the restored buffer becomes the new generation's draft.
    restored = draft_body(text="A: unsaved work", generation=gen_b, version=2, baseHash=disk)
    r = client.put(
        url, json=dict(restored, supersede={"generation": gen_a, "version": 5}), headers=browser
    )
    assert r.status_code == 200, r.text
    assert (r.json()["generation"], r.json()["bufferVersion"]) == (gen_b, 2)
    # From now on the draft is ours: same-generation semantics, supersede is irrelevant.
    nxt = draft_body(text="A: unsaved work!", generation=gen_b, version=3, baseHash=disk)
    assert client.put(url, json=nxt, headers=browser).status_code == 200
    stale = dict(nxt, bufferVersion=1, supersede={"generation": gen_a, "version": 5})
    assert_problem(client.put(url, json=stale, headers=browser), 409, "DRAFT_VERSION_STALE")
    assert _pending_draft(client, pid)["text"] == "A: unsaved work!"


def test_discarding_the_pending_draft_lets_the_new_generation_write(
    client, browser, thesis
) -> None:
    pid = thesis["id"]
    url = purl(pid, "drafts")
    gen_a = acquire(client, pid, browser).json()["generation"]
    client.put(url, json=draft_body(text="A", generation=gen_a, version=3), headers=browser)
    expire_lease(client, pid)
    gen_b = acquire(client, pid, browser).json()["generation"]
    body_b = draft_body(text="B", generation=gen_b, version=1)
    assert_problem(client.put(url, json=body_b, headers=browser), 409, "DRAFT_RECOVERY_PENDING")
    # Discard (explicit, confirmed in the UI) deletes exactly the foreign draft …
    r = client.delete(
        url,
        params={"path": "main.tex", "generation": gen_a, "bufferVersion": 3},
        headers=browser,
    )
    assert r.status_code == 204
    # … after which the normal write succeeds.
    assert client.put(url, json=body_b, headers=browser).status_code == 200
    assert _pending_draft(client, pid)["text"] == "B"


def test_takeover_does_not_overwrite_the_previous_tabs_draft(client, browser, thesis) -> None:
    pid = thesis["id"]
    url = purl(pid, "drafts")
    gen_a = acquire(client, pid, browser).json()["generation"]
    client.put(url, json=draft_body(text="A", generation=gen_a, version=2), headers=browser)
    gen_b = acquire(client, pid, browser, takeover=True).json()["generation"]
    r = client.put(url, json=draft_body(text="B", generation=gen_b, version=1), headers=browser)
    assert_problem(r, 409, "DRAFT_RECOVERY_PENDING")
    # Drafts for other paths are unaffected.
    other = draft_body(path="refs.bib", text="B", generation=gen_b, version=1)
    assert client.put(url, json=other, headers=browser).status_code == 200


def test_draft_survives_backend_restart_and_is_recoverable(settings, workspace) -> None:
    """FR-12: persist a draft, restart browser *and* backend, compare with disk, restore."""
    from api_helpers import ORIGIN, SECRET
    from fastapi.testclient import TestClient

    from latex_api.main import create_app

    def login(c: TestClient, admin: str) -> dict[str, str]:
        code = c.post("/api/v1/auth/browser-codes", json={}, headers=bearer(admin)).json()["code"]
        r = c.post("/api/v1/auth/session", json={"code": code}, headers={"Origin": ORIGIN})
        assert r.status_code == 201, r.text
        return {"Origin": ORIGIN, "X-CSRF-Token": r.json()["csrfToken"]}

    with TestClient(create_app(settings)) as first:
        admin = first.post("/api/v1/auth/bootstrap", json={"secret": SECRET}).json()["token"]
        pid = register_thesis(first, admin, workspace)["id"]
        disk = sha((workspace / "thesis" / "main.tex").read_bytes())
        h1 = login(first, admin)
        gen_a = acquire(first, pid, h1).json()["generation"]
        body = draft_body(text="unsaved ✓\n", generation=gen_a, version=7, baseHash=disk)
        assert first.put(purl(pid, "drafts"), json=body, headers=h1).status_code == 200
        # browser closed without releasing the lease; the API process stops

    with TestClient(create_app(settings)) as second:  # new process, same state dir
        h2 = login(second, admin)  # restarted browser: new cookie session
        items = second.get(purl(pid, "drafts")).json()["items"]
        assert [(d["path"], d["generation"], d["bufferVersion"]) for d in items] == [
            ("main.tex", gen_a, 7)
        ]
        # compare with disk: the draft's base is still the disk revision
        assert items[0]["baseHash"] == items[0]["diskHash"] == disk
        assert _pending_draft(second, pid)["text"] == "unsaved ✓\n"
        expire_lease(second, pid)
        gen_b = acquire(second, pid, h2).json()["generation"]
        # cancelling the restore keeps the recovery option: an unrelated write cannot replace it
        typed = draft_body(text="other", generation=gen_b, version=1, baseHash=disk)
        r = second.put(purl(pid, "drafts"), json=typed, headers=h2)
        assert_problem(r, 409, "DRAFT_RECOVERY_PENDING")
        # restore: into the buffer (draft of the new generation), never to disk
        restored = draft_body(
            text="unsaved ✓\n",
            generation=gen_b,
            version=2,
            baseHash=disk,
            supersede={"generation": gen_a, "version": 7},
        )
        assert second.put(purl(pid, "drafts"), json=restored, headers=h2).status_code == 200
        assert sha((workspace / "thesis" / "main.tex").read_bytes()) == disk
        assert _pending_draft(second, pid)["generation"] == gen_b


# --- browser file mutations honour the editor lease (FR-01) ----------------------------------


def _manifest(client, pid, path) -> str:
    return client.get(purl(pid, "files/manifest"), params={"path": path}).json()["hash"]


def _is_dir(client, pid, path) -> bool:
    return client.get(purl(pid, "files/manifest"), params={"path": path}).json()["kind"] == "dir"


def _delete(client, pid, path, headers, generation=None):
    params = {"path": path, "expectedHash": _manifest(client, pid, path), "confirm": "true"}
    if generation is not None:
        params["generation"] = generation
    return client.delete(purl(pid, "files"), params=params, headers=headers)


def _rename(client, pid, src, dst, headers, generation=None):
    key = "manifestHash" if _is_dir(client, pid, src) else "baseHash"
    body = {"from": src, "to": dst, key: _manifest(client, pid, src)}
    if generation is not None:
        body["generation"] = generation
    return client.post(purl(pid, "files/rename"), json=body, headers=headers)


def _mkdir(client, pid, path, headers, generation=None):
    data = {"path": path, "kind": "directory"}
    if generation is not None:
        data["generation"] = generation
    return client.post(purl(pid, "files"), data=data, headers=headers)


def _upload(client, pid, path, headers, generation=None):
    data = {"path": path, "kind": "asset"}
    if generation is not None:
        data["generation"] = generation
    files = {"file": ("x.png", b"\x89PNG\r\n\x1a\n", "image/png")}
    return client.post(purl(pid, "files"), data=data, files=files, headers=headers)


def test_browser_file_mutations_need_the_lease(client, browser, thesis, root) -> None:
    pid = thesis["id"]
    # No active lease: browser mutations work without a generation (as before).
    assert _mkdir(client, pid, "free", browser).status_code == 201
    gen = acquire(client, pid, browser, dirtyPaths=["chapters/intro.tex"]).json()["generation"]
    for generation in (None, "another-tab"):
        assert_problem(_mkdir(client, pid, "d1", browser, generation), 409, "LEASE_CONFLICT")
        assert_problem(_upload(client, pid, "a.png", browser, generation), 409, "LEASE_CONFLICT")
        r = _rename(client, pid, "chapters", "parts", browser, generation)
        assert_problem(r, 409, "LEASE_CONFLICT")
        # another tab cannot delete a directory holding the lease holder's dirty file
        assert_problem(_delete(client, pid, "chapters", browser, generation), 409, "LEASE_CONFLICT")
    assert (root / "chapters" / "intro.tex").is_file()
    assert not (root / "d1").exists() and not (root / "a.png").exists()

    # The lease holder may change the tree (it resolves its own dirty buffers in the UI).
    assert _mkdir(client, pid, "d1", browser, gen).status_code == 201
    assert _upload(client, pid, "a.png", browser, gen).status_code == 201
    assert _rename(client, pid, "d1", "d2", browser, gen).status_code == 200
    assert _delete(client, pid, "d2", browser, gen).status_code == 204
    assert _delete(client, pid, "chapters", browser, gen).status_code == 204


def test_browser_rename_delete_keep_pending_recovery_drafts(client, browser, thesis, root) -> None:
    pid = thesis["id"]
    gen_a = acquire(client, pid, browser).json()["generation"]
    body = draft_body(path="chapters/intro.tex", text="A", generation=gen_a, version=4)
    assert client.put(purl(pid, "drafts"), json=body, headers=browser).status_code == 200
    # The lease holder may move its own drafted file.
    assert _rename(client, pid, "chapters", "parts", browser, gen_a).status_code == 200
    assert _rename(client, pid, "parts", "chapters", browser, gen_a).status_code == 200
    expire_lease(client, pid)  # crash

    gen_b = acquire(client, pid, browser).json()["generation"]
    for r in (
        _rename(client, pid, "chapters", "parts", browser, gen_b),
        _rename(client, pid, "chapters/intro.tex", "intro.tex", browser, gen_b),
        _delete(client, pid, "chapters", browser, gen_b),
        _delete(client, pid, "chapters/intro.tex", browser, gen_b),
    ):
        assert_problem(r, 409, "DRAFT_RECOVERY_PENDING")
    assert (root / "chapters" / "intro.tex").is_file()
    # unrelated paths are fine
    assert _rename(client, pid, "refs.bib", "refs2.bib", browser, gen_b).status_code == 200
    # Discarding the foreign draft unblocks the operation.
    client.delete(
        purl(pid, "drafts"),
        params={"path": "chapters/intro.tex", "generation": gen_a, "bufferVersion": 4},
        headers=browser,
    )
    assert _delete(client, pid, "chapters", browser, gen_b).status_code == 204
