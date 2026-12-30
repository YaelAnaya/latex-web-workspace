"""App factory (``latex_api.main:create_app``) and ``latexws-api`` CLI."""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import logging
import sys
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from fastapi.openapi.utils import get_openapi
from latexws_contracts.errors import PROBLEM_CONTENT_TYPE, ProblemDetails
from starlette.concurrency import run_in_threadpool

from . import __version__
from .config import Settings
from .container import Container, build_container, prepare_runtime
from .domain.library import IMPORT_MAX_BYTES
from .transport.http.access import AccessGuardMiddleware
from .transport.http.middleware import RequestContextMiddleware
from .transport.http.problems import install_exception_handlers
from .transport.http.routes import bibliography as bibliography_routes
from .transport.http.routes import builds, health, projects
from .transport.http.routes import documents as documents_routes
from .transport.http.routes import editor as editor_routes
from .transport.http.routes import files as files_routes
from .transport.http.routes import git as git_routes
from .transport.http.routes import library as library_routes
from .transport.http.routes import organisation as organisation_routes
from .transport.http.routes import proposals as proposals_routes
from .transport.http.routes import reading as reading_routes
from .transport.http.routes import reference_proposals as reference_proposals_routes
from .transport.http.routes import research as research_routes
from .transport.http.routes import research_sessions as research_sessions_routes
from .transport.http.routes import spaces as spaces_routes
from .transport.http.routes.activity import router as activity_router
from .transport.ws import events
from .transport.ws import lsp as lsp_ws

log = logging.getLogger(__name__)
API_PREFIX = "/api/v1"
REFERENCE_FILE_SWEEP_SECONDS = 24 * 3600

DESCRIPTION = """\
Local-first LaTeX workspace API.

**Access (no authentication, ADR-0006).** The API is reachable only on loopback and from the
app's own origin. Every request needs an allowed `Host`; a request carrying `Origin` must come
from an allowed origin and `Sec-Fetch-Site` (when sent) must be `same-origin` or `none`
(403 `CROSS_ORIGIN_FORBIDDEN`); requests that change state must be
`Content-Type: application/json` (415 `UNSUPPORTED_MEDIA_TYPE`; multipart only for asset
and PDF uploads). No CORS headers are ever sent. Requests without `Origin` (CLI, MCP adapter,
curl) are accepted: any local process of the user can use the API.

**Client identity (self-declared; audit/UX only, not a security control).** Optional headers
`X-Latexws-Client: web|cli|mcp` (default `web` with an `Origin`, else `cli`),
`X-Latexws-Client-Label` (1-100 printable characters) and `X-Latexws-Client-Id` (UUID; scopes
idempotency keys and proposal ownership). Invalid values → 422 `CLIENT_INVALID`.

**Errors** are `application/problem+json` (RFC 9457) with `code`, `requestId` and `retryable`.

**Events.** `WS /api/v1/projects/{projectId}/events` (allowed `Origin` required; see
`latexws_contracts.events`).
"""


def _reconcile_proposals(container: Container) -> None:
    """Settle patch proposals left in ``applying`` by a crash (never re-runs them)."""
    try:
        settled = container.proposals.reconcile_on_startup()
    except Exception:
        log.exception("patch proposal reconciliation failed")
        return
    if settled:
        log.warning("reconciled interrupted patch applications", extra={"count": settled})


async def _sweep_proposals(container: Container) -> None:
    """Expire overdue proposals in the background (purge diff text, event + audit per row).

    Expiry also stays lazy on access; this makes it happen without anyone looking."""
    interval = container.settings.proposal_sweep_seconds
    while True:
        await asyncio.sleep(interval)
        try:
            expired = await run_in_threadpool(container.proposals.expire_overdue, None)
        except Exception:
            log.exception("proposal expiry sweep failed")
            continue
        if expired:
            log.info("expired patch proposals", extra={"count": expired})


async def _sweep_reference_files(container: Container) -> None:
    """Delete the expired PDFs of the library, at startup and once a day (ADR-0014)."""
    while True:
        try:
            expired = await run_in_threadpool(container.reference_files.sweep)
        except Exception:
            log.exception("reference file sweep failed")
        else:
            if expired:
                log.info("deleted expired reference files", extra={"count": expired})
        await asyncio.sleep(REFERENCE_FILE_SWEEP_SECONDS)


