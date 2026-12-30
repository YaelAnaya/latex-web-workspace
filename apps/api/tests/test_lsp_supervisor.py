"""M3-01: supervisor lifecycle and process policy, against a scripted fake language server."""

from __future__ import annotations

import asyncio
import contextlib
import functools
import json
import os
import sys
import time
from pathlib import Path

import pytest
from latexws_contracts.lsp import LspPosition

from latex_api.domain.errors import DomainError, ServiceUnavailable
from latex_api.domain.lsp import LspTarget
from latex_api.infrastructure.lsp.supervisor import TexLabSupervisor
from latex_api.infrastructure.lsp.texlab import TEXLAB_SETTINGS, TexLabServer

FAKE = str(Path(__file__).with_name("fake_lsp_server.py"))


class Listener:
    def __init__(self) -> None:
        self.statuses: list[tuple[str, str]] = []
        self.diagnostics: list[tuple[str, str, list]] = []
        self.docs: dict[str, list[tuple[str, str]]] = {}

    def on_status(self, project_id, state, detail, server_version) -> None:
        self.statuses.append((project_id, state))

    def on_diagnostics(self, project_id, path, diagnostics) -> None:
        self.diagnostics.append((project_id, path, diagnostics))

    def documents(self, project_id):
        return self.docs.get(project_id, [])

    def states(self, project_id: str) -> list[str]:
        return [s for p, s in self.statuses if p == project_id]


class Fake:
    def __init__(self, tmp_path: Path) -> None:
        self.tmp = tmp_path
        self.log = tmp_path / "fake.log"
        self.listener = Listener()
        self.env: dict[str, str] = {"FAKE_LSP_LOG": str(self.log)}

    def supervisor(self, **kwargs) -> TexLabSupervisor:
        factory = functools.partial(TexLabServer, argv=("-I", FAKE), extra_env=self.env)
        defaults = {"request_timeout": 2.0, "backoff": (0.05,), "reap_interval": 3600}
        sup = TexLabSupervisor(
            executable=Path(sys.executable),
            runtime_dir=self.tmp / "runtime",
            server_factory=factory,
            **{**defaults, **kwargs},
        )
        sup.set_listener(self.listener)
        return sup

    def target(self, name: str) -> LspTarget:
        root = self.tmp / "ws" / name
        (root / "chapters").mkdir(parents=True, exist_ok=True)
        (root / "chapters" / "intro.tex").write_text("\\section{Intro}\n")
        return LspTarget(f"project-{name}", Path(os.path.realpath(root)))

    def events(self, kind: str | None = None) -> list[dict]:
        if not self.log.exists():
            return []
        rows = [json.loads(line) for line in self.log.read_text().splitlines()]
        return [r for r in rows if kind is None or r["kind"] == kind]


async def _until(predicate, limit_s: float = 5.0) -> None:
    deadline = time.monotonic() + limit_s
    while not predicate():
        if time.monotonic() > deadline:
            raise AssertionError("condition not reached")
        await asyncio.sleep(0.02)


@pytest.fixture
def fake(tmp_path: Path) -> Fake:
    return Fake(tmp_path)


