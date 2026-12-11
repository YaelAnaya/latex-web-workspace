"""project list / create / open / info / trust."""

from __future__ import annotations

import webbrowser
from typing import Annotated

import typer
from latexws_contracts.api import Project

from ..options import ProjectOpt, YesOpt
from ..output import table
from ..state import State, command, confirm
from .auth import web_url

app = typer.Typer(help="Register, create and inspect projects.", no_args_is_help=True)


def project_row(p: Project) -> list[object]:
    return [
        p.id,
        p.display_name,
        p.root_relative_path,
        "yes" if p.trusted else "no",
        p.settings.engine,
        "" if p.root_available else "MISSING",
    ]


def render_project(p: Project):  # noqa: ANN201
    def render(c) -> None:  # noqa: ANN001
        rows = [
            ["id", p.id],
            ["name", p.display_name],
            ["path", p.root_relative_path],
            ["trusted", "yes" if p.trusted else "no"],
            ["root available", "yes" if p.root_available else "NO (directory missing)"],
            ["root tex", p.settings.root_tex or "(auto)"],
            ["engine", p.settings.engine],
            ["auto build", p.settings.auto_build],
            ["timeout", f"{p.settings.timeout_seconds}s"],
            ["created", p.created_at.isoformat()],
            ["last opened", p.last_opened_at.isoformat()],
        ]
        c.print(table(["FIELD", "VALUE"], rows))

    return render


@command(app, "list", help="List registered projects.")
def list_projects(st: State) -> None:
    items = list(st.client().iter_projects())

    def render(c) -> None:  # noqa: ANN001
        if not items:
            c.print("No projects.")
            return
        c.print(
            table(["ID", "NAME", "PATH", "TRUSTED", "ENGINE", ""], [project_row(p) for p in items])
        )

    st.emit({"items": items}, render)


@command(app, "create", help="Create a project from the minimal template, or register one.")
def create(
    st: State,
    path: Annotated[str, typer.Option("--path", help="Directory relative to the workspace root.")],
    name: Annotated[str | None, typer.Option("--name", help="Display name.")] = None,
    register: Annotated[
        bool,
        typer.Option(
            "--register",
            help="Register an existing directory instead of creating one from the template.",
        ),
    ] = False,
) -> None:
    client = st.client()
    project = (
        client.register_project(path, display_name=name)
        if register
        else client.create_project(path, display_name=name, template="minimal")
    )
    st.emit(project, render_project(project))
    if not project.trusted:
        st.note("The project is not trusted yet: run `latexws project trust` before building.")


@command(app, "info", help="Show a project's metadata and settings.")
def info(st: State, project: ProjectOpt = None) -> None:
    p = st.project(project)
    st.emit(p, render_project(p))


@command(app, "open", help="Show the web URL of a project (--launch opens the browser).")
def open_project(
    st: State,
    project: ProjectOpt = None,
    launch: Annotated[
        bool, typer.Option("--launch", help="Open it in the default browser.")
    ] = False,
) -> None:
    p = st.project(project)
    url = f"{web_url(st.client().api_url)}/projects/{p.id}"
    if launch:
        webbrowser.open(url)
    st.emit({"id": p.id, "name": p.display_name, "url": url}, lambda c: c.print(url))


@command(app, "trust", help="Mark a project trusted (builds run its TeX) or --revoke trust.")
def trust(
    st: State,
    project: ProjectOpt = None,
    revoke: Annotated[bool, typer.Option("--revoke", help="Remove trust instead.")] = False,
    yes: YesOpt = False,
) -> int | None:
    """Trust is a human decision: it lets the worker compile the project's TeX source.
    Asks for confirmation unless --yes is given."""
    p = st.project(project)
    if not revoke and not confirm(
        st,
        f"Trust project {p.display_name!r} ({p.root_relative_path})? "
        "Its LaTeX will be compiled by the worker",
        yes=yes,
    ):
        st.note("cancelled")
        return 1
    updated = st.client().set_project_trust(p.id, not revoke)
    st.done(
        updated,
        f"Project {updated.display_name!r} is now {'trusted' if updated.trusted else 'untrusted'}.",
    )
    return None
