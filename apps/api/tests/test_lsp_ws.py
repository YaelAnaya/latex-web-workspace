"""M3-02..05 end to end: ``WS /projects/{id}/lsp`` with the real TexLab on the thesis fixture."""

from __future__ import annotations

import itertools
import json
import shutil
from pathlib import Path
from typing import Any

import pytest
from api_helpers import CLI, FOREIGN_ORIGIN, WEB, mcp
from fastapi.testclient import TestClient
from lsp_helpers import TEXLAB, TEXLAB_SKIP_REASON, THESIS
from starlette.websockets import WebSocketDisconnect

from latex_api.config import Settings

needs_texlab = pytest.mark.skipif(TEXLAB is None, reason=TEXLAB_SKIP_REASON)
MAIN = (THESIS / "main.tex").read_text(encoding="utf-8")


@pytest.fixture
def settings(settings: Settings) -> Settings:
    return settings.model_copy(update={"texlab_path": TEXLAB})


@pytest.fixture
def thesis(client: TestClient, projects_root: Path) -> dict:
    shutil.copytree(THESIS, projects_root / "thesis")
    r = client.post("/api/v1/projects", json={"rootRelativePath": "thesis"}, headers=CLI)
    assert r.status_code == 201, r.text
    project = r.json()
    r = client.put(
        f"/api/v1/projects/{project['id']}/trust",
        json={"trusted": True},
        headers=CLI,
    )
    assert r.status_code == 200, r.text
    return project


def u16(line: str, index: int) -> int:
    """UTF-16 column of a Python string index."""
    return len(line[:index].encode("utf-16-le")) // 2


def pos(text: str, needle: str, offset: int = 0, nth: int = 0) -> dict[str, int]:
    lines = text.splitlines()
    hits = [(i, ln) for i, ln in enumerate(lines) if needle in ln]
    line_no, line = hits[nth]
    return {"line": line_no, "character": u16(line, line.index(needle) + offset)}


class Lsp:
    def __init__(self, ws: Any) -> None:
        self.ws = ws
        self.ids = itertools.count(1)
        self.pushes: list[dict] = []

    def recv(self) -> dict:
        return json.loads(self.ws.receive_text())

    def send_raw(self, payload: Any) -> None:
        self.ws.send_text(payload if isinstance(payload, str) else json.dumps(payload))

    def call(
        self,
        method: str,
        path: str | None = "main.tex",
        version: tuple[str, int] | None = ("g1", 1),
        **params: Any,
    ) -> dict:
        rid = f"r{next(self.ids)}"
        body: dict[str, Any] = {"requestId": rid, "method": method, "params": params}
        if path is not None:
            body["path"] = path
        if version is not None:
            body["version"] = {"generation": version[0], "version": version[1]}
        self.send_raw(body)
        return self.response(rid)

    def response(self, rid: str, limit: int = 2000) -> dict:
        for _ in range(limit):
            msg = self.recv()
            if msg["type"] == "response" and msg["requestId"] == rid:
                return msg
            self.pushes.append(msg)
        raise AssertionError(f"no response for {rid}")

    def wait_push(self, predicate, limit: int = 2000) -> dict:
        for i, msg in enumerate(self.pushes):
            if predicate(msg):
                return self.pushes.pop(i)
        for _ in range(limit):
            msg = self.recv()
            if predicate(msg):
                return msg
            self.pushes.append(msg)
        raise AssertionError("push not received")

    def wait_ready(self) -> dict:
        return self.wait_push(lambda m: m["type"] == "status" and m["state"] == "ready")


def lsp_url(project: dict) -> str:
    return f"/api/v1/projects/{project['id']}/lsp"


def _closed_with(ws: Any, code: int, error: str) -> None:
    msg = json.loads(ws.receive_text())
    while msg["type"] != "error":
        msg = json.loads(ws.receive_text())
    assert msg["code"] == error, msg
    with pytest.raises(WebSocketDisconnect) as exc:
        ws.receive_text()
    assert exc.value.code == code


