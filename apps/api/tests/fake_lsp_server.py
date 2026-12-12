"""A scripted fake language server for supervisor/JSON-RPC tests (stdlib only).

Behaviour is driven by the requests it receives; every interesting event is appended as a
JSON line to ``$FAKE_LSP_LOG``:

* after ``initialized`` it asks ``workspace/configuration`` and then sends
  ``workspace/applyEdit``, ``workspace/executeCommand`` and ``window/showDocument``
  requests, logging the client's answers;
* ``didOpen``/``didChange`` publish one diagnostic for the document; text ``CRASH`` exits(3);
* ``hover`` at line 999 blocks until ``$/cancelRequest`` (or 5 s);
* ``completionItem/resolve`` echoes the item with sanitizable documentation (null for the
  item labelled ``second``);
* ``completion`` at line 777 answers with a body larger than 9 MiB;
* ``definition`` answers inside-root, outside-root and non-file locations.
"""

from __future__ import annotations

import json
import os
import sys
import threading

LOG = os.environ.get("FAKE_LSP_LOG")
_write_lock = threading.Lock()
_cancelled: dict[int, threading.Event] = {}
_next_id = [1000]
_root_uri = [""]


def log(kind: str, **data: object) -> None:
    if LOG:
        with open(LOG, "a", encoding="utf-8") as fh:
            fh.write(json.dumps({"kind": kind, **data}) + "\n")


def send(obj: dict) -> None:
    body = json.dumps(obj).encode("utf-8")
    with _write_lock:
        sys.stdout.buffer.write(b"Content-Length: %d\r\n\r\n" % len(body) + body)
        sys.stdout.buffer.flush()


def read() -> dict | None:
    length = None
    while True:
        line = sys.stdin.buffer.readline()
        if not line:
            return None
        line = line.strip()
        if not line:
            break
        key, _, value = line.decode().partition(":")
        if key.lower() == "content-length":
            length = int(value)
    assert length is not None
    return json.loads(sys.stdin.buffer.read(length))


def server_request(method: str, params: object) -> int:
    _next_id[0] += 1
    send({"jsonrpc": "2.0", "id": _next_id[0], "method": method, "params": params})
    return _next_id[0]


def slow_hover(msg_id: int) -> None:
    event = _cancelled.setdefault(msg_id, threading.Event())
    if event.wait(5):
        log("cancelled", id=msg_id)
        send({"jsonrpc": "2.0", "id": msg_id, "error": {"code": -32800, "message": "cancelled"}})
    else:
        send({"jsonrpc": "2.0", "id": msg_id, "result": None})