@asynccontextmanager
async def _lifespan(app: FastAPI) -> AsyncIterator[None]:
    container: Container = app.state.container
    await run_in_threadpool(prepare_runtime, container)
    await run_in_threadpool(_reconcile_proposals, container)
    log.info("api started", extra={"version": __version__, "epoch": container.bus.epoch})
    await container.build_scheduler.start()
    await container.watcher.start()
    sweepers = [
        asyncio.create_task(_sweep_proposals(container), name="proposal-expiry-sweep"),
        asyncio.create_task(_sweep_reference_files(container), name="reference-file-sweep"),
    ]
    try:
        yield
    finally:
        for sweeper in sweepers:
            sweeper.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await sweeper
        await container.watcher.stop()
        await container.build_scheduler.stop()
        await container.lsp.aclose()
        container.git.close()
        container.engine.dispose()


def _problem_entry(description: str) -> dict[str, Any]:
    ref = {"$ref": "#/components/schemas/ProblemDetails"}
    return {"description": description, "content": {PROBLEM_CONTENT_TYPE: {"schema": ref}}}


def _install_openapi(app: FastAPI) -> None:
    """Document errors as problem+json and drop FastAPI's default validation schemas."""

    def openapi() -> dict[str, Any]:
        if app.openapi_schema:
            return app.openapi_schema
        schema = get_openapi(
            title=app.title,
            version=app.version,
            description=app.description,
            routes=app.routes,
            separate_input_output_schemas=False,
        )
        components = schema.setdefault("components", {}).setdefault("schemas", {})
        problem = ProblemDetails.model_json_schema(
            by_alias=True, ref_template="#/components/schemas/{model}"
        )
        components.update(problem.pop("$defs", {}))
        components["ProblemDetails"] = problem
        problem_ref = {"$ref": "#/components/schemas/ProblemDetails"}
        for path_item in schema.get("paths", {}).values():
            for method, operation in path_item.items():
                # The access middleware (ADR-0006) can answer any route with these.
                responses = operation.setdefault("responses", {})
                responses.setdefault("403", _problem_entry("Cross-origin request refused"))
                if method in ("post", "put", "patch", "delete"):
                    responses.setdefault(
                        "415", _problem_entry("Content-Type must be application/json")
                    )
                for status, response in operation.get("responses", {}).items():
                    content = response.get("content", {})
                    json_schema = content.get("application/json", {}).get("schema", {})
                    if json_schema.get("$ref", "").endswith("/HTTPValidationError"):
                        response["description"] = "Invalid input"
                        response["content"] = {PROBLEM_CONTENT_TYPE: {"schema": problem_ref}}
                    assert status != "422" or PROBLEM_CONTENT_TYPE in response["content"]
        components.pop("HTTPValidationError", None)
        components.pop("ValidationError", None)
        app.openapi_schema = schema
        return schema

    app.openapi = openapi  # type: ignore[method-assign]


