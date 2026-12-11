"""build, pdf and diagnostics commands: scripted worker for every outcome, real TeX for two."""

from __future__ import annotations

import json
import shutil
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from cli_support import FIXTURES, HAVE_TEX, AutoWorker, Cli, LiveApi, copy_fixture

Workers = Callable[..., AutoWorker]
UUID_RE = r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"


def test_build_start_is_asynchronous_and_status_follows(
    logged_in: Cli, project: dict[str, Any], auto_worker: Workers
) -> None:
    auto_worker("succeeded", delay=0.5)
    started = logged_in.json("build", "start", "-p", "paper")
    assert started["status"] in ("queued", "preparing", "running") and started["trigger"] == "cli"
    status = logged_in.json("build", "status", "-p", "paper", "--build", started["id"])
    assert status["id"] == started["id"]
    waited = logged_in.json("build", "status", "-p", "paper", "--wait")  # default: latest build
    assert waited["status"] == "succeeded" and waited["artifactId"]
    listed = logged_in.json("build", "list", "-p", "paper")
    assert [b["id"] for b in listed["items"]] == [started["id"]]
    assert listed["worker"]["available"] is True


def test_build_wait_success_exit_0_then_pdf_download(
    logged_in: Cli, project: dict[str, Any], auto_worker: Workers, tmp_path: Path
) -> None:
    auto_worker("succeeded")
    result = logged_in.run("build", "start", "-p", "paper", "--wait", "--json")
    assert result.exit_code == 0, result.stderr
    build = json.loads(result.stdout)  # exactly one JSON object on stdout
    assert build["status"] == "succeeded" and build["artifactId"]

    target = tmp_path / "out dir ü"
    target.mkdir()
    out = logged_in.json("pdf", "download", "-p", "paper", "--output", str(target / "thesis.pdf"))
    pdf = Path(out["path"])
    assert pdf.read_bytes().startswith(b"%PDF-") and out["bytes"] == pdf.stat().st_size
    assert out["artifactId"] == build["artifactId"] and out["stale"] is False

    again = logged_in.run("pdf", "download", "-p", "paper", "--output", str(pdf))
    assert again.exit_code == 5 and "--force" in again.stderr
    before = pdf.read_bytes()
    pdf.write_bytes(b"mine")
    assert logged_in.run("pdf", "download", "-p", "paper", "-o", str(pdf)).exit_code == 5
    assert pdf.read_bytes() == b"mine"  # untouched
    forced = logged_in.run("pdf", "download", "-p", "paper", "-o", str(pdf), "--force")
    assert forced.exit_code == 0 and pdf.read_bytes() == before
    into_dir = logged_in.json("pdf", "download", "-p", "paper", "-o", str(target))
    assert Path(into_dir["path"]) == target / "paper.pdf"
    assert not list(target.glob(".*.part"))
    nodir = logged_in.run("pdf", "download", "-p", "paper", "-o", str(tmp_path / "no" / "x.pdf"))
    assert nodir.exit_code == 2


def test_build_wait_failure_exit_6_with_json_and_diagnostics(
    logged_in: Cli, project: dict[str, Any], auto_worker: Workers
) -> None:
    auto_worker("failed")
    result = logged_in.run("build", "start", "-p", "paper", "--wait", "--json")
    assert result.exit_code == 6, (result.stdout, result.stderr)
    build = json.loads(result.stdout)
    assert build["status"] == "failed" and build["errorCode"] == "BUILD_FAILED"
    human = logged_in.run("build", "status", "-p", "paper", "--wait")
    assert human.exit_code == 6
    assert "Undefined control sequence" in human.stderr and "main.tex:5" in human.stderr
    diag = logged_in.json("diagnostics", "list", "-p", "paper")
    assert diag["items"][0]["severity"] == "error" and diag["items"][0]["path"] == "main.tex"
    table = logged_in.run("diagnostics", "list", "-p", "paper")
    assert "main.tex:5" in table.stdout and "Undefined control sequence" in table.stdout
    assert logged_in.run("diagnostics", "list", "-p", "paper").exit_code == 0
    assert logged_in.run("diagnostics", "list", "-p", "paper", "--fail-on-error").exit_code == 6
    assert (
        logged_in.run(
            "diagnostics", "list", "-p", "paper", "--severity", "warning", "--fail-on-error"
        ).exit_code
        == 0
    )
    # the failed build has no PDF to download
    assert logged_in.run("pdf", "download", "-p", "paper").exit_code == 4


