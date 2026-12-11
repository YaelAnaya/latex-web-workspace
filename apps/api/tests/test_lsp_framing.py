"""M3-01: LSP framing (Content-Length in bytes) and the JSON-RPC endpoint."""

from __future__ import annotations

import asyncio
import json

import pytest

from latex_api.infrastructure.lsp.framing import (
    FramingError,
    OversizedMessage,
    encode_message,
    read_message,
)
from latex_api.infrastructure.lsp.jsonrpc import (
    METHOD_NOT_FOUND,
    ConnectionClosed,
    JsonRpcConnection,
    RpcError,
    RpcTimeout,
)


def _reader(*chunks: bytes, eof: bool = True) -> asyncio.StreamReader:
    reader = asyncio.StreamReader()
    for chunk in chunks:
        reader.feed_data(chunk)
    if eof:
        reader.feed_eof()
    return reader


def _frame(body: bytes) -> bytes:
    return b"Content-Length: %d\r\n\r\n" % len(body) + body


async def test_content_length_counts_bytes_for_multibyte_utf8() -> None:
    payload = {"text": "señal 𝔸😀 \\R"}
    data = encode_message(payload)
    header, body = data.split(b"\r\n\r\n", 1)
    assert int(header.split(b":")[1]) == len(body)
    assert len(body) > len(json.dumps(payload, ensure_ascii=False))  # bytes > chars
    assert await read_message(_reader(data)) == payload


async def test_two_messages_back_to_back_and_clean_eof() -> None:
    reader = _reader(encode_message({"a": 1}) + encode_message({"b": "ü"}))
    assert await read_message(reader) == {"a": 1}
    assert await read_message(reader) == {"b": "ü"}
    assert await read_message(reader) is None


async def test_partial_reads_split_inside_header_and_multibyte_char() -> None:
    data = encode_message({"text": "αβγ😀" * 50})
    reader = asyncio.StreamReader()
    task = asyncio.create_task(read_message(reader))
    # Feed one byte at a time: splits headers, CRLFs and every multi-byte sequence.
    for i in range(len(data)):
        reader.feed_data(data[i : i + 1])
        await asyncio.sleep(0)
    assert await asyncio.wait_for(task, 1) == {"text": "αβγ😀" * 50}


async def test_content_type_header_accepted_case_insensitive() -> None:
    body = b'{"x":1}'
    raw = b"content-length: 7\r\nContent-Type: application/vscode-jsonrpc; charset=utf-8\r\n\r\n"
    assert await read_message(_reader(raw + body)) == {"x": 1}


async def test_oversized_message_is_skipped_and_stream_stays_in_sync() -> None:
    big = json.dumps({"x": "y" * 5000}).encode()
    reader = _reader(_frame(big) + encode_message({"ok": True}))
    with pytest.raises(OversizedMessage) as exc:
        await read_message(reader, max_bytes=1024)
    assert exc.value.size == len(big)
    assert await read_message(reader, max_bytes=1024) == {"ok": True}


def test_encode_rejects_oversized_outgoing() -> None:
    with pytest.raises(ValueError, match="exceeds"):
        encode_message({"t": "x" * 2000}, max_bytes=1000)


@pytest.mark.parametrize(
    "raw",
    [
        b'Content-Length: 5\r\n\r\n{"a"',  # truncated body
        b"Content-Length: abc\r\n\r\n{}",  # non-numeric
        b"Content-Length: -1\r\n\r\n{}",
        b"Content-Length: 2\r\nContent-Length: 2\r\n\r\n{}",  # duplicate
        b"X-Evil: 1\r\nContent-Length: 2\r\n\r\n{}",  # unknown header
        b"Content-Type: x\r\n\r\n{}",  # missing length
        b"Content-Length: 2\n\n{}",  # bare LF
        b"Content-Length: 2\r\n\r\n\xff\xfe",  # invalid UTF-8
        b"Content-Length: 3\r\n\r\n{x}",  # invalid JSON
        b"Content-Length: 2\r\n",  # EOF inside header block
        b"Content-Length: 999999999999\r\n\r\n",  # beyond hard limit
        b"Content-Length: 2" + b" " * 2000 + b"\r\n\r\n{}",  # header line too long
    ],
)
async def test_malformed_framing(raw: bytes) -> None:
    with pytest.raises(FramingError):
        await read_message(_reader(raw))


# --- JSON-RPC endpoint over an in-memory duplex --------------------------------------------


