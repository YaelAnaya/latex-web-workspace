"""profile add / list / remove: named connection profiles (base URL + stored token).

``profile add`` stores a token that already exists (for example one created in the web UI,
Settings > Integrations) so that ``latexws --profile NAME`` and ``latexws-mcp --profile NAME``
can use it. The token is read from standard input only (never argv, which would leak into the
process list and shell history), validated against the API and stored with the same keyring or
0600 file logic as ``login``. It is never printed.
"""

from __future__ import annotations

import os
import sys
from typing import Annotated

import typer
from latexws_client import ApiError, LatexwsClient, ProjectNotFound

from ..config import Profile, validate_name
from ..exit_codes import CliError, ExitCode, usage_error
from ..output import table
from ..state import State, command

app = typer.Typer(help="Manage connection profiles (base URL + token).", no_args_is_help=True)

MAX_TOKEN_CHARS = 4096


def read_token_from_stdin() -> str:
    if sys.stdin is None or sys.stdin.isatty():
        raise usage_error(
            "refusing to read a token from an interactive terminal",
            hint="pipe it in, e.g. `pbpaste | latexws profile add NAME --token-stdin`",
        )
    raw = sys.stdin.read(MAX_TOKEN_CHARS + 1)
    token = raw.strip()
    if not token:
        raise usage_error("no token on standard input")
    if len(token) > MAX_TOKEN_CHARS or any(c.isspace() for c in token):
        raise usage_error("standard input does not look like a single API token")
    return token


@command(
    app,
    "add",
    help="Store an existing API token in a profile (token read from stdin, validated first).",
    local_profile=True,
)
def add(
    st: State,
    name: Annotated[str, typer.Argument(help="Profile name, e.g. thesis-agent.")],
    token_stdin: Annotated[
        bool,
        typer.Option(
            "--token-stdin", help="Read the token from standard input (the only way to give it)."
        ),
    ] = False,
    project: Annotated[
        str | None,
        typer.Option(
            "--project",
            "-p",
            help="Default project (UUID or unambiguous name). Project-bound tokens need none.",
        ),
    ] = None,
    make_default: Annotated[
        bool, typer.Option("--default", help="Make this the default profile.")
    ] = False,
    force: Annotated[
        bool, typer.Option("--force", help="Replace an existing profile of the same name.")
    ] = False,
) -> None:
    """Example: pbpaste | latexws profile add thesis-agent --token-stdin"""
    validate_name(name)
    if not token_stdin:
        raise usage_error(
            "the token is read from standard input; pass --token-stdin",
            hint="e.g. `pbpaste | latexws profile add NAME --token-stdin`",
        )
    existing = st.store.get(name)
    if existing and not force:
        raise CliError(
            f"profile {name!r} already exists",
            ExitCode.CONFLICT,
            code="PROFILE_EXISTS",
            hint="pass --force to replace it, or choose another name",
        )
    token = read_token_from_stdin()
    explicit_url = st.opts.base_url
    if not explicit_url and not os.environ.get("LATEXWS_BASE_URL") and existing:
        base_url = existing.base_url
    else:
        base_url = st.base_url
    with LatexwsClient(base_url, token, timeout=st.request_timeout) as client:
        session = client.get_session()  # 401/403 -> exit 3, unreachable -> exit 8
        principal = session.principal
        project_id = principal.project_id
        if project and project_id:
            try:
                resolved = client.resolve_project(project).id
            except (ApiError, ProjectNotFound):
                resolved = None  # a bound token cannot see other projects at all
            if resolved != project_id:
                raise usage_error(
                    f"this token is bound to project {project_id}, not {project!r}",
                    hint="omit --project: project-bound tokens already imply it",
                )
        elif project:
            project_id = client.resolve_project(project).id
    storage = st.store.set_token(name, token)
    st.store.put(
        Profile(
            name=name,
            base_url=base_url,
            token_storage=storage,
            project_id=project_id,
            instance=existing.instance if existing else None,
            principal_id=principal.id,
            label=principal.label,
            kind=principal.kind,
            expires_at=principal.expires_at.isoformat(),
            scopes=list(principal.scopes),
        ),
        make_default=make_default or not st.store.names(),
    )
    st.done(
        {
            "profile": name,
            "baseUrl": base_url,
            "tokenStorage": storage,
            "principal": {
                "id": principal.id,
                "label": principal.label,
                "kind": principal.kind,
                "projectId": project_id,
                "scopes": list(principal.scopes),
                "expiresAt": principal.expires_at,
            },
        },
        f"Profile {name!r} saved ({principal.kind} token {principal.label!r}, "
        f"stored in {storage}). Use it with --profile {name}.",
    )


@command(app, "list", help="List profiles (never shows token values).", local_profile=True)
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
                "kind": p.kind,
                "label": p.label,
                "projectId": p.project_id,
                "scopes": list(p.scopes),
                "tokenStorage": p.token_storage,
                "expiresAt": p.expires_at,
            }
        )

    def render(c) -> None:  # noqa: ANN001
        c.print(
            table(
                ["NAME", "DEFAULT", "BASE URL", "KIND", "LABEL", "PROJECT", "TOKEN", "EXPIRES"],
                [
                    [
                        i["name"],
                        "*" if i["default"] else "",
                        i["baseUrl"],
                        i["kind"] or "-",
                        i["label"] or "-",
                        i["projectId"] or "-",
                        i["tokenStorage"] or "none",
                        i["expiresAt"] or "-",
                    ]
                    for i in items
                ],
            )
        )

    st.emit({"default": default, "profiles": items}, render)


@command(
    app,
    "remove",
    help="Forget a profile and its locally stored token (the server-side token stays valid).",
    local_profile=True,
)
def remove(
    st: State, name: Annotated[str, typer.Argument(help="Profile name (see `profile list`).")]
) -> None:
    validate_name(name)
    profile = st.store.get(name)
    if profile is None:
        raise CliError(
            f"profile {name!r} does not exist",
            ExitCode.NOT_FOUND,
            code="PROFILE_NOT_FOUND",
            hint="see `latexws profile list`",
        )
    st.store.delete(name)
    if profile.principal_id:
        st.note(
            f"the token itself is still valid on the server; revoke it with "
            f"`latexws token revoke {profile.principal_id}` or in Settings > Integrations"
        )
    st.done({"profile": name, "removed": True}, f"Removed profile {name!r}.")
