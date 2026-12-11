"""build start / status / cancel / logs / list, pdf download, diagnostics list."""

from __future__ import annotations

import time
from pathlib import Path
from typing import Annotated, Literal

import typer
from latexws_client import ApiError, LatexwsClient, WaitTimeout
from latexws_contracts.builds import TERMINAL_BUILD_STATUSES, Build, LogChunk

from ..exit_codes import CliError, ExitCode, usage_error
from ..options import ProjectOpt
from ..output import table
from ..state import State, command

build_app = typer.Typer(help="Start, watch, cancel and read builds.", no_args_is_help=True)
pdf_app = typer.Typer(help="Download the compiled PDF.", no_args_is_help=True)
diagnostics_app = typer.Typer(help="Build diagnostics.", no_args_is_help=True)

DEFAULT_WAIT_SECONDS = 900.0
POLL_SECONDS = 0.4
LOG_PAGE = 256 * 1024
BuildOpt = Annotated[
    str | None, typer.Option("--build", "-b", help="Build UUID (default: the latest build).")
]


def exit_for_build(build: Build) -> ExitCode:
    """``--wait`` result: 0 succeeded, 6 failed, 7 canceled, 8 interrupted by a restart."""
    return {
        "succeeded": ExitCode.OK,
        "failed": ExitCode.BUILD_FAILED,
        "canceled": ExitCode.TIMEOUT,
        "interrupted": ExitCode.UNAVAILABLE,
    }.get(build.status, ExitCode.FAILURE)


def render_build(build: Build):  # noqa: ANN201
    def render(c) -> None:  # noqa: ANN001
        rows = [
            ["build", build.id],
            ["status", build.status],
            ["engine", build.engine],
            ["root", build.root_tex],
            ["source", build.source_label],
            ["artifact", build.artifact_id or "-"],
        ]
        if build.error_code:
            rows.append(["error", f"{build.error_code}: {build.error_message or ''}".strip()])
        if build.exit_code is not None:
            rows.append(["exit code", build.exit_code])
        c.print(table(["FIELD", "VALUE"], rows))

    return render


def latest_build_id(client: LatexwsClient, project_id: str) -> str:
    items = client.list_builds(project_id, limit=1).items
    if not items:
        raise CliError("the project has no builds yet", ExitCode.NOT_FOUND, code="NO_BUILDS")
    return items[0].id


def report_failure(st: State, client: LatexwsClient, build: Build) -> None:
    """Human mode only: the first build errors, on stderr."""
    if st.json or st.quiet or build.status != "failed":
        return
    st.err.print(
        f"build failed: {build.error_code or 'BUILD_FAILED'} {build.error_message or ''}".rstrip()
    )
    try:
        diagnostics = client.list_diagnostics(build.project_id, build_id=build.id)
    except ApiError:
        return
    errors = [d for d in diagnostics.items if d.severity == "error"][:10]
    for d in errors:
        where = d.path or "?"
        if d.range:
            where += f":{d.range.start.line + 1}"
        st.err.print(f"  {where}: {d.message}")


def drain_logs(client: LatexwsClient, project_id: str, build_id: str, offset: int, sink) -> int:  # noqa: ANN001
    """Read every currently available log byte from ``offset``; returns the next offset."""
    while True:
        chunk = client.get_build_logs(project_id, build_id, offset=offset, limit=LOG_PAGE)
        if chunk.text:
            sink(chunk)
        offset = chunk.next_offset
        if not chunk.text or offset >= chunk.size:
            return offset


