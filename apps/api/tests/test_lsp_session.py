"""M3-02: session dispatch, version/stale rules, cancellation (stub language server)."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest
from latexws_contracts.lsp import (
    LspClientMessage,
    LspCompletionItem,
    LspCompletionResult,
    LspHover,
    LspResponse,
)
from pydantic import TypeAdapter

from latex_api.application import lsp_service
from latex_api.application.lsp_service import LspService
from latex_api.domain.errors import ServiceUnavailable
from latex_api.domain.lsp import LspTarget

_adapter: TypeAdapter[Any] = TypeAdapter(LspClientMessage)


class StubServer:
    def __init__(self) -> None:
        self.listener: Any = None
        self.calls: list[tuple[str, ...]] = []
        self.gate = asyncio.Event()
        self.fail_sync: Exception | None = None

    def set_listener(self, listener: Any) -> None:
        self.listener = listener

    def state(self, project_id: str) -> str:
        return "ready"

    def detail(self, project_id: str) -> str | None:
        return None

    def server_version(self, project_id: str) -> str | None:
        return "stub"

    def methods(self, project_id: str) -> list[str]:
        return ["open", "change", "hover"]

    def attach(self, project_id: str, root: Path) -> None:
        self.calls.append(("attach", project_id))

    def detach(self, project_id: str) -> None:
        self.calls.append(("detach", project_id))

    async def ensure(self, target: LspTarget) -> None:
        return None

    async def sync(self, target: LspTarget, path: str, text: str) -> None:
        if self.fail_sync:
            raise self.fail_sync
        self.calls.append(("sync", path, text))

    async def close(self, target: LspTarget, path: str) -> None:
        self.calls.append(("close", path))

    async def save(self, target: LspTarget, path: str) -> None:
        self.calls.append(("save", path))

    async def hover(self, target: LspTarget, path: str, position: Any) -> LspHover:
        if position.line == 1:
            await self.gate.wait()
        return LspHover(contents="doc", kind="markdown")

    async def complete(
        self, target: LspTarget, path: str, position: Any, trigger: str | None
    ) -> tuple[LspCompletionResult, list[Any]]:
        n = position.character or 2
        raws = [{"label": f"c{i}", "data": {"secret": i}} for i in range(n)]
        items = [LspCompletionItem(label=r["label"]) for r in raws]
        return LspCompletionResult(is_incomplete=False, items=items), raws

    async def resolve(self, target: LspTarget, path: str, raw_item: Any) -> LspCompletionItem:
        self.calls.append(("resolve", raw_item["label"], raw_item["data"]["secret"]))
        return LspCompletionItem(label=raw_item["label"], documentation=f"doc {raw_item['label']}")

    async def forget(self, project_id: str) -> None:
        self.calls.append(("forget", project_id))

    async def aclose(self) -> None:
        return None


class StubPaths:
    def project_root(self, root_relative_path: str) -> Path:
        return Path("/nonexistent")

    def check_document_path(self, root_relative_path: str, path: str) -> str:
        return self.normalize(path)

    @staticmethod
    def normalize(path: str) -> str:
        from latex_api.infrastructure.fs.safe_paths import validate_relative_path

        return "/".join(validate_relative_path(path))


class StubEvents:
    def __init__(self) -> None:
        self.published: list[tuple[str, str, dict]] = []

    def publish(self, project_id: str, event_type: str, data: dict) -> None:
        self.published.append((project_id, event_type, data))


@pytest.fixture
def env():
    server, events = StubServer(), StubEvents()
    service = LspService(
        uow_factory=None,  # type: ignore[arg-type]
        guard=None,  # type: ignore[arg-type]
        server=server,  # type: ignore[arg-type]
        paths=StubPaths(),
        events=events,
    )
    session = service.open_session(LspTarget("p1", Path("/nonexistent")), "proj")
    return service, server, events, session


def msg(method: str, rid: str, version: int | None = 1, gen: str = "g1", **params: Any) -> Any:
    body: dict[str, Any] = {"requestId": rid, "method": method, "params": params}
    if method != "cancel":
        body["path"] = "main.tex"
    if version is not None:
        body["version"] = {"generation": gen, "version": version}
    return _adapter.validate_python(body)


async def responses(session, n: int) -> list[LspResponse]:
    out: list[LspResponse] = []
    while len(out) < n:
        item = await asyncio.wait_for(session.outbox.get(), 2)
        if isinstance(item, LspResponse):
            out.append(item)
    return out


async def test_initial_status_push(env) -> None:
    _, server, _, session = env
    status = session.outbox.get_nowait()
    assert status.type == "status" and status.state == "ready" and status.server_version == "stub"
    assert ("attach", "p1") in server.calls


async def test_open_change_request_and_stale_after_inflight_change(env) -> None:
    _, server, _, session = env
    await session.dispatch(msg("open", "o1", text="a"))
    await session.dispatch(msg("hover", "h1", position={"line": 1, "character": 0}))
    await asyncio.sleep(0)
    await session.dispatch(msg("change", "c1", version=2, text="ab"))  # while h1 in flight
    server.gate.set()
    got = {r.request_id: r for r in await responses(session, 3)}
    assert got["o1"].error is None and got["c1"].error is None
    assert got["h1"].stale is True and got["h1"].result is None  # computed for v1
    assert got["h1"].version is not None and got["h1"].version.version == 1
    await session.dispatch(msg("hover", "h2", version=2, position={"line": 0, "character": 0}))
    (h2,) = await responses(session, 1)
    assert h2.stale is False and h2.result.contents == "doc"
    assert [c for c in server.calls if c[0] == "sync"] == [
        ("sync", "main.tex", "a"),
        ("sync", "main.tex", "ab"),
    ]


async def test_version_rules(env) -> None:
    _, _, _, session = env
    await session.dispatch(msg("hover", "h0", position={"line": 0, "character": 0}))
    await asyncio.sleep(0.05)  # requests run as tasks; let h0 finish before the open
    await session.dispatch(msg("open", "o1", version=5, text="a"))
    await session.dispatch(msg("change", "c1", version=5, text="x"))  # not newer
    await session.dispatch(msg("change", "c2", version=9, gen="other", text="x"))
    await session.dispatch(msg("hover", "h1", version=4, position={"line": 0, "character": 0}))
    await session.dispatch(msg("hover", "h2", version=7, position={"line": 0, "character": 0}))
    await session.dispatch(msg("save", "s1", version=4))
    got = {r.request_id: r for r in await responses(session, 7)}
    assert got["h0"].error.code == "DOCUMENT_NOT_OPEN"
    assert got["c1"].error.code == "STALE_VERSION"
    assert got["c2"].error.code == "STALE_VERSION"
    assert got["h1"].stale is True and got["h1"].error is None
    assert got["h2"].error.code == "VERSION_UNKNOWN"
    assert got["s1"].error.code == "STALE_VERSION"


async def test_cancel_in_flight_request(env) -> None:
    _, _, _, session = env
    await session.dispatch(msg("open", "o1", text="a"))
    await session.dispatch(msg("hover", "slow", position={"line": 1, "character": 0}))
    await session.dispatch(msg("hover", "slow", position={"line": 1, "character": 0}))
    await asyncio.sleep(0)
    await session.dispatch(msg("cancel", "x1", version=None, requestId="slow"))
    await session.dispatch(msg("cancel", "x2", version=None, requestId="unknown"))
    got = await responses(session, 5)
    by_id: dict[str, list[LspResponse]] = {}
    for r in got:
        by_id.setdefault(r.request_id, []).append(r)
    codes = sorted(r.error.code for r in by_id["slow"] if r.error)
    assert codes == ["CANCELLED", "DUPLICATE_REQUEST_ID"]
    assert by_id["x1"][0].result.cancelled is True
    assert by_id["x2"][0].result.cancelled is False


async def test_transient_outage_does_not_fail_sync_and_close_releases(env) -> None:
    service, server, _, session = env
    server.fail_sync = ServiceUnavailable("restarting", code="LSP_RESTARTING")
    await session.dispatch(msg("open", "o1", text="a"))
    (resp,) = await responses(session, 1)
    assert resp.error is None
    assert service.documents("p1") == [("main.tex", "a")]  # replayed on restart
    await service.close_session(session)
    assert ("close", "main.tex") in server.calls and ("detach", "p1") in server.calls
    assert service.documents("p1") == ()


async def test_diagnostics_fanout_versioning_and_event_dedupe(env) -> None:
    from latexws_contracts.lsp import LspDiagnostic, LspPosition, LspRange

    service, _, events, session = env
    await session.dispatch(msg("open", "o1", version=3, text="a"))
    rng = LspRange(start=LspPosition(line=0, character=0), end=LspPosition(line=0, character=1))
    diag = LspDiagnostic(
        message="Undefined reference", severity="error", path="main.tex", range=rng
    )
    service.on_diagnostics("p1", "main.tex", [diag])
    service.on_diagnostics("p1", "main.tex", [diag.model_copy()])  # identical: no new event
    service.on_diagnostics("p1", "other.tex", [])
    pushes = []
    while not session.outbox.empty():
        item = session.outbox.get_nowait()
        if item.type == "diagnostics":
            pushes.append(item)
    assert [p.path for p in pushes] == ["main.tex", "main.tex", "other.tex"]
    assert pushes[0].version.version == 3 and pushes[0].diagnostics[0].version.version == 3
    assert pushes[2].version is None
    diag_events = [e for e in events.published if e[1] == "diagnostics.updated"]
    assert diag_events[0][2] == {
        "source": "lsp",
        "path": "main.tex",
        "version": {"generation": "g1", "version": 3},
        "counts": {"error": 1, "warning": 0, "info": 0, "hint": 0},
    }
    assert [e[2]["path"] for e in diag_events] == ["main.tex", "other.tex"]
    service.on_status("p1", "restarting", "x", None)
    assert ("p1", "lsp.status", {"state": "restarting", "detail": "x"}) in events.published


def resolve_msg(rid: str, data: str, *, label: str = "c0", path: str = "main.tex", **kw: Any):
    body = {
        "requestId": rid,
        "method": "resolve",
        "path": path,
        "version": {"generation": "g1", "version": kw.get("version", 1)},
        "params": {"item": {"label": label, "data": data}},
    }
    return _adapter.validate_python(body)


async def test_complete_assigns_opaque_data_and_resolve_uses_the_raw_item(env) -> None:
    _, server, _, session = env
    await session.dispatch(msg("open", "o1", text="a"))
    await session.dispatch(msg("complete", "k1", position={"line": 0, "character": 3}))
    o1, k1 = await responses(session, 2)
    items = k1.result.items
    assert [i.data for i in items] == ["k1:0", "k1:1", "k1:2"]
    dumped = k1.model_dump(by_alias=True)["result"]["items"][0]
    assert dumped["data"] == "k1:0" and "secret" not in str(dumped)  # raw data not passed through

    await session.dispatch(resolve_msg("v1", "k1:1", label="c1"))
    (v1,) = await responses(session, 1)
    assert v1.error is None and v1.method == "resolve" and v1.stale is False
    assert v1.result.label == "c1" and v1.result.documentation == "doc c1"
    assert v1.result.data == "k1:1"
    assert ("resolve", "c1", 1) in server.calls  # the cached raw item was sent to the server


async def test_resolve_unknown_expired_or_foreign_data_is_unavailable(env) -> None:
    _, server, _, session = env
    await session.dispatch(msg("open", "o1", text="a"))
    await session.dispatch(msg("complete", "k1", position={"line": 0, "character": 2}))
    await responses(session, 2)
    for rid, data, path in (
        ("v1", "nope:0", "main.tex"),
        ("v2", "k1:99", "main.tex"),
        ("v3", "k1:0", "other.tex"),  # handle belongs to another document
    ):
        await session.dispatch(resolve_msg(rid, data, path=path))
    got = {r.request_id: r for r in await responses(session, 3)}
    assert got["v1"].error.code == "RESOLVE_UNAVAILABLE"
    assert got["v2"].error.code == "RESOLVE_UNAVAILABLE"
    # other.tex is not open at all
    assert got["v3"].error.code == "DOCUMENT_NOT_OPEN"
    assert not [c for c in server.calls if c[0] == "resolve"]


async def test_resolve_cache_is_a_bounded_lru_and_replaced_by_requestid_reuse(
    env, monkeypatch
) -> None:
    _, _, _, session = env
    monkeypatch.setattr(lsp_service, "MAX_RESOLVE_CACHE", 5)
    await session.dispatch(msg("open", "o1", text="a"))
    await session.dispatch(msg("complete", "k1", position={"line": 0, "character": 3}))
    await responses(session, 2)
    assert session.cached_completion("k1:0", "main.tex") is not None  # touch: now most recent
    await session.dispatch(msg("complete", "k2", position={"line": 0, "character": 3}))
    (_k2,) = await responses(session, 1)
    assert len(session._resolve_cache) == 5
    assert session.cached_completion("k1:0", "main.tex") is not None  # survived (recently used)
    assert session.cached_completion("k1:1", "main.tex") is None  # evicted (oldest)
    assert session.cached_completion("k2:2", "main.tex") is not None
    # a reused requestId drops the handles of its earlier result
    await asyncio.sleep(0.01)  # let the finished k2 task leave the in-flight table
    await session.dispatch(msg("complete", "k2", position={"line": 0, "character": 1}))
    await responses(session, 1)
    assert session.cached_completion("k2:0", "main.tex") is not None
    assert session.cached_completion("k2:1", "main.tex") is None


async def test_stale_complete_is_not_cached(env) -> None:
    _, _, _, session = env
    await session.dispatch(msg("open", "o1", text="a"))
    await session.dispatch(msg("change", "c1", version=2, text="ab"))
    await responses(session, 2)
    await session.dispatch(msg("complete", "k3", version=1, position={"line": 0, "character": 2}))
    (k3,) = await responses(session, 1)
    assert k3.stale is True
    assert session.cached_completion("k3:0", "main.tex") is None
