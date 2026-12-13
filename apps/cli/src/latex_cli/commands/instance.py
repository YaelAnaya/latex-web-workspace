"""instance init / up / down / status: Docker Compose host lifecycle."""

from __future__ import annotations

import contextlib
import json
import os
from pathlib import Path
from typing import Annotated

import typer
from latexws_client import ApiError, LatexwsClient

from ..compose import (
    Compose,
    check_docker_compose,
    docker_binary,
    find_install_dir,
    wait_until_ready,
)
from ..config import (
    DEFAULT_INSTANCE,
    InstanceConfig,
    Profile,
    ensure_private_dir,
    instance_dir,
    load_instance,
    render_env_file,
    validate_name,
    write_private,
)
from ..exit_codes import CliError, ExitCode
from ..output import table
from ..state import State, command, confirm, read_typed

app = typer.Typer(help="Set up and operate the Docker Compose installation.", no_args_is_help=True)

InstanceOpt = Annotated[
    str, typer.Option("--instance", help="Installation name (several can coexist).")
]


def _compose(st: State, name: str, dev: bool = False) -> tuple[InstanceConfig, Compose]:
    cfg = load_instance(validate_name(name, "instance"))
    return cfg, Compose(cfg, dev=dev)


def _remembered_install_dir(name: str) -> Path | None:
    try:
        return load_instance(name).install_dir
    except CliError:
        return None


def _check_workspace(cfg: InstanceConfig) -> None:
    if not cfg.workspace_dir.is_dir():
        raise CliError(
            f"workspace directory {cfg.workspace_dir} does not exist",
            ExitCode.NOT_FOUND,
            code="WORKSPACE_MISSING",
            hint="restore or create it yourself; latexws never creates it "
            "(then `latexws instance init --workspace-dir` again if it moved)",
        )


@command(app, "init", help="Prepare the host: instance config and profile (no secret is created).")
def init(
    st: State,
    workspace_dir: Annotated[
        Path,
        typer.Option(
            "--workspace-dir",
            envvar="WORKSPACE_DIR",
            help="Existing directory with your LaTeX projects (bind-mounted at /workspace).",
        ),
    ],
    instance: InstanceOpt = DEFAULT_INSTANCE,
    install_dir: Annotated[
        Path | None,
        typer.Option(
            "--install-dir",
            help="Directory containing compose.yaml (stored as an absolute path). Defaults to "
            "$LATEXWS_INSTALL_DIR or the path this instance already remembers; the working "
            "directory is never searched.",
        ),
    ] = None,
    web_port: Annotated[int, typer.Option("--web-port", min=1024, max=65535)] = 8080,
    skip_docker_check: Annotated[
        bool, typer.Option("--skip-docker-check", help="Do not verify docker compose.")
    ] = False,
) -> None:
    """Never creates WORKSPACE_DIR: it must already exist. Writes, outside the repository,
    ``instances/<name>/instance.env`` (Compose variables, mode 0600) in the config directory and
    points the profile at the new instance. There is no secret and no login (ADR-0006)."""
    validate_name(instance, "instance")
    workspace = workspace_dir.expanduser()
    if not workspace.is_dir():
        raise CliError(
            f"workspace directory {workspace} does not exist (or is not a directory)",
            ExitCode.NOT_FOUND,
            code="WORKSPACE_MISSING",
            hint="create it yourself first; latexws never creates it silently",
        )
    workspace = workspace.resolve()
    if not os.access(workspace, os.R_OK | os.W_OK | os.X_OK):
        st.warn(
            f"{workspace} is not readable and writable by you; the API may not be able to use it"
        )
    install = find_install_dir(install_dir, _remembered_install_dir(instance))
    docker_version = None if skip_docker_check else check_docker_compose()

    directory = ensure_private_dir(instance_dir(instance))
    with contextlib.suppress(OSError):  # best effort: a secret left by an older version
        (directory / "bootstrap.secret").unlink()
    env_file = directory / "instance.env"
    write_private(
        env_file,
        render_env_file(
            {
                "WORKSPACE_DIR": str(workspace),
                "WEB_PORT": str(web_port),
                "LATEXWS_INSTALL_DIR": str(install),
            }
        ),
    )
    base_url = f"http://127.0.0.1:{web_port}"
    existing = st.store.get(st.profile_name)
    st.store.put(
        Profile(
            name=st.profile_name,
            base_url=st.opts.base_url or base_url,
            project_id=existing.project_id if existing else None,
        ),
        make_default=not st.store.names(),
    )
    st.done(
        {
            "instance": instance,
            "configDir": str(directory),
            "envFile": str(env_file),
            "workspaceDir": str(workspace),
            "installDir": str(install),
            "webPort": web_port,
            "baseUrl": base_url,
            "composeVersion": docker_version,
            "profile": st.profile_name,
        },
        f"Instance {instance!r} ready in {directory}.\n"
        f"  workspace {workspace}\n  next: latexws instance up",
    )


