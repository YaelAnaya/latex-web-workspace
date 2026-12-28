"""mcp serve: hand over to the stdio MCP server (separate package, ``latexws-mcp``).

The flags are forwarded unchanged; ``latexws-mcp`` validates them (``--project`` is required,
``--allow-apply`` needs ``--allow-propose``). The flags constrain the agent's tool surface, not
the machine: an agent with shell access can call the local HTTP API directly (ADR-0006).
"""

from __future__ import annotations

import os
import shutil
from typing import Annotated

import typer

from ..exit_codes import CliError, ExitCode
from ..state import State, command

app = typer.Typer(help="Model Context Protocol adapter.", no_args_is_help=True)

MCP_EXECUTABLE = "latexws-mcp"


@command(
    app,
    "serve",
    help=(
        "Run the stdio MCP server bound to one project (replaces this process with "
        "`latexws-mcp`). Read-only unless --allow-* flags are given."
    ),
    context_settings={"allow_extra_args": True, "ignore_unknown_options": True},
)
def serve(
    st: State,
    project: Annotated[
        str | None,
        typer.Option(
            "--project",
            help="Project (UUID, name or alias) to bind to; default: the profile's project.",
        ),
    ] = None,
    allow_propose: Annotated[
        bool, typer.Option("--allow-propose", help="Add propose_patch and get_proposal.")
    ] = False,
    allow_apply: Annotated[
        bool,
        typer.Option(
            "--allow-apply",
            help="Add apply_patch (needs --allow-propose; a human must still approve).",
        ),
    ] = False,
    allow_build: Annotated[
        bool, typer.Option("--allow-build", help="Add start_build and cancel_build.")
    ] = False,
    allow_git_read: Annotated[
        bool, typer.Option("--allow-git-read", help="Add get_git_status.")
    ] = False,
    allow_research: Annotated[
        bool, typer.Option("--allow-research", help="Record research sessions and queries.")
    ] = False,
    allow_library_proposals: Annotated[
        bool,
        typer.Option(
            "--allow-library-proposals",
            help="Add propose_reference_import (a human accepts each reference).",
        ),
    ] = False,
    label: Annotated[
        str | None,
        typer.Option("--label", help="Label shown in the activity log (default: latexws-mcp)."),
    ] = None,
    transport: Annotated[
        str, typer.Option("--transport", help="Only 'stdio' is supported.")
    ] = "stdio",
) -> None:
    """Extra arguments are passed through. Nothing is written to stdout by this wrapper:
    after exec the process speaks JSON-RPC on stdout, logs go to stderr."""
    if transport != "stdio":
        raise CliError("only --transport stdio is supported", ExitCode.USAGE, code="USAGE")
    exe = shutil.which(MCP_EXECUTABLE)
    if exe is None:
        raise CliError(
            f"{MCP_EXECUTABLE} is not installed",
            ExitCode.FAILURE,
            code="MCP_NOT_INSTALLED",
            hint="install the MCP adapter (latexws-mcp) into the same environment",
        )
    argv = [exe, "--profile", st.profile_name, "--transport", "stdio"]
    if st.opts.base_url:
        argv += ["--base-url", st.opts.base_url]
    if st.opts.timeout:
        argv += ["--timeout", str(st.opts.timeout)]
    if project:
        argv += ["--project", project]
    if label:
        argv += ["--label", label]
    for flag, enabled in (
        ("--allow-propose", allow_propose),
        ("--allow-apply", allow_apply),
        ("--allow-build", allow_build),
        ("--allow-git-read", allow_git_read),
        ("--allow-research", allow_research),
        ("--allow-library-proposals", allow_library_proposals),
    ):
        if enabled:
            argv.append(flag)
    argv += list(st.ctx.args if st.ctx else [])
    os.execv(exe, argv)  # noqa: S606 - fixed executable resolved from PATH, no shell