def follow(
    st: State,
    client: LatexwsClient,
    project_id: str,
    build_id: str,
    *,
    deadline: float,
    log_to: str,
) -> Build:
    """Poll status and log until the build is terminal; ``log_to`` is 'stdout' or 'stderr'."""
    offset = 0
    last_status: str | None = None

    def sink(chunk: LogChunk) -> None:
        if st.json:
            st.emit_line({"type": "log", "chunk": chunk})
        elif log_to == "stdout":
            typer.echo(chunk.text, nl=False)
        else:
            typer.echo(chunk.text, nl=False, err=True)

    def announce(build: Build) -> None:
        if st.json:
            st.emit_line({"type": "build", "build": build})
        elif not st.quiet:
            st.err.print(f"[{build.status}]")

    while True:
        build = client.get_build(project_id, build_id)
        terminal = build.status in TERMINAL_BUILD_STATUSES
        if build.status != last_status and not terminal:
            announce(build)  # the final status is announced after the log tail
        last_status = build.status
        offset = drain_logs(client, project_id, build_id, offset, sink)
        if terminal:
            announce(build)
            return build
        if time.monotonic() >= deadline:
            raise WaitTimeout(f"build {build_id} still {build.status} (left running)")
        time.sleep(POLL_SECONDS)


def deadline_for(st: State) -> float:
    return time.monotonic() + (st.opts.timeout or DEFAULT_WAIT_SECONDS)


def wait_quietly(st: State, client: LatexwsClient, build: Build, deadline: float) -> Build:
    def on_update(b: Build) -> None:
        st.note(f"[{b.status}]")

    return client.wait_for_build(
        build.project_id,
        build.id,
        timeout=max(0.0, deadline - time.monotonic()),
        on_update=on_update,
    )


@command(build_app, "start", help="Queue a build (--wait to block until it finishes).")
def start(
    st: State,
    project: ProjectOpt = None,
    wait: Annotated[bool, typer.Option("--wait", help="Wait for the final status.")] = False,
    follow_log: Annotated[
        bool,
        typer.Option("--follow", help="Stream the log to stderr while waiting (implies --wait)."),
    ] = False,
    saved_only: Annotated[
        bool,
        typer.Option(
            "--saved-only", help="Build saved files even if the editor has unsaved changes."
        ),
    ] = False,
    engine: Annotated[
        Literal["pdflatex", "xelatex", "lualatex"] | None,
        typer.Option("--engine", help="Engine (default: the project setting)."),
    ] = None,
    root_tex: Annotated[str | None, typer.Option("--root-tex", help="Root .tex file.")] = None,
    cancel_on_interrupt: Annotated[
        bool,
        typer.Option(
            "--cancel-on-interrupt", help="Cancel the build on Ctrl+C (default: leave it running)."
        ),
    ] = False,
    idempotency_key: Annotated[
        str | None, typer.Option("--idempotency-key", help="Make retries of this call safe.")
    ] = None,
) -> int | None:
    """Without --wait: returns as soon as the build is accepted (exit 0, prints the build id).
    With --wait: exit 0 succeeded, 6 failed, 7 canceled/timeout, 8 interrupted by a restart."""
    p = st.project(project)
    wait = wait or follow_log
    deadline = deadline_for(st)
    client = st.client(request_timeout=min(st.request_timeout, 30.0) if wait else None)
    build = client.start_build(
        p.id,
        root_tex=root_tex,
        engine=engine,
        saved_only=saved_only,
        idempotency_key=idempotency_key,
    )
    if not wait:
        st.emit(build, render_build(build))
        return None
    st.note(f"build {build.id} accepted")
    try:
        if follow_log:
            final = follow(st, client, p.id, build.id, deadline=deadline, log_to="stderr")
        else:
            final = wait_quietly(st, client, build, deadline)
    except KeyboardInterrupt:
        if cancel_on_interrupt:
            try:
                client.cancel_build(p.id, build.id)
                st.err.print(f"interrupted: build {build.id} cancel requested")
            except ApiError as exc:
                st.err.print(f"interrupted: could not cancel build {build.id} ({exc.code})")
        else:
            st.err.print(
                f"interrupted: build {build.id} keeps running "
                f"(latexws build status --build {build.id} --wait)"
            )
        emit_current(st, client, p.id, build.id, stream=follow_log)
        return int(ExitCode.TIMEOUT)
    except WaitTimeout as exc:
        st.err.print(f"timeout: {exc.detail}")
        emit_current(st, client, p.id, build.id, stream=follow_log)
        return int(ExitCode.TIMEOUT)
    if not (follow_log and st.json):  # the NDJSON stream already ended with the final build
        st.emit(final, render_build(final))
    report_failure(st, client, final)
    return int(exit_for_build(final))


