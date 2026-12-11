"""login, logout and doctor."""

from __future__ import annotations

import os
import shutil
import stat
from pathlib import Path
from typing import Annotated

import typer
from latexws_client import API_PREFIX, ApiError, versions_compatible
from latexws_client.client import SUPPORTED_API_VERSION
from latexws_contracts.api import TokenCreated
from rich.console import Console

from .. import __version__
from ..config import DEFAULT_INSTANCE, Profile, instance_dir
from ..exit_codes import CliError, ExitCode, usage_error
from ..output import table
from ..state import State, command, exit_code_for


def web_url(api_url: str) -> str:
    return api_url.removesuffix(API_PREFIX)


def resolve_secret_file(st: State, explicit: Path | None) -> Path:
    if explicit is not None:
        return explicit
    env = os.environ.get("LATEXWS_BOOTSTRAP_SECRET_FILE")
    if env:
        return Path(env)
    candidate = instance_dir(st.profile.instance or DEFAULT_INSTANCE) / "bootstrap.secret"
    if candidate.is_file():
        return candidate
    raise usage_error(
        "no bootstrap secret file found",
        hint="pass --secret-file PATH, or run `latexws instance init` first",
    )


def read_secret(path: Path, st: State) -> str:
    try:
        secret = path.read_text(encoding="utf-8").strip()
        mode = stat.S_IMODE(path.stat().st_mode)
    except FileNotFoundError:
        raise CliError(
            f"secret file {path} does not exist", ExitCode.NOT_FOUND, code="SECRET_NOT_FOUND"
        ) from None
    except (OSError, UnicodeDecodeError) as exc:
        raise CliError(
            f"cannot read secret file {path}: {type(exc).__name__}", ExitCode.FAILURE
        ) from None
    if not secret:
        raise usage_error(f"secret file {path} is empty")
    if os.name != "nt" and mode & 0o077:
        st.warn(f"{path} is accessible by other users (mode {mode:04o}); run chmod 600")
    return secret


def store_login(st: State, created: TokenCreated) -> str:
    """Persist the token in the profile store; returns the storage kind."""
    existing = st.store.get(st.profile_name)
    storage = st.store.set_token(st.profile_name, created.token)
    principal = created.principal
    profile = Profile(
        name=st.profile_name,
        base_url=st.base_url,
        token_storage=storage,
        project_id=existing.project_id if existing else None,
        instance=existing.instance if existing else None,
        principal_id=principal.id,
        label=principal.label,
        kind=principal.kind,
        expires_at=principal.expires_at.isoformat(),
        scopes=list(principal.scopes),
    )
    first = not st.store.names()
    st.store.put(profile, make_default=first)
    st.close()  # the cached client (if any) was built without this token
    st._profile = None  # noqa: SLF001
    return storage