def test_wait_timeout_is_exit_7_and_leaves_the_build_running(
    logged_in: Cli, project: dict[str, Any], auto_worker: Workers
) -> None:
    auto_worker("hang")
    result = logged_in.run("build", "start", "-p", "paper", "--wait", "--timeout", "1", "--json")
    assert result.exit_code == 7, result.stderr
    assert "timeout" in result.stderr
    build = json.loads(result.stdout)  # state at the time of giving up
    assert build["status"] in ("queued", "preparing", "running")
    still = logged_in.json("build", "status", "-p", "paper", "--build", build["id"])
    assert still["status"] in ("queued", "preparing", "running")  # not canceled by the timeout


def test_cancel_a_running_build_is_exit_7_for_wait(
    logged_in: Cli, project: dict[str, Any], auto_worker: Workers
) -> None:
    auto_worker("hang")
    build = logged_in.json("build", "start", "-p", "paper")
    time.sleep(0.5)
    canceled = logged_in.json("build", "cancel", "-p", "paper", "--build", build["id"])
    assert canceled["status"] in ("canceling", "canceled")
    waited = logged_in.run(
        "build",
        "status",
        "-p",
        "paper",
        "--build",
        build["id"],
        "--wait",
        "--timeout",
        "20",
        "--json",
    )
    assert waited.exit_code == 7, waited.stderr
    assert json.loads(waited.stdout)["status"] == "canceled"


def interrupt_after(monkeypatch: pytest.MonkeyPatch, seconds: float) -> Callable[[], None]:
    """Simulate Ctrl+C: the first sleep of the wait loop after ``seconds`` raises.

    Returns a function that restores the real ``time.sleep`` (``monkeypatch.undo()`` would
    also undo the isolated HOME/XDG environment of the ``cli`` fixture).
    """
    import latexws_client.client as client_module

    start = time.monotonic()
    real = time.sleep

    def sleeper(delay: float) -> None:
        if time.monotonic() - start >= seconds:
            raise KeyboardInterrupt
        real(min(delay, 0.05))

    monkeypatch.setattr(client_module.time, "sleep", sleeper)
    return lambda: monkeypatch.setattr(client_module.time, "sleep", real)


def build_state(cli: Cli, build_id: str) -> str:
    return cli.json("build", "status", "-p", "paper", "--build", build_id)["status"]


def test_ctrl_c_leaves_the_job_running_by_default(
    logged_in: Cli, project: dict[str, Any], auto_worker: Workers, monkeypatch: pytest.MonkeyPatch
) -> None:
    auto_worker("hang")
    restore = interrupt_after(monkeypatch, 0.4)
    result = logged_in.run("build", "start", "-p", "paper", "--wait", "--json")
    assert result.exit_code == 7
    assert "keeps running" in result.stderr
    build = json.loads(result.stdout)
    restore()
    assert build_state(logged_in, build["id"]) in ("queued", "preparing", "running")


def test_cancel_on_interrupt_cancels_the_job(
    logged_in: Cli, project: dict[str, Any], auto_worker: Workers, monkeypatch: pytest.MonkeyPatch
) -> None:
    auto_worker("hang")
    restore = interrupt_after(monkeypatch, 0.4)
    result = logged_in.run(
        "build", "start", "-p", "paper", "--wait", "--cancel-on-interrupt", "--json"
    )
    assert result.exit_code == 7 and "cancel requested" in result.stderr
    build = json.loads(result.stdout)
    restore()
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline and build_state(logged_in, build["id"]) != "canceled":
        time.sleep(0.1)
    assert build_state(logged_in, build["id"]) == "canceled"


