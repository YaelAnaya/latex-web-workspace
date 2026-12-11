"""Minimal JSON-RPC 2.0 endpoint over LSP framing (client side of a language server).

* Requests get integer ids; each waits with a timeout. On timeout or task cancellation the
  server is sent ``$/cancelRequest`` and the caller gets :class:`RpcTimeout` /
  ``CancelledError``.
* Server→client requests are answered by ``on_request`` (return a result or raise
  :class:`RpcError`); server notifications go to ``on_notification``. Handler exceptions are
  contained: they never kill the reader loop.
* Writes are serialized with a lock; ``drain`` applies backpressure from the pipe.
"""

from __future__ import annotations

import asyncio
import contextlib
import itertools
import logging
from collections.abc import Awaitable, Callable
from typing import Any

from .framing import (
    DEFAULT_MAX_MESSAGE_BYTES,
    FramingError,
    OversizedMessage,
    encode_message,
    read_message,
)

log = logging.getLogger(__name__)

METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL_ERROR = -32603
REQUEST_CANCELLED = -32800
REQUEST_FAILED = -32803

RequestHandler = Callable[[str, Any], Awaitable[Any]]
NotificationHandler = Callable[[str, Any], None]


class RpcError(Exception):
    """A JSON-RPC error (received from the server, or raised by a request handler)."""

    def __init__(self, code: int, message: str, data: Any = None) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
        self.data = data


class RpcTimeout(Exception):  # noqa: N818
    pass


class ConnectionClosed(Exception):  # noqa: N818
    pass


class JsonRpcConnection:
    def __init__(
        self,
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
        *,
        on_request: RequestHandler,
        on_notification: NotificationHandler,
        max_message_bytes: int = DEFAULT_MAX_MESSAGE_BYTES,
        max_outgoing_bytes: int = 4 * DEFAULT_MAX_MESSAGE_BYTES,
    ) -> None:
        self._reader = reader
        self._writer = writer
        self._on_request = on_request
        self._on_notification = on_notification
        self._max_in = max_message_bytes
        self._max_out = max_outgoing_bytes
        self._ids = itertools.count(1)
        self._pending: dict[int, asyncio.Future[Any]] = {}
        self._write_lock = asyncio.Lock()
        self._closed = False
        self._handler_tasks: set[asyncio.Task[None]] = set()
        self.oversized_messages = 0
        self.close_reason: str | None = None

    @property
    def closed(self) -> bool:
        return self._closed

    # -- outgoing ------------------------------------------------------------------

    async def _write(self, payload: dict[str, Any]) -> None:
        if self._closed:
            raise ConnectionClosed("connection closed")
        data = encode_message(payload, max_bytes=self._max_out)
        async with self._write_lock:
            try:
                self._writer.write(data)
                await self._writer.drain()
            except (ConnectionError, RuntimeError) as exc:
                raise ConnectionClosed("pipe closed") from exc

    async def notify(self, method: str, params: Any = None) -> None:
        message: dict[str, Any] = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            message["params"] = params
        await self._write(message)

    async def request(self, method: str, params: Any = None, *, timeout_s: float) -> Any:
        if self._closed:
            raise ConnectionClosed("connection closed")
        request_id = next(self._ids)
        future: asyncio.Future[Any] = asyncio.get_running_loop().create_future()
        self._pending[request_id] = future
        message: dict[str, Any] = {"jsonrpc": "2.0", "id": request_id, "method": method}
        if params is not None:
            message["params"] = params
        try:
            await self._write(message)
            return await asyncio.wait_for(asyncio.shield(future), timeout_s)
        except TimeoutError as exc:
            await self._cancel_remote(request_id)
            raise RpcTimeout(f"{method} timed out after {timeout_s:g}s") from exc
        except asyncio.CancelledError:
            await asyncio.shield(self._cancel_remote(request_id))
            raise
        finally:
            self._pending.pop(request_id, None)
            if not future.done():
                future.cancel()

    async def _cancel_remote(self, request_id: int) -> None:
        if self._closed or request_id not in self._pending:
            return
        with contextlib.suppress(ConnectionClosed, ValueError):
            await self.notify("$/cancelRequest", {"id": request_id})

    # -- incoming ------------------------------------------------------------------

    async def run(self) -> None:
        """Read messages until EOF or a framing error, then fail all pending requests."""
        try:
            while True:
                try:
                    message = await read_message(self._reader, max_bytes=self._max_in)
                except OversizedMessage as exc:
                    self.oversized_messages += 1
                    log.warning("lsp message skipped: too large", extra={"bytes": exc.size})
                    continue
                if message is None:
                    self.close_reason = "eof"
                    return
                self._dispatch(message)
        except FramingError as exc:
            self.close_reason = f"framing: {exc}"
            log.warning("lsp framing error", extra={"error": str(exc)})
        except (ConnectionError, asyncio.IncompleteReadError):
            self.close_reason = "pipe error"
        finally:
            self._shutdown_pending()

    def _shutdown_pending(self) -> None:
        self._closed = True
        for future in self._pending.values():
            if not future.done():
                future.set_exception(ConnectionClosed("language server connection closed"))
        self._pending.clear()
        for task in list(self._handler_tasks):
            task.cancel()

    def _dispatch(self, message: Any) -> None:
        if not isinstance(message, dict) or message.get("jsonrpc") != "2.0":
            log.debug("ignoring non JSON-RPC 2.0 message")
            return
        method = message.get("method")
        if isinstance(method, str):
            if "id" in message:
                task = asyncio.create_task(
                    self._answer(message["id"], method, message.get("params"))
                )
                self._handler_tasks.add(task)
                task.add_done_callback(self._handler_tasks.discard)
            else:
                try:
                    self._on_notification(method, message.get("params"))
                except Exception:
                    log.exception("lsp notification handler failed", extra={"method": method})
            return
        msg_id = message.get("id")
        if not isinstance(msg_id, int):
            return
        future = self._pending.get(msg_id)
        if future is None or future.done():
            return  # late response to a timed-out/cancelled request
        error = message.get("error")
        if isinstance(error, dict):
            code = error.get("code")
            future.set_exception(
                RpcError(
                    code if isinstance(code, int) else INTERNAL_ERROR,
                    str(error.get("message", ""))[:500],
                    error.get("data"),
                )
            )
        else:
            future.set_result(message.get("result"))

    async def _answer(self, msg_id: Any, method: str, params: Any) -> None:
        if not isinstance(msg_id, int | str):
            return
        response: dict[str, Any] = {"jsonrpc": "2.0", "id": msg_id}
        try:
            response["result"] = await self._on_request(method, params)
        except RpcError as exc:
            response["error"] = {"code": exc.code, "message": exc.message}
        except Exception:
            log.exception("lsp request handler failed", extra={"method": method})
            response["error"] = {"code": INTERNAL_ERROR, "message": "internal error"}
        with contextlib.suppress(ConnectionClosed, ValueError):
            await self._write(response)