@command(app, "up", help="Build and start the stack (docker compose up -d --build --wait).")
def up(
    st: State,
    instance: InstanceOpt = DEFAULT_INSTANCE,
    dev: Annotated[bool, typer.Option("--dev", help="Also apply compose.dev.yaml.")] = False,
    no_build: Annotated[bool, typer.Option("--no-build", help="Skip the image build.")] = False,
    wait_timeout: Annotated[
        int,
        typer.Option("--wait-timeout", min=10, help="Seconds Compose waits for healthy services."),
    ] = 300,
) -> None:
    cfg, compose = _compose(st, instance, dev)
    _check_workspace(cfg)
    args = ["up", "-d", "--wait", "--wait-timeout", str(wait_timeout)]
    if not no_build:
        args.append("--build")
    st.note(f"starting {cfg.project_name} from {cfg.install_dir}")
    result = compose.run(*args, sink=lambda line: st.note(line), timeout=st.opts.timeout)
    if result.returncode != 0:
        raise CliError(
            f"docker compose up failed (exit {result.returncode})",
            ExitCode.UNAVAILABLE,
            code="COMPOSE_FAILED",
            hint="see the output above; `docker compose logs` has the service logs",
        )
    health = {"reachable": False, "ready": False, "version": None}

    def probe() -> bool:
        with LatexwsClient(cfg.base_url, max_retries=0, timeout=3.0, check_version=False) as c:
            try:
                h = c.health()
            except ApiError:
                return False
            health.update(reachable=True, ready=h.ready, version=h.version)
            return h.ready

    wait_until_ready(probe, timeout=30.0)
    if not health["ready"]:
        raise CliError(
            f"the stack started but {cfg.base_url} is not ready",
            ExitCode.UNAVAILABLE,
            code="NOT_READY",
            hint="run `latexws instance status` and `latexws doctor`",
        )
    st.done(
        {
            "instance": instance,
            "project": cfg.project_name,
            "baseUrl": cfg.base_url,
            "health": health,
        },
        f"Up: open {cfg.base_url} in your browser (API {health['version']}).",
    )