def _route_body_limits(settings: Settings) -> list[tuple[str, str, int]]:
    """Larger request bodies for asset uploads and document/draft text (M2-02/05)."""
    project = API_PREFIX + r"/projects/[^/]+"
    text_json = 2 * max(settings.max_source_bytes, 5 * 1024 * 1024) + 64 * 1024
    # BibTeX bodies (≤ 5 MiB of text, JSON-escaped) for the library (ADR-0007 §3).
    bibtex_json = 2 * IMPORT_MAX_BYTES + 64 * 1024
    library = API_PREFIX + "/library"
    return [
        ("POST", project + "/files", settings.max_asset_bytes + 1024 * 1024),
        ("PUT", project + "/document", text_json),
        ("PUT", project + "/drafts", text_json),
        ("POST", library + "/references", bibtex_json),
        ("PUT", library + "/references/[^/]+", bibtex_json),
        ("PUT", library + "/references/[^/]+/file", settings.max_asset_bytes + 1024 * 1024),
        ("POST", library + "/import", bibtex_json),
        ("POST", library + "/import/preview", bibtex_json),
    ]


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()
    container = build_container(settings)
    app = FastAPI(
        title="LaTeX Web Workspace API",
        version=__version__,
        description=DESCRIPTION,
        lifespan=_lifespan,
        openapi_url=f"{API_PREFIX}/openapi.json",
        docs_url=f"{API_PREFIX}/docs" if settings.dev_mode else None,
        redoc_url=None,
        separate_input_output_schemas=False,
    )
    app.state.container = container
    install_exception_handlers(app)
    _install_openapi(app)
    for router in (health.router, projects.router, builds.router):
        app.include_router(router, prefix=API_PREFIX)
    for router in (
        files_routes.router,
        documents_routes.router,
        editor_routes.router,
        bibliography_routes.router,
    ):
        app.include_router(router, prefix=API_PREFIX)
    app.include_router(events.router, prefix=API_PREFIX)
    app.include_router(lsp_ws.router, prefix=API_PREFIX)
    app.include_router(proposals_routes.router, prefix=API_PREFIX)
    app.include_router(activity_router, prefix=API_PREFIX)
    app.include_router(git_routes.router, prefix=API_PREFIX)
    app.include_router(spaces_routes.router, prefix=API_PREFIX)
    app.include_router(library_routes.router, prefix=API_PREFIX)
    app.include_router(organisation_routes.router, prefix=API_PREFIX)
    app.include_router(reading_routes.router, prefix=API_PREFIX)
    app.include_router(reference_proposals_routes.router, prefix=API_PREFIX)
    app.include_router(research_routes.router, prefix=API_PREFIX)
    app.include_router(research_sessions_routes.router, prefix=API_PREFIX)
    # add_middleware wraps: the last added is outermost.
    app.add_middleware(
        AccessGuardMiddleware,
        allowed_hosts=settings.allowed_hosts,
        allowed_origins=settings.allowed_origins,
        multipart_routes=[
            ("POST", API_PREFIX + r"/projects/[^/]+/files"),
            ("PUT", API_PREFIX + r"/library/references/[^/]+/file"),
        ],
    )
    app.add_middleware(
        RequestContextMiddleware,
        max_body_bytes=settings.max_body_bytes,
        route_body_limits=_route_body_limits(settings),
    )
    return app


# --- CLI ------------------------------------------------------------------------


def _serve(settings: Settings, host: str | None, port: int | None) -> int:
    import uvicorn

    uvicorn.run(
        create_app(settings),
        host=host or settings.host,
        port=port or settings.port,
        workers=1,
        log_config=None,
        access_log=False,
        server_header=False,
        # LSP WS carries full document text (≤ 5 MiB); handlers enforce their own limits.
        ws_max_size=8 * 1024 * 1024,
    )
    return 0


def _migrate(settings: Settings) -> int:
    container = build_container(settings)
    try:
        prepare_runtime(container)
        from .infrastructure.db import migrate

        revision = migrate.current_revision(container.engine)
        log.info("database at revision", extra={"revision": revision})
    finally:
        container.engine.dispose()
    return 0


def _backup(settings: Settings, output: Path) -> int:
    from .infrastructure.db.backup import backup_database

    try:
        backup_database(settings.database_path, output)
    except (FileExistsError, FileNotFoundError) as exc:
        log.error("backup failed", extra={"error": str(exc)})
        return 1
    log.info("backup written", extra={"output": str(output)})
    return 0


def _restore(settings: Settings, source: Path) -> int:
    from .infrastructure.db.backup import RestoreError, restore_database

    try:
        result = restore_database(source, settings.database_path)
    except (FileNotFoundError, RestoreError) as exc:
        log.error("restore failed", extra={"error": str(exc)})
        return 1
    log.info("database restored", extra=result)
    return 0


def cli(argv: Sequence[str] | None = None) -> int:
    from .infrastructure.logging import configure_logging

    parser = argparse.ArgumentParser(prog="latexws-api", description="LaTeX Web Workspace API")
    sub = parser.add_subparsers(dest="command")
    serve = sub.add_parser("serve", help="run the API (default; single process)")
    serve.add_argument("--host")
    serve.add_argument("--port", type=int)
    sub.add_parser("migrate", help="apply database migrations and exit")
    backup = sub.add_parser("backup", help="online SQLite backup via the sqlite3 backup API")
    backup.add_argument("--output", type=Path, required=True)
    restore = sub.add_parser(
        "restore", help="replace the database with a backup (the instance must be stopped)"
    )
    restore.add_argument("--input", type=Path, required=True)
    args = parser.parse_args(argv)

    settings = Settings()
    configure_logging(settings.log_level)
    command = args.command or "serve"
    if command == "migrate":
        return _migrate(settings)
    if command == "backup":
        return _backup(settings, args.output)
    if command == "restore":
        return _restore(settings, args.input)
    return _serve(settings, getattr(args, "host", None), getattr(args, "port", None))


if __name__ == "__main__":  # pragma: no cover
    sys.exit(cli())