class _Pipe:
    """Client side: ``reader`` gets server→client bytes; ``writer`` collects client output."""

    def __init__(self) -> None:
        self.reader = asyncio.StreamReader()
        self.sent: list[dict] = []
        self._buffer = asyncio.StreamReader()
        self.writer = self

    # StreamWriter subset used by JsonRpcConnection
    def write(self, data: bytes) -> None:
        self._buffer.feed_data(data)

    async def drain(self) -> None:
        return None

    async def next_sent(self) -> dict:
        message = await asyncio.wait_for(read_message(self._buffer), 2)
        self.sent.append(message)
        return message

    def server_send(self, obj: dict) -> None:
        self.reader.feed_data(encode_message(obj))


async def _connection(pipe: _Pipe, on_request=None, notifications=None) -> JsonRpcConnection:
    async def default_request(method, params):
        raise RpcError(METHOD_NOT_FOUND, "nope")

    sink = notifications if notifications is not None else []
    conn = JsonRpcConnection(
        pipe.reader,
        pipe.writer,  # type: ignore[arg-type]
        on_request=on_request or default_request,
        on_notification=lambda m, p: sink.append((m, p)),
    )
    asyncio.create_task(conn.run())
    return conn


async def test_request_response_and_ids() -> None:
    pipe = _Pipe()
    conn = await _connection(pipe)
    task = asyncio.create_task(conn.request("textDocument/hover", {"a": 1}, timeout_s=2))
    sent = await pipe.next_sent()
    assert sent["method"] == "textDocument/hover" and sent["id"] == 1
    pipe.server_send({"jsonrpc": "2.0", "id": 1, "result": {"ok": True}})
    assert await task == {"ok": True}
    task2 = asyncio.create_task(conn.request("x", None, timeout_s=2))
    sent2 = await pipe.next_sent()
    assert sent2["id"] == 2 and "params" not in sent2
    pipe.server_send({"jsonrpc": "2.0", "id": 2, "error": {"code": -32603, "message": "boom"}})
    with pytest.raises(RpcError) as exc:
        await task2
    assert exc.value.code == -32603


async def test_timeout_sends_cancel_request_and_ignores_late_response() -> None:
    pipe = _Pipe()
    conn = await _connection(pipe)
    with pytest.raises(RpcTimeout):
        task = asyncio.create_task(conn.request("slow", {}, timeout_s=0.05))
        await pipe.next_sent()
        await task
    cancel = await pipe.next_sent()
    assert cancel == {"jsonrpc": "2.0", "method": "$/cancelRequest", "params": {"id": 1}}
    pipe.server_send({"jsonrpc": "2.0", "id": 1, "result": "late"})  # must be ignored
    await asyncio.sleep(0.01)
    assert not conn.closed


async def test_task_cancellation_sends_cancel_request() -> None:
    pipe = _Pipe()
    conn = await _connection(pipe)
    task = asyncio.create_task(conn.request("slow", {}, timeout_s=5))
    await pipe.next_sent()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert (await pipe.next_sent())["method"] == "$/cancelRequest"


async def test_server_requests_answered_and_notifications_dispatched() -> None:
    pipe = _Pipe()
    notes: list = []

    async def on_request(method, params):
        if method == "workspace/configuration":
            return [{"k": 1}]
        raise RpcError(METHOD_NOT_FOUND, "no")

    await _connection(pipe, on_request, notes)
    pipe.server_send({"jsonrpc": "2.0", "id": 7, "method": "workspace/configuration"})
    assert await pipe.next_sent() == {"jsonrpc": "2.0", "id": 7, "result": [{"k": 1}]}
    pipe.server_send({"jsonrpc": "2.0", "id": "s1", "method": "evil/run"})
    reply = await pipe.next_sent()
    assert reply["id"] == "s1" and reply["error"]["code"] == METHOD_NOT_FOUND
    pipe.server_send({"jsonrpc": "2.0", "method": "window/logMessage", "params": {"m": 1}})
    await asyncio.sleep(0.01)
    assert notes == [("window/logMessage", {"m": 1})]


async def test_eof_fails_pending_requests() -> None:
    pipe = _Pipe()
    conn = await _connection(pipe)
    task = asyncio.create_task(conn.request("x", {}, timeout_s=5))
    await pipe.next_sent()
    pipe.reader.feed_eof()
    with pytest.raises(ConnectionClosed):
        await task
    assert conn.closed and conn.close_reason == "eof"
    with pytest.raises(ConnectionClosed):
        await conn.request("y", {}, timeout_s=1)


async def test_framing_error_closes_connection() -> None:
    pipe = _Pipe()
    conn = await _connection(pipe)
    task = asyncio.create_task(conn.request("x", {}, timeout_s=5))
    await pipe.next_sent()
    pipe.reader.feed_data(b"Garbage-Header\r\n\r\n")
    with pytest.raises(ConnectionClosed):
        await task
    assert conn.close_reason and conn.close_reason.startswith("framing")