# --- access policy (no TexLab needed) ----------------------------------------------------


def test_untrusted_project_denied(client, project) -> None:
    with client.websocket_connect(lsp_url(project), headers=dict(WEB)) as ws:
        _closed_with(ws, 4403, "PROJECT_NOT_TRUSTED")
    r = client.get(f"/api/v1/projects/{project['id']}", headers=CLI)
    assert r.json()["trusted"] is False


@pytest.mark.parametrize("who", [CLI, mcp()], ids=["cli", "mcp"])
def test_non_web_clients_denied(client, thesis, who) -> None:
    """Even with an allowed Origin, a client declaring cli/mcp is not the editor."""
    with client.websocket_connect(lsp_url(thesis), headers={**WEB, **who}) as ws:
        _closed_with(ws, 4403, "BROWSER_REQUIRED")


@pytest.mark.parametrize(
    "headers",
    [{}, CLI, mcp(), {"Origin": FOREIGN_ORIGIN}, {**mcp(), "Origin": FOREIGN_ORIGIN}],
    ids=["none", "cli", "mcp", "foreign-origin", "mcp-foreign-origin"],
)
def test_handshake_requires_an_allowed_origin(client, thesis, headers) -> None:
    """No credentials exist: only the app's own pages (allowed Origin) get a socket."""
    with (
        pytest.raises(WebSocketDisconnect) as exc,
        client.websocket_connect(lsp_url(thesis), headers=dict(headers)),
    ):
        pass
    assert exc.value.code == 1008


def test_unknown_project(client) -> None:
    unknown = {"id": "00000000-0000-4000-8000-000000000000"}
    with client.websocket_connect(lsp_url(unknown), headers=dict(WEB)) as ws:
        _closed_with(ws, 4404, "PROJECT_NOT_FOUND")


def test_global_connection_cap(client, settings, thesis) -> None:
    """``ws_max_lsp_connections`` caps open LSP sockets globally (no per-client quota)."""
    cap = settings.ws_max_lsp_connections
    assert cap >= 1
    limiter = client.app.state.container.ws_connections
    for _ in range(cap):
        assert limiter.acquire("lsp")
    try:
        with client.websocket_connect(lsp_url(thesis), headers=dict(WEB)) as ws:
            _closed_with(ws, 4429, "TOO_MANY_CONNECTIONS")
        # the events sockets have their own, separate budget
        with client.websocket_connect(
            f"/api/v1/projects/{thesis['id']}/events", headers=dict(WEB)
        ) as ws:
            ws.send_text(json.dumps({"type": "subscribe"}))
            assert json.loads(ws.receive_text())["type"] == "subscribed"
    finally:
        for _ in range(cap):
            limiter.release("lsp")


def test_disabled_when_texlab_not_configured(client, browser, thesis) -> None:
    client.app.state.container.lsp._server._executable = None  # simulate missing binary
    with client.websocket_connect(lsp_url(thesis), headers=dict(WEB)) as ws:
        lsp = Lsp(ws)
        status = lsp.wait_push(lambda m: m["type"] == "status")
        assert status["state"] == "disabled" and "LATEXWS_TEXLAB_PATH" in status["detail"]
        assert lsp.call("open", text=MAIN)["error"]["code"] == "LSP_DISABLED"


# --- protocol validation -----------------------------------------------------------------


