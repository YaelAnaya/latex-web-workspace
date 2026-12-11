"""Option types shared by several commands."""

from __future__ import annotations

from typing import Annotated

import typer

ProjectOpt = Annotated[
    str | None,
    typer.Option(
        "--project",
        "-p",
        envvar="LATEXWS_PROJECT",
        help="Project UUID or unambiguous name/alias (resolved through the API).",
    ),
]
YesOpt = Annotated[bool, typer.Option("--yes", "-y", help="Do not ask for confirmation.")]