def register(app: typer.Typer) -> None:
    @command(app, "login", help="Log in: exchange the installation secret for an admin token.")
    def login(
        st: State,
        secret_file: Annotated[
            Path | None,
            typer.Option(
                "--secret-file",
                help="Bootstrap secret file (default: the one created by `instance init`).",
            ),
        ] = None,
        label: Annotated[
            str, typer.Option("--label", help="Label of the new token.")
        ] = "latexws cli",
        browser: Annotated[
            bool,
            typer.Option(
                "--browser",
                help="Print a one-time code for the web UI instead of storing a new token.",
            ),
        ] = False,
        code_ttl: Annotated[
            int, typer.Option("--code-ttl", min=5, max=60, help="Seconds the browser code lives.")
        ] = 60,
    ) -> None:
        """Without flags: bootstrap with the secret file and store the admin token in the
        profile (keyring or a 0600 file). With --browser: print a one-time code and the URL
        of the web login page (logging in first when the profile has no token yet)."""
        if browser:
            if st.token() is None:
                path = resolve_secret_file(st, secret_file)
                created = st.client(auth=False).bootstrap(read_secret(path, st), label)
                store_login(st, created)
                st.note(f"logged in as {created.principal.label!r} (profile {st.profile_name})")
            code = st.client().create_browser_code(code_ttl)
            url = f"{web_url(st.client().api_url)}/login"
            payload = {
                "code": code.code,
                "expiresAt": code.expires_at,
                "ttlSeconds": code_ttl,
                "url": url,
            }

            def render(c: Console) -> None:
                c.print(f"One-time login code (valid {code_ttl} s): {code.code}")
                c.print(f"Open {url} and paste it.")

            st.emit(payload, render)
            return
        path = resolve_secret_file(st, secret_file)
        created = st.client(auth=False).bootstrap(read_secret(path, st), label)
        storage = store_login(st, created)
        p = created.principal
        st.done(
            {
                "profile": st.profile_name,
                "baseUrl": st.base_url,
                "tokenStorage": storage,
                "principal": {
                    "id": p.id,
                    "label": p.label,
                    "kind": p.kind,
                    "scopes": list(p.scopes),
                    "expiresAt": p.expires_at,
                },
            },
            f"Logged in to {st.base_url} (profile {st.profile_name}, token in {storage}).",
        )

    @command(app, "logout", help="Revoke the stored token on the server and forget it locally.")
    def logout(
        st: State,
        local_only: Annotated[
            bool, typer.Option("--local-only", help="Only delete the local token.")
        ] = False,
    ) -> None:
        if os.environ.get("LATEXWS_TOKEN"):
            st.warn("LATEXWS_TOKEN is set in the environment; it is not touched")
        if not st.profile_exists:
            st.done({"profile": st.profile_name, "loggedOut": False}, "Not logged in.")
            return
        token = st.store.get_token(st.profile_name, st.profile.token_storage)
        revoked = False
        if token and not local_only:
            client = st.client(auth=False)
            client.set_token(token)
            try:
                client.logout()
                revoked = True
            except ApiError as exc:
                if exc.status in (401, 403):
                    st.note("the server no longer accepted the token (already revoked or expired)")
                else:
                    st.warn(f"could not revoke on the server ({exc.code}); removed locally only")
        st.store.delete_token(st.profile_name)
        profile = st.profile
        profile.token_storage = None
        st.store.put(profile)
        st.done(
            {"profile": st.profile_name, "loggedOut": True, "revokedOnServer": revoked},
            f"Logged out (profile {st.profile_name}).",
        )

    @command(app, "doctor", help="Check the API, worker, toolchain, version and authentication.")
    def doctor(st: State) -> int:
        checks: list[dict[str, str]] = []
        code = ExitCode.OK

        def add(name: str, status: str, detail: str) -> None:
            checks.append({"name": name, "status": status, "detail": detail})

        add("cli", "ok", f"latexws {__version__}, client supports API {SUPPORTED_API_VERSION}.x")
        profile_state = "ok" if st.profile_exists else "warn"
        add(
            "profile",
            profile_state,
            f"{st.profile_name} -> {st.base_url}"
            + ("" if st.profile_exists else " (not saved; run `latexws login`)"),
        )
        if shutil.which("docker") is None:
            add("docker", "warn", "docker not found on PATH (needed for `latexws instance`)")
        else:
            add("docker", "ok", "docker found on PATH")
        server_version = None
        try:
            client = st.client(auth=False)
            health = client.health()
            server_version = health.version
            add(
                "api",
                "ok" if health.ready else "error",
                f"version {health.version}, ready={str(health.ready).lower()}",
            )
            if not health.ready:
                code = ExitCode.UNAVAILABLE
            if not versions_compatible(health.version):
                add("api-version", "error", f"{health.version} is not supported by this client")
                code = ExitCode.UNAVAILABLE
        except ApiError as exc:
            add("api", "error", f"{exc.code}: {exc.detail}")
            code = exit_code_for(exc)[0]
        if code == ExitCode.OK and st.token():
            try:
                client = st.client()
                report = client.doctor()
                for c in report.checks:
                    add(f"server.{c.name}", c.status, c.detail)
                    if c.status == "error":
                        code = ExitCode.FAILURE
            except ApiError as exc:
                add("auth", "error", f"{exc.code}: {exc.detail}")
                code = exit_code_for(exc)[0]
        elif code == ExitCode.OK:
            add("auth", "warn", "not logged in; server checks skipped (run `latexws login`)")
        status = (
            "error"
            if code != ExitCode.OK
            else ("warn" if any(c["status"] == "warn" for c in checks) else "ok")
        )
        payload = {
            "status": status,
            "cliVersion": __version__,
            "serverVersion": server_version,
            "baseUrl": st.base_url,
            "checks": checks,
        }

        def render(c: Console) -> None:
            c.print(
                table(
                    ["CHECK", "STATUS", "DETAIL"],
                    [[x["name"], x["status"], x["detail"]] for x in checks],
                )
            )

        st.emit(payload, render)
        return int(code)
