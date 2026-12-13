"""instance init/up/down/status with a fake ``docker`` executable (argv and cwd are asserted)."""

from __future__ import annotations

import json
import os
import stat
import sys
from pathlib import Path

import pytest
from cli_support import Cli, LiveApi

FAKE_DOCKER = """#!{python}
import json, os, sys
args = sys.argv[1:]
with open(os.environ["FAKE_DOCKER_LOG"], "a") as log:
    log.write(json.dumps({{"argv": args, "cwd": os.getcwd(), "env": {{
        k: os.environ.get(k)
        for k in ("WORKSPACE_DIR", "BOOTSTRAP_FILE", "WEB_PORT")
    }}}}) + "\\n")
if args[:2] == ["compose", "version"]:
    if os.environ.get("FAKE_DOCKER_NO_COMPOSE"):
        sys.exit(1)
    print("2.99.0")
    sys.exit(0)
if "ps" in args and os.environ.get("FAKE_PS_EMPTY"):
    print("[]")
    sys.exit(0)
if "run" in args and "backup" in args and not os.environ.get("FAKE_DOCKER_EXIT"):
    host = args[args.index("-v") + 1].rsplit(":", 1)[0]
    with open(os.path.join(host, "latexws.sqlite"), "wb") as db:
        db.write(b"SQLite format 3\\0fake")
if "ps" in args:
    print(json.dumps([
        {{"Service": "api", "State": "running", "Health": "healthy", "Status": "Up 1 minute"}},
        {{"Service": "web", "State": "running", "Health": "healthy", "Status": "Up 1 minute"}},
        {{"Service": "worker", "State": os.environ.get("FAKE_WORKER_STATE", "running"),
          "Health": "", "Status": "x"}},
    ]))
    sys.exit(0)
print("fake docker output line")
sys.exit(int(os.environ.get("FAKE_DOCKER_EXIT", "0")))
"""


class Docker:
    def __init__(self, log: Path) -> None:
        self.log = log

    def calls(self) -> list[dict]:
        if not self.log.exists():
            return []
        return [json.loads(line) for line in self.log.read_text().splitlines()]

    def compose_calls(self, verb: str) -> list[dict]:
        return [c for c in self.calls() if verb in c["argv"] and c["argv"][0] == "compose"]