def emit_current(
    st: State, client: LatexwsClient, project_id: str, build_id: str, *, stream: bool = False
) -> None:
    """After a timeout/interrupt the build's current state is still the useful result."""
    try:
        current = client.get_build(project_id, build_id)
    except ApiError:
        return
    if stream and st.json:
        st.emit_line({"type": "build", "build": current})
    else:
        st.emit(current, render_build(current))


@command(build_app, "status", help="Show a build (default: the latest).")
def status(
    st: State,
    project: ProjectOpt = None,
    build: BuildOpt = None,
    wait: Annotated[bool, typer.Option("--wait", help="Wait for the final status.")] = False,
) -> int | None:
    p = st.project(project)
    client = st.client(request_timeout=min(st.request_timeout, 30.0) if wait else None)
    build_id = build or latest_build_id(client, p.id)
    if not wait:
        b = client.get_build(p.id, build_id)
        st.emit(b, render_build(b))
        return None
    deadline = deadline_for(st)
    try:
        b = wait_quietly(st, client, client.get_build(p.id, build_id), deadline)
    except WaitTimeout as exc:
        st.err.print(f"timeout: {exc.detail}")
        return int(ExitCode.TIMEOUT)
    st.emit(b, render_build(b))
    report_failure(st, client, b)
    return int(exit_for_build(b))


@command(build_app, "cancel", help="Request cancellation of a queued or running build.")
def cancel(st: State, project: ProjectOpt = None, build: BuildOpt = None) -> None:
    p = st.project(project)
    client = st.client()
    build_id = build or latest_build_id(client, p.id)
    b = client.cancel_build(p.id, build_id)
    st.done(b, f"Build {b.id}: {b.status}")


@command(build_app, "list", help="List recent builds, newest first.")
def list_builds(
    st: State,
    project: ProjectOpt = None,
    limit: Annotated[int, typer.Option("--limit", min=1, max=200)] = 20,
) -> None:
    p = st.project(project)
    page = st.client().list_builds(p.id, limit=limit)

    def render(c) -> None:  # noqa: ANN001
        c.print(
            table(
                ["BUILD", "STATUS", "ENGINE", "TRIGGER", "CREATED"],
                [
                    [b.id, b.status, b.engine, b.trigger, b.created_at.isoformat()]
                    for b in page.items
                ],
            )
        )

    st.emit(page, render)


@command(build_app, "logs", help="Print a build's log (--follow streams it until the build ends).")
def logs(
    st: State,
    project: ProjectOpt = None,
    build: BuildOpt = None,
    follow_log: Annotated[
        bool,
        typer.Option(
            "--follow",
            help="Stream until the build ends; the exit code is then the build's result.",
        ),
    ] = False,
    offset: Annotated[int, typer.Option("--offset", min=0, help="Start at this byte offset.")] = 0,
    limit: Annotated[
        int, typer.Option("--limit", min=1, max=1024 * 1024, help="Bytes per chunk (--json).")
    ] = 64 * 1024,
) -> int | None:
    p = st.project(project)
    client = st.client(request_timeout=min(st.request_timeout, 30.0) if follow_log else None)
    build_id = build or latest_build_id(client, p.id)
    if follow_log:
        try:
            final = follow(st, client, p.id, build_id, deadline=deadline_for(st), log_to="stdout")
        except WaitTimeout as exc:
            st.err.print(f"timeout: {exc.detail}")
            return int(ExitCode.TIMEOUT)
        except KeyboardInterrupt:
            st.err.print(f"interrupted: build {build_id} keeps running")
            return int(ExitCode.TIMEOUT)
        return int(exit_for_build(final))
    if st.json:
        st.emit(client.get_build_logs(p.id, build_id, offset=offset, limit=limit))
        return None
    drain_logs(client, p.id, build_id, offset, lambda chunk: typer.echo(chunk.text, nl=False))
    return None


