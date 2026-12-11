"""M2-04: filesystem watcher → events (origin external), dedupe of our own writes, re-scan."""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

import pytest
from api_helpers import ORIGIN, bearer
from files_helpers import (
    collect,
    purl,
    put_doc,
    recv_until,
    register_thesis,
    sha,
    wait_watching,
)

from latex_api.application.clock import SystemClock
from latex_api.application.project_locks import ProjectLocks
from latex_api.domain.files import TreeNode
from latex_api.infrastructure.fs.project_files import LocalProjectFiles
from latex_api.infrastructure.fs.watcher import WatcherSupervisor, _ProjectWatch, diff_snapshots

# --- pure diff -------------------------------------------------------------------------------


def F(h: str) -> TreeNode:  # noqa: N802
    return TreeNode(False, h)


D = TreeNode(True)


def test_diff_created_deleted_changed() -> None:
    old = {"a.tex": F("1"), "b.tex": F("2"), "d": D, "d/x.tex": F("3")}
    new = {"a.tex": F("9"), "c.png": F("4"), "d": D}
    events = diff_snapshots(old, new)
    assert ("document.changed", {"path": "a.tex", "diskHash": "9"}) in events
    assert ("file.created", {"path": "c.png", "kind": "asset", "diskHash": "4"}) in events
    assert ("file.deleted", {"path": "b.tex", "kind": "file"}) in events
    assert ("file.deleted", {"path": "d/x.tex", "kind": "file"}) in events
    assert len(events) == 4


def test_diff_renames_files_and_directories() -> None:
    old = {"a.tex": F("1"), "ch": D, "ch/i.tex": F("2"), "ch/sub": D}
    new = {"b.tex": F("1"), "parts": D, "parts/i.tex": F("2"), "parts/sub": D}
    events = diff_snapshots(old, new)
    assert sorted(events, key=str) == sorted(
        [
            ("file.renamed", {"from": "a.tex", "to": "b.tex", "kind": "file", "diskHash": "1"}),
            ("file.renamed", {"from": "ch", "to": "parts", "kind": "dir", "diskHash": None}),
        ],
        key=str,
    )


def test_diff_new_directory_reported_once() -> None:
    events = diff_snapshots({}, {"fig": D, "fig/a.png": F("1"), "fig/b": D})
    assert events == [("file.created", {"path": "fig", "kind": "dir"})]


class _Recorder:
    def __init__(self) -> None:
        self.events: list[tuple[str, str, dict]] = []

    def publish(self, project_id: str, event_type: str, data: dict) -> None:
        self.events.append((project_id, event_type, dict(data)))


def test_rescan_reports_offline_changes_and_skips_noted_writes(tmp_path: Path) -> None:
    workspace = tmp_path / "ws"
    (workspace / "p" / "chapters").mkdir(parents=True)
    (workspace / "p" / "main.tex").write_text("main")
    (workspace / "p" / "chapters" / "a.tex").write_text("a")
    (workspace / "p" / ".git").mkdir()
    (workspace / "p" / ".git" / "HEAD").write_text("ref")
    fs = LocalProjectFiles(workspace)
    bus = _Recorder()
    sup = WatcherSupervisor(
        fs=fs,
        bus=bus,
        subscriber_count=lambda _pid: 0,
        locks=ProjectLocks(),
        uow_factory=None,  # type: ignore[arg-type]
        clock=SystemClock(),
    )
    watch = _ProjectWatch("pid", "p")
    sup._watches["pid"] = watch
    sup._rescan(watch)
    assert bus.events == [] and set(watch.snapshot) == {"main.tex", "chapters", "chapters/a.tex"}
    # our own write (noted) and an external write while idle
    (workspace / "p" / "main.tex").write_text("ours")
    sup.note_written("pid", "main.tex", sha(b"ours"))
    (workspace / "p" / "chapters" / "a.tex").write_text("theirs")
    (workspace / "p" / "chapters" / "a.tex").rename(workspace / "p" / "chapters" / "b.tex")
    (workspace / "p" / ".git" / "HEAD").write_text("changed")  # reserved: ignored
    sup._rescan(watch)
    # content changed before the rename, so it is reported as delete + create
    assert bus.events == [
        ("pid", "file.deleted", {"path": "chapters/a.tex", "kind": "file", "origin": "external"}),
        (
            "pid",
            "file.created",
            {
                "path": "chapters/b.tex",
                "kind": "file",
                "diskHash": sha(b"theirs"),
                "origin": "external",
            },
        ),
    ]
    # _process probes only the given paths
    bus.events.clear()
    (workspace / "p" / "new").mkdir()
    (workspace / "p" / "new" / "x.tex").write_text("x")
    sup._process(watch, {"new/x.tex"})  # parent unknown → promoted to "new"
    assert bus.events == [
        ("pid", "file.created", {"path": "new", "kind": "dir", "origin": "external"})
    ]
    assert watch.snapshot["new/x.tex"] == TreeNode(False, sha(b"x"))
    bus.events.clear()
    sup._process(watch, {"new", "new/x.tex"})  # nothing changed
    assert bus.events == []


# --- integration with the real OS watcher ------------------------------------------------------


@pytest.fixture
def settings(settings):
    return settings.model_copy(update={"watcher_tick_seconds": 0.05, "watcher_idle_seconds": 0.5})


