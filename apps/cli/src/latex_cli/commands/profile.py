"""profile add / list / remove: named connection profiles (base URL + default project).

A profile holds no secret (there is no authentication, ADR-0006): only where the API lives and
which project commands default to. ``latexws --profile NAME`` and ``latexws-mcp --profile NAME``
read the same file.
"""

from __future__ import annotations

import os
from typing import Annotated

import typer
from latexws_client import LatexwsClient

from ..config import Profile, validate_name
from ..exit_codes import CliError, ExitCode
from ..output import table
from ..state import State, command

app = typer.Typer(
    help="Manage connection profiles (base URL + default project).", no_args_is_help=True
)


@command(
    app,
    "add",
    help="Save a profile: API base URL and an optional default project.",
    local_profile=True,
)
def add(
    st: State,
    name: Annotated[str, typer.Argument(help="Profile name, e.g. thesis.")],
    project: Annotated[
        str | None,
        typer.Option(
            "--project",
            "-p",
            help="Default project (UUID or unambiguous name, resolved through the API).",
        ),
    ] = None,
    make_default: Annotated[
        bool, typer.Option("--default", help="Make this the default profile.")
    ] = False,
    force: Annotated[
        bool, typer.Option("--force", help="Replace an existing profile of the same name.")
    ] = False,
) -> None:
    """Example: latexws profile add thesis --base-url http://127.0.0.1:8080 --project thesis"""
    validate_name(name)
    existing = st.store.get(name)
    if existing and not force:
        raise CliError(
            f"profile {name!r} already exists",
            ExitCode.CONFLICT,
            code="PROFILE_EXISTS",
            hint="pass --force to replace it, or choose another name",
        )
    if not st.opts.base_url and not os.environ.get("LATEXWS_BASE_URL") and existing:
        base_url = existing.base_url
    else:
        base_url = st.base_url
    project_id = existing.project_id if existing and not project else None
    if project:
        # Resolving needs the API: unreachable -> exit 8, unknown project -> exit 4.
        with LatexwsClient(base_url, client_kind="cli", timeout=st.request_timeout) as client:
            project_id = client.resolve_project(project).id
    st.store.put(
        Profile(name=name, base_url=base_url, project_id=project_id),
        make_default=make_default or not st.store.names(),
    )
    st.done(
        {"profile": name, "baseUrl": base_url, "projectId": project_id},
        f"Profile {name!r} saved ({base_url}). Use it with --profile {name}.",
    )


@command(app, "list", help="List profiles.", local_profile=True)
def list_profiles(st: State) -> None:
    default = st.store.default_name()
    items = []
    for pname in st.store.names():
        p = st.store.get(pname)
        if p is None:  # pragma: no cover - names() and get() read the same file
            continue
        items.append(
            {
                "name": pname,
                "default": pname == default,
                "baseUrl": p.base_url,
                "projectId": p.project_id,
            }
        )

    def render(c) -> None:  # noqa: ANN001
        c.print(
            table(
                ["NAME", "DEFAULT", "BASE URL", "PROJECT"],
                [
                    [i["name"], "*" if i["default"] else "", i["baseUrl"], i["projectId"] or "-"]
                    for i in items
                ],
            )
        )

    st.emit({"default": default, "profiles": items}, render)


@command(app, "remove", help="Forget a profile.", local_profile=True)
def remove(
    st: State, name: Annotated[str, typer.Argument(help="Profile name (see `profile list`).")]
) -> None:
    validate_name(name)
    if st.store.get(name) is None:
        raise CliError(
            f"profile {name!r} does not exist",
            ExitCode.NOT_FOUND,
            code="PROFILE_NOT_FOUND",
            hint="see `latexws profile list`",
        )
    st.store.delete(name)
    st.done({"profile": name, "removed": True}, f"Removed profile {name!r}.")
