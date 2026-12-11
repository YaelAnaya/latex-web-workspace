"""Root ``latexws`` application."""

from __future__ import annotations

import sys
from typing import Annotated

import typer

from . import __version__
from .commands import (
    auth,
    builds,
    files,
    git,
    instance,
    mcp,
    profile,
    project,
    proposals,
    tokens,
)
from .state import GlobalOptions

app = typer.Typer(
    name="latexws",
    help="LaTeX Web Workspace command line: projects, files, builds and PDFs through the API.\n\n"
    "Exit codes: 0 ok, 1 failure, 2 usage, 3 auth, 4 not found, 5 conflict, 6 build failed, "
    "7 timeout/canceled, 8 service unavailable.",
    no_args_is_help=True,
    add_completion=False,
    pretty_exceptions_enable=False,
    rich_markup_mode=None,
    context_settings={"help_option_names": ["-h", "--help"]},
)


def _version(value: bool) -> None:
    if value:
        typer.echo(f"latexws {__version__}")
        raise typer.Exit(0)


@app.callback()
def root(
    ctx: typer.Context,
    json: Annotated[bool, typer.Option("--json", help="One JSON object on stdout.")] = False,
    quiet: Annotated[
        bool, typer.Option("--quiet", "-q", help="Suppress progress and notes.")
    ] = False,
    no_color: Annotated[bool, typer.Option("--no-color", help="Disable colors.")] = False,
    timeout: Annotated[
        float | None,
        typer.Option("--timeout", min=0.1, help="Seconds: request timeout and overall wait limit."),
    ] = None,
    profile: Annotated[
        str | None, typer.Option("--profile", help="Profile to use (default: 'default').")
    ] = None,
    base_url: Annotated[
        str | None, typer.Option("--base-url", help="API base URL, e.g. http://127.0.0.1:8080.")
    ] = None,
    version: Annotated[
        bool, typer.Option("--version", callback=_version, is_eager=True, help="Show the version.")
    ] = False,
) -> None:
    """Global options can be given before or after the command."""
    ctx.obj = GlobalOptions(
        json=json,
        quiet=quiet,
        no_color=no_color,
        timeout=timeout,
        profile=profile,
        base_url=base_url,
    )


auth.register(app)
app.add_typer(instance.app, name="instance")
app.add_typer(project.app, name="project")
app.add_typer(files.app, name="file")
app.add_typer(builds.build_app, name="build")
app.add_typer(builds.pdf_app, name="pdf")
app.add_typer(builds.diagnostics_app, name="diagnostics")
app.add_typer(git.app, name="git")
app.add_typer(proposals.app, name="proposal")
app.add_typer(tokens.app, name="token")
app.add_typer(profile.app, name="profile")
app.add_typer(mcp.app, name="mcp")


def main() -> None:
    sys.exit(app())


if __name__ == "__main__":
    main()