@needs_texlab
def test_allowlist_and_validation(client, browser, thesis, projects_root) -> None:
    (projects_root / "thesis" / "evil.tex").symlink_to("/etc/hosts")
    with client.websocket_connect(lsp_url(thesis), headers=dict(WEB)) as ws:
        lsp = Lsp(ws)
        for method in ("executeCommand", "workspace/executeCommand", "applyEdit", "formatting"):
            r = lsp.call(method, arguments=["rm", "-rf"])
            assert r["error"]["code"] == "METHOD_NOT_ALLOWED" and r["method"] is None
        r = lsp.call("open", text=MAIN, extra=1)
        assert r["error"]["code"] == "INVALID_REQUEST"
        cases = {
            "../outside.tex": "PATH_TRAVERSAL",
            "/etc/passwd.tex": "PATH_ABSOLUTE",
            ".git/config.tex": "PATH_RESERVED",
            "figure.png": "UNSUPPORTED_FILE_TYPE",
            "evil.tex": "PATH_NOT_FILE",
            "chapters": "PATH_NOT_FILE",
        }
        for path, code in cases.items():
            assert lsp.call("open", path=path, text="x")["error"]["code"] == code, path
        big = "x" * (5 * 1024 * 1024 + 1)
        assert lsp.call("open", text=big)["error"]["code"] in ("DOCUMENT_TOO_LARGE",)
        assert lsp.call("hover", position={"line": 0, "character": 0})["error"]["code"] == (
            "DOCUMENT_NOT_OPEN"
        )
        # Raw JSON-RPC is not a valid domain message: no requestId → protocol close.
        lsp.send_raw({"jsonrpc": "2.0", "id": 1, "method": "workspace/executeCommand"})
        _closed_with(ws, 4400, "PROTOCOL_ERROR")


def test_oversized_message_closes(client, browser, thesis) -> None:
    with client.websocket_connect(lsp_url(thesis), headers=dict(WEB)) as ws:
        ws.send_text(json.dumps({"requestId": "a", "method": "open", "x": "y" * (7 << 20)}))
        _closed_with(ws, 1009, "MESSAGE_TOO_LARGE")


# --- language features with the real TexLab ------------------------------------------------


@needs_texlab
def test_completion_hover_definition_references_symbols(client, browser, thesis) -> None:
    text = MAIN.replace(
        "\\section{Conclusiones}",
        "Macro \\thesis\nMath $\\R$\nCita \\cite{}\n\\section{Conclusiones}",
    )
    with client.websocket_connect(lsp_url(thesis), headers=dict(WEB)) as ws:
        lsp = Lsp(ws)
        assert lsp.call("open", text=MAIN)["error"] is None
        assert lsp.wait_ready()["serverVersion"] == "5.26.0"
        assert lsp.call("change", version=("g1", 2), text=text)["error"] is None
        v2 = ("g1", 2)

        # FR-03: user macro \thesistitle
        r = lsp.call("complete", version=v2, position=pos(text, "\\thesis", 7))
        items = r["result"]["items"]
        hit = next(i for i in items if i["label"] == "thesistitle")
        assert hit["detail"] == "user-defined"
        assert hit["textEdit"]["newText"] == "thesistitle"
        assert hit["textEdit"]["range"]["start"]["line"] == pos(text, "\\thesis")["line"]
        assert set(hit) == {
            "label",
            "kind",
            "detail",
            "documentation",
            "textEdit",
            "insertText",
            "sortText",
            "filterText",
            "data",
        }
        assert isinstance(hit["data"], str) and "uri" not in hit["data"]

        # FR-03: user macro \R
        r = lsp.call("complete", version=v2, position=pos(text, "$\\R$", 3))
        assert any(
            i["label"] == "R" and i["detail"] == "user-defined" for i in r["result"]["items"]
        )

        # FR-03: citation key inside \cite{
        r = lsp.call(
            "complete", version=v2, position=pos(text, "\\cite{}", 6), triggerCharacter="{"
        )
        labels = {i["label"] for i in r["result"]["items"]}
        assert {"knuth1984", "lamport1994", "doe2020"} <= labels

        # FR-04: hover on a citation key (sanitized markdown)
        r = lsp.call("hover", version=v2, position=pos(text, "knuth1984", 2))
        hover = r["result"]
        assert hover["kind"] == "markdown" and "Knuth" in hover["contents"]
        assert "TeXbook" in hover["contents"] and "<" not in hover["contents"]

        # FR-05: \ref{sec:intro} in main.tex → label in chapters/intro.tex
        ref = pos(text, "\\ref{sec:intro}", 6)
        r = lsp.call("definition", version=v2, position=ref)
        assert r["result"] == [
            {
                "path": "chapters/intro.tex",
                "range": {
                    "start": {"line": 0, "character": 29},
                    "end": {"line": 0, "character": 38},
                },
            }
        ]
        r = lsp.call("references", version=v2, position=ref, includeDeclaration=True)
        refs = {(loc["path"], loc["range"]["start"]["line"]) for loc in r["result"]}
        assert refs == {("main.tex", ref["line"]), ("chapters/intro.tex", 0)}
        r = lsp.call("references", version=v2, position=ref, includeDeclaration=False)
        assert {loc["path"] for loc in r["result"]} == {"main.tex"}

        # FR-10: hierarchical outline of the buffer (not the file on disk)
        r = lsp.call("symbols", version=v2)
        sections = [s for s in r["result"] if s["kind"] == 2]
        assert [s["name"] for s in sections] == ["Resultados", "Conclusiones"]
        assert sections[0]["detail"] == "sec:results"
        assert [c["name"] for c in sections[0]["children"]] == ["Table: Comparación de métodos."]
        assert "selectionRange" in sections[0]

        # Package hover: plaintext from TexLab's database, not invented.
        r = lsp.call("hover", version=v2, position=pos(text, "amsmath", 2))
        assert r["result"]["kind"] == "plaintext" and "AMS" in r["result"]["contents"]