@pytest.fixture
def docker(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Docker:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    exe = bin_dir / "docker"
    exe.write_text(FAKE_DOCKER.format(python=sys.executable))
    exe.chmod(0o755)
    log = tmp_path / "docker.log"
    monkeypatch.setenv("PATH", f"{bin_dir}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setenv("FAKE_DOCKER_LOG", str(log))
    return Docker(log)


@pytest.fixture
def install_dir(tmp_path: Path) -> Path:
    path = tmp_path / "release dir ü"
    path.mkdir()
    (path / "compose.yaml").write_text("name: latexws\nservices: {}\n")
    (path / "compose.dev.yaml").write_text("services: {}\n")
    return path


@pytest.fixture
def workspace(tmp_path: Path) -> Path:
    path = tmp_path / "my projects ü"
    path.mkdir()
    return path


def init(cli: Cli, workspace: Path, install_dir: Path, *extra: str):  # noqa: ANN201
    return cli.run(
        "instance",
        "init",
        "--workspace-dir",
        str(workspace),
        "--install-dir",
        str(install_dir),
        *extra,
    )


def test_init_never_creates_the_workspace_and_writes_private_files_outside_the_repo(
    cli: Cli, docker: Docker, install_dir: Path, workspace: Path, tmp_path: Path
) -> None:
    missing = tmp_path / "not-there"
    refused = init(cli, missing, install_dir)
    assert refused.exit_code == 4 and "never creates" in refused.stderr
    assert not missing.exists() and not (cli.config / "instances").exists()
    assert docker.calls() == []  # nothing ran before the check

    result = init(cli, workspace, install_dir, "--json", "--web-port", "9191")
    assert result.exit_code == 0, result.stderr
    out = json.loads(result.stdout)
    directory = cli.config / "instances" / "default"
    assert out["envFile"] == str(directory / "instance.env") and out["webPort"] == 9191
    # no secret of any kind is created (ADR-0006)
    assert sorted(p.name for p in directory.iterdir()) == ["instance.env"]
    assert "ecret" not in result.stdout and "ootstrap" not in result.stdout
    assert stat.S_IMODE((directory / "instance.env").stat().st_mode) == 0o600
    assert stat.S_IMODE(directory.stat().st_mode) == 0o700
    env = (directory / "instance.env").read_text()
    assert f"WORKSPACE_DIR='{workspace.resolve()}'" in env
    assert "WEB_PORT='9191'" in env and "BOOTSTRAP" not in env and "SECRET" not in env.upper()
    assert set(out) >= {"instance", "envFile", "workspaceDir", "installDir", "webPort", "baseUrl"}
    assert "bootstrapFile" not in out and "secretCreated" not in out
    assert docker.compose_calls("version")  # compose availability verified
    repo = Path(__file__).resolve().parents[3]
    assert repo not in directory.parents  # configuration lives outside the repository
    profile = json.loads((cli.config / "config.json").read_text())["profiles"]["default"]
    assert profile == {"baseUrl": "http://127.0.0.1:9191"}  # no token, no instance, no scopes
    assert "login" not in result.stdout  # the next step is `instance up`, nothing to log into


def test_init_keeps_the_default_project_and_drops_a_stale_secret_file(
    cli: Cli, docker: Docker, install_dir: Path, workspace: Path
) -> None:
    stale = cli.config / "instances" / "default" / "bootstrap.secret"
    stale.parent.mkdir(parents=True)
    stale.write_text("x" * 48)
    cli.config.joinpath("config.json").write_text(
        json.dumps(
            {
                "version": 1,
                "defaultProfile": "default",
                "profiles": {"default": {"projectId": "p-1", "tokenStorage": "file"}},
            }
        )
    )
    assert init(cli, workspace, install_dir).exit_code == 0
    assert not stale.exists()
    profile = json.loads((cli.config / "config.json").read_text())["profiles"]["default"]
    assert profile == {"baseUrl": "http://127.0.0.1:8080", "projectId": "p-1"}


def test_init_checks_docker_and_input(
    cli: Cli,
    docker: Docker,
    install_dir: Path,
    workspace: Path,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.setenv("FAKE_DOCKER_NO_COMPOSE", "1")
    no_compose = init(cli, workspace, install_dir)
    assert no_compose.exit_code == 8 and "docker compose" in no_compose.stderr
    skipped = init(cli, workspace, install_dir, "--skip-docker-check")
    assert skipped.exit_code == 0
    no_install = cli.run(
        "instance",
        "init",
        "--workspace-dir",
        str(workspace),
        "--install-dir",
        str(tmp_path),
        "--skip-docker-check",
    )
    assert no_install.exit_code == 4 and "compose.yaml" in no_install.stderr
    bad_port = init(cli, workspace, install_dir, "--web-port", "80")
    assert bad_port.exit_code == 2
    bad_name = init(cli, workspace, install_dir, "--instance", "../x")
    assert bad_name.exit_code == 2


def test_init_without_docker_on_path(
    cli: Cli, install_dir: Path, workspace: Path, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("PATH", str(tmp_path / "empty"))
    result = init(cli, workspace, install_dir)
    assert result.exit_code == 8 and "docker not found" in result.stderr


def _init_without_install_dir(cli: Cli, workspace: Path, *extra: str, env=None):  # noqa: ANN001, ANN201
    return cli.run(
        "instance",
        "init",
        "--workspace-dir",
        str(workspace),
        "--skip-docker-check",
        *extra,
        env=env,
    )


def test_init_never_autodetects_install_dir_from_the_working_directory(
    cli: Cli,
    install_dir: Path,
    workspace: Path,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    untrusted = tmp_path / "untrusted checkout"
    untrusted.mkdir()
    (untrusted / "compose.yaml").write_text("services: {evil: {image: x}}\n")
    (untrusted / "sub").mkdir()
    for cwd in (untrusted, untrusted / "sub"):
        monkeypatch.chdir(cwd)
        monkeypatch.delenv("LATEXWS_INSTALL_DIR", raising=False)
        result = _init_without_install_dir(cli, workspace)
        assert result.exit_code == 2 and "--install-dir" in result.stderr, result.stderr
        assert not (cli.config / "instances").exists()  # nothing was written


def test_init_install_dir_sources_and_absolute_storage(
    cli: Cli,
    docker: Docker,
    install_dir: Path,
    workspace: Path,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.delenv("LATEXWS_INSTALL_DIR", raising=False)
    # explicit "." means the working directory, stored as an absolute path
    monkeypatch.chdir(install_dir)
    out = json.loads(
        _init_without_install_dir(cli, workspace, "--install-dir", ".", "--json").stdout
    )
    assert out["installDir"] == str(install_dir.resolve())
    env_text = (cli.config / "instances" / "default" / "instance.env").read_text()
    assert f"LATEXWS_INSTALL_DIR='{install_dir.resolve()}'" in env_text

    # a later init from elsewhere without the flag reuses the remembered path
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    monkeypatch.chdir(elsewhere)
    again = json.loads(_init_without_install_dir(cli, workspace, "--json").stdout)
    assert again["installDir"] == str(install_dir.resolve())

    # the environment variable is honoured for a fresh instance
    other = _init_without_install_dir(
        cli,
        workspace,
        "--instance",
        "second",
        "--json",
        env={"LATEXWS_INSTALL_DIR": str(install_dir)},
    )
    assert json.loads(other.stdout)["installDir"] == str(install_dir.resolve())

    # relative explicit paths are resolved before being stored
    monkeypatch.chdir(tmp_path)
    rel = _init_without_install_dir(
        cli, workspace, "--instance", "third", "--install-dir", install_dir.name, "--json"
    )
    assert json.loads(rel.stdout)["installDir"] == str(install_dir.resolve())


def test_up_uses_the_remembered_dir_not_the_working_directory(
    cli: Cli,
    docker: Docker,
    install_dir: Path,
    workspace: Path,
    live_api: LiveApi,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    init(cli, workspace, install_dir, "--web-port", str(live_api.port))
    hostile = tmp_path / "hostile"
    hostile.mkdir()
    (hostile / "compose.yaml").write_text("services: {evil: {image: x}}\n")
    monkeypatch.chdir(hostile)
    assert cli.run("instance", "up", "--json", "--no-color").exit_code == 0
    (call,) = docker.compose_calls("up")
    assert call["cwd"] == str(install_dir.resolve())
    assert str(hostile) not in " ".join(call["argv"])


def test_up_runs_a_fixed_argv_with_explicit_cwd_and_project_name(
    cli: Cli, docker: Docker, install_dir: Path, workspace: Path, live_api: LiveApi
) -> None:
    init(cli, workspace, install_dir, "--web-port", str(live_api.port))
    result = cli.run("instance", "up", "--json", "--no-color")
    assert result.exit_code == 0, (result.stdout, result.stderr)
    out = json.loads(result.stdout)
    assert out["health"]["ready"] is True and out["baseUrl"] == live_api.base_url
    (call,) = docker.compose_calls("up")
    argv, directory = call["argv"], cli.config / "instances" / "default"
    assert argv[:7] == [
        "compose",
        "--project-name",
        "latexws",
        "--project-directory",
        str(install_dir.resolve()),
        "--env-file",
        str(directory / "instance.env"),
    ]
    assert "-f" in argv and str(install_dir.resolve() / "compose.yaml") in argv
    assert argv[argv.index("up") :] == ["up", "-d", "--wait", "--wait-timeout", "300", "--build"]
    assert call["cwd"] == str(install_dir.resolve())
    assert call["env"]["WORKSPACE_DIR"] == str(workspace.resolve())
    assert call["env"]["WEB_PORT"] == str(live_api.port) and call["env"]["BOOTSTRAP_FILE"] is None
    assert "compose.dev.yaml" not in " ".join(argv)

    assert cli.run("instance", "up", "--dev", "--no-build", "--json").exit_code == 0
    argv = docker.compose_calls("up")[1]["argv"]
    assert "--build" not in argv and str(install_dir.resolve() / "compose.dev.yaml") in argv

    human = cli.run("instance", "up", "--no-color")
    assert f"open {live_api.base_url}" in human.stdout and "login" not in human.stdout


def test_up_failures(
    cli: Cli,
    docker: Docker,
    install_dir: Path,
    workspace: Path,
    live_api: LiveApi,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    uninitialised = cli.run("instance", "up")
    assert uninitialised.exit_code == 4 and "instance init" in uninitialised.stderr
    init(cli, workspace, install_dir, "--web-port", str(live_api.port))
    monkeypatch.setenv("FAKE_DOCKER_EXIT", "1")
    failed = cli.run("instance", "up")
    assert failed.exit_code == 8 and "docker compose up failed" in failed.stderr
    assert "fake docker output line" in failed.stderr  # compose output is relayed on stderr
    monkeypatch.delenv("FAKE_DOCKER_EXIT")
    workspace.rmdir()  # vanished mount: must not be recreated
    gone = cli.run("instance", "up")
    assert gone.exit_code == 4 and not workspace.exists()
    assert len(docker.compose_calls("up")) == 1


def test_down_asks_first_and_never_removes_volumes(
    cli: Cli, docker: Docker, install_dir: Path, workspace: Path
) -> None:
    init(cli, workspace, install_dir)
    declined = cli.run("instance", "down", input="n\n")
    assert declined.exit_code == 1 and not docker.compose_calls("down")
    unattended = cli.run("instance", "down")
    assert unattended.exit_code == 2 and not docker.compose_calls("down")
    ok = cli.run("instance", "down", input="y\n")
    assert ok.exit_code == 0 and "Volumes kept" in ok.stdout
    yes = cli.run("instance", "down", "--yes", "--json")
    assert json.loads(yes.stdout)["volumesDeleted"] is False
    for call in docker.compose_calls("down"):
        assert call["argv"][-1] == "down"
        assert "-v" not in call["argv"] and "--volumes" not in call["argv"]


def test_delete_volumes_needs_the_typed_project_name(
    cli: Cli, docker: Docker, install_dir: Path, workspace: Path
) -> None:
    init(cli, workspace, install_dir)
    for answer in ("yes\n", "y\n", "wrong\n", "\n", ""):
        r = cli.run("instance", "down", "--delete-volumes", "--yes", input=answer)
        assert r.exit_code in (1, 2), answer
    assert not docker.compose_calls("down")  # --yes does not replace the typed confirmation
    typed = cli.run("instance", "down", "--delete-volumes", input="latexws\n")
    assert typed.exit_code == 0 and "deleted its volumes" in typed.stdout
    (call,) = docker.compose_calls("down")
    assert call["argv"][-2:] == ["down", "-v"]
    assert "DELETE the Docker volumes" in typed.stderr


def test_named_instance_uses_its_own_compose_project(
    cli: Cli, docker: Docker, install_dir: Path, workspace: Path
) -> None:
    init(cli, workspace, install_dir, "--instance", "second")
    cli.run("instance", "down", "--instance", "second", "--yes")
    (call,) = docker.compose_calls("down")
    assert call["argv"][1:3] == ["--project-name", "latexws-second"]
    assert call["argv"][call["argv"].index("--env-file") + 1].endswith("second/instance.env")


def test_status_reports_containers_and_api(
    cli: Cli,
    docker: Docker,
    install_dir: Path,
    workspace: Path,
    live_api: LiveApi,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    init(cli, workspace, install_dir, "--web-port", str(live_api.port))
    ok = cli.run("instance", "status", "--json")
    assert ok.exit_code == 0, ok.stderr
    out = json.loads(ok.stdout)
    assert [s["name"] for s in out["services"]] == ["api", "web", "worker"]
    assert out["api"]["ready"] is True and out["api"]["version"] == "0.2.0"
    human = cli.run("instance", "status")
    assert "worker" in human.stdout and "ready" in human.stdout
    monkeypatch.setenv("FAKE_WORKER_STATE", "exited")
    assert cli.run("instance", "status").exit_code == 8  # a container is down
    monkeypatch.delenv("FAKE_WORKER_STATE")
    init(cli, workspace, install_dir, "--web-port", "1025")  # nothing listens
    dead = cli.run("instance", "status", "--json")
    assert dead.exit_code == 8 and json.loads(dead.stdout)["api"]["reachable"] is False


# -- backup / restore ------------------------------------------------------------------------


def test_backup_runs_the_api_backup_into_a_new_private_directory(
    cli: Cli, docker: Docker, install_dir: Path, workspace: Path, tmp_path: Path
) -> None:
    init(cli, workspace, install_dir)
    (workspace / "paper").mkdir()
    (workspace / "paper" / "main.tex").write_text("\\documentclass{article}")
    (workspace / "paper" / "link.tex").symlink_to("/etc/hosts")
    dest = tmp_path / "backups"
    dest.mkdir(mode=0o755)

    result = cli.run("instance", "backup", "--to", str(dest), "--json")
    assert result.exit_code == 0, result.stderr
    out = json.loads(result.stdout)
    target = Path(out["backupDir"])
    assert target.parent == dest.resolve() and target.name.startswith("default-")
    assert stat.S_IMODE(target.stat().st_mode) == 0o700
    assert stat.S_IMODE(dest.stat().st_mode) == 0o755  # an existing parent keeps its mode
    assert sorted(out["files"]) == ["latexws.sqlite", "manifest.json"]
    manifest = json.loads((target / "manifest.json").read_text())
    assert manifest["format"] == 1 and manifest["database"] == "latexws.sqlite"
    assert manifest["workspace"] is None and manifest["instance"] == "default"
    (call,) = docker.compose_calls("run")
    argv = call["argv"]
    assert argv[argv.index("run") :] == [
        "run", "--rm", "--no-deps", "-T", "-v", f"{target}:/backup",
        "api", "backup", "--output", "/backup/latexws.sqlite",
    ]  # fmt: skip
    assert argv[1:3] == ["--project-name", "latexws"]

    full = cli.run("instance", "backup", "--to", str(dest), "--include-workspace", "--json")
    assert full.exit_code == 0, full.stderr
    out = json.loads(full.stdout)
    target = Path(out["backupDir"])
    assert out["manifest"]["workspace"] == "workspace.tar.gz"
    assert out["manifest"]["workspaceFiles"] == 1
    import tarfile

    with tarfile.open(target / "workspace.tar.gz") as tar:
        members = {m.name: m for m in tar.getmembers()}
    assert set(members) == {"paper", "paper/main.tex", "paper/link.tex"}
    assert members["paper/link.tex"].issym()  # stored as a link, never followed


def test_backup_failure_leaves_nothing_behind(
    cli: Cli,
    docker: Docker,
    install_dir: Path,
    workspace: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    init(cli, workspace, install_dir)
    monkeypatch.setenv("FAKE_DOCKER_EXIT", "1")
    dest = tmp_path / "backups"
    failed = cli.run("instance", "backup", "--to", str(dest))
    assert failed.exit_code == 8 and "database backup failed" in failed.stderr
    assert list(dest.iterdir()) == []
    colon = tmp_path / "a:b"
    refused = cli.run("instance", "backup", "--to", str(colon))
    assert refused.exit_code == 2 and "':'" in refused.stderr


def _backup_dir(tmp_path: Path, *, archive: bool = False) -> Path:
    directory = tmp_path / "saved backup"
    directory.mkdir()
    (directory / "latexws.sqlite").write_bytes(b"SQLite format 3\0")
    if archive:
        (directory / "workspace.tar.gz").write_bytes(b"x")
    return directory


def test_restore_refuses_while_running_and_asks_first(
    cli: Cli,
    docker: Docker,
    install_dir: Path,
    workspace: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    init(cli, workspace, install_dir)
    missing = cli.run("instance", "restore", str(tmp_path), "--yes")
    assert missing.exit_code == 4 and "latexws.sqlite" in missing.stderr
    source = _backup_dir(tmp_path, archive=True)
    running = cli.run("instance", "restore", str(source), "--yes")
    assert running.exit_code == 5 and "instance down" in running.stderr
    assert not docker.compose_calls("run")

    monkeypatch.setenv("FAKE_PS_EMPTY", "1")
    declined = cli.run("instance", "restore", str(source), input="n\n")
    assert declined.exit_code == 1 and not docker.compose_calls("run")
    unattended = cli.run("instance", "restore", str(source))
    assert unattended.exit_code == 2 and not docker.compose_calls("run")

    ok = cli.run("instance", "restore", str(source), "--yes", "--no-color")
    assert ok.exit_code == 0, ok.stderr
    assert "instance up" in ok.stdout and "tar -xzf" in ok.stdout  # sources are never extracted
    (call,) = docker.compose_calls("run")
    argv = call["argv"]
    assert argv[argv.index("run") :] == [
        "run", "--rm", "--no-deps", "-T", "-v", f"{source.resolve()}:/backup:ro",
        "api", "restore", "--input", "/backup/latexws.sqlite",
    ]  # fmt: skip

    monkeypatch.setenv("FAKE_DOCKER_EXIT", "1")
    failed = cli.run("instance", "restore", str(source), "--yes")
    assert failed.exit_code == 1 and "was not replaced" in failed.stderr