@pytest.fixture
def thesis(client, admin_token, workspace: Path) -> dict:
    return register_thesis(client, admin_token, workspace)


def _ws(client, pid, token):
    return client.websocket_connect(f"/api/v1/projects/{pid}/events", headers=bearer(token))


def _subscribe(ws) -> None:
    ws.send_text(json.dumps({"type": "subscribe"}))
    assert json.loads(ws.receive_text())["type"] == "subscribed"


def _is(event_type: str, **data):
    def pred(msg: dict) -> bool:
        return msg.get("type") == event_type and all(
            msg.get("data", {}).get(k) == v for k, v in data.items()
        )

    return pred


def test_external_edit_emits_document_changed(client, admin_token, thesis, workspace) -> None:
    pid = thesis["id"]
    root = workspace / "thesis"
    with _ws(client, pid, admin_token) as ws:
        _subscribe(ws)
        wait_watching(client, pid)
        new = b"\\documentclass{article}\n% edited in another editor\n"
        (root / "main.tex").write_bytes(new)
        event = recv_until(ws, _is("document.changed", path="main.tex"))
        assert event["data"] == {"path": "main.tex", "diskHash": sha(new), "origin": "external"}

        (root / "chapters" / "results.tex").write_text("results")
        created = recv_until(ws, _is("file.created", path="chapters/results.tex"))
        assert created["data"]["origin"] == "external"
        assert created["data"]["diskHash"] == sha(b"results")

        os.remove(root / "refs.bib")
        deleted = recv_until(ws, _is("file.deleted", path="refs.bib"))
        assert deleted["data"] == {"path": "refs.bib", "kind": "file", "origin": "external"}

        os.rename(root / "chapters" / "results.tex", root / "chapters" / "outcome.tex")
        msg = recv_until(
            ws,
            lambda m: (
                m.get("type") in ("file.renamed", "file.created")
                and "outcome.tex" in json.dumps(m.get("data"))
            ),
        )
        if msg["type"] == "file.renamed":  # same OS batch (usual case)
            assert msg["data"]["from"] == "chapters/results.tex"
            assert msg["data"]["to"] == "chapters/outcome.tex"
            assert msg["data"]["origin"] == "external"


def test_own_save_is_not_duplicated_by_the_watcher(
    client, browser, admin_token, thesis, workspace
) -> None:
    pid = thesis["id"]
    root = workspace / "thesis"
    disk = sha((root / "main.tex").read_bytes())
    with _ws(client, pid, admin_token) as ws:
        _subscribe(ws)
        wait_watching(client, pid)
        r = put_doc(client, pid, "main.tex", "saved from the UI\n", browser, if_match=disk)
        assert r.status_code == 200, r.text
        events = collect(ws, 2.5)
    changed = [e for e in events if e.get("type") == "document.changed"]
    assert [e["data"] for e in changed] == [
        {"path": "main.tex", "diskHash": sha(b"saved from the UI\n"), "origin": "ui"}
    ]
    assert not [e for e in events if e.get("data", {}).get("origin") == "external"]


def test_own_file_operations_not_duplicated(
    client, browser, admin_token, thesis, workspace
) -> None:
    pid = thesis["id"]
    root = workspace / "thesis"
    with _ws(client, pid, admin_token) as ws:
        _subscribe(ws)
        wait_watching(client, pid)
        h = browser | {"Origin": ORIGIN}
        assert (
            client.post(
                purl(pid, "files"), data={"path": "figs", "kind": "directory"}, headers=h
            ).status_code
            == 201
        )
        refs = sha((root / "refs.bib").read_bytes())
        r = client.post(
            purl(pid, "files/rename"),
            json={"from": "refs.bib", "to": "figs/refs.bib", "baseHash": refs},
            headers=h,
        )
        assert r.status_code == 200, r.text
        r = put_doc(client, pid, "figs/new.tex", "n", browser, create=True)
        assert r.status_code == 201
        events = collect(ws, 2.5)
    kinds = [
        (e["type"], e["data"].get("origin"))
        for e in events
        if e.get("type", "").startswith("file.")
    ]
    assert kinds == [("file.created", "ui"), ("file.renamed", "ui"), ("file.created", "ui")]


def test_watcher_idles_out_and_rescans_on_restart(
    client, admin_token, browser, thesis, workspace
) -> None:
    pid = thesis["id"]
    root = workspace / "thesis"
    watcher = client.app.state.container.watcher
    with _ws(client, pid, admin_token) as ws:
        _subscribe(ws)
        wait_watching(client, pid)
    deadline = time.monotonic() + 10
    while watcher.is_watching(pid):  # no subscriber, no lease → stops after idle_seconds
        assert time.monotonic() < deadline, "watcher did not stop"
        time.sleep(0.05)
    (root / "offline.tex").write_text("written while nobody watched")
    # an active lease (no WS subscriber) restarts the watcher; the re-scan reports the change
    assert client.post(purl(pid, "lease"), json={}, headers=browser).status_code == 200
    deadline = time.monotonic() + 10
    from files_helpers import bus_events

    while not [e for e in bus_events(client, pid) if e["type"] == "file.created"]:
        assert time.monotonic() < deadline, "re-scan did not report the offline change"
        time.sleep(0.05)
    created = [e for e in bus_events(client, pid) if e["type"] == "file.created"][-1]
    assert created["data"]["path"] == "offline.tex" and created["data"]["origin"] == "external"
