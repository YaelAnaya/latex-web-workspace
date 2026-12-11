"""``WS /api/v1/projects/{projectId}/events``.

Authentication: ``Authorization: Bearer`` (CLI/MCP) or the session cookie plus an allowed
``Origin`` header (browser). Tokens are never accepted in the query string. Host/Origin
allowlists are enforced by middleware before the handshake is accepted. Each principal may hold
at most ``ws_max_connections_per_principal`` open event sockets (close code 4429 beyond that).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import uuid
from typing import TYPE_CHECKING, Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from latexws_contracts.events import (
    ClientMessage,
    ErrorMessage,
    HeartbeatMessage,
    PongMessage,
    ResumeMessage,
    ResyncRequiredMessage,
    SubscribedMessage,
)
from pydantic import TypeAdapter, ValidationError
from starlette.concurrency import run_in_threadpool

from latex_api.application.context import CallContext
from latex_api.domain.auth import Principal, PrincipalKind
from latex_api.domain.errors import DomainError, Forbidden, NotFound, Unauthenticated
from latex_api.infrastructure.events.bus import Subscription

from ..http.deps import SESSION_COOKIE
from ..http.middleware import normalize_origin

if TYPE_CHECKING:
    from latex_api.container import Container

log = logging.getLogger(__name__)
router = APIRouter()

MAX_CLIENT_MESSAGE_BYTES = 4096
FIRST_MESSAGE_TIMEOUT_S = 10.0
CLOSE_UNAUTHENTICATED = 4401
CLOSE_FORBIDDEN = 4403
CLOSE_NOT_FOUND = 4404
CLOSE_PROTOCOL = 4400
CLOSE_TOO_MANY = 4429

_client_adapter: TypeAdapter[Any] = TypeAdapter(ClientMessage)


class _ProtocolError(Exception):
    pass


def _authenticate(websocket: WebSocket, container: Container) -> Principal:
    auth = websocket.headers.get("authorization")
    if auth is not None:
        scheme, _, token = auth.partition(" ")
        if scheme.lower() != "bearer" or not token.strip():
            raise Unauthenticated("Malformed Authorization header", code="TOKEN_INVALID")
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


def _authorize(websocket: WebSocket, container: Container, project_id: str) -> Principal:
    principal = _authenticate(websocket, container)
    rid = websocket.scope.get("state", {}).get("request_id", "unknown")
    container.projects.authorize_events(CallContext(principal, rid), project_id)
    return principal


async def _send(websocket: WebSocket, payload: dict[str, Any]) -> None:
    await websocket.send_text(json.dumps(payload, separators=(",", ":")))


async def _receive_message(websocket: WebSocket) -> Any:
    text = await websocket.receive_text()
    if len(text.encode("utf-8")) > MAX_CLIENT_MESSAGE_BYTES:
        raise _ProtocolError("message too large")
    try:
        return _client_adapter.validate_json(text)
    except ValidationError as exc:
        raise _ProtocolError("invalid message") from exc


async def _close_with_error(websocket: WebSocket, code: int, error: DomainError) -> None:
    with contextlib.suppress(Exception):
        await _send(
            websocket,
            ErrorMessage(code=error.code, detail=error.detail).model_dump(by_alias=True),
        )
        await websocket.close(code=code)


@router.websocket("/projects/{projectId}/events")
async def project_events(websocket: WebSocket, projectId: str) -> None:  # noqa: N803
    container: Container = websocket.app.state.container
    try:
        project_id = str(uuid.UUID(projectId))
    except ValueError:
        await websocket.close(code=CLOSE_NOT_FOUND)
        return

    await websocket.accept()
    try:
        principal = await run_in_threadpool(_authorize, websocket, container, project_id)
    except Unauthenticated as exc:
        await _close_with_error(websocket, CLOSE_UNAUTHENTICATED, exc)
        return
    except Forbidden as exc:
        await _close_with_error(websocket, CLOSE_FORBIDDEN, exc)
        return
    except NotFound as exc:
        await _close_with_error(websocket, CLOSE_NOT_FOUND, exc)
        return

    limiter = container.ws_connections
    slot = f"events:{principal.id}"
    if not limiter.acquire(slot):
        await _close_with_error(
            websocket,
            CLOSE_TOO_MANY,
            DomainError(
                "Too many open event connections for this principal", code="TOO_MANY_CONNECTIONS"
            ),
        )
        return
    try:
        await _serve(websocket, container, project_id)
    finally:
        limiter.release(slot)


async def _serve(websocket: WebSocket, container: Container, project_id: str) -> None:
    bus = container.bus
    try:
        first = await asyncio.wait_for(_receive_message(websocket), FIRST_MESSAGE_TIMEOUT_S)
    except (TimeoutError, _ProtocolError):
        await _close_with_error(
            websocket,
            CLOSE_PROTOCOL,
            DomainError("Expected subscribe or resume", code="PROTOCOL_ERROR"),
        )
        return
    except WebSocketDisconnect:
        return
    if first.type == "ping":
        await _close_with_error(
            websocket,
            CLOSE_PROTOCOL,
            DomainError("Expected subscribe or resume", code="PROTOCOL_ERROR"),
        )
        return

    resume = (first.epoch, first.last_seq) if isinstance(first, ResumeMessage) else None
    result = bus.subscribe(project_id, resume=resume)
    sub = result.subscription
    try:
        if result.resync_required:
            await _send(
                websocket,
                ResyncRequiredMessage(epoch=bus.epoch, seq=result.seq).model_dump(by_alias=True),
            )
        else:
            await _send(
                websocket,
                SubscribedMessage(epoch=bus.epoch, seq=result.seq).model_dump(by_alias=True),
            )
            for event in result.replay:
                await _send(websocket, event.to_wire())
        await _pump(websocket, container, sub, project_id)
    except WebSocketDisconnect:
        pass
    finally:
        bus.unsubscribe(sub)


async def _pump(
    websocket: WebSocket, container: Container, sub: Subscription, project_id: str
) -> None:
    bus = container.bus
    heartbeat = container.settings.ws_heartbeat_seconds
    receiver = asyncio.create_task(_receive_loop(websocket))
    try:
        while True:
            getter = asyncio.create_task(sub.queue.get())
            overflow = asyncio.create_task(sub.wake.wait())
            done, pending = await asyncio.wait(
                {getter, overflow, receiver},
                timeout=heartbeat,
                return_when=asyncio.FIRST_COMPLETED,
            )
            for task in (getter, overflow):
                if task not in done:
                    task.cancel()
            if receiver in done:
                exc = receiver.exception()
                if isinstance(exc, _ProtocolError):
                    await _close_with_error(
                        websocket,
                        CLOSE_PROTOCOL,
                        DomainError("Invalid client message", code="PROTOCOL_ERROR"),
                    )
                    return
                return  # client disconnected
            if overflow in done and sub.overflowed:
                seq = bus.reset_after_overflow(sub)
                await _send(
                    websocket,
                    ResyncRequiredMessage(epoch=bus.epoch, seq=seq).model_dump(by_alias=True),
                )
                continue
            if getter in done:
                event = getter.result()
                await _send(websocket, event.to_wire())
                if event.type == "project.changed" and event.data.get("change") == "unregistered":
                    with contextlib.suppress(Exception):
                        await websocket.close(code=1000)
                    return
                continue
            # Heartbeat tick: re-check credentials so revocation/expiry ends the stream.
            try:
                await run_in_threadpool(_authorize, websocket, container, project_id)
            except Unauthenticated as exc:
                await _close_with_error(websocket, CLOSE_UNAUTHENTICATED, exc)
                return
            except (Forbidden, NotFound) as exc:
                await _close_with_error(websocket, CLOSE_FORBIDDEN, exc)
                return
            await _send(
                websocket,
                HeartbeatMessage(epoch=bus.epoch, seq=bus.current_seq(project_id)).model_dump(
                    by_alias=True
                ),
            )
    finally:
        receiver.cancel()
        with contextlib.suppress(BaseException):
            await receiver


async def _receive_loop(websocket: WebSocket) -> None:
    """Handle client pings until disconnect. Raises _ProtocolError on bad input."""
    while True:
        try:
            message = await _receive_message(websocket)
        except WebSocketDisconnect:
            return
        if message.type == "ping":
            await _send(websocket, PongMessage().model_dump(by_alias=True))
        else:
            raise _ProtocolError("unexpected message")