@command(app, "down", help="Stop the stack. Volumes are kept unless --delete-volumes.")
def down(
    st: State,
    instance: InstanceOpt = DEFAULT_INSTANCE,
    dev: Annotated[bool, typer.Option("--dev")] = False,
    yes: Annotated[bool, typer.Option("--yes", "-y", help="Do not ask before stopping.")] = False,
    delete_volumes: Annotated[
        bool,
        typer.Option(
            "--delete-volumes",
            help="IRREVERSIBLE: also delete state, artifacts and spool volumes "
            "(the database and drafts). Needs a typed confirmation.",
        ),
    ] = False,
) -> int | None:
    cfg, compose = _compose(st, instance, dev)
    if delete_volumes:
        st.err.print(
            f"This will DELETE the Docker volumes of {cfg.project_name!r}: database, drafts, "
            "and artifacts. Your workspace directory is not touched. Irreversible."
        )
        typed = read_typed(f"Type {cfg.project_name!r} to confirm")
        if typed.strip() != cfg.project_name:
            st.err.print("confirmation text did not match; nothing was removed")
            return int(ExitCode.FAILURE)
    elif not confirm(st, f"Stop {cfg.project_name!r}? Volumes are kept", yes=yes):
        st.note("cancelled")
        return int(ExitCode.FAILURE)
    args = ["down", *(["-v"] if delete_volumes else [])]
    result = compose.run(*args, sink=lambda line: st.note(line), timeout=st.opts.timeout)
    if result.returncode != 0:
        raise CliError(
            f"docker compose down failed (exit {result.returncode})",
            ExitCode.UNAVAILABLE,
            code="COMPOSE_FAILED",
        )
    st.done(
        {"instance": instance, "project": cfg.project_name, "volumesDeleted": delete_volumes},
        f"Stopped {cfg.project_name}"
        + (" and deleted its volumes." if delete_volumes else ". Volumes kept."),
    )
    return None


def _parse_ps(output: str) -> list[dict]:
    text = output.strip()
    if not text:
        return []
    try:
        data = json.loads(text)
        return data if isinstance(data, list) else [data]
    except ValueError:
        rows = []
        for line in text.splitlines():
            try:
                rows.append(json.loads(line))
            except ValueError:
                continue
        return rows


@command(app, "status", help="Show the containers and the API readiness.")
def status(
    st: State,
    instance: InstanceOpt = DEFAULT_INSTANCE,
    dev: Annotated[bool, typer.Option("--dev")] = False,
) -> int | None:
    cfg = load_instance(validate_name(instance, "instance"))
    services: list[dict] = []
    docker_note = None
    try:
        compose = Compose(cfg, dev=dev, docker=docker_binary())
        result = compose.run("ps", "--all", "--format", "json", timeout=60)
        if result.returncode == 0:
            for row in _parse_ps(result.output):
                services.append(
                    {
                        "name": row.get("Service") or row.get("Name"),
                        "state": row.get("State"),
                        "health": row.get("Health") or None,
                        "status": row.get("Status"),
                    }
                )
        else:
            docker_note = f"docker compose ps failed (exit {result.returncode})"
    except CliError as exc:
        docker_note = exc.message
    api: dict[str, object] = {
        "reachable": False,
        "ready": False,
        "version": None,
        "baseUrl": cfg.base_url,
    }
    try:
        with LatexwsClient(cfg.base_url, max_retries=0, timeout=3.0, check_version=False) as c:
            h = c.health()
            api.update(reachable=True, ready=h.ready, version=h.version)
    except ApiError as exc:
        api["error"] = exc.code
    running = bool(services) and all(s["state"] == "running" for s in services)
    payload = {
        "instance": instance,
        "project": cfg.project_name,
        "services": services,
        "api": api,
        "dockerError": docker_note,
    }

    def render(c) -> None:  # noqa: ANN001
        if services:
            c.print(
                table(
                    ["SERVICE", "STATE", "HEALTH", "STATUS"],
                    [[s["name"], s["state"], s["health"], s["status"]] for s in services],
                )
            )
        elif docker_note:
            c.print(f"containers: unknown ({docker_note})")
        else:
            c.print("containers: none")
        c.print(f"api: {'ready' if api['ready'] else 'not ready'} at {cfg.base_url}")

    st.emit(payload, render)
    return (
        None
        if (api["ready"] and (running or not services and docker_note))
        else int(ExitCode.UNAVAILABLE)
    )


# -- backup / restore ------------------------------------------------------------------------

BACKUP_DB = "latexws.sqlite"
BACKUP_MANIFEST = "manifest.json"
BACKUP_WORKSPACE = "workspace.tar.gz"
BACKUP_FORMAT = 1


