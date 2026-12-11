"""token create / list / revoke."""

from __future__ import annotations

import re
from typing import Annotated, Literal, get_args

import typer
from latexws_contracts.api import Scope

from ..config import Profile, validate_name
from ..exit_codes import usage_error
from ..options import ProjectOpt
from ..output import table
from ..state import State, command

app = typer.Typer(help="Create, list and revoke API tokens (admin).", no_args_is_help=True)

READ_ONLY_SCOPES = ["project:read", "builds:read"]
_TTL_RE = re.compile(r"^(\d+)\s*([smhdw]?)$")
_UNITS = {"": 1, "s": 1, "m": 60, "h": 3600, "d": 86400, "w": 7 * 86400}


def parse_ttl(text: str) -> int:
    """``7d``, ``12h``, ``90m``, ``3600`` (seconds) -> seconds, within the API's 60 s..365 d."""
    match = _TTL_RE.match(text.strip().lower())
    if not match:
        raise usage_error(f"invalid --ttl {text!r}: use a number with s, m, h, d or w (e.g. 7d)")
    seconds = int(match.group(1)) * _UNITS[match.group(2)]
    if not 60 <= seconds <= 365 * 86400:
        raise usage_error("--ttl must be between 60s and 365d")
    return seconds


@command(
    app,
    "create",
    help="Create a token (MCP tokens are project-bound and read-only by default).",
    local_profile=True,
)
def create(
    st: State,
    kind: Annotated[Literal["mcp", "cli"], typer.Option("--kind")] = "mcp",
    label: Annotated[str | None, typer.Option("--label", help="Default: '<kind> token'.")] = None,
    scope: Annotated[
        list[str] | None,
        typer.Option(
            "--scope",
            help="Scope, repeatable. Default: project:read and builds:read. "
            f"One of: {', '.join(get_args(Scope))}.",
        ),
    ] = None,
    project: ProjectOpt = None,
    ttl: Annotated[str, typer.Option("--ttl", help="Lifetime, e.g. 7d, 12h, 3600.")] = "30d",
    save_profile: Annotated[
        str | None,
        typer.Option(
            "--profile",
            help="Save the token into this profile instead of printing it.",
        ),
    ] = None,
) -> None:
    scopes = list(scope) if scope else list(READ_ONLY_SCOPES)
    bad = [s for s in scopes if s not in get_args(Scope)]
    if bad:
        raise usage_error(f"unknown scope {bad[0]!r}", hint="valid: " + ", ".join(get_args(Scope)))
    if "admin" in scopes and kind == "mcp":
        raise usage_error("MCP tokens can never have the admin scope")
    ttl_seconds = parse_ttl(ttl)
    if save_profile:
        validate_name(save_profile)
        if save_profile == st.profile_name:
            raise usage_error(
                f"profile {save_profile!r} holds the token used for this command; "
                "pick another profile name"
            )
    project_id = st.project(project).id if project else None
    if kind == "mcp" and project_id is None:
        raise usage_error("an MCP token must be bound to one project", hint="pass --project")
    created = st.client().create_token(
        kind=kind,
        label=label or f"{kind} token",
        scopes=scopes,
        project_id=project_id,
        ttl_seconds=ttl_seconds,
    )
    principal = created.principal
    info = {
        "id": principal.id,
        "kind": principal.kind,
        "label": principal.label,
        "projectId": principal.project_id,
        "scopes": list(principal.scopes),
        "expiresAt": principal.expires_at,
    }
    if save_profile:
        storage = st.store.set_token(save_profile, created.token)
        st.store.put(
            Profile(
                name=save_profile,
                base_url=st.base_url,
                token_storage=storage,
                project_id=principal.project_id,
                principal_id=principal.id,
                label=principal.label,
                kind=principal.kind,
                expires_at=principal.expires_at.isoformat(),
                scopes=list(principal.scopes),
            )
        )
        st.done(
            {"profile": save_profile, "tokenStorage": storage, "principal": info},
            f"Token saved to profile {save_profile!r} ({storage}); "
            f"use it with --profile {save_profile}.",
        )
        return
    st.note("This token is shown only once; store it now.")
    st.emit(
        {"token": created.token, "principal": info},
        lambda c: c.print(created.token),
        allow_secrets=True,
    )


@command(app, "list", help="List tokens (never shows token values).")
def list_tokens(
    st: State,
    include_revoked: Annotated[bool, typer.Option("--include-revoked")] = False,
) -> None:
    result = st.client().list_tokens(include_revoked=include_revoked)

    def render(c) -> None:  # noqa: ANN001
        c.print(
            table(
                ["ID", "KIND", "LABEL", "PROJECT", "SCOPES", "EXPIRES", "REVOKED"],
                [
                    [
                        t.id,
                        t.kind,
                        t.label,
                        t.project_id or "-",
                        " ".join(t.scopes),
                        t.expires_at.isoformat(),
                        "yes" if t.revoked_at else "",
                    ]
                    for t in result.items
                ],
            )
        )

    st.emit(result, render)


@command(app, "revoke", help="Revoke a token by id.")
def revoke(
    st: State, token_id: Annotated[str, typer.Argument(help="Token id (see `token list`).")]
) -> None:
    st.client().revoke_token(token_id)
    st.done({"revoked": token_id}, f"Revoked token {token_id}.")
