"""Per-invocation state, the ``@command`` decorator and error -> exit code mapping."""

from __future__ import annotations

import functools
import inspect
import os
import sys
from collections.abc import Callable
from dataclasses import dataclass, replace
from typing import Annotated, Any

import typer
from latexws_client import (
    DEFAULT_BASE_URL,
    ApiError,
    ClientError,
    DestinationExists,
    IntegrityError,
    LatexwsClient,
    WaitTimeout,
)
from latexws_contracts.api import Project
from pydantic import ValidationError
from rich.console import Console

from .config import DEFAULT_PROFILE, Profile, ProfileStore
from .exit_codes import CliError, ExitCode, usage_error
from .output import dumps, make_console, redact

GLOBAL_PANEL = "Global options"


@dataclass(frozen=True)
class GlobalOptions:
    json: bool = False
    quiet: bool = False
    no_color: bool = False
    timeout: float | None = None
    profile: str | None = None
    base_url: str | None = None

    def merged(self, **local: Any) -> GlobalOptions:
        """Command-level values win over root-level ones; flags only ever turn on."""
        changes: dict[str, Any] = {}
        for key, value in local.items():
            if value in (None, False):
                continue
            changes[key] = value
        return replace(self, **changes)


def exit_code_for(exc: BaseException) -> tuple[ExitCode, str, str, dict[str, Any]]:
    """Map an exception to ``(exit code, message, error code, extra json members)``."""
    if isinstance(exc, CliError):
        return exc.exit_code, exc.message, exc.code, exc.extensions
    if isinstance(exc, ApiError):
        extra: dict[str, Any] = {"status": exc.status, "retryable": exc.retryable}
        if exc.request_id:
            extra["requestId"] = exc.request_id
        extra.update({k: v for k, v in exc.extensions.items() if k in ("currentHash", "errors")})
        if exc.code == "PROJECT_NOT_FOUND":
            code = ExitCode.NOT_FOUND
        elif exc.code == "PROJECT_AMBIGUOUS":
            code = ExitCode.USAGE
        elif exc.is_timeout:
            code = ExitCode.TIMEOUT
        elif exc.is_auth:
            code = ExitCode.AUTH
        elif exc.is_not_found:
            code = ExitCode.NOT_FOUND
        elif exc.is_conflict:
            code = ExitCode.CONFLICT
        elif exc.is_unavailable:
            code = ExitCode.UNAVAILABLE
        elif exc.status in (400, 422):
            code = ExitCode.USAGE
        else:
            code = ExitCode.FAILURE
        message = exc.detail
        if exc.code == "API_VERSION_MISMATCH":
            code = ExitCode.UNAVAILABLE
        return code, message, exc.code, extra
    if isinstance(exc, WaitTimeout):
        return ExitCode.TIMEOUT, exc.detail, "TIMEOUT", {}
    if isinstance(exc, DestinationExists):
        return (
            ExitCode.CONFLICT,
            f"{exc.path} already exists (use --force to overwrite)",
            "DESTINATION_EXISTS",
            {},
        )
    if isinstance(exc, IntegrityError):
        return ExitCode.FAILURE, str(exc), "INTEGRITY_ERROR", {}
    if isinstance(exc, ValidationError):
        first = exc.errors()[0] if exc.errors() else {"loc": (), "msg": "invalid value"}
        where = ".".join(str(p) for p in first["loc"])
        return ExitCode.USAGE, f"invalid value for {where}: {first['msg']}", "USAGE", {}
    if isinstance(exc, ClientError):
        return ExitCode.FAILURE, str(exc), "CLIENT_ERROR", {}
    if isinstance(exc, PermissionError):
        return ExitCode.FAILURE, f"permission denied: {exc.filename}", "PERMISSION_DENIED", {}
    if isinstance(exc, OSError):
        return ExitCode.FAILURE, f"{exc.strerror or type(exc).__name__}: {exc.filename}", "IO", {}
    return ExitCode.FAILURE, f"unexpected {type(exc).__name__}: {exc}", "UNEXPECTED", {}