# -- pdf ---------------------------------------------------------------------------------


def safe_name(text: str) -> str:
    cleaned = "".join("_" if c in '/\\:*?"<>|\0' or ord(c) < 32 else c for c in text).strip(" .")
    return cleaned or "document"


@command(pdf_app, "download", help="Download a PDF artifact (default: the latest good one).")
def download(
    st: State,
    project: ProjectOpt = None,
    artifact: Annotated[
        str, typer.Option("--artifact", help="Artifact UUID, or 'latest'.")
    ] = "latest",
    output: Annotated[
        Path | None,
        typer.Option("--output", "-o", help="File or directory (default: ./<project>.pdf)."),
    ] = None,
    force: Annotated[bool, typer.Option("--force", help="Overwrite an existing file.")] = False,
) -> None:
    p = st.project(project)
    client = st.client(request_timeout=max(st.request_timeout, 60.0))
    stale = False
    artifact_id = artifact
    if artifact == "latest":
        latest = client.get_latest_artifact(p.id)
        artifact_id, stale = latest.artifact.id, latest.stale
        if stale:
            st.warn("the PDF is stale: sources changed since it was built")
    base = safe_name(p.root_relative_path.rsplit("/", 1)[-1] or p.display_name) + ".pdf"
    target = output if output is not None else Path(base)
    if target.is_dir():
        target = target / base
    if not target.parent.is_dir():
        raise usage_error(f"output directory {target.parent} does not exist")
    result = client.download_pdf(p.id, artifact_id, target, overwrite=force)
    st.emit(
        {
            "path": str(result.path),
            "bytes": result.bytes,
            "sha256": result.sha256,
            "artifactId": artifact_id,
            "projectId": p.id,
            "stale": stale,
        },
        lambda c: c.print(str(result.path)),
    )
    st.note(f"downloaded {result.bytes} bytes")


# -- diagnostics -------------------------------------------------------------------------


@command(diagnostics_app, "list", help="List diagnostics of a build (default: the latest).")
def list_diagnostics(
    st: State,
    project: ProjectOpt = None,
    build: Annotated[str | None, typer.Option("--build", "-b", help="Build UUID.")] = None,
    path: Annotated[str | None, typer.Option("--path", help="Only this file.")] = None,
    source: Annotated[Literal["build", "lsp"], typer.Option("--source")] = "build",
    severity: Annotated[
        Literal["error", "warning", "info", "hint"] | None,
        typer.Option("--severity", help="Only this severity."),
    ] = None,
    fail_on_error: Annotated[
        bool, typer.Option("--fail-on-error", help="Exit 6 when an error is listed.")
    ] = False,
) -> int | None:
    p = st.project(project)
    result = st.client().list_diagnostics(p.id, source=source, build_id=build, path=path)
    if severity:
        result = result.model_copy(
            update={"items": [d for d in result.items if d.severity == severity]}
        )

    def render(c) -> None:  # noqa: ANN001
        if not result.items:
            c.print("No diagnostics.")
            return
        rows = []
        for d in result.items:
            where = d.path or "-"
            if d.path and d.range:
                where += f":{d.range.start.line + 1}"
            rows.append([d.severity, where, d.tool or "", "stale" if d.stale else "", d.message])
        c.print(table(["SEVERITY", "LOCATION", "TOOL", "", "MESSAGE"], rows))

    st.emit(result, render)
    if fail_on_error and any(d.severity == "error" for d in result.items):
        return int(ExitCode.BUILD_FAILED)
    return None
