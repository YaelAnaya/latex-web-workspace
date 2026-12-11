"""``WS /api/v1/projects/{projectId}/lsp`` — allowlisted language-server RPC (M3-02).

Authentication mirrors ``WS …/events`` (session cookie + allowed ``Origin``; never a query
token) but only **browser** sessions are accepted, and only for **trusted** projects:
bearer (CLI/MCP) tokens get ``BROWSER_REQUIRED`` (4403). Messages follow
``latexws_contracts.lsp``; anything else is rejected — there is no JSON-RPC passthrough.

Close codes: 4400 protocol error, 4401 unauthenticated, 4403 forbidden (also when the
project stops being trusted), 4404 unknown project, 4429 too many open LSP sockets for the
principal, 1009 message too big, 1013 overloaded (client too slow to read pushes; reconnect
and re-open documents).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import re
import uuid
from typing import TYPE_CHECKING, Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from latexws_contracts.lsp import (
    LSP_METHODS,
    MAX_CLIENT_MESSAGE_BYTES,
    LspClientMessage,
    LspError,
    LspProtocolErrorMessage,
    LspResponse,
)
from pydantic import BaseModel, TypeAdapter, ValidationError
from starlette.concurrency import run_in_threadpool

from latex_api.application.context import CallContext
from latex_api.application.lsp_service import LspSession
from latex_api.domain.auth import Principal, PrincipalKind
from latex_api.domain.errors import (
    DomainError,
    Forbidden,
    NotFound,
    ServiceUnavailable,
    Unauthenticated,
)
from latex_api.domain.lsp import LspTarget

from ..http.deps import SESSION_COOKIE
from ..http.middleware import normalize_origin

if TYPE_CHECKING:
    from latex_api.container import Container

log = logging.getLogger(__name__)
router = APIRouter()

CLOSE_PROTOCOL = 4400
CLOSE_UNAUTHENTICATED = 4401
CLOSE_FORBIDDEN = 4403
CLOSE_NOT_FOUND = 4404
CLOSE_TOO_MANY = 4429
CLOSE_TOO_BIG = 1009
CLOSE_OVERLOADED = 1013
MAX_INVALID_MESSAGES = 32

_client_adapter: TypeAdapter[Any] = TypeAdapter(LspClientMessage)
_REQUEST_ID = re.compile(r"^[A-Za-z0-9._:-]{1,64}$")


class _Close(Exception):  # noqa: N818
    def __init__(self, code: int, error: DomainError) -> None:
        super().__init__(error.detail)
        self.code = code
        self.error = error


def _authenticate(websocket: WebSocket, container: Container) -> Principal:
    auth = websocket.headers.get("authorization")
    if auth is not None:
        scheme, _, token = auth.partition(" ")
        if scheme.lower() != "bearer" or not token.strip():
            raise Unauthenticated("Malformed Authorization header", code="TOKEN_INVALID")
        # Authenticated so that the denial is attributed/audited by the use case.
        return container.auth.authenticate(
            token.strip(), kinds=(PrincipalKind.CLI, PrincipalKind.MCP)
        )
    session = websocket.cookies.get(SESSION_COOKIE)
    if session:
        origin = websocket.headers.get("origin")
        if origin is None or normalize_origin(origin) not in container.settings.allowed_origins:
            raise Forbidden("Origin header required", code="ORIGIN_REQUIRED")
        return container.auth.authenticate(session, kinds=(PrincipalKind.BROWSER,))
    raise Unauthenticated("Authentication required", code="AUTH_REQUIRED")


def _authorize(
    websocket: WebSocket, container: Container, project_id: str
) -> tuple[Principal, LspTarget, str]:
    principal = _authenticate(websocket, container)
    rid = websocket.scope.get("state", {}).get("request_id", "unknown")
    target, root_rel = container.lsp.authorize(CallContext(principal, rid), project_id)
    return principal, target, root_rel


def _close_code(exc: DomainError) -> int:
    if isinstance(exc, Unauthenticated):
        return CLOSE_UNAUTHENTICATED
    if isinstance(exc, NotFound):
        return CLOSE_NOT_FOUND
    return CLOSE_FORBIDDEN


async def _close_with_error(websocket: WebSocket, code: int, error: DomainError) -> None:
    with contextlib.suppress(Exception):
        message = LspProtocolErrorMessage(code=error.code, detail=error.detail)
        await websocket.send_text(message.model_dump_json(by_alias=True))
        await websocket.close(code=code)


@router.websocket("/projects/{projectId}/lsp")
async def project_lsp(websocket: WebSocket, projectId: str) -> None:  # noqa: N803
    container: Container = websocket.app.state.container
    try:
        project_id = str(uuid.UUID(projectId))
    except ValueError:
        await websocket.close(code=CLOSE_NOT_FOUND)
        return

    await websocket.accept()
    try:
        principal, target, root_rel = await run_in_threadpool(
            _authorize, websocket, container, project_id
        )
    except ServiceUnavailable as exc:
        await _close_with_error(websocket, CLOSE_OVERLOADED, exc)
        return
    except (Unauthenticated, Forbidden, NotFound) as exc:
        await _close_with_error(websocket, _close_code(exc), exc)
        return

    limiter = container.ws_connections
    slot = f"lsp:{principal.id}"
    if not limiter.acquire(slot):
        await _close_with_error(
            websocket,
            CLOSE_TOO_MANY,
            DomainError(
                "Too many open language-server connections for this principal",
                code="TOO_MANY_CONNECTIONS",
            ),
        )
        return
    try:
        await _serve(websocket, container, project_id, target, root_rel)
    finally:
        limiter.release(slot)


async def _serve(
    websocket: WebSocket, container: Container, project_id: str, target: LspTarget, root_rel: str
) -> None:
    service = container.lsp
    session = service.open_session(target, root_rel)
    warm = asyncio.create_task(service.warm_up(session))
    sender = asyncio.create_task(_send_loop(websocket, session))
    receiver = asyncio.create_task(_receive_loop(websocket, session))
    overflow = asyncio.create_task(session.overflowed.wait())
    outcome: tuple[int, DomainError] | None = None
    try:
        outcome = await _supervise(websocket, container, project_id, sender, receiver, overflow)
    except WebSocketDisconnect:
        pass
    finally:
        # Stop output first so that the error frame is the last message before the close.
        for task in (warm, sender, receiver, overflow):
            task.cancel()
        for task in (sender, receiver, overflow):
            with contextlib.suppress(BaseException):
                await task
        if outcome is not None:
            await _close_with_error(websocket, *outcome)
        await service.close_session(session)
        if outcome is not None and outcome[1].code in ("PROJECT_NOT_TRUSTED", "PROJECT_NOT_FOUND"):
            await service.revoke(project_id)
        # Let the warm-up finish or fail on its own; it only starts a server.
        if not warm.done():
            with contextlib.suppress(BaseException):
                await warm


async def _supervise(
    websocket: WebSocket,
    container: Container,
    project_id: str,
    sender: asyncio.Task[None],
    receiver: asyncio.Task[None],
    overflow: asyncio.Task[Any],
) -> tuple[int, DomainError] | None:
    """Wait for the connection to end; returns the close code/error to send, if any."""
    heartbeat = container.settings.ws_heartbeat_seconds
    while True:
        done, _ = await asyncio.wait(
            {sender, receiver, overflow}, timeout=heartbeat, return_when=asyncio.FIRST_COMPLETED
        )
        if overflow in done:
            return CLOSE_OVERLOADED, DomainError(
                "Client is not reading messages fast enough", code="OVERLOADED"
            )
        for task in (receiver, sender):
            if task in done:
                exc = task.exception()
                if isinstance(exc, _Close):
                    return exc.code, exc.error
                return None  # disconnect (or send failure)
        # Periodic re-check: revocation, expiry, trust removal and unregistration end it.
        try:
            await run_in_threadpool(_authorize, websocket, container, project_id)
        except ServiceUnavailable:
            continue
        except (Unauthenticated, Forbidden, NotFound) as exc:
            return _close_code(exc), exc


async def _send_loop(websocket: WebSocket, session: LspSession) -> None:
    while True:
        message: BaseModel = await session.outbox.get()
        await websocket.send_text(message.model_dump_json(by_alias=True))


async def _receive_loop(websocket: WebSocket, session: LspSession) -> None:
    invalid = 0
    while True:
        frame = await websocket.receive()
        if frame["type"] == "websocket.disconnect":
            raise WebSocketDisconnect(frame.get("code", 1000))
        text = frame.get("text")
        if text is None:
            raise _Close(
                CLOSE_PROTOCOL,
                DomainError("Binary frames are not supported", code="PROTOCOL_ERROR"),
            )
        if len(text) > MAX_CLIENT_MESSAGE_BYTES or (
            len(text) * 4 > MAX_CLIENT_MESSAGE_BYTES
            and len(text.encode("utf-8", "surrogatepass")) > MAX_CLIENT_MESSAGE_BYTES
        ):
            raise _Close(CLOSE_TOO_BIG, DomainError("Message too large", code="MESSAGE_TOO_LARGE"))
        try:
            raw = json.loads(text)
        except ValueError:
            raise _Close(
                CLOSE_PROTOCOL, DomainError("Message is not JSON", code="PROTOCOL_ERROR")
            ) from None
        request_id = raw.get("requestId") if isinstance(raw, dict) else None
        if not isinstance(request_id, str) or not _REQUEST_ID.match(request_id):
            raise _Close(
                CLOSE_PROTOCOL, DomainError("Missing or invalid requestId", code="PROTOCOL_ERROR")
            )
        try:
            message = _client_adapter.validate_python(raw)
        except ValidationError:
            invalid += 1
            if invalid > MAX_INVALID_MESSAGES:
                raise _Close(
                    CLOSE_PROTOCOL, DomainError("Too many invalid messages", code="PROTOCOL_ERROR")
                ) from None
            method = raw.get("method")
            allowed = isinstance(method, str) and method in LSP_METHODS
            session.push(
                LspResponse(
                    request_id=request_id,
                    method=method if allowed else None,
                    error=LspError(
                        code="INVALID_REQUEST" if allowed else "METHOD_NOT_ALLOWED",
                        message="Invalid message" if allowed else "Method is not allowed",
                    ),
                )
            )
            continue
        await session.dispatch(message)
