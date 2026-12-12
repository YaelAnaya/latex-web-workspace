"""One TexLab process for one project root (TRD §4).

Process hardening:

* fixed argv ``[texlab]`` (never a shell), ``cwd`` = project root, own session/process group;
* allowlisted environment only: ``PATH`` points to an **empty private directory** so TexLab
  cannot resolve ``latexmk``/``chktex``/``latexindent``/viewers even if its configuration
  were bypassed (TexLab 5.26 runs ``latexmk -dir-report`` whenever a project contains a
  ``latexmkrc``, which would execute project Perl code); private ``HOME``/``TMPDIR``;
  ``LANG=C.UTF-8``; nothing else (no credentials, no API secrets);
* fixed configuration answered to ``workspace/configuration`` (keys verified against 5.26.0:
  an invalid value makes TexLab fall back to its defaults and say so via
  ``window/showMessage`` — we detect that and refuse to run);
* server→client ``workspace/applyEdit``/``workspace/executeCommand``/``window/showDocument``
  are rejected; unknown requests get ``MethodNotFound``;
* bounded stderr ring buffer; message size limits (see :mod:`.framing`).
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import signal
from collections import Counter, deque
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .jsonrpc import (
    METHOD_NOT_FOUND,
    REQUEST_FAILED,
    ConnectionClosed,
    JsonRpcConnection,
    RpcError,
)
from .sanitize import strip_control
from .uris import UriMapper

log = logging.getLogger(__name__)

PINNED_TEXLAB_VERSION = "5.26.0"

# Every key below was checked against TexLab 5.26.0 by positive control (the opposite value
# makes TexLab spawn chktex / latexmk / latexindent): see tests/test_lsp_texlab_policy.py.
TEXLAB_SETTINGS: Mapping[str, Any] = {
    "build": {
        "onSave": False,
        "forwardSearchAfter": False,
        "useFileList": False,
    },
    "forwardSearch": {"executable": None, "args": []},
    "chktex": {"onOpenAndSave": False, "onEdit": False},
    "latexFormatter": "none",
    "bibtexFormatter": "none",
    "experimental": {"followPackageLinks": False},
    "inlayHints": {"labelDefinitions": False, "labelReferences": False},
}

CLIENT_CAPABILITIES: Mapping[str, Any] = {
    "general": {"positionEncodings": ["utf-16"]},
    "workspace": {
        "applyEdit": False,
        "configuration": True,
        "workspaceFolders": True,
        "didChangeConfiguration": {"dynamicRegistration": False},
        "didChangeWatchedFiles": {"dynamicRegistration": False},
        "executeCommand": {"dynamicRegistration": False},
    },
    "textDocument": {
        "synchronization": {"dynamicRegistration": False, "didSave": True},
        "completion": {
            "contextSupport": True,
            "completionItem": {
                "snippetSupport": False,
                "insertReplaceSupport": False,
                "documentationFormat": ["markdown", "plaintext"],
            },
        },
        "hover": {"contentFormat": ["markdown", "plaintext"]},
        "definition": {"linkSupport": True},
        "references": {},
        "documentSymbol": {"hierarchicalDocumentSymbolSupport": True},
        "publishDiagnostics": {"versionSupport": True, "tagSupport": {"valueSet": [1, 2]}},
    },
    "window": {"workDoneProgress": False, "showDocument": {"support": False}},
}

# Domain method -> required server capability.
CAPABILITY_FOR_METHOD = {
    "complete": "completionProvider",
    "hover": "hoverProvider",
    "definition": "definitionProvider",
    "references": "referencesProvider",
    "symbols": "documentSymbolProvider",
}

REJECTED_SERVER_REQUESTS = frozenset(
    {"workspace/applyEdit", "workspace/executeCommand", "window/showDocument"}
)
CONFIG_INVALID_MARKER = "configuration is invalid"
MAX_STDERR_LINES = 200
MAX_STDERR_LINE_CHARS = 1000
MAX_DOCUMENT_URI_COUNT = 256


class TexLabStartError(Exception):
    """TexLab could not be started or refused our configuration (not retryable by restart)."""

    def __init__(self, detail: str, *, permanent: bool = False) -> None:
        super().__init__(detail)
        self.detail = detail
        self.permanent = permanent


@dataclass(frozen=True, slots=True)
class RuntimeDirs:
    """Private directories for the TexLab environment (created by the supervisor)."""

    base: Path

    @property
    def empty_bin(self) -> Path:
        return self.base / "empty-bin"

    @property
    def home(self) -> Path:
        return self.base / "home"

    @property
    def tmp(self) -> Path:
        return self.base / "tmp"

    def prepare(self) -> None:
        for directory in (self.base, self.empty_bin, self.home, self.tmp):
            directory.mkdir(parents=True, exist_ok=True, mode=0o700)
            st = directory.lstat()
            if not directory.is_dir() or directory.is_symlink():
                raise TexLabStartError("LSP runtime directory is invalid", permanent=True)
            if st.st_uid != os.getuid():
                raise TexLabStartError("LSP runtime directory has a foreign owner", permanent=True)
        os.chmod(self.empty_bin, 0o500)
        if any(self.empty_bin.iterdir()):
            raise TexLabStartError("LSP PATH directory must be empty", permanent=True)


def build_environment(dirs: RuntimeDirs) -> dict[str, str]:
    return {
        "PATH": str(dirs.empty_bin),
        "HOME": str(dirs.home),
        "TMPDIR": str(dirs.tmp),
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "RUST_BACKTRACE": "0",
    }


@dataclass
class ServerStats:
    rejected_requests: Counter[str] = field(default_factory=Counter)
    unknown_requests: Counter[str] = field(default_factory=Counter)
    config_requests: int = 0


DiagnosticsCallback = Callable[[str, Any], None]  # (relative path, raw diagnostics)


class TexLabServer:
    """A started, initialized TexLab process. Not restartable: create a new one."""

    def __init__(
        self,
        *,
        executable: Path,
        root: Path,
        dirs: RuntimeDirs,
        on_diagnostics: DiagnosticsCallback,
        on_exit: Callable[[TexLabServer], None],
        request_timeout: float = 10.0,
        initialize_timeout: float = 20.0,
        settings: Mapping[str, Any] = TEXLAB_SETTINGS,
        argv: tuple[str, ...] = (),
        extra_env: Mapping[str, str] | None = None,
    ) -> None:
        self.executable = executable
        self.uris = UriMapper(root)
        self._dirs = dirs
        self._on_diagnostics = on_diagnostics
        self._on_exit = on_exit
        self.request_timeout = request_timeout
        self._initialize_timeout = initialize_timeout
        self._settings = settings
        self._argv = argv  # test hook only; production argv is just the executable
        self._extra_env = dict(extra_env or {})
        self._process: asyncio.subprocess.Process | None = None
        self._rpc: JsonRpcConnection | None = None
        self._tasks: list[asyncio.Task[Any]] = []
        self._open: dict[str, int] = {}  # relative path -> LSP version counter
        self.stderr_tail: deque[str] = deque(maxlen=MAX_STDERR_LINES)
        self.capabilities: dict[str, Any] = {}
        self.server_version: str | None = None
        self.stats = ServerStats()
        self.config_invalid = False
        self._stopping = False
        self.exited = asyncio.Event()
        self.returncode: int | None = None

    # -- lifecycle -------------------------------------------------------------------

    @property
    def pid(self) -> int | None:
        return self._process.pid if self._process else None

    @property
    def running(self) -> bool:
        return self._process is not None and not self.exited.is_set()

    async def start(self) -> None:
        try:
            self._process = await asyncio.create_subprocess_exec(
                str(self.executable),
                *self._argv,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                cwd=self.uris.root,
                env={**build_environment(self._dirs), **self._extra_env},
                start_new_session=True,
                close_fds=True,
            )
        except OSError as exc:
            raise TexLabStartError(f"cannot start TexLab ({type(exc).__name__})") from exc
        proc = self._process
        assert proc.stdin and proc.stdout and proc.stderr
        self._rpc = JsonRpcConnection(
            proc.stdout,
            proc.stdin,
            on_request=self._handle_server_request,
            on_notification=self._handle_notification,
        )
        self._tasks = [
            asyncio.create_task(self._rpc.run(), name="texlab-stdout"),
            asyncio.create_task(self._read_stderr(proc.stderr), name="texlab-stderr"),
            asyncio.create_task(self._watch_exit(), name="texlab-wait"),
        ]
        try:
            await self._initialize()
        except BaseException:
            await self.stop(graceful=False)
            raise

    async def _initialize(self) -> None:
        assert self._rpc is not None
        root_uri = self.uris.root_uri
        params = {
            "processId": os.getpid(),
            "clientInfo": {"name": "latexws-api"},
            "locale": "en",
            "rootUri": root_uri,
            "rootPath": self.uris.root,
            "workspaceFolders": [{"uri": root_uri, "name": "project"}],
            "capabilities": CLIENT_CAPABILITIES,
            "trace": "off",
        }
        try:
            result = await self._rpc.request(
                "initialize", params, timeout_s=self._initialize_timeout
            )
        except Exception as exc:
            raise TexLabStartError(f"TexLab initialize failed ({type(exc).__name__})") from exc
        if not isinstance(result, dict) or not isinstance(result.get("capabilities"), dict):
            raise TexLabStartError("TexLab returned an invalid initialize result")
        caps = result["capabilities"]
        encoding = caps.get("positionEncoding", "utf-16")
        if encoding != "utf-16":
            raise TexLabStartError(f"unsupported position encoding {encoding!r}", permanent=True)
        info = result.get("serverInfo")
        if isinstance(info, dict) and isinstance(info.get("version"), str):
            self.server_version = info["version"][:32]
        # Keep only the capabilities we use (filtering): everything else is ignored.
        self.capabilities = {
            key: caps[key]
            for key in CAPABILITY_FOR_METHOD.values()
            if caps.get(key) not in (None, False)
        }
        self.capabilities["textDocumentSync"] = caps.get("textDocumentSync")
        await self._rpc.notify("initialized", {})

    def supports(self, method: str) -> bool:
        if method == "resolve":
            provider = self.capabilities.get("completionProvider")
            return isinstance(provider, dict) and provider.get("resolveProvider") is True
        cap = CAPABILITY_FOR_METHOD.get(method)
        return cap is None or cap in self.capabilities

    async def _watch_exit(self) -> None:
        assert self._process is not None
        self.returncode = await self._process.wait()
        self.exited.set()
        if not self._stopping:
            log.warning(
                "texlab exited unexpectedly",
                extra={"returncode": self.returncode, "stderr": list(self.stderr_tail)[-5:]},
            )
        try:
            self._on_exit(self)
        except Exception:
            log.exception("texlab exit callback failed")

    async def stop(self, *, graceful: bool = True, grace_s: float = 3.0) -> None:
        """``shutdown`` + ``exit``, then SIGTERM/SIGKILL the process group if needed."""
        self._stopping = True
        proc = self._process
        if proc is None:
            return
        if graceful and self._rpc is not None and not self._rpc.closed and self.running:
            with contextlib.suppress(Exception):
                await self._rpc.request("shutdown", None, timeout_s=grace_s)
                await self._rpc.notify("exit")
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self.exited.wait(), grace_s)
        for sig in (signal.SIGTERM, signal.SIGKILL):
            if self.exited.is_set():
                break
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.killpg(proc.pid, sig)
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self.exited.wait(), 2.0)
        if proc.stdin is not None:
            with contextlib.suppress(Exception):
                proc.stdin.close()
        for task in self._tasks:
            if not task.done():
                task.cancel()
        for task in self._tasks:
            with contextlib.suppress(BaseException):
                await task

    @property
    def stopping(self) -> bool:
        return self._stopping

    def kill(self) -> None:
        """SIGKILL the process group (crash simulation in tests, refused configuration)."""
        if self._process is not None:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(self._process.pid, signal.SIGKILL)

    # -- document sync ---------------------------------------------------------------

    @staticmethod
    def language_id(path: str) -> str:
        return "bibtex" if path.lower().endswith(".bib") else "latex"

    def is_open(self, path: str) -> bool:
        return path in self._open

    async def sync(self, path: str, text: str) -> None:
        """``didOpen`` the first time, then ``didChange`` with the full text.

        TexLab advertises incremental sync (kind 2); a change event without ``range`` is the
        whole document per the LSP spec and is what we send (full sync).
        """
        rpc = self._require_rpc()
        uri = self.uris.to_uri(path)
        if path not in self._open:
            if len(self._open) >= MAX_DOCUMENT_URI_COUNT:
                raise RpcError(REQUEST_FAILED, "too many open documents")
            self._open[path] = 1
            await rpc.notify(
                "textDocument/didOpen",
                {
                    "textDocument": {
                        "uri": uri,
                        "languageId": self.language_id(path),
                        "version": 1,
                        "text": text,
                    }
                },
            )
            return
        self._open[path] += 1
        await rpc.notify(
            "textDocument/didChange",
            {
                "textDocument": {"uri": uri, "version": self._open[path]},
                "contentChanges": [{"text": text}],
            },
        )

    async def close(self, path: str) -> None:
        if self._open.pop(path, None) is None:
            return
        rpc = self._require_rpc()
        await rpc.notify("textDocument/didClose", {"textDocument": {"uri": self.uris.to_uri(path)}})

    async def save(self, path: str) -> None:
        if path not in self._open:
            return
        rpc = self._require_rpc()
        await rpc.notify("textDocument/didSave", {"textDocument": {"uri": self.uris.to_uri(path)}})

    async def request(self, method: str, params: Any, *, timeout_s: float | None = None) -> Any:
        rpc = self._require_rpc()
        return await rpc.request(method, params, timeout_s=timeout_s or self.request_timeout)

    def _require_rpc(self) -> JsonRpcConnection:
        if self._rpc is None or self._rpc.closed or not self.running:
            raise ConnectionClosed("TexLab is not running")
        return self._rpc

    # -- server → client -------------------------------------------------------------

    async def _handle_server_request(self, method: str, params: Any) -> Any:
        if method == "workspace/configuration":
            self.stats.config_requests += 1
            items = params.get("items") if isinstance(params, dict) else None
            if not isinstance(items, list):
                return []
            return [self._config_section(item) for item in items[:32]]
        if method in REJECTED_SERVER_REQUESTS:
            self.stats.rejected_requests[method] += 1
            log.warning("rejected server request", extra={"method": method})
            if method == "workspace/applyEdit":
                return {"applied": False, "failureReason": "rejected by workspace policy"}
            if method == "window/showDocument":
                return {"success": False}
            raise RpcError(REQUEST_FAILED, "rejected by workspace policy")
        if method == "workspace/workspaceFolders":
            return [{"uri": self.uris.root_uri, "name": "project"}]
        if method in (
            "client/registerCapability",
            "client/unregisterCapability",
            "window/workDoneProgress/create",
            "window/showMessageRequest",
        ):
            return None  # acknowledged, no effect
        self.stats.unknown_requests[method[:64]] += 1
        raise RpcError(METHOD_NOT_FOUND, "method not supported by client")

    def _config_section(self, item: Any) -> Any:
        section = item.get("section") if isinstance(item, dict) else None
        if section in (None, "", "texlab"):
            return self._settings
        if isinstance(section, str) and section.startswith("texlab."):
            node: Any = self._settings
            for key in section.split(".")[1:]:
                node = node.get(key) if isinstance(node, Mapping) else None
            return node
        return None

    def _handle_notification(self, method: str, params: Any) -> None:
        if method == "textDocument/publishDiagnostics":
            if not isinstance(params, dict):
                return
            path = self.uris.to_relative(params.get("uri"))
            if path is not None:
                self._on_diagnostics(path, params.get("diagnostics"))
        elif method in ("window/showMessage", "window/logMessage"):
            message = params.get("message") if isinstance(params, dict) else None
            if isinstance(message, str):
                if CONFIG_INVALID_MARKER in message:
                    self.config_invalid = True
                    log.error("TexLab rejected the configuration; stopping")
                    asyncio.get_running_loop().call_soon(self.kill)
                self.stderr_tail.append(strip_control(message)[:MAX_STDERR_LINE_CHARS])

    async def _read_stderr(self, stream: asyncio.StreamReader) -> None:
        buffer = b""
        while True:
            chunk = await stream.read(4096)
            if not chunk:
                break
            buffer += chunk
            *lines, buffer = buffer.split(b"\n")
            for line in lines:
                self.stderr_tail.append(
                    strip_control(line.decode("utf-8", "replace"))[:MAX_STDERR_LINE_CHARS]
                )
            if len(buffer) > MAX_STDERR_LINE_CHARS * 4:
                self.stderr_tail.append(
                    strip_control(buffer.decode("utf-8", "replace"))[:MAX_STDERR_LINE_CHARS]
                )
                buffer = b""
