"""Pure ASGI middleware (HTTP + WebSocket).

* :class:`RequestContextMiddleware` (outermost): request id, body size limit, security
  headers, access log without query strings, and a catch-all that turns unhandled
  exceptions into a problem+json 500 with no stack trace.
* :class:`HostOriginGuardMiddleware`: exact ``Host`` allowlist (DNS rebinding) and exact
  ``Origin`` allowlist for any request that carries an Origin header.
"""

from __future__ import annotations

import json
import logging
import re
import time
import uuid
from collections.abc import Awaitable, Callable, MutableMapping, Sequence
from typing import Any

from latexws_contracts.errors import PROBLEM_CONTENT_TYPE

from latex_api.infrastructure.logging import request_id_var

from .problems import problem_body

Scope = MutableMapping[str, Any]
Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]
ASGIApp = Callable[[Scope, Receive, Send], Awaitable[None]]

log = logging.getLogger("latex_api.access")
_RID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")


def _header(scope: Scope, name: bytes) -> str | None:
    for key, value in scope.get("headers", ()):
        if key.lower() == name:
            try:
                return value.decode("latin-1")
            except UnicodeDecodeError:  # pragma: no cover
                return None
    return None


_SECURITY_HEADERS = [
    (b"x-content-type-options", b"nosniff"),
    (b"referrer-policy", b"no-referrer"),
    (b"x-frame-options", b"DENY"),
]


async def send_problem(
    send: Send,
    *,
    status: int,
    code: str,
    detail: str,
    request_id: str,
    extra_headers: list[tuple[bytes, bytes]] | None = None,
) -> None:
    body = json.dumps(
        problem_body(status=status, code=code, detail=detail, request_id=request_id)
    ).encode("utf-8")
    headers = [
        (b"content-type", PROBLEM_CONTENT_TYPE.encode()),
        (b"content-length", str(len(body)).encode()),
        (b"x-request-id", request_id.encode()),
        (b"cache-control", b"no-store"),
        *_SECURITY_HEADERS,
        *(extra_headers or []),
    ]
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send({"type": "http.response.body", "body": body})


class _BodyTooLarge(Exception):
    pass


class RequestContextMiddleware:
    def __init__(
        self,
        app: ASGIApp,
        *,
        max_body_bytes: int,
        route_body_limits: Sequence[tuple[str, str, int]] = (),
    ) -> None:
        self.app = app
        self.max_body_bytes = max_body_bytes
        # (method, full-match path regex, limit): larger bodies for uploads/documents.
        self.route_body_limits = [
            (method.upper(), re.compile(pattern), limit)
            for method, pattern, limit in route_body_limits
        ]

    def body_limit(self, scope: Scope) -> int:
        method, path = scope.get("method", ""), scope.get("path", "")
        for route_method, pattern, limit in self.route_body_limits:
            if method == route_method and pattern.fullmatch(path):
                return limit
        return self.max_body_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        incoming = _header(scope, b"x-request-id")
        rid = incoming if incoming and _RID_RE.match(incoming) else str(uuid.uuid4())
        scope.setdefault("state", {})["request_id"] = rid
        token = request_id_var.set(rid)
        started = time.perf_counter()
        status: dict[str, int | None] = {"code": None}
        try:
            if scope["type"] == "websocket":
                await self.app(scope, receive, send)
                return
            await self._http(scope, receive, send, rid, status)
        finally:
            log.info(
                "request",
                extra={
                    "method": scope.get("method", "WS"),
                    "path": scope.get("path", ""),  # never the query string
                    "status": status["code"],
                    "durationMs": round((time.perf_counter() - started) * 1000, 1),
                },
            )
            request_id_var.reset(token)

    async def _http(
        self, scope: Scope, receive: Receive, send: Send, rid: str, status: dict[str, int | None]
    ) -> None:
        max_body_bytes = self.body_limit(scope)
        declared = _header(scope, b"content-length")
        if declared is not None and declared.isdigit() and int(declared) > max_body_bytes:
            status["code"] = 413
            await send_problem(
                send,
                status=413,
                code="PAYLOAD_TOO_LARGE",
                detail="Request body too large",
                request_id=rid,
            )
            return
        received = 0
        started = False

        async def limited_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > max_body_bytes:
                    raise _BodyTooLarge
            return message

        async def wrapped_send(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
                status["code"] = message["status"]
                headers = list(message.get("headers", []))
                names = {k.lower() for k, _ in headers}
                if b"x-request-id" not in names:
                    headers.append((b"x-request-id", rid.encode()))
                headers += [h for h in _SECURITY_HEADERS if h[0] not in names]
                if b"cache-control" not in names:
                    headers.append((b"cache-control", b"no-store"))
                message["headers"] = headers
            await send(message)

        try:
            await self.app(scope, limited_receive, wrapped_send)
        except _BodyTooLarge:
            if not started:
                status["code"] = 413
                await send_problem(
                    send,
                    status=413,
                    code="PAYLOAD_TOO_LARGE",
                    detail="Request body too large",
                    request_id=rid,
                )
        except Exception:
            log.exception("unhandled error")
            if not started:
                status["code"] = 500
                await send_problem(
                    send,
                    status=500,
                    code="INTERNAL_ERROR",
                    detail="Internal server error",
                    request_id=rid,
                )


def normalize_origin(origin: str) -> str:
    return origin.strip().rstrip("/").lower()


class HostOriginGuardMiddleware:
    def __init__(
        self, app: ASGIApp, *, allowed_hosts: list[str], allowed_origins: list[str]
    ) -> None:
        self.app = app
        self.allowed_hosts = {h.lower() for h in allowed_hosts}
        self.allowed_origins = {normalize_origin(o) for o in allowed_origins}

    def origin_allowed(self, origin: str) -> bool:
        return normalize_origin(origin) in self.allowed_origins

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        rid = scope.get("state", {}).get("request_id", "unknown")
        host = (_header(scope, b"host") or "").strip().lower()
        origin = _header(scope, b"origin")
        failure: tuple[int, str, str] | None = None
        if host not in self.allowed_hosts:
            failure = (400, "HOST_NOT_ALLOWED", "Host header is not allowed")
        elif origin is not None and not self.origin_allowed(origin):
            failure = (403, "ORIGIN_NOT_ALLOWED", "Origin is not allowed")
        if failure is None:
            await self.app(scope, receive, send)
            return
        log.warning("rejected request", extra={"reason": failure[1]})
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008, "reason": failure[1]})
            return
        await send_problem(
            send, status=failure[0], code=failure[1], detail=failure[2], request_id=rid
        )