class State:
    """Everything a command needs: options, consoles, profile store and a lazy API client."""

    def __init__(self, opts: GlobalOptions, store: ProfileStore | None = None) -> None:
        self.opts = opts
        self.json = opts.json
        self.quiet = opts.quiet
        plain = opts.no_color or opts.json or bool(os.environ.get("NO_COLOR"))
        self.out: Console = make_console(stderr=False, plain=plain)
        self.err: Console = make_console(stderr=True, plain=plain)
        self.store = store or ProfileStore()
        self._client: LatexwsClient | None = None
        self._profile: Profile | None = None
        self.ctx: typer.Context | None = None

    # -- profile and connection ------------------------------------------------------

    @property
    def profile_name(self) -> str:
        return (
            self.opts.profile
            or os.environ.get("LATEXWS_PROFILE")
            or self.store.default_name()
            or DEFAULT_PROFILE
        )

    @property
    def profile(self) -> Profile:
        if self._profile is None:
            self._profile = self.store.get(self.profile_name) or Profile(self.profile_name)
        return self._profile

    @property
    def profile_exists(self) -> bool:
        return self.store.get(self.profile_name) is not None

    @property
    def base_url(self) -> str:
        return (
            self.opts.base_url
            or os.environ.get("LATEXWS_BASE_URL")
            or (self.profile.base_url if self.profile_exists else None)
            or DEFAULT_BASE_URL
        )

    def token(self) -> str | None:
        env = os.environ.get("LATEXWS_TOKEN")
        if env:
            return env.strip()
        if not self.profile_exists:
            return None
        return self.store.get_token(self.profile_name, self.profile.token_storage)

    @property
    def request_timeout(self) -> float:
        return self.opts.timeout if self.opts.timeout and self.opts.timeout > 0 else 30.0

    def client(self, *, auth: bool = True, request_timeout: float | None = None) -> LatexwsClient:
        if self._client is not None and (not auth or self._client.token):
            return self._client
        token = self.token() if auth else None
        if auth and not token:
            raise CliError(
                f"not logged in (profile {self.profile_name!r})",
                ExitCode.AUTH,
                code="NOT_LOGGED_IN",
                hint="run `latexws login` (see `latexws instance init`)",
            )
        self.close()
        self._client = LatexwsClient(
            self.base_url, token, timeout=request_timeout or self.request_timeout
        )
        return self._client

    def project(self, ref: str | None) -> Project:
        ref = ref or os.environ.get("LATEXWS_PROJECT") or self.profile.project_id
        if not ref:
            raise usage_error(
                "no project given", hint="pass --project UUID|NAME or set LATEXWS_PROJECT"
            )
        return self.client().resolve_project(ref)

    def close(self) -> None:
        if self._client is not None:
            self._client.close()
            self._client = None

    # -- output -----------------------------------------------------------------------

    def emit(
        self,
        data: Any,
        render: Callable[[Console], None] | None = None,
        *,
        allow_secrets: bool = False,
    ) -> None:
        """Write the command result to stdout: one JSON object, or the human rendering.

        Token-looking strings are redacted unless ``allow_secrets`` (token creation only).
        """
        if self.json:
            typer.echo(dumps(data, redact_secrets=not allow_secrets))
        elif render is not None:
            render(self.out)
        else:
            self.out.print(str(data))

    def emit_line(self, data: Any) -> None:
        """One NDJSON line (``--follow --json`` only)."""
        typer.echo(dumps(data))
        sys.stdout.flush()

    def done(self, data: Any, message: str) -> None:
        """Result of an action: JSON object, or a short confirmation (hidden by --quiet)."""
        if self.json:
            typer.echo(dumps(data))
        elif not self.quiet:
            self.out.print(message)

    def note(self, message: str) -> None:
        """Progress/status line on stderr (hidden by --quiet and in JSON mode)."""
        if not self.quiet and not self.json:
            self.err.print(redact(message))

    def warn(self, message: str) -> None:
        if not self.quiet:
            self.err.print(redact(f"warning: {message}"))

    def fail(self, exc: BaseException) -> ExitCode:
        code, message, error_code, extra = exit_code_for(exc)
        hint = exc.hint if isinstance(exc, CliError) else None
        if self.json:
            body = {"code": error_code, "message": message, **extra}
            if hint:
                body["hint"] = hint
            typer.echo(dumps({"error": body, "exitCode": int(code)}), err=True)
        else:
            text = f"error: {message}"
            if request_id := extra.get("requestId"):
                text += f" (request {request_id})"
            self.err.print(redact(text))
            if extra.get("currentHash"):
                self.err.print(f"current hash: {extra['currentHash']}")
            if hint:
                self.err.print(redact(f"hint: {hint}"))
        return code


def confirm(st: State, prompt: str, *, yes: bool) -> bool:
    """True when confirmed. ``--yes`` skips; no usable input is a usage error (exit 2)."""
    if yes:
        return True
    try:
        return bool(typer.confirm(prompt, default=False, err=True))
    except typer.Abort:
        raise usage_error(
            "confirmation required but no answer could be read",
            hint="rerun interactively or pass --yes",
        ) from None


