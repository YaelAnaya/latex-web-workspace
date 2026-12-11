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
        for k in ("WORKSPACE_DIR", "BOOTSTRAP_FILE", "WEB_PORT", "LATEXWS_TOKEN")
    }}}}) + "\\n")
if args[:2] == ["compose", "version"]:
    if os.environ.get("FAKE_DOCKER_NO_COMPOSE"):
        sys.exit(1)
    print("2.99.0")
    sys.exit(0)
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
    secret = directory / "bootstrap.secret"
    assert stat.S_IMODE(secret.stat().st_mode) == 0o600
    assert len(secret.read_text().strip()) >= 32 and secret.read_text().strip() not in result.stdout
    assert stat.S_IMODE((directory / "instance.env").stat().st_mode) == 0o600
    assert stat.S_IMODE(directory.stat().st_mode) == 0o700
    env = (directory / "instance.env").read_text()
    assert f"WORKSPACE_DIR='{workspace.resolve()}'" in env
    assert f"BOOTSTRAP_FILE='{secret}'" in env and "WEB_PORT='9191'" in env
    assert docker.compose_calls("version")  # compose availability verified
    repo = Path(__file__).resolve().parents[3]
    assert repo not in directory.parents  # configuration lives outside the repository
    profile = json.loads((cli.config / "config.json").read_text())["profiles"]["default"]
    assert profile["baseUrl"] == "http://127.0.0.1:9191" and profile["instance"] == "default"
    # re-running keeps the existing secret
    before = secret.read_text()
    again = json.loads(init(cli, workspace, install_dir, "--json").stdout)
    assert secret.read_text() == before and again["secretCreated"] is False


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
    assert call["env"]["WEB_PORT"] == str(live_api.port) and call["env"]["LATEXWS_TOKEN"] is None
    assert "compose.dev.yaml" not in " ".join(argv)

    assert cli.run("instance", "up", "--dev", "--no-build", "--json").exit_code == 0
    argv = docker.compose_calls("up")[1]["argv"]
    assert "--build" not in argv and str(install_dir.resolve() / "compose.dev.yaml") in argv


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
