"""doctor: API reachability and version, plus the server's own (public) health checks."""

from __future__ import annotations

import shutil

import typer
from latexws_client import ApiError, versions_compatible
from latexws_client.client import SUPPORTED_API_VERSION
from rich.console import Console

from .. import __version__
from ..exit_codes import ExitCode
from ..output import table
from ..state import State, command, exit_code_for


def register(app: typer.Typer) -> None:
    @command(app, "doctor", help="Check the API, worker, toolchain and version compatibility.")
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
            + ("" if st.profile_exists else " (not saved; using defaults)"),
        )
        if shutil.which("docker") is None:
            add("docker", "warn", "docker not found on PATH (needed for `latexws instance`)")
        else:
            add("docker", "ok", "docker found on PATH")
        server_version = None
        try:
            client = st.client()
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
        if code == ExitCode.OK:
            try:
                report = st.client().doctor()
                for c in report.checks:
                    add(f"server.{c.name}", c.status, c.detail)
                    if c.status == "error":
                        code = ExitCode.FAILURE
            except ApiError as exc:
                add("server", "error", f"{exc.code}: {exc.detail}")
                code = exit_code_for(exc)[0]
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