def read_typed(prompt: str) -> str:
    try:
        return str(typer.prompt(prompt, default="", show_default=False, err=True))
    except typer.Abort:
        raise usage_error("typed confirmation required but no answer could be read") from None


# -- the decorator -----------------------------------------------------------------------

_G_JSON = Annotated[
    bool,
    typer.Option(
        "--json",
        help="One JSON object on stdout (NDJSON only with --follow).",
        rich_help_panel=GLOBAL_PANEL,
    ),
]
_G_QUIET = Annotated[
    bool,
    typer.Option(
        "--quiet", "-q", help="Suppress progress and notes.", rich_help_panel=GLOBAL_PANEL
    ),
]
_G_NO_COLOR = Annotated[
    bool,
    typer.Option("--no-color", help="Disable colors and styling.", rich_help_panel=GLOBAL_PANEL),
]
_G_TIMEOUT = Annotated[
    float | None,
    typer.Option(
        "--timeout",
        min=0.1,
        help="Seconds: per-request timeout; also the overall limit when waiting.",
        rich_help_panel=GLOBAL_PANEL,
    ),
]
_G_PROFILE = Annotated[
    str | None,
    typer.Option(
        "--profile",
        help="Profile to use (default: LATEXWS_PROFILE or 'default').",
        rich_help_panel=GLOBAL_PANEL,
    ),
]
_G_BASE_URL = Annotated[
    str | None,
    typer.Option(
        "--base-url", help="API base URL, e.g. http://127.0.0.1:8080.", rich_help_panel=GLOBAL_PANEL
    ),
]

_GLOBALS: list[tuple[str, Any, str, Any]] = [
    ("g_json", _G_JSON, "json", False),
    ("g_quiet", _G_QUIET, "quiet", False),
    ("g_no_color", _G_NO_COLOR, "no_color", False),
    ("g_timeout", _G_TIMEOUT, "timeout", None),
    ("g_profile", _G_PROFILE, "profile", None),
    ("g_base_url", _G_BASE_URL, "base_url", None),
]


def command(
    app: typer.Typer,
    name: str,
    *,
    local_profile: bool = False,
    **kwargs: Any,
) -> Callable[[Callable[..., int | None]], Callable[..., None]]:
    """Register ``fn(st: State, **options)`` as a Typer command.

    * adds the global flags to the command, so ``latexws project list --json`` and
      ``latexws --json project list`` both work;
    * converts every failure into the documented exit code and a redacted message.

    ``local_profile=True`` leaves ``--profile`` to the command (``token create --profile``).
    """

    def decorator(fn: Callable[..., int | None]) -> Callable[..., None]:
        sig = inspect.signature(fn, eval_str=True)
        own = [p for p in list(sig.parameters.values())[1:]]
        own = [p.replace(kind=inspect.Parameter.KEYWORD_ONLY) for p in own]
        extra = [
            inspect.Parameter(
                pname, inspect.Parameter.KEYWORD_ONLY, default=default, annotation=ann
            )
            for pname, ann, opt, default in _GLOBALS
            if not (local_profile and opt == "profile")
        ]
        extra.append(
            inspect.Parameter("_ctx", inspect.Parameter.KEYWORD_ONLY, annotation=typer.Context)
        )
        annotations = {p.name: p.annotation for p in own + extra}

        @functools.wraps(fn)
        def wrapper(**kw: Any) -> None:
            ctx: typer.Context = kw.pop("_ctx")
            root = ctx.find_root().obj or GlobalOptions()
            local = {opt: kw.pop(pname, None) for pname, _a, opt, _d in _GLOBALS}
            st = State(root.merged(**local))
            st.ctx = ctx
            try:
                result = fn(st, **kw)
            except (typer.Exit, typer.Abort):
                raise
            except KeyboardInterrupt:
                st.err.print("interrupted")
                raise typer.Exit(int(ExitCode.TIMEOUT)) from None
            except BaseException as exc:  # noqa: BLE001 - mapped to an exit code below
                if os.environ.get("LATEXWS_DEBUG") == "1":
                    raise
                raise typer.Exit(int(st.fail(exc))) from None
            finally:
                st.close()
            if result:
                raise typer.Exit(int(result))

        wrapper.__signature__ = inspect.Signature(own + extra)  # type: ignore[attr-defined]
        wrapper.__annotations__ = annotations
        del wrapper.__wrapped__  # Typer must see the rewritten signature, not fn's
        return app.command(name, **kwargs)(wrapper)

    return decorator
