"""TexLab supervisor: at most ``max_processes`` servers, one per active trusted project.

* Lazy start on first use; documents known to the application are replayed after every
  (re)start, so idle stops and evictions are transparent to editors.
* LRU eviction when the cap is reached: projects without attached editor sessions are
  evicted first, then the least recently active one.
* Idle TTL: a server with no activity for ``idle_ttl`` seconds is shut down.
* Unexpected exits restart with exponential backoff while editors are attached; more than
  ``max_restarts`` crashes within ``restart_window`` disables the project's LSP until the
  window has passed. A refused configuration disables it permanently (until API restart).

All methods run on the event loop that first used the supervisor.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import subprocess
import time
from collections import deque
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, NoReturn, Protocol

from latexws_contracts.lsp import (
    LSP_METHODS,
    LspCompletionItem,
    LspCompletionResult,
    LspDiagnostic,
    LspDocumentSymbol,
    LspHover,
    LspLocation,
    LspPosition,
)

from latex_api.domain.errors import DomainError, ServiceUnavailable
from latex_api.domain.lsp import LspTarget

from .jsonrpc import REQUEST_CANCELLED, ConnectionClosed, RpcError, RpcTimeout
from .mapping import (
    map_completion_batch,
    map_completion_item,
    map_diagnostics,
    map_hover,
    map_locations,
    map_symbols,
)
from .texlab import (
    CAPABILITY_FOR_METHOD,
    PINNED_TEXLAB_VERSION,
    RuntimeDirs,
    TexLabServer,
    TexLabStartError,
    build_environment,
)

log = logging.getLogger(__name__)

DEFAULT_BACKOFF: tuple[float, ...] = (0.5, 1.0, 2.0, 4.0, 8.0, 16.0, 30.0)
CONTENT_MODIFIED = -32801
SERVER_CANCELLED = -32802


class SupervisorListener(Protocol):
    def on_status(
        self, project_id: str, state: str, detail: str | None, server_version: str | None
    ) -> None: ...

    def on_diagnostics(
        self, project_id: str, path: str, diagnostics: list[LspDiagnostic]
    ) -> None: ...

    def documents(self, project_id: str) -> Sequence[tuple[str, str]]: ...


class _NullListener:
    def on_status(self, *args: Any) -> None:
        pass

    def on_diagnostics(self, *args: Any) -> None:
        pass

    def documents(self, project_id: str) -> Sequence[tuple[str, str]]:
        return ()


@dataclass(eq=False)
class _Entry:
    project_id: str
    root: Path
    server: TexLabServer | None = None
    state: str = "stopped"
    detail: str | None = None
    last_activity: float = field(default_factory=time.monotonic)
    sessions: int = 0
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    crashes: deque[float] = field(default_factory=lambda: deque(maxlen=64))
    restart_task: asyncio.Task[None] | None = None
    disabled_until: float | None = None  # None = not disabled; inf = permanent

    def touch(self) -> None:
        self.last_activity = time.monotonic()


ServerFactory = Callable[..., TexLabServer]


class TexLabSupervisor:
    def __init__(
        self,
        *,
        executable: Path | None,
        runtime_dir: Path,
        max_processes: int = 2,
        idle_ttl: float = 300.0,
        reap_interval: float = 30.0,
        request_timeout: float = 10.0,
        initialize_timeout: float = 20.0,
        backoff: Sequence[float] = DEFAULT_BACKOFF,
        max_restarts: int = 5,
        restart_window: float = 300.0,
        server_factory: ServerFactory = TexLabServer,
    ) -> None:
        self._executable = executable
        self._dirs = RuntimeDirs(runtime_dir)
        self._max = max(1, max_processes)
        self._idle_ttl = idle_ttl
        self._reap_interval = reap_interval
        self._request_timeout = request_timeout
        self._initialize_timeout = initialize_timeout
        self._backoff = tuple(backoff) or DEFAULT_BACKOFF
        self._max_restarts = max_restarts
        self._restart_window = restart_window
        self._factory = server_factory
        self._listener: SupervisorListener = _NullListener()
        self._entries: dict[str, _Entry] = {}
        self._spawn_lock: asyncio.Lock | None = None
        self._reaper: asyncio.Task[None] | None = None
        self._closed = False
        self._version_probe: str | None = None
        self.starts = 0
        self.crashes = 0

    # -- wiring / introspection ----------------------------------------------------------

    def set_listener(self, listener: SupervisorListener) -> None:
        self._listener = listener

    @property
    def configured(self) -> bool:
        return self._executable is not None

    def state(self, project_id: str) -> str:
        if self._executable is None:
            return "disabled"
        entry = self._entries.get(project_id)
        if entry is None:
            return "stopped"
        return entry.state

    def detail(self, project_id: str) -> str | None:
        if self._executable is None:
            return "TexLab is not configured (LATEXWS_TEXLAB_PATH)"
        entry = self._entries.get(project_id)
        return entry.detail if entry else None

    def server_version(self, project_id: str) -> str | None:
        entry = self._entries.get(project_id)
        return entry.server.server_version if entry and entry.server else None

    def methods(self, project_id: str) -> list[str]:
        """Domain methods usable now (all doc-sync methods + supported requests)."""
        state = self.state(project_id)
        if state == "disabled":
            return ["cancel", "close"]
        entry = self._entries.get(project_id)
        server = entry.server if entry else None
        if server is None:  # capabilities unknown yet: ``resolve`` only once TexLab said so
            return [m for m in LSP_METHODS if m != "resolve"]
        return [m for m in LSP_METHODS if server.supports(m)]

    def running_projects(self) -> list[str]:
        return [p for p, e in self._entries.items() if e.server is not None and e.server.running]

    def server_for_test(self, project_id: str) -> TexLabServer | None:
        entry = self._entries.get(project_id)
        return entry.server if entry else None

    def attach(self, project_id: str, root: Path) -> None:
        entry = self._entry(LspTarget(project_id, root))
        entry.sessions += 1
        entry.touch()

    def detach(self, project_id: str) -> None:
        entry = self._entries.get(project_id)
        if entry is not None:
            entry.sessions = max(0, entry.sessions - 1)

    def _entry(self, target: LspTarget) -> _Entry:
        entry = self._entries.get(target.project_id)
        if entry is None:
            entry = self._entries[target.project_id] = _Entry(target.project_id, target.root)
        elif entry.root != target.root and entry.server is None:
            entry.root = target.root
        return entry

    def _set_state(self, entry: _Entry, state: str, detail: str | None = None) -> None:
        if entry.state == state and entry.detail == detail:
            return
        entry.state, entry.detail = state, detail
        version = entry.server.server_version if entry.server else None
        log.info("lsp state", extra={"project_id": entry.project_id, "state": state})
        try:
            self._listener.on_status(entry.project_id, state, detail, version)
        except Exception:
            log.exception("lsp status listener failed")

    # -- start / stop ----------------------------------------------------------------------

    async def ensure(self, target: LspTarget) -> TexLabServer:
        if self._executable is None:
            raise DomainError("Language server is disabled", code="LSP_DISABLED")
        if self._closed:
            raise ServiceUnavailable("Language server is shutting down", code="LSP_UNAVAILABLE")
        entry = self._entry(target)
        entry.touch()
        self._ensure_reaper()
        if entry.server is not None and entry.server.running and entry.state == "ready":
            return entry.server
        if entry.disabled_until is not None:
            if time.monotonic() < entry.disabled_until:
                raise DomainError(
                    entry.detail or "Language server is disabled", code="LSP_DISABLED"
                )
            entry.disabled_until = None
            entry.crashes.clear()
        if entry.restart_task is not None and not entry.restart_task.done():
            raise ServiceUnavailable("Language server is restarting", code="LSP_RESTARTING")
        async with entry.lock:
            if entry.server is not None and entry.server.running and entry.state == "ready":
                return entry.server
            return await self._start(entry, restarting=False)

    async def _start(self, entry: _Entry, *, restarting: bool) -> TexLabServer:
        """Spawn + initialize + replay documents. Caller holds ``entry.lock``."""
        assert self._executable is not None
        if self._spawn_lock is None:
            self._spawn_lock = asyncio.Lock()
        phase = "restarting" if restarting else "starting"
        if entry.state != phase:
            self._set_state(entry, phase)
        async with self._spawn_lock:
            await self._evict_for(entry)
            try:
                self._dirs.prepare()
            except TexLabStartError as exc:
                return self._fail_start(entry, exc)
            server = self._factory(
                executable=self._executable,
                root=entry.root,
                dirs=self._dirs,
                on_diagnostics=lambda path, raw: self._diagnostics(entry, path, raw),
                on_exit=lambda srv: self._exited(entry, srv),
                request_timeout=self._request_timeout,
                initialize_timeout=self._initialize_timeout,
            )
            entry.server = server
            try:
                await server.start()
            except TexLabStartError as exc:
                entry.server = None
                return self._fail_start(entry, exc)
            self.starts += 1
        try:
            for path, text in self._listener.documents(entry.project_id):
                await server.sync(path, text)
        except (ConnectionClosed, RpcError, ValueError) as exc:
            log.warning("lsp document replay failed", extra={"error": str(exc)})
            await self._stop_entry(entry, "stopped", "document replay failed")
            raise ServiceUnavailable(
                "Language server failed during startup", code="LSP_RESTARTING"
            ) from exc
        if entry.server is not server or not server.running:
            # Died during replay: the exit handler already scheduled a restart (or gave up).
            raise ServiceUnavailable("Language server is restarting", code="LSP_RESTARTING")
        self._set_state(entry, "ready")
        entry.touch()
        return server

    def _fail_start(self, entry: _Entry, exc: TexLabStartError) -> NoReturn:
        log.error(
            "texlab start failed", extra={"project_id": entry.project_id, "error": exc.detail}
        )
        if exc.permanent:
            entry.disabled_until = float("inf")
            self._set_state(entry, "disabled", exc.detail)
            raise DomainError(exc.detail, code="LSP_DISABLED") from exc
        entry.crashes.append(time.monotonic())
        self._set_state(entry, "stopped", exc.detail)
        raise ServiceUnavailable("Language server failed to start", code="LSP_UNAVAILABLE") from exc

    async def _evict_for(self, entry: _Entry) -> None:
        running = [
            e
            for e in self._entries.values()
            if e is not entry and e.server is not None and e.server.running
        ]
        excess = len(running) + 1 - self._max
        if excess <= 0:
            return
        running.sort(key=lambda e: (e.sessions > 0, e.last_activity))
        for victim in running[:excess]:
            log.info("evicting texlab", extra={"project_id": victim.project_id})
            await self._stop_entry(victim, "stopped", "evicted (process limit)")

    async def stop(self, project_id: str, *, detail: str | None = None) -> None:
        entry = self._entries.get(project_id)
        if entry is not None:
            await self._stop_entry(entry, "stopped", detail)

    async def forget(self, project_id: str) -> None:
        """Stop and drop all state for a project (unregistered / untrusted)."""
        await self.stop(project_id, detail="project no longer eligible")
        self._entries.pop(project_id, None)

    async def _stop_entry(self, entry: _Entry, state: str, detail: str | None) -> None:
        if entry.restart_task is not None and not entry.restart_task.done():
            entry.restart_task.cancel()
        server, entry.server = entry.server, None
        if server is not None:
            await server.stop()
        if entry.disabled_until is None:
            self._set_state(entry, state, detail)

    def _exited(self, entry: _Entry, server: TexLabServer) -> None:
        if server.stopping or entry.server is not server or self._closed:
            return
        entry.server = None
        self.crashes += 1
        if server.config_invalid:
            entry.disabled_until = float("inf")
            self._set_state(entry, "disabled", "TexLab rejected the fixed configuration")
            return
        now = time.monotonic()
        entry.crashes.append(now)
        recent = [t for t in entry.crashes if now - t <= self._restart_window]
        if len(recent) > self._max_restarts:
            entry.disabled_until = now + self._restart_window
            self._set_state(entry, "disabled", "TexLab crashed repeatedly")
            return
        if entry.sessions == 0:
            self._set_state(entry, "stopped", "TexLab exited")
            return
        delay = self._backoff[min(len(recent) - 1, len(self._backoff) - 1)]
        self._set_state(entry, "restarting", f"TexLab exited; restarting in {delay:g}s")
        entry.restart_task = asyncio.create_task(self._restart_later(entry, delay))

    async def _restart_later(self, entry: _Entry, delay: float) -> None:
        await asyncio.sleep(delay)
        async with entry.lock:
            if entry.server is not None or self._closed:
                return
            with contextlib.suppress(DomainError):
                await self._start(entry, restarting=True)

    def _ensure_reaper(self) -> None:
        if self._reaper is None or self._reaper.done():
            self._reaper = asyncio.create_task(self._reap_loop(), name="texlab-reaper")

    async def _reap_loop(self) -> None:
        while not self._closed:
            await asyncio.sleep(self._reap_interval)
            await self.reap_idle()

    async def reap_idle(self) -> None:
        now = time.monotonic()
        for entry in list(self._entries.values()):
            if entry.server is None or not entry.server.running:
                continue
            if now - entry.last_activity >= self._idle_ttl and not entry.lock.locked():
                log.info("stopping idle texlab", extra={"project_id": entry.project_id})
                await self._stop_entry(entry, "stopped", "idle")

    async def aclose(self) -> None:
        self._closed = True
        if self._reaper is not None:
            self._reaper.cancel()
            with contextlib.suppress(BaseException):
                await self._reaper
        for entry in list(self._entries.values()):
            if entry.restart_task is not None:
                entry.restart_task.cancel()
            server, entry.server = entry.server, None
            if server is not None:
                with contextlib.suppress(Exception):
                    await server.stop()

    # -- diagnostics -----------------------------------------------------------------------

    def _diagnostics(self, entry: _Entry, path: str, raw: Any) -> None:
        try:
            self._listener.on_diagnostics(entry.project_id, path, map_diagnostics(raw, path))
        except Exception:
            log.exception("lsp diagnostics listener failed")

    # -- document sync ---------------------------------------------------------------------

    async def sync(self, target: LspTarget, path: str, text: str) -> None:
        server = await self.ensure(target)
        await self._guard(server.sync(path, text))

    async def close(self, target: LspTarget, path: str) -> None:
        entry = self._entries.get(target.project_id)
        if entry is None or entry.server is None or not entry.server.running:
            return  # nothing to do: the document is not open in a live server
        entry.touch()
        await self._guard(entry.server.close(path))

    async def save(self, target: LspTarget, path: str) -> None:
        server = await self.ensure(target)
        await self._guard(server.save(path))

    # -- requests ----------------------------------------------------------------------------

    async def complete(
        self,
        target: LspTarget,
        path: str,
        position: LspPosition,
        trigger_character: str | None,
    ) -> tuple[LspCompletionResult, list[Any]]:
        """Mapped result and the raw TexLab items (same order) for the session's resolve cache."""
        context: dict[str, Any] = {"triggerKind": 1}
        if trigger_character is not None:
            context = {"triggerKind": 2, "triggerCharacter": trigger_character}
        server_box: list[TexLabServer] = []
        raw = await self._request(
            target,
            path,
            "complete",
            "textDocument/completion",
            lambda uri: {
                "textDocument": {"uri": uri},
                "position": position.model_dump(),
                "context": context,
            },
            server_box,
        )
        return map_completion_batch(raw, server_box[0].uris)

    async def resolve(
        self, target: LspTarget, path: str, raw_item: Any
    ) -> LspCompletionItem | None:
        """``completionItem/resolve`` for a raw item cached from an earlier ``complete``."""
        server_box: list[TexLabServer] = []
        raw = await self._request(
            target,
            path,
            "resolve",
            "completionItem/resolve",
            lambda _uri: raw_item,
            server_box,
        )
        return map_completion_item(raw, server_box[0].uris)

    async def hover(self, target: LspTarget, path: str, position: LspPosition) -> LspHover | None:
        raw = await self._request(
            target,
            path,
            "hover",
            "textDocument/hover",
            lambda uri: {"textDocument": {"uri": uri}, "position": position.model_dump()},
        )
        return map_hover(raw)

    async def definition(
        self, target: LspTarget, path: str, position: LspPosition
    ) -> list[LspLocation]:
        server_box: list[TexLabServer] = []
        raw = await self._request(
            target,
            path,
            "definition",
            "textDocument/definition",
            lambda uri: {"textDocument": {"uri": uri}, "position": position.model_dump()},
            server_box,
        )
        return map_locations(raw, server_box[0].uris)

    async def references(
        self, target: LspTarget, path: str, position: LspPosition, include_declaration: bool
    ) -> list[LspLocation]:
        server_box: list[TexLabServer] = []
        raw = await self._request(
            target,
            path,
            "references",
            "textDocument/references",
            lambda uri: {
                "textDocument": {"uri": uri},
                "position": position.model_dump(),
                "context": {"includeDeclaration": include_declaration},
            },
            server_box,
        )
        return map_locations(raw, server_box[0].uris)

    async def symbols(self, target: LspTarget, path: str) -> list[LspDocumentSymbol]:
        server_box: list[TexLabServer] = []
        raw = await self._request(
            target,
            path,
            "symbols",
            "textDocument/documentSymbol",
            lambda uri: {"textDocument": {"uri": uri}},
            server_box,
        )
        return map_symbols(raw, server_box[0].uris, path)

    async def _request(
        self,
        target: LspTarget,
        path: str,
        method: str,
        lsp_method: str,
        build: Callable[[str], dict[str, Any]],
        server_box: list[TexLabServer] | None = None,
    ) -> Any:
        server = await self.ensure(target)
        if not server.supports(method):
            raise DomainError("Not supported by the language server", code="LSP_UNSUPPORTED")
        if not server.is_open(path):
            raise DomainError("Document is not open", code="DOCUMENT_NOT_OPEN")
        if server_box is not None:
            server_box.append(server)
        entry = self._entries.get(target.project_id)
        try:
            return await self._guard(server.request(lsp_method, build(server.uris.to_uri(path))))
        finally:
            if entry is not None:
                entry.touch()

    @staticmethod
    async def _guard(awaitable: Any) -> Any:
        try:
            return await awaitable
        except RpcTimeout as exc:
            raise ServiceUnavailable("Language server timed out", code="LSP_TIMEOUT") from exc
        except ConnectionClosed as exc:
            raise ServiceUnavailable(
                "Language server is restarting", code="LSP_RESTARTING"
            ) from exc
        except RpcError as exc:
            if exc.code in (REQUEST_CANCELLED, SERVER_CANCELLED):
                raise DomainError("Request was cancelled", code="CANCELLED") from exc
            if exc.code == CONTENT_MODIFIED:
                raise DomainError("Document changed", code="STALE_VERSION") from exc
            raise DomainError("Language server error", code="LSP_ERROR") from exc

    # -- doctor ----------------------------------------------------------------------------

    def probe_version(self, timeout: float = 5.0) -> str | None:
        """``texlab --version`` (blocking; cached). Runs with the hardened environment."""
        if self._executable is None:
            return None
        if self._version_probe is not None:
            return self._version_probe
        try:
            self._dirs.prepare()
            out = subprocess.run(  # noqa: S603 - fixed argv, no shell
                [str(self._executable), "--version"],
                capture_output=True,
                timeout=timeout,
                env=build_environment(self._dirs),
                cwd=self._dirs.home,
                check=False,
            )
        except (OSError, subprocess.SubprocessError, TexLabStartError):
            return None
        text = out.stdout.decode("utf-8", "replace").strip()
        if out.returncode != 0 or not text.startswith("texlab"):
            return None
        self._version_probe = text.split()[-1][:32]
        return self._version_probe

    def doctor_check(self) -> tuple[str, str, str]:
        if self._executable is None:
            return ("texlab", "unknown", "not configured (LATEXWS_TEXLAB_PATH)")
        version = self.probe_version()
        if version is None:
            return ("texlab", "error", "configured binary does not run (texlab --version)")
        running = len(self.running_projects())
        detail = f"version {version}, {running}/{self._max} running"
        if version != PINNED_TEXLAB_VERSION:
            return ("texlab", "warn", f"{detail}; expected pinned {PINNED_TEXLAB_VERSION}")
        return ("texlab", "ok", detail)


__all__ = ["CAPABILITY_FOR_METHOD", "LspTarget", "SupervisorListener", "TexLabSupervisor"]