@needs_texlab
def test_completion_resolve_citation_documentation(client, browser, thesis) -> None:
    text = MAIN.replace("\\section{Conclusiones}", "Cita \\cite{}\n\\section{Conclusiones}")
    with client.websocket_connect(lsp_url(thesis), headers=dict(WEB)) as ws:
        lsp = Lsp(ws)
        assert lsp.call("open", text=MAIN)["error"] is None
        status = lsp.wait_ready()
        assert "resolve" in status["methods"]  # TexLab 5.26 advertises resolveProvider
        assert lsp.call("change", version=("g1", 2), text=text)["error"] is None
        v2 = ("g1", 2)
        r = lsp.call(
            "complete", version=v2, position=pos(text, "\\cite{}", 6), triggerCharacter="{"
        )
        items = {i["label"]: i for i in r["result"]["items"]}
        knuth = items["knuth1984"]
        assert knuth["documentation"] is None  # filled in by resolve only
        handles = [i["data"] for i in items.values()]
        assert len(set(handles)) == len(handles) and all(handles)

        resolved = lsp.call(
            "resolve",
            version=v2,
            item={"label": knuth["label"], "data": knuth["data"]},
        )
        assert resolved["error"] is None and resolved["method"] == "resolve"
        item = resolved["result"]
        assert item["label"] == "knuth1984" and item["data"] == knuth["data"]
        assert "Knuth" in item["documentation"] and "TeXbook" in item["documentation"]
        assert "<" not in item["documentation"] and "](" not in item["documentation"]
        assert set(item) == set(knuth)  # same DTO shape as complete items
        # Raw TexLab ``data`` (a citation key + file URI) never reaches the client.
        assert "refs.bib" not in json.dumps(resolved)

        for data, path in (("nope:0", "main.tex"), (knuth["data"] + "9", "main.tex")):
            bad = lsp.call("resolve", version=v2, item={"label": "x", "data": data}, path=path)
            assert bad["error"]["code"] == "RESOLVE_UNAVAILABLE" and bad["result"] is None
        # a changed document makes an older version's resolve stale (no result)
        assert lsp.call("change", version=("g1", 3), text=text + "\n")["error"] is None
        old = lsp.call("resolve", version=v2, item={"label": "x", "data": knuth["data"]})
        assert old["stale"] is True and old["result"] is None
        # malformed params are rejected by the schema
        invalid = lsp.call("resolve", version=("g1", 3), item={"label": "x"})
        assert invalid["error"]["code"] == "INVALID_REQUEST"