def test_dirty_editor_blocks_build_until_saved_only(
    logged_in: Cli, project: dict[str, Any], auto_worker: Workers, live_api: LiveApi
) -> None:
    import httpx

    token = (logged_in.config / "credentials" / "default.token").read_text().strip()
    code = logged_in.json("login", "--browser")["code"]
    session = httpx.Client(
        base_url=live_api.base_url + "/api/v1", headers={"Origin": live_api.base_url}
    )
    csrf = session.post("/auth/session", json={"code": code}).json()["csrfToken"]
    lease = session.post(
        f"/projects/{project['id']}/lease",
        json={"dirtyPaths": ["main.tex"]},
        headers={"X-CSRF-Token": csrf},
    )
    assert lease.status_code == 200, lease.text
    auto_worker("succeeded")
    blocked = logged_in.run("build", "start", "-p", "paper", "--json")
    assert (
        blocked.exit_code == 5 and json.loads(blocked.stderr)["error"]["code"] == "DIRTY_DOCUMENT"
    )
    ok = logged_in.json("build", "start", "-p", "paper", "--saved-only")
    assert ok["sourceLabel"] == "stale"
    assert token not in blocked.stderr


def test_engine_and_untrusted_project(
    logged_in: Cli, live_api: LiveApi, auto_worker: Workers
) -> None:
    logged_in.json("project", "create", "--name", "u", "--path", "u")
    refused = logged_in.run("build", "start", "-p", "u")
    assert refused.exit_code in (3, 5), refused.stderr  # untrusted: the API refuses
    logged_in.run("project", "trust", "-p", "u", "--yes")
    auto_worker("succeeded")
    started = logged_in.json("build", "start", "-p", "u", "--engine", "xelatex")
    assert started["engine"] == "xelatex"
    bad = logged_in.run("build", "start", "-p", "u", "--engine", "bash")
    assert bad.exit_code == 2


def test_logs_one_shot_and_follow_ndjson(
    logged_in: Cli, project: dict[str, Any], auto_worker: Workers
) -> None:
    auto_worker("succeeded")
    build = logged_in.json("build", "start", "-p", "paper", "--wait")  # human result via --json
    chunk = logged_in.json("build", "logs", "-p", "paper", "--build", build["id"])
    assert chunk["eof"] is True and "pdfTeX" in chunk["text"]
    raw = logged_in.run("build", "logs", "-p", "paper")
    assert raw.exit_code == 0 and "Output written" in raw.stdout

    followed = logged_in.run("build", "logs", "-p", "paper", "--follow", "--json")
    assert followed.exit_code == 0, followed.stderr
    lines = [json.loads(line) for line in followed.stdout.splitlines()]
    assert {line["type"] for line in lines} == {"build", "log"}
    assert lines[-1]["type"] in ("build", "log")
    assert any(line["type"] == "build" and line["build"]["status"] == "succeeded" for line in lines)
    assert "".join(line["chunk"]["text"] for line in lines if line["type"] == "log").startswith(
        "This is"
    )

    text = logged_in.run("build", "logs", "-p", "paper", "--follow")
    assert text.exit_code == 0 and "Output written" in text.stdout


def test_start_follow_streams_logs_to_stderr_and_result_to_stdout(
    logged_in: Cli, project: dict[str, Any], auto_worker: Workers
) -> None:
    auto_worker("succeeded")
    result = logged_in.run("build", "start", "-p", "paper", "--follow")
    assert result.exit_code == 0, result.stderr
    assert "Output written" in result.stderr and "Output written" not in result.stdout
    assert "succeeded" in result.stdout
    nd = logged_in.run("build", "start", "-p", "paper", "--follow", "--json")
    events = [json.loads(line) for line in nd.stdout.splitlines()]
    assert nd.exit_code == 0 and events[-1] == {"type": "build", "build": events[-1]["build"]}
    assert events[-1]["build"]["status"] == "succeeded"


def test_failed_follow_is_exit_6(
    logged_in: Cli, project: dict[str, Any], auto_worker: Workers
) -> None:
    auto_worker("failed")
    result = logged_in.run("build", "start", "-p", "paper", "--follow", "--quiet")
    assert result.exit_code == 6
    assert "[failed]" not in result.stderr  # --quiet hides progress; the exit code says it all