def _bind_source(path: Path) -> str:
    """Host side of a ``-v SRC:DST`` short-syntax mount; a ``:`` would split it."""
    text = str(path)
    if ":" in text or "," in text:
        raise CliError(
            f"{text} cannot be mounted into a container (contains ':' or ',')",
            ExitCode.USAGE,
            code="USAGE",
            hint="choose a directory whose path has no ':' or ','",
        )
    return text


def _running_services(compose: Compose) -> list[str]:
    result = compose.run("ps", "--status", "running", "--format", "json", timeout=60)
    if result.returncode != 0:
        raise CliError(
            f"docker compose ps failed (exit {result.returncode})",
            ExitCode.UNAVAILABLE,
            code="COMPOSE_FAILED",
        )
    return [str(row.get("Service") or row.get("Name")) for row in _parse_ps(result.output)]


def _api_version(cfg: InstanceConfig) -> str | None:
    try:
        with LatexwsClient(cfg.base_url, max_retries=0, timeout=3.0, check_version=False) as c:
            return c.health().version
    except ApiError:
        return None


def _archive_workspace(workspace: Path, target: Path) -> int:
    """tar.gz of the workspace; symlinks are stored as links, never followed."""
    import tarfile

    files = 0
    with tarfile.open(target, "w:gz") as tar:
        for path in sorted(workspace.rglob("*")):
            tar.add(path, arcname=str(path.relative_to(workspace)), recursive=False)
            files += path.is_file() and not path.is_symlink()
    os.chmod(target, 0o600)
    return files


@command(app, "backup", help="Back up the database (and optionally the workspace) to a directory.")
def backup(
    st: State,
    instance: InstanceOpt = DEFAULT_INSTANCE,
    to: Annotated[
        Path,
        typer.Option(
            "--to",
            help="Parent directory; a new <instance>-<UTC timestamp> directory is created inside.",
        ),
    ] = Path("~/latexws-backups"),
    include_workspace: Annotated[
        bool,
        typer.Option(
            "--include-workspace",
            help="Also archive WORKSPACE_DIR (your .tex sources) as workspace.tar.gz.",
        ),
    ] = False,
    dev: Annotated[bool, typer.Option("--dev")] = False,
) -> None:
    """Consistent online copy of the SQLite database (sessions, unsaved drafts, build history,
    settings) through the sqlite3 backup API, so the stack may keep running. PDFs and build
    artifacts are not included: they are regenerated by building again."""
    from datetime import UTC, datetime

    cfg, compose = _compose(st, instance, dev)
    if include_workspace:
        _check_workspace(cfg)
    now = datetime.now(UTC)
    parent = to.expanduser().resolve()
    parent.mkdir(parents=True, exist_ok=True, mode=0o700)  # an existing dir keeps its mode
    stem = f"{cfg.name}-{now.strftime('%Y%m%dT%H%M%SZ')}"
    for n in range(1, 100):
        target = parent / (stem if n == 1 else f"{stem}-{n}")
        try:
            target.mkdir(mode=0o700)  # never reuses an existing directory
            break
        except FileExistsError:
            continue
    else:
        raise CliError(f"too many backups named {stem}-*", ExitCode.CONFLICT, code="CONFLICT")
    try:
        st.note(f"copying the database of {cfg.project_name} to {target}")
        result = compose.run(
            "run", "--rm", "--no-deps", "-T",
            "-v", f"{_bind_source(target)}:/backup",
            "api", "backup", "--output", f"/backup/{BACKUP_DB}",
            sink=lambda line: st.note(line),
            timeout=st.opts.timeout,
        )  # fmt: skip
        if result.returncode != 0 or not (target / BACKUP_DB).is_file():
            raise CliError(
                f"database backup failed (exit {result.returncode})",
                ExitCode.UNAVAILABLE,
                code="BACKUP_FAILED",
                hint="see the output above; is Docker running and the stack built?",
            )
        workspace_files = None
        if include_workspace:
            st.note(f"archiving {cfg.workspace_dir}")
            workspace_files = _archive_workspace(cfg.workspace_dir, target / BACKUP_WORKSPACE)
    except BaseException:
        import shutil

        shutil.rmtree(target, ignore_errors=True)
        raise
    manifest = {
        "format": BACKUP_FORMAT,
        "createdAt": now.isoformat().replace("+00:00", "Z"),
        "instance": cfg.name,
        "apiVersion": _api_version(cfg),
        "database": BACKUP_DB,
        "workspace": BACKUP_WORKSPACE if include_workspace else None,
        "workspaceDir": str(cfg.workspace_dir),
        "workspaceFiles": workspace_files,
    }
    write_private(target / BACKUP_MANIFEST, json.dumps(manifest, indent=2) + "\n")
    sizes = {p.name: p.stat().st_size for p in sorted(target.iterdir())}
    st.done(
        {"instance": instance, "backupDir": str(target), "files": sizes, "manifest": manifest},
        f"Backup written to {target}"
        + ("" if include_workspace else " (database only; add --include-workspace for sources)"),
    )


