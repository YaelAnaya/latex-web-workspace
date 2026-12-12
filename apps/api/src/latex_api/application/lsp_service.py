"""Language-server use cases (M3-01..05): access policy, document versions, domain RPC.

``WS /projects/{id}/lsp`` sessions are browser-only (a human editing in the SPA) and only for
trusted projects. Each session talks the allowlisted domain protocol of
``latexws_contracts.lsp``; this service validates it, applies the version rules of
:mod:`latex_api.domain.lsp` and calls the language-server port. Server pushes (status,
diagnostics) are fanned out to sessions and mirrored on the event bus
(``lsp.status``, ``diagnostics.updated``).
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import logging
import uuid
from collections import OrderedDict
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any, Protocol

from latexws_contracts.lsp import (
    MAX_DOCUMENT_BYTES,
    LspCancelResult,
    LspClientMessage,
    LspCompletionItem,
    LspCompletionResult,
    LspDiagnostic,
    LspDiagnosticsCounts,
    LspDiagnosticsMessage,
    LspDiagnosticsUpdatedData,
    LspDocumentSymbol,
    LspDocumentVersion,
    LspError,
    LspHover,
    LspLocation,
    LspPosition,
    LspResponse,
    LspStatusEventData,
    LspStatusMessage,
)

from latex_api.domain.errors import DomainError, Forbidden, NotFound, ServiceUnavailable
from latex_api.domain.lsp import (
    DocumentRegistry,
    DocVersion,
    LspTarget,
    check_lsp_extension,
    classify_request_version,
)
from latex_api.domain.ports import EventPublisher, UnitOfWorkFactory

from .context import CallContext
from .guard import Guard

log = logging.getLogger(__name__)

MAX_INFLIGHT_PER_SESSION = 16
OUTBOX_SIZE = 1024
MAX_DIAGNOSTIC_PATHS = 2000
# raw TexLab completion items kept per session for ``resolve`` (LRU, oldest evicted first)
MAX_RESOLVE_CACHE = 2048

_NOTIFICATIONS = frozenset({"open", "change", "close", "save"})


class LanguageServerPort(Protocol):
    def set_listener(self, listener: Any) -> None: ...
    def state(self, project_id: str) -> str: ...
    def detail(self, project_id: str) -> str | None: ...
    def server_version(self, project_id: str) -> str | None: ...
    def methods(self, project_id: str) -> list[str]: ...
    def attach(self, project_id: str, root: Path) -> None: ...
    def detach(self, project_id: str) -> None: ...
    async def ensure(self, target: LspTarget) -> Any: ...
    async def sync(self, target: LspTarget, path: str, text: str) -> None: ...
    async def close(self, target: LspTarget, path: str) -> None: ...
    async def save(self, target: LspTarget, path: str) -> None: ...
    async def complete(
        self, target: LspTarget, path: str, position: LspPosition, trigger_character: str | None
    ) -> tuple[LspCompletionResult, list[Any]]: ...
    async def resolve(
        self, target: LspTarget, path: str, raw_item: Any
    ) -> LspCompletionItem | None: ...
    async def hover(
        self, target: LspTarget, path: str, position: LspPosition
    ) -> LspHover | None: ...
    async def definition(
        self, target: LspTarget, path: str, position: LspPosition
    ) -> list[LspLocation]: ...
    async def references(
        self, target: LspTarget, path: str, position: LspPosition, include_declaration: bool
    ) -> list[LspLocation]: ...
    async def symbols(self, target: LspTarget, path: str) -> list[LspDocumentSymbol]: ...
    async def forget(self, project_id: str) -> None: ...
    async def aclose(self) -> None: ...


class ProjectPathsPort(Protocol):
    def project_root(self, root_relative_path: str) -> Path: ...
    def check_document_path(self, root_relative_path: str, path: str) -> str: ...
    def normalize(self, path: str) -> str: ...


def _to_domain(version: LspDocumentVersion) -> DocVersion:
    return DocVersion(version.generation, version.version)


def _to_wire(version: DocVersion | None) -> LspDocumentVersion | None:
    if version is None:
        return None
    return LspDocumentVersion(generation=version.generation, version=version.version)


class LspSession:
    """One WebSocket connection. All output (responses and pushes) goes through ``outbox``."""

    def __init__(self, service: LspService, target: LspTarget, root_relative_path: str) -> None:
        self.id = uuid.uuid4().hex
        self.target = target
        self.root_relative_path = root_relative_path
        self._service = service
        self.outbox: asyncio.Queue[Any] = asyncio.Queue(OUTBOX_SIZE)
        self.overflowed = asyncio.Event()
        self.closed = False
        self._inflight: dict[str, asyncio.Task[None]] = {}
        # opaque ``data`` handle ("<requestId>:<n>") -> (path, raw TexLab completion item)
        self._resolve_cache: OrderedDict[str, tuple[str, Any]] = OrderedDict()

    # -- completion resolve cache ---------------------------------------------------------

    def remember_completions(
        self, request_id: str, path: str, items: list[LspCompletionItem], raws: list[Any]
    ) -> None:
        """Give every item of a ``complete`` result an opaque ``data`` handle and cache its raw
        TexLab item. A reused ``requestId`` replaces the handles of its earlier result."""
        prefix = f"{request_id}:"
        for key in [k for k in self._resolve_cache if k.startswith(prefix)]:
            del self._resolve_cache[key]
        for index, (item, raw) in enumerate(zip(items, raws, strict=True)):
            key = f"{prefix}{index}"
            item.data = key
            self._resolve_cache[key] = (path, raw)
        while len(self._resolve_cache) > MAX_RESOLVE_CACHE:
            self._resolve_cache.popitem(last=False)

    def cached_completion(self, data: str, path: str) -> Any | None:
        entry = self._resolve_cache.get(data)
        if entry is None or entry[0] != path:
            return None
        self._resolve_cache.move_to_end(data)
        return entry[1]

    # -- output ---------------------------------------------------------------------------

    def push(self, message: Any) -> None:
        if self.closed:
            return
        try:
            self.outbox.put_nowait(message)
        except asyncio.QueueFull:
            self.overflowed.set()

    def _respond(
        self,
        msg: Any,
        *,
        result: Any = None,
        error: DomainError | None = None,
        stale: bool = False,
        version: LspDocumentVersion | None = None,
    ) -> None:
        self.push(
            LspResponse(
                request_id=msg.request_id,
                method=msg.method,
                version=version if version is not None else getattr(msg, "version", None),
                stale=stale,
                result=result,
                error=LspError(code=error.code, message=error.detail, retryable=error.retryable)
                if error is not None
                else None,
            )
        )

    # -- dispatch -------------------------------------------------------------------------

    async def dispatch(self, msg: LspClientMessage) -> None:
        """Handle one validated client message. Notifications are processed in order
        (awaited); requests run concurrently and answer through the outbox."""
        if msg.method == "cancel":
            self._cancel(msg)
            return
        if msg.method in _NOTIFICATIONS:
            try:
                await self._service.handle_notification(self, msg)
            except DomainError as exc:
                self._respond(msg, error=exc)
            except Exception:
                log.exception("lsp notification failed", extra={"method": msg.method})
                self._respond(msg, error=DomainError("Internal error", code="INTERNAL_ERROR"))
            else:
                self._respond(msg)
            return
        if msg.request_id in self._inflight:
            self._respond(
                msg, error=DomainError("requestId already in flight", code="DUPLICATE_REQUEST_ID")
            )
            return
        if len(self._inflight) >= MAX_INFLIGHT_PER_SESSION:
            self._respond(
                msg, error=DomainError("Too many concurrent requests", code="TOO_MANY_REQUESTS")
            )
            return
        task = asyncio.create_task(self._run_request(msg))
        self._inflight[msg.request_id] = task
        request_id: str = msg.request_id
        task.add_done_callback(lambda _t: self._inflight.pop(request_id, None))

    async def _run_request(self, msg: Any) -> None:
        try:
            stale, result = await self._service.handle_request(self, msg)
        except asyncio.CancelledError:
            self._respond(msg, error=DomainError("Request was cancelled", code="CANCELLED"))
            return
        except DomainError as exc:
            self._respond(msg, error=exc)
            return
        except Exception:
            log.exception("lsp request failed", extra={"method": msg.method})
            self._respond(msg, error=DomainError("Internal error", code="INTERNAL_ERROR"))
            return
        if stale:
            self._respond(msg, stale=True)
        else:
            self._respond(msg, result=result)

    def _cancel(self, msg: Any) -> None:
        task = self._inflight.get(msg.params.request_id)
        cancelled = task is not None and not task.done()
        if task is not None:
            task.cancel()
        self._respond(msg, result=LspCancelResult(cancelled=cancelled))

    async def aclose(self) -> None:
        self.closed = True
        tasks = list(self._inflight.values())
        for task in tasks:
            task.cancel()
        for task in tasks:
            with contextlib.suppress(BaseException):
                await task


class LspService:
    def __init__(
        self,
        *,
        uow_factory: UnitOfWorkFactory,
        guard: Guard,
        server: LanguageServerPort,
        paths: ProjectPathsPort,
        events: EventPublisher,
        to_thread: Callable[..., Any] = asyncio.to_thread,
    ) -> None:
        self._uow = uow_factory
        self._guard = guard
        self._server = server
        self._paths = paths
        self._events = events
        self._to_thread = to_thread
        self._registries: dict[str, DocumentRegistry] = {}
        self._sessions: dict[str, set[LspSession]] = {}
        self._diagnostics: dict[str, dict[str, LspDiagnosticsMessage]] = {}
        self._diag_digest: dict[tuple[str, str], str] = {}
        self._root_paths: dict[str, str] = {}
        server.set_listener(self)

    # -- access policy (sync; run in a worker thread) -------------------------------------

    def authorize(self, ctx: CallContext, project_id: str) -> tuple[LspTarget, str]:
        """Web client + trusted project. Returns the target and the project's root-relative path.

        The WebSocket itself is only reachable with an allowed ``Origin`` (transport)."""
        self._guard.require_web(ctx, action="project.lsp", project_id=project_id)
        with self._uow() as uow:
            project = uow.projects.get(project_id)
        if project is None:
            raise NotFound("Project not found", code="PROJECT_NOT_FOUND")
        if not project.trusted:
            self._deny(ctx, project_id, "PROJECT_NOT_TRUSTED")
            raise Forbidden(
                "The language server runs only for trusted projects", code="PROJECT_NOT_TRUSTED"
            )
        root = self._paths.project_root(project.root_relative_path)
        return LspTarget(project_id, root), project.root_relative_path

    def _deny(self, ctx: CallContext, project_id: str, code: str) -> None:
        self._guard.record_separately(
            ctx,
            action="project.lsp",
            outcome="denied",
            project_id=project_id,
            metadata={"code": code},
        )

    # -- sessions --------------------------------------------------------------------------

    def open_session(self, target: LspTarget, root_relative_path: str) -> LspSession:
        session = LspSession(self, target, root_relative_path)
        self._sessions.setdefault(target.project_id, set()).add(session)
        self._root_paths[target.project_id] = root_relative_path
        self._server.attach(target.project_id, target.root)
        session.push(self._status_message(target.project_id))
        for message in list(self._diagnostics.get(target.project_id, {}).values()):
            session.push(message)
        return session

    async def warm_up(self, session: LspSession) -> None:
        """Start the server in the background; failures surface as status pushes."""
        with contextlib.suppress(DomainError):
            await self._server.ensure(session.target)

    async def close_session(self, session: LspSession) -> None:
        await session.aclose()
        project_id = session.target.project_id
        sessions = self._sessions.get(project_id)
        if sessions is not None:
            sessions.discard(session)
            if not sessions:
                del self._sessions[project_id]
        registry = self._registries.get(project_id)
        if registry is not None:
            for path in registry.release_session(session.id):
                with contextlib.suppress(DomainError):
                    await self._server.close(session.target, path)
            if not len(registry):
                del self._registries[project_id]
        self._server.detach(project_id)

    async def revoke(self, project_id: str) -> None:
        """Project became ineligible (untrusted/unregistered): stop its language server."""
        self._registries.pop(project_id, None)
        self._diagnostics.pop(project_id, None)
        await self._server.forget(project_id)

    def session_count(self, project_id: str) -> int:
        return len(self._sessions.get(project_id, ()))

    async def aclose(self) -> None:
        for sessions in list(self._sessions.values()):
            for session in list(sessions):
                await session.aclose()
        await self._server.aclose()

    # -- notifications ----------------------------------------------------------------------

    def _registry(self, project_id: str) -> DocumentRegistry:
        registry = self._registries.get(project_id)
        if registry is None:
            registry = self._registries[project_id] = DocumentRegistry()
        return registry

    async def handle_notification(self, session: LspSession, msg: Any) -> None:
        target = session.target
        registry = self._registry(target.project_id)
        if msg.method == "open":
            path = await self._to_thread(self._check_open_path, session, msg.path)
            self._check_text(msg.params.text)
            registry.open(session.id, path, _to_domain(msg.version), msg.params.text)
            await self._sync(target, path, msg.params.text)
            return
        path = self._check_known_path(msg.path)
        if msg.method == "change":
            self._check_text(msg.params.text)
            registry.change(session.id, path, _to_domain(msg.version), msg.params.text)
            await self._sync(target, path, msg.params.text)
        elif msg.method == "close":
            if registry.close(session.id, path):
                await self._server.close(target, path)
        elif msg.method == "save":
            current = registry.current(path)
            if current is None:
                raise DomainError("Document is not open", code="DOCUMENT_NOT_OPEN")
            if classify_request_version(current, _to_domain(msg.version)) != "current":
                raise DomainError("Save is for an outdated version", code="STALE_VERSION")
            await self._server.save(target, path)

    async def _sync(self, target: LspTarget, path: str, text: str) -> None:
        """Forward the new text. A transient outage is not an error for the editor: the
        registry is authoritative and is replayed when the server (re)starts."""
        try:
            await self._server.sync(target, path, text)
        except ServiceUnavailable as exc:
            log.info("lsp sync deferred", extra={"code": exc.code})

    def _check_open_path(self, session: LspSession, path: str) -> str:
        checked = self._paths.check_document_path(session.root_relative_path, path)
        check_lsp_extension(checked)
        return checked

    def _check_known_path(self, path: str) -> str:
        # Pure validation; the registry lookup decides whether it is open.
        return self._paths.normalize(path)

    @staticmethod
    def _check_text(text: str) -> None:
        if len(text) > MAX_DOCUMENT_BYTES or len(text.encode("utf-8", "surrogatepass")) > (
            MAX_DOCUMENT_BYTES
        ):
            raise DomainError(
                "Document is too large for the language server", code="DOCUMENT_TOO_LARGE"
            )

    # -- requests ------------------------------------------------------------------------------

    async def handle_request(self, session: LspSession, msg: Any) -> tuple[bool, Any]:
        """Returns ``(stale, result)``."""
        target = session.target
        path = self._check_known_path(msg.path)
        registry = self._registry(target.project_id)
        requested = _to_domain(msg.version)
        current = registry.current(path)
        if current is None:
            raise DomainError("Document is not open", code="DOCUMENT_NOT_OPEN")
        state = classify_request_version(current, requested)
        if state == "ahead":
            raise DomainError(
                "Unknown document version (send change first)", code="VERSION_UNKNOWN"
            )
        if state == "stale":
            return True, None
        params = msg.params
        if msg.method == "complete":
            completion, raws = await self._server.complete(
                target, path, params.position, params.trigger_character
            )
            result: Any = completion
            if registry.current(path) == requested:
                session.remember_completions(msg.request_id, path, completion.items, raws)
        elif msg.method == "resolve":
            raw = session.cached_completion(params.item.data, path)
            if raw is None:
                raise DomainError(
                    "Completion item is unknown or expired", code="RESOLVE_UNAVAILABLE"
                )
            resolved = await self._server.resolve(target, path, raw)
            if resolved is None:
                raise DomainError(
                    "Completion item could not be resolved", code="RESOLVE_UNAVAILABLE"
                )
            resolved.data = params.item.data
            result = resolved
        elif msg.method == "hover":
            result = await self._server.hover(target, path, params.position)
        elif msg.method == "definition":
            result = await self._server.definition(target, path, params.position)
        elif msg.method == "references":
            result = await self._server.references(
                target, path, params.position, params.include_declaration
            )
        elif msg.method == "symbols":
            result = await self._server.symbols(target, path)
        else:  # pragma: no cover - the contract union is exhaustive
            raise DomainError("Method not allowed", code="METHOD_NOT_ALLOWED")
        if registry.current(path) != requested:
            return True, None
        return False, result

    # -- supervisor listener -----------------------------------------------------------------------

    def documents(self, project_id: str) -> Sequence[tuple[str, str]]:
        registry = self._registries.get(project_id)
        return registry.snapshot() if registry else ()

    def _status_message(self, project_id: str) -> LspStatusMessage:
        return LspStatusMessage(
            state=self._server.state(project_id),  # type: ignore[arg-type]
            detail=self._server.detail(project_id),
            server_version=self._server.server_version(project_id),
            methods=self._server.methods(project_id),  # type: ignore[arg-type]
        )

    def on_status(
        self, project_id: str, state: str, detail: str | None, server_version: str | None
    ) -> None:
        data = LspStatusEventData(state=state, detail=detail)  # type: ignore[arg-type]
        self._events.publish(project_id, "lsp.status", data.model_dump(by_alias=True))
        message = self._status_message(project_id)
        for session in list(self._sessions.get(project_id, ())):
            session.push(message)

    def on_diagnostics(self, project_id: str, path: str, diagnostics: list[LspDiagnostic]) -> None:
        registry = self._registries.get(project_id)
        version = _to_wire(registry.current(path)) if registry else None
        for diag in diagnostics:
            diag.version = version
        message = LspDiagnosticsMessage(path=path, version=version, diagnostics=diagnostics)
        store = self._diagnostics.setdefault(project_id, {})
        if diagnostics:
            if path in store or len(store) < MAX_DIAGNOSTIC_PATHS:
                store[path] = message
        else:
            store.pop(path, None)
        for session in list(self._sessions.get(project_id, ())):
            session.push(message)
        digest = hashlib.sha256(
            json.dumps(
                [d.model_dump(exclude={"version"}) for d in diagnostics], sort_keys=True
            ).encode()
        ).hexdigest()
        key = (project_id, path)
        if self._diag_digest.get(key) == digest:
            return
        self._diag_digest[key] = digest
        counts = LspDiagnosticsCounts()
        for diag in diagnostics:
            setattr(counts, diag.severity, getattr(counts, diag.severity) + 1)
        data = LspDiagnosticsUpdatedData(path=path, version=version, counts=counts)
        self._events.publish(project_id, "diagnostics.updated", data.model_dump(by_alias=True))

    def current_diagnostics(self, project_id: str) -> list[LspDiagnosticsMessage]:
        """Latest LSP diagnostics per path (for REST/diagnostics aggregation)."""
        return list(self._diagnostics.get(project_id, {}).values())
