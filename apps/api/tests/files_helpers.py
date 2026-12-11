"""Helpers for the files/documents/editor test modules (unique module name)."""

from __future__ import annotations

import hashlib
import json
import shutil
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from api_helpers import REPO_ROOT, bearer
from fastapi.testclient import TestClient

THESIS = REPO_ROOT / "tests" / "fixtures" / "projects" / "thesis"


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def register_thesis(client: TestClient, admin_token: str, workspace: Path, name: str = "thesis"):
    shutil.copytree(THESIS, workspace / name)
    r = client.post(
        "/api/v1/projects", json={"rootRelativePath": name}, headers=bearer(admin_token)
    )
    assert r.status_code == 201, r.text
    return r.json()


def purl(pid: str, suffix: str) -> str:
    return f"/api/v1/projects/{pid}/{suffix}"


def get_doc(client: TestClient, pid: str, path: str, headers: dict[str, str] | None = None):
    return client.get(purl(pid, "document"), params={"path": path}, headers=headers or {})


def put_doc(
    client: TestClient,
    pid: str,
    path: str,
    text: str,
    headers: dict[str, str],
    *,
    if_match: str | None = None,
    create: bool = False,
    **extra: Any,
):
    h = dict(headers)
    if if_match is not None:
        h["If-Match"] = f'"{if_match}"'
    if create:
        h["If-None-Match"] = "*"
    return client.put(purl(pid, "document"), json={"path": path, "text": text, **extra}, headers=h)


def recv_until(ws: Any, predicate: Callable[[dict], bool], timeout: float = 10.0) -> dict:
    """Read WS messages (heartbeats keep ``receive`` from blocking) until ``predicate``."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        msg = json.loads(ws.receive_text())
        if predicate(msg):
            return msg
    raise AssertionError("expected event not received")


def collect(ws: Any, seconds: float) -> list[dict]:
    """All non-heartbeat messages received during ``seconds``."""
    out: list[dict] = []
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        msg = json.loads(ws.receive_text())
        if msg.get("type") != "heartbeat":
            out.append(msg)
    return out


def wait_watching(client: TestClient, pid: str, timeout: float = 10.0) -> None:
    watcher = client.app.state.container.watcher  # type: ignore[attr-defined]
    deadline = time.monotonic() + timeout
    while not watcher.is_watching(pid):
        if time.monotonic() > deadline:
            raise AssertionError("watcher did not start")
        time.sleep(0.05)
    time.sleep(0.5)  # let the OS watch (FSEvents/inotify) settle


def bus_events(client: TestClient, pid: str) -> list[dict]:
    """Events retained in the in-process ring for a project (wire format)."""
    bus = client.app.state.container.bus  # type: ignore[attr-defined]
    with bus._lock:
        return [e.to_wire() for e in bus._rings.get(pid, ())]