@needs_texlab
def test_unsaved_buffer_outline_updates(client, browser, thesis) -> None:
    with client.websocket_connect(lsp_url(thesis), headers=dict(WEB)) as ws:
        lsp = Lsp(ws)
        lsp.call("open", path="chapters/method.tex", text="\\section{Método}\n")
        new = "\\section{Método}\n\\subsection{Nueva}\\label{sec:new}\n"
        lsp.call("change", path="chapters/method.tex", version=("g1", 2), text=new)
        r = lsp.call("symbols", path="chapters/method.tex", version=("g1", 2))
        (section,) = r["result"]
        assert section["name"] == "Método"
        assert [c["name"] for c in section["children"]] == ["Nueva"]


@needs_texlab
def test_diagnostics_push_versioned_and_on_event_bus(client, browser, thesis) -> None:
    broken = MAIN.replace(
        "\\section{Conclusiones}", "Ver \\ref{sec:missing}\n\\section{Conclusiones}"
    )
    with client.websocket_connect(lsp_url(thesis), headers=dict(WEB)) as ws:
        lsp = Lsp(ws)
        lsp.call("open", text=MAIN, version=("gen-a", 7))
        lsp.call("change", text=broken, version=("gen-a", 8))
        push = lsp.wait_push(
            lambda m: (
                m["type"] == "diagnostics"
                and m["path"] == "main.tex"
                and any(d["message"] == "Undefined reference" for d in m["diagnostics"])
            )
        )
        assert push["version"] == {"generation": "gen-a", "version": 8}
        diag = next(d for d in push["diagnostics"] if d["message"] == "Undefined reference")
        assert diag["severity"] == "error" and diag["source"] == "lsp" and diag["stale"] is False
        line = pos(broken, "sec:missing")
        assert diag["range"]["start"] == line
        assert diag["version"] == {"generation": "gen-a", "version": 8}
        # Workspace files not open in the editor also get diagnostics, unversioned.
        other = lsp.wait_push(lambda m: m["type"] == "diagnostics" and m["path"] == "refs.bib")
        assert other["version"] is None

    bus = client.app.state.container.bus
    with client.websocket_connect(
        f"/api/v1/projects/{thesis['id']}/events", headers=dict(WEB)
    ) as events:
        events.send_text(json.dumps({"type": "resume", "epoch": bus.epoch, "lastSeq": 0}))
        seen: list[dict] = []
        for _ in range(500):
            msg = json.loads(events.receive_text())
            if msg.get("type") == "heartbeat":
                break
            seen.append(msg)
    lsp_status = [e["data"]["state"] for e in seen if e.get("type") == "lsp.status"]
    assert lsp_status[:2] == ["starting", "ready"]
    diag_events = [
        e["data"]
        for e in seen
        if e.get("type") == "diagnostics.updated" and e["data"]["path"] == "main.tex"
    ]
    assert any(
        d["counts"]["error"] >= 1 and d["version"] == {"generation": "gen-a", "version": 8}
        for d in diag_events
    )
    assert all(d["source"] == "lsp" for d in diag_events)