async def test_start_hardened_environment_and_initialize(fake: Fake) -> None:
    sup = fake.supervisor()
    target = fake.target("a")
    try:
        server = await sup.ensure(target)
        assert sup.state(target.project_id) == "ready"
        assert fake.listener.states(target.project_id) == ["starting", "ready"]
        init = fake.events("initialize")[0]
        env = init["env"]
        allowed = {"PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "RUST_BACKTRACE", "FAKE_LSP_LOG"}
        # Only the allowlist (macOS may inject __CF_USER_TEXT_ENCODING into every process).
        assert set(env) - {"__CF_USER_TEXT_ENCODING"} <= allowed
        assert not any(k.startswith("LATEXWS") for k in env)
        assert env["PATH"] == str(fake.tmp / "runtime" / "empty-bin")
        assert list((fake.tmp / "runtime" / "empty-bin").iterdir()) == []
        assert await asyncio.to_thread(os.path.realpath, init["cwd"]) == str(target.root)
        params = init["params"]
        assert params["workspaceFolders"] == [{"uri": target.root.as_uri(), "name": "project"}]
        assert params["capabilities"]["general"]["positionEncodings"] == ["utf-16"]
        assert params["capabilities"]["workspace"]["applyEdit"] is False
        assert server.server_version == "0.0-fake"
        # Capability filtering: executeCommandProvider is not kept.
        assert "executeCommandProvider" not in server.capabilities
    finally:
        await sup.aclose()
    await _until(lambda: fake.events("exit"))
    assert fake.events("shutdown")


async def test_server_requests_policy(fake: Fake) -> None:
    sup = fake.supervisor()
    target = fake.target("a")
    try:
        server = await sup.ensure(target)
        await _until(lambda: len(fake.events("client_response")) >= 5)
        responses = {r["method"]: r["message"] for r in fake.events("client_response")}
        assert responses["workspace/configuration"]["result"] == [
            json.loads(json.dumps(TEXLAB_SETTINGS))
        ]
        assert responses["workspace/applyEdit"]["result"]["applied"] is False
        assert responses["workspace/executeCommand"]["error"]["code"] == -32803
        assert responses["window/showDocument"]["result"] == {"success": False}
        assert responses["custom/unknown"]["error"]["code"] == -32601
        assert server.stats.rejected_requests == {
            "workspace/applyEdit": 1,
            "workspace/executeCommand": 1,
            "window/showDocument": 1,
        }
    finally:
        await sup.aclose()


async def test_sync_open_then_full_change_and_diagnostics(fake: Fake) -> None:
    sup = fake.supervisor()
    target = fake.target("a")
    try:
        await sup.sync(target, "main.tex", "hello")
        await sup.sync(target, "main.tex", "hello world")
        await sup.save(target, "main.tex")
        await sup.close(target, "main.tex")
        await _until(lambda: fake.events("textDocument/didClose"))
        opened = fake.events("textDocument/didOpen")[0]
        changed = fake.events("textDocument/didChange")[0]
        assert opened["uri"] == target.root.as_uri() + "/main.tex" and opened["version"] == 1
        assert changed["version"] == 2 and changed["text"] == "hello world"
        assert fake.events("textDocument/didSave")
        await _until(lambda: len(fake.listener.diagnostics) >= 2)
        project_id, path, diags = fake.listener.diagnostics[-1]
        assert (project_id, path) == (target.project_id, "main.tex")
        assert diags[0].message == "len=11" and diags[0].severity == "warning"
    finally:
        await sup.aclose()


async def test_requests_sanitized_and_filtered(fake: Fake) -> None:
    sup = fake.supervisor()
    target = fake.target("a")
    try:
        await sup.sync(target, "main.tex", "x")
        hover = await sup.hover(target, "main.tex", LspPosition(line=0, character=0))
        assert hover is not None and "<" not in hover.contents and "evil" not in hover.contents
        assert "**bold** site img x" in hover.contents
        locs = await sup.definition(target, "main.tex", LspPosition(line=0, character=0))
        assert [loc.path for loc in locs] == ["chapters/intro.tex"]
        with pytest.raises(DomainError) as exc:
            await sup.hover(target, "notopen.tex", LspPosition(line=0, character=0))
        assert exc.value.code == "DOCUMENT_NOT_OPEN"
    finally:
        await sup.aclose()


async def test_resolve_sanitized_and_methods_follow_capability(fake: Fake) -> None:
    sup = fake.supervisor()
    target = fake.target("a")
    pos = LspPosition(line=0, character=0)
    try:
        assert "resolve" not in sup.methods(target.project_id)  # capabilities unknown yet
        await sup.sync(target, "main.tex", "x")
        assert "resolve" in sup.methods(target.project_id)
        result, raws = await sup.complete(target, "main.tex", pos, "{")
        assert len(raws) == len(result.items) == 2
        item = await sup.resolve(target, "main.tex", raws[0])
        assert item is not None and item.label == "ok" and item.detail == "bib entry"
        assert item.documentation == "alert(1)**Knuth** site x"  # tags stripped, link flattened
        assert item.data is None  # TexLab's own data is never copied to the DTO
        (sent,) = [e for e in fake.events("resolve")]
        assert sent["item"]["data"] == {"citation": {"key": "ok", "uri": "x"}}  # raw item sent
        assert await sup.resolve(target, "main.tex", raws[1]) is None
        with pytest.raises(DomainError) as exc:
            await sup.resolve(target, "notopen.tex", raws[0])
        assert exc.value.code == "DOCUMENT_NOT_OPEN"
    finally:
        await sup.aclose()


async def test_resolve_not_advertised_nor_allowed_without_resolve_provider(fake: Fake) -> None:
    fake.env["FAKE_LSP_NO_RESOLVE"] = "1"
    sup = fake.supervisor()
    target = fake.target("a")
    try:
        await sup.sync(target, "main.tex", "x")
        assert "resolve" not in sup.methods(target.project_id)
        assert "complete" in sup.methods(target.project_id)
        _, raws = await sup.complete(target, "main.tex", LspPosition(line=0, character=0), None)
        with pytest.raises(DomainError) as exc:
            await sup.resolve(target, "main.tex", raws[0])
        assert exc.value.code == "LSP_UNSUPPORTED"
        assert fake.events("resolve") == []
    finally:
        await sup.aclose()


async def test_cancel_and_timeout_send_cancel_request(fake: Fake) -> None:
    sup = fake.supervisor(request_timeout=0.3)
    target = fake.target("a")
    try:
        await sup.sync(target, "main.tex", "x")
        task = asyncio.create_task(
            sup.hover(target, "main.tex", LspPosition(line=999, character=0))
        )
        await asyncio.sleep(0.1)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        await _until(lambda: fake.events("cancel_request"))
        with pytest.raises(ServiceUnavailable) as exc:
            await sup.hover(target, "main.tex", LspPosition(line=999, character=0))
        assert exc.value.code == "LSP_TIMEOUT" and exc.value.retryable
        await _until(lambda: len(fake.events("cancel_request")) == 2)
    finally:
        await sup.aclose()


async def test_oversized_response_is_dropped_without_killing_server(fake: Fake) -> None:
    sup = fake.supervisor(request_timeout=1.0)
    target = fake.target("a")
    try:
        await sup.sync(target, "main.tex", "x")
        with pytest.raises(ServiceUnavailable) as exc:
            await sup.complete(target, "main.tex", LspPosition(line=777, character=0), None)
        assert exc.value.code == "LSP_TIMEOUT"
        ok, _ = await sup.complete(target, "main.tex", LspPosition(line=0, character=0), "\\")
        assert [i.label for i in ok.items] == ["ok", "second"]
        assert sup.state(target.project_id) == "ready"
    finally:
        await sup.aclose()


async def test_idle_stop_and_transparent_restart_with_replay(fake: Fake) -> None:
    sup = fake.supervisor(idle_ttl=0.2, reap_interval=0.1)
    target = fake.target("a")
    fake.listener.docs[target.project_id] = [("main.tex", "replayed")]
    try:
        first = await sup.ensure(target)
        await _until(lambda: sup.state(target.project_id) == "stopped", limit_s=3)
        assert not first.running and sup.running_projects() == []
        await sup.ensure(target)
        assert sup.state(target.project_id) == "ready" and sup.starts == 2
        # A notification has no answer: the server can record it after `ensure` returns.
        await _until(lambda: len(fake.events("textDocument/didOpen")) >= 2)
        texts = [e["text"] for e in fake.events("textDocument/didOpen")]
        assert texts == ["replayed", "replayed"]  # replayed after each start
    finally:
        await sup.aclose()


async def test_crash_restarts_with_backoff_when_editors_attached(fake: Fake) -> None:
    sup = fake.supervisor()
    target = fake.target("a")
    sup.attach(target.project_id, target.root)
    fake.listener.docs[target.project_id] = [("main.tex", "safe")]
    try:
        server = await sup.ensure(target)
        pid = server.pid
        server.kill()
        await _until(lambda: sup.state(target.project_id) == "ready" and sup.starts == 2)
        assert fake.listener.states(target.project_id) == [
            "starting",
            "ready",
            "restarting",
            "ready",
        ]
        new = sup.server_for_test(target.project_id)
        assert new is not None and new.pid != pid and new.is_open("main.tex")
    finally:
        await sup.aclose()


async def test_crash_without_editors_just_stops(fake: Fake) -> None:
    sup = fake.supervisor()
    target = fake.target("a")
    try:
        server = await sup.ensure(target)
        server.kill()
        await _until(lambda: sup.state(target.project_id) == "stopped")
        assert sup.starts == 1
    finally:
        await sup.aclose()


async def test_crash_loop_disables_project(fake: Fake) -> None:
    sup = fake.supervisor(max_restarts=1, restart_window=60)
    target = fake.target("a")
    sup.attach(target.project_id, target.root)
    fake.listener.docs[target.project_id] = [("main.tex", "CRASH")]  # replay crashes it again
    try:
        with contextlib.suppress(ServiceUnavailable):
            await sup.ensure(target)  # starts; the replayed document makes it crash
        await _until(lambda: sup.state(target.project_id) == "disabled")
        with pytest.raises(DomainError) as exc:
            await sup.ensure(target)
        assert exc.value.code == "LSP_DISABLED"
        assert sup.methods(target.project_id) == ["cancel", "close"]
    finally:
        await sup.aclose()


async def test_max_processes_evicts_lru_preferring_projects_without_editors(fake: Fake) -> None:
    sup = fake.supervisor(max_processes=2)
    a, b, c, d = (fake.target(n) for n in "abcd")
    try:
        await sup.ensure(a)
        sup.attach(a.project_id, a.root)  # a has an editor, b does not
        await sup.ensure(b)
        await sup.ensure(a)  # a is also the most recent
        await sup.ensure(c)  # evicts b (no editors)
        assert set(sup.running_projects()) == {a.project_id, c.project_id}
        assert sup.state(b.project_id) == "stopped" and sup.detail(b.project_id) is not None
        sup.attach(c.project_id, c.root)
        await sup.ensure(d)  # all have editors: evicts least recently active (a)
        assert set(sup.running_projects()) == {c.project_id, d.project_id}
        await sup.ensure(b)  # restarts lazily
        assert len(sup.running_projects()) == 2
    finally:
        await sup.aclose()


async def test_refused_configuration_disables(fake: Fake) -> None:
    fake.env["FAKE_LSP_BAD_CONFIG"] = "1"
    sup = fake.supervisor()
    target = fake.target("a")
    sup.attach(target.project_id, target.root)
    try:
        await sup.ensure(target)
        await _until(lambda: sup.state(target.project_id) == "disabled")
        assert sup.starts == 1  # no restart loop
    finally:
        await sup.aclose()


async def test_not_configured_and_bad_runtime_dir(fake: Fake, tmp_path: Path) -> None:
    sup = TexLabSupervisor(executable=None, runtime_dir=tmp_path / "rt")
    target = fake.target("a")
    assert sup.state(target.project_id) == "disabled"
    with pytest.raises(DomainError) as exc:
        await sup.ensure(target)
    assert exc.value.code == "LSP_DISABLED"
    assert sup.doctor_check()[1] == "unknown"

    bad = fake.supervisor()
    planted = fake.tmp / "runtime" / "empty-bin"
    planted.mkdir(parents=True)
    (planted / "latexmk").write_text("#!/bin/sh\n")
    with pytest.raises(DomainError) as exc:
        await bad.ensure(target)
    assert exc.value.code == "LSP_DISABLED" and bad.state(target.project_id) == "disabled"
    await bad.aclose()