def main() -> None:
    pending: dict[int, str] = {}
    while True:
        msg = read()
        if msg is None:
            return
        method = msg.get("method")
        params = msg.get("params") or {}
        if method is None:  # response to one of our requests
            log("client_response", method=pending.pop(msg["id"], "?"), message=msg)
            continue
        msg_id = msg.get("id")
        if method == "initialize":
            _root_uri[0] = params["rootUri"]
            log("initialize", params=params, env=dict(os.environ), cwd=os.getcwd())
            send(
                {
                    "jsonrpc": "2.0",
                    "id": msg_id,
                    "result": {
                        "capabilities": {
                            "completionProvider": {
                                "resolveProvider": not os.environ.get("FAKE_LSP_NO_RESOLVE")
                            },
                            "hoverProvider": True,
                            "definitionProvider": True,
                            "referencesProvider": True,
                            "documentSymbolProvider": True,
                            "executeCommandProvider": {"commands": ["x"]},
                            "textDocumentSync": 2,
                        },
                        "serverInfo": {"name": "fake", "version": "0.0-fake"},
                    },
                }
            )
        elif method == "initialized":
            if os.environ.get("FAKE_LSP_BAD_CONFIG"):
                send(
                    {
                        "jsonrpc": "2.0",
                        "method": "window/showMessage",
                        "params": {
                            "type": 2,
                            "message": "The texlab configuration is invalid; using defaults",
                        },
                    }
                )
            pending[
                server_request("workspace/configuration", {"items": [{"section": "texlab"}]})
            ] = "workspace/configuration"
            for name, p in (
                ("workspace/applyEdit", {"edit": {"changes": {}}}),
                ("workspace/executeCommand", {"command": "rm", "arguments": ["-rf", "/"]}),
                ("window/showDocument", {"uri": "https://example.com", "external": True}),
                ("custom/unknown", {}),
            ):
                pending[server_request(name, p)] = name
        elif method in ("textDocument/didOpen", "textDocument/didChange"):
            doc = params["textDocument"]
            text = (
                doc.get("text")
                if method.endswith("didOpen")
                else params["contentChanges"][-1]["text"]
            )
            log(method, uri=doc["uri"], version=doc.get("version"), text=text)
            if text == "CRASH":
                os._exit(3)
            send(
                {
                    "jsonrpc": "2.0",
                    "method": "textDocument/publishDiagnostics",
                    "params": {
                        "uri": doc["uri"],
                        "diagnostics": [
                            {
                                "range": {
                                    "start": {"line": 0, "character": 0},
                                    "end": {"line": 0, "character": 1},
                                },
                                "severity": 2,
                                "message": f"len={len(text)}\x07",
                                "code": 7,
                            }
                        ],
                    },
                }
            )
        elif method in ("textDocument/didClose", "textDocument/didSave"):
            log(method, uri=params["textDocument"]["uri"])
        elif method == "$/cancelRequest":
            log("cancel_request", id=params["id"])
            _cancelled.setdefault(params["id"], threading.Event()).set()
        elif method == "textDocument/hover":
            if params["position"]["line"] == 999:
                threading.Thread(target=slow_hover, args=(msg_id,), daemon=True).start()
                continue
            value = (
                "<script>alert(1)</script>**bold** [site](https://evil.example) "
                "![img](data:image/png;base64,AAAA) <b>x</b>"
            )
            send(
                {
                    "jsonrpc": "2.0",
                    "id": msg_id,
                    "result": {"contents": {"kind": "markdown", "value": value}},
                }
            )
        elif method == "textDocument/completion":
            if params["position"]["line"] == 777:
                big = [{"label": "x" * 1000}] * 9500
                send({"jsonrpc": "2.0", "id": msg_id, "result": big})
            else:
                items = [
                    {"label": "ok", "data": {"citation": {"key": "ok", "uri": "x"}}},
                    {"label": "second", "kind": 1},
                ]
                send({"jsonrpc": "2.0", "id": msg_id, "result": items})
        elif method == "completionItem/resolve":
            log("resolve", item=params)
            if params.get("label") == "second":
                send({"jsonrpc": "2.0", "id": msg_id, "result": None})
                continue
            doc = "<script>alert(1)</script>**Knuth** [site](https://evil.example) <b>x</b>"
            resolved = {
                **params,
                "detail": "bib entry",
                "documentation": {"kind": "markdown", "value": doc},
            }
            send({"jsonrpc": "2.0", "id": msg_id, "result": resolved})
        elif method == "textDocument/definition":
            rng = {"start": {"line": 1, "character": 2}, "end": {"line": 1, "character": 5}}
            send(
                {
                    "jsonrpc": "2.0",
                    "id": msg_id,
                    "result": [
                        {"uri": _root_uri[0] + "/chapters/intro.tex", "range": rng},
                        {"uri": "file:///etc/passwd", "range": rng},
                        {"uri": _root_uri[0] + "/../escape.tex", "range": rng},
                        {"uri": "https://example.com/x.tex", "range": rng},
                    ],
                }
            )
        elif method == "shutdown":
            log("shutdown")
            send({"jsonrpc": "2.0", "id": msg_id, "result": None})
        elif method == "exit":
            log("exit")
            return
        elif msg_id is not None:
            send({"jsonrpc": "2.0", "id": msg_id, "result": None})


if __name__ == "__main__":
    main()