@command(app, "restore", help="Restore the database from a backup directory (stack stopped).")
def restore(
    st: State,
    backup_dir: Annotated[
        Path, typer.Argument(help="A directory written by `latexws instance backup`.")
    ],
    instance: InstanceOpt = DEFAULT_INSTANCE,
    yes: Annotated[bool, typer.Option("--yes", "-y", help="Do not ask before replacing.")] = False,
    dev: Annotated[bool, typer.Option("--dev")] = False,
) -> int | None:
    """Replaces the instance database with the backup's. The current database is kept next to it
    as ``latexws.sqlite.pre-restore-<timestamp>`` inside the state volume. The workspace archive,
    if any, is never extracted automatically: your sources on disk are not overwritten."""
    cfg, compose = _compose(st, instance, dev)
    source = backup_dir.expanduser().resolve()
    if not (source / BACKUP_DB).is_file():
        raise CliError(
            f"{source / BACKUP_DB} not found",
            ExitCode.NOT_FOUND,
            code="NOT_FOUND",
            hint="pass a directory created by `latexws instance backup`",
        )
    running = _running_services(compose)
    if running:
        raise CliError(
            f"{cfg.project_name} is running ({', '.join(running)})",
            ExitCode.CONFLICT,
            code="INSTANCE_RUNNING",
            hint=f"stop it first: latexws instance down --instance {instance}",
        )
    if not confirm(
        st,
        f"Replace the database of {cfg.project_name!r} with {source / BACKUP_DB}? "
        "The current one is kept as a pre-restore copy",
        yes=yes,
    ):
        st.note("cancelled")
        return int(ExitCode.FAILURE)
    result = compose.run(
        "run", "--rm", "--no-deps", "-T",
        "-v", f"{_bind_source(source)}:/backup:ro",
        "api", "restore", "--input", f"/backup/{BACKUP_DB}",
        sink=lambda line: st.note(line),
        timeout=st.opts.timeout,
    )  # fmt: skip
    if result.returncode != 0:
        raise CliError(
            f"restore failed (exit {result.returncode}); the database was not replaced",
            ExitCode.FAILURE,
            code="RESTORE_FAILED",
            hint="see the output above (corrupt backup, or one from a newer release?)",
        )
    archive = source / BACKUP_WORKSPACE
    message = f"Restored {cfg.project_name}. Next: latexws instance up --instance {instance}"
    if archive.is_file():
        message += (
            f"\n  sources were not touched; to recover them, extract into an empty directory:"
            f"\n  mkdir NEW_DIR && tar -xzf {archive} -C NEW_DIR"
        )
    st.done(
        {
            "instance": instance,
            "backupDir": str(source),
            "workspaceArchive": str(archive) if archive.is_file() else None,
        },
        message,
    )
    return None