def test_builds_of_unknown_things(logged_in: Cli, project: dict[str, Any]) -> None:
    assert logged_in.run("build", "status", "-p", "paper").exit_code == 4  # no builds yet
    assert logged_in.run("build", "logs", "-p", "paper").exit_code == 4
    bad_id = logged_in.run("build", "status", "-p", "paper", "--build", "not-a-uuid")
    assert bad_id.exit_code == 2  # the API validates the id: 422
    gone = "00000000-0000-4000-8000-000000000000"
    assert logged_in.run("build", "status", "-p", "paper", "--build", gone).exit_code == 4
    assert logged_in.run("pdf", "download", "-p", "paper").exit_code == 4


# -- real TeX Live -----------------------------------------------------------------------------

needs_tex = pytest.mark.skipif(not HAVE_TEX, reason="latexmk/synctex not found")


@needs_tex
def test_thesis_fixture_build_wait_and_pdf_download(
    logged_in: Cli, live_api: LiveApi, real_worker: Any, tmp_path: Path
) -> None:
    copy_fixture(live_api, "thesis")
    created = logged_in.json("project", "create", "--path", "thesis", "--register")
    logged_in.run("project", "trust", "-p", created["id"], "--yes")
    result = logged_in.run("build", "start", "-p", "thesis", "--wait", "--timeout", "240", "--json")
    assert result.exit_code == 0, (result.stdout, result.stderr)
    build = json.loads(result.stdout)
    assert build["status"] == "succeeded" and build["artifactId"]
    out = logged_in.json(
        "pdf", "download", "-p", "thesis", "--output", str(tmp_path / "thesis.pdf")
    )
    data = (tmp_path / "thesis.pdf").read_bytes()
    assert data.startswith(b"%PDF-") and out["bytes"] == len(data) > 10_000
    log = logged_in.run("build", "logs", "-p", "thesis", "--build", build["id"])
    assert log.exit_code == 0 and log.stdout.strip()


@needs_tex
def test_broken_fixture_build_fails_with_exit_6_and_diagnostics(
    logged_in: Cli, live_api: LiveApi, real_worker: Any
) -> None:
    root = live_api.workspace / "broken"
    root.mkdir()
    shutil.copy(FIXTURES / "broken" / "main.tex", root / "main.tex")
    created = logged_in.json("project", "create", "--path", "broken", "--register")
    logged_in.run("project", "trust", "-p", created["id"], "--yes")
    result = logged_in.run("build", "start", "-p", "broken", "--wait", "--timeout", "240", "--json")
    assert result.exit_code == 6, (result.stdout, result.stderr)
    assert json.loads(result.stdout)["status"] == "failed"
    diags = logged_in.json("diagnostics", "list", "-p", "broken", "--severity", "error")
    assert any(d["path"] == "main.tex" for d in diags["items"])
    assert logged_in.run("pdf", "download", "-p", "broken").exit_code == 4


def test_two_real_processes_wait_on_the_same_build(
    logged_in: Cli, project: dict[str, Any], auto_worker: Workers
) -> None:
    """Separate OS processes (not CliRunner): same terminal result, exit codes cross the
    process boundary, stdout holds one JSON object and nothing else."""
    import os
    import subprocess
    import sys

    auto_worker("succeeded", delay=0.6)
    build = logged_in.json("build", "start", "-p", "paper")
    argv = [
        sys.executable,
        "-m",
        "latex_cli",
        "build",
        "status",
        "-p",
        "paper",
        "--build",
        build["id"],
        "--wait",
        "--json",
    ]
    procs = [
        subprocess.Popen(  # noqa: S603
            argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=os.environ.copy()
        )
        for _ in range(2)
    ]
    for proc in procs:
        out, _err = proc.communicate(timeout=60)
        assert proc.returncode == 0
        assert json.loads(out)["status"] == "succeeded"
    missing = subprocess.run(  # noqa: S603
        [sys.executable, "-m", "latex_cli", "project", "info", "-p", "ghost", "--json"],
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
        env=os.environ.copy(),
    )
    assert missing.returncode == 4 and missing.stdout == ""
    assert json.loads(missing.stderr)["exitCode"] == 4
