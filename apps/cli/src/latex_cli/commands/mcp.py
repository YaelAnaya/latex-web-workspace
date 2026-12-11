"""mcp serve: hand over to the stdio MCP server (separate package, separate milestone)."""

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
    help="Run the stdio MCP server (replaces this process with `latexws-mcp`).",
    context_settings={"allow_extra_args": True, "ignore_unknown_options": True},
)
def serve(
    st: State,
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
    argv += list(st.ctx.args if st.ctx else [])
    os.execv(exe, argv)  # noqa: S606 - fixed executable resolved from PATH, no shell