@needs_texlab
def test_stale_versions(client, browser, thesis) -> None:
    with client.websocket_connect(lsp_url(thesis), headers=dict(WEB)) as ws:
        lsp = Lsp(ws)
        lsp.call("open", text=MAIN, version=("g1", 1))
        lsp.call("change", text=MAIN + "\n", version=("g1", 2))
        at = pos(MAIN, "knuth1984", 2)
        old = lsp.call("hover", version=("g1", 1), position=at)
        assert old["stale"] is True and old["result"] is None and old["error"] is None
        assert old["version"] == {"generation": "g1", "version": 1}
        assert lsp.call("change", text="x", version=("g1", 2))["error"]["code"] == "STALE_VERSION"
        assert lsp.call("change", text="x", version=("g0", 9))["error"]["code"] == "STALE_VERSION"
        assert lsp.call("hover", version=("g1", 3), position=at)["error"]["code"] == (
            "VERSION_UNKNOWN"
        )
        # A reload (new generation) replaces the document; the old generation is stale.
        lsp.call("open", text=MAIN, version=("g2", 0))
        assert lsp.call("hover", version=("g1", 2), position=at)["stale"] is True
        fresh = lsp.call("hover", version=("g2", 0), position=at)
        assert fresh["stale"] is False and "Knuth" in fresh["result"]["contents"]
        assert lsp.call("cancel", path=None, version=None, requestId="nope")["result"] == {
            "cancelled": False
        }
        assert lsp.call("save", version=("g2", 0))["error"] is None
        assert lsp.call("close")["error"] is None
        assert lsp.call("hover", version=("g2", 0), position=at)["error"]["code"] == (
            "DOCUMENT_NOT_OPEN"
        )


@needs_texlab
def test_astral_unicode_and_crlf_positions(client, browser, thesis) -> None:
    text = (
        "\\section{A}\\label{sec:astral}\r\n"
        "\U0001d538\U0001f600 x \\ref{sec:astral} y \\ref{sec:nowhere}\r\n"
        "fin\r\n"
    )
    line1 = text.split("\r\n")[1]
    with client.websocket_connect(lsp_url(thesis), headers=dict(WEB)) as ws:
        lsp = Lsp(ws)
        lsp.call("open", path="astral.tex", text=text)
        start = u16(line1, line1.index("sec:astral"))
        assert start == 12  # two astral chars count as 4 UTF-16 units
        at = {"line": 1, "character": start + 2}
        r = lsp.call("references", path="astral.tex", position=at, includeDeclaration=True)
        ranges = sorted(
            (
                loc["range"]["start"]["line"],
                loc["range"]["start"]["character"],
                loc["range"]["end"]["character"],
            )
            for loc in r["result"]
        )
        assert ranges == [(0, 18, 28), (1, 12, 22)]
        r = lsp.call("definition", path="astral.tex", position=at)
        assert r["result"][0]["range"]["start"] == {"line": 0, "character": 18}
        push = lsp.wait_push(
            lambda m: m["type"] == "diagnostics" and m["path"] == "astral.tex" and m["diagnostics"]
        )
        missing = next(d for d in push["diagnostics"] if d["message"] == "Undefined reference")
        col = u16(line1, line1.index("sec:nowhere"))
        assert missing["range"] == {
            "start": {"line": 1, "character": col},
            "end": {"line": 1, "character": col + len("sec:nowhere")},
        }
        r = lsp.call("symbols", path="astral.tex")
        assert r["result"][0]["range"]["end"]["line"] == 2  # CRLF counted as one line break


@needs_texlab
def test_trust_revocation_closes_and_stops_server(client, browser, thesis) -> None:
    container = client.app.state.container
    with client.websocket_connect(lsp_url(thesis), headers=dict(WEB)) as ws:
        lsp = Lsp(ws)
        lsp.call("open", text=MAIN)
        lsp.wait_ready()
        assert thesis["id"] in container.lsp._server.running_projects()
        r = client.put(
            f"/api/v1/projects/{thesis['id']}/trust",
            json={"trusted": False},
            headers=CLI,
        )
        assert r.status_code == 200
        _closed_with(ws, 4403, "PROJECT_NOT_TRUSTED")
    assert container.lsp._server.running_projects() == []


@needs_texlab
def test_doctor_reports_texlab_version(client) -> None:
    checks = {c["name"]: c for c in client.get("/api/v1/doctor", headers=CLI).json()["checks"]}
    assert checks["texlab"]["status"] == "ok"
    assert checks["texlab"]["detail"].startswith("version 5.26.0, 0/2 running")
