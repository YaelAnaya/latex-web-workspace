#!/usr/bin/env python3
"""Development launcher: API + build worker (+ optional Vite) sharing one ``.data`` spool.

Usage::

    python3 scripts/dev.py            # API on 127.0.0.1:8000 and the worker
    python3 scripts/dev.py --web      # ... plus the Vite dev server on 127.0.0.1:5173
    python3 scripts/dev.py --no-login # do not bootstrap / print a browser login code
    python3 scripts/dev.py --workspace ~/latex-projects   # projects outside this repository

Everything lives under ``<repo>/.data`` (gitignored): workspace, state, artifacts, the
spool (requests/results) and the worker scratch (jobs). Put LaTeX projects under
``.data/workspace/<name>`` and register them from the UI or the API. ``--workspace PATH``
moves only the projects directory (state, spool and secrets stay in ``.data``).

``.data/workspace`` is inside this repository's own Git work tree, and the API refuses
``git init`` inside another repository by design; use ``--workspace`` with a directory outside
any Git repository to try the Git features in development.

While running, press Enter to print a fresh one-time browser login code. Ctrl+C stops every
child process (SIGTERM to each process group, SIGKILL after a grace period).
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import signal
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
DATA = REPO / ".data"
API = "http://127.0.0.1:8000/api/v1"
COLORS = {"api": "\033[36m", "worker": "\033[35m", "web": "\033[32m"}
RESET = "\033[0m"


def enclosing_git_root(path: Path) -> Path | None:
    """The nearest ancestor of ``path`` (itself included) that holds a ``.git`` entry."""
    for candidate in (path, *path.parents):
        if (candidate / ".git").exists():
            return candidate
    return None


def spool_env(workspace: Path = DATA / "workspace") -> dict[str, str]:
    env = dict(os.environ)
    env.update(
        {
            "LATEXWS_DEV_MODE": "true",
            "LATEXWS_WORKSPACE_DIR": str(workspace),
            "LATEXWS_STATE_DIR": str(DATA / "state"),
            "LATEXWS_ARTIFACTS_DIR": str(DATA / "artifacts"),
            "LATEXWS_REQUESTS_DIR": str(DATA / "requests"),
            "LATEXWS_RESULTS_DIR": str(DATA / "results"),
            "LATEXWS_JOBS_DIR": str(DATA / "jobs"),
            "LATEXWS_BOOTSTRAP_FILE": str(DATA / "secrets" / "bootstrap.secret"),
            "PYTHONUNBUFFERED": "1",
        }
    )
    texlab = DATA / "bin" / "texlab"  # scripts/fetch-texlab.sh
    if "LATEXWS_TEXLAB_PATH" not in env and texlab.is_file():
        env["LATEXWS_TEXLAB_PATH"] = str(texlab)
    tex_bin = Path("/Library/TeX/texbin")
    if "LATEXWS_TEX_BIN_DIR" not in env and not shutil.which("latexmk") and tex_bin.is_dir():
        env["LATEXWS_TEX_BIN_DIR"] = str(tex_bin)
    return env


class Child:
    def __init__(self, name: str, argv: list[str], env: dict[str, str]) -> None:
        self.name = name
        self.proc = subprocess.Popen(  # noqa: S603 - fixed argv, no shell
            argv,
            cwd=REPO,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        threading.Thread(target=self._pump, daemon=True).start()

    def _pump(self) -> None:
        color = COLORS.get(self.name, "") if sys.stdout.isatty() else ""
        reset = RESET if color else ""
        assert self.proc.stdout is not None
        for raw in self.proc.stdout:
            line = raw.decode("utf-8", "replace").rstrip()
            print(f"{color}[{self.name:6}]{reset} {line}", flush=True)

    def signal(self, sig: int) -> None:
        if self.proc.poll() is None:
            try:
                os.killpg(self.proc.pid, sig)
            except ProcessLookupError:
                pass


def wait_healthy(timeout: float = 60.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(f"{API}/health", timeout=2) as resp:  # noqa: S310
                if resp.status == 200:
                    return True
        except (urllib.error.URLError, OSError):
            pass
        time.sleep(0.5)
    return False


def post(path: str, body: dict, token: str | None = None) -> dict:
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(  # noqa: S310 - fixed loopback URL
        f"{API}{path}", data=json.dumps(body).encode(), headers=headers, method="POST"
    )
    with urllib.request.urlopen(request, timeout=10) as resp:  # noqa: S310
        return json.loads(resp.read())


def bootstrap_token() -> str | None:
    secret_file = DATA / "secrets" / "bootstrap.secret"
    try:
        secret = secret_file.read_text().strip()
        return post("/auth/bootstrap", {"secret": secret, "label": "dev launcher"})["token"]
    except (OSError, urllib.error.URLError, KeyError, ValueError) as exc:
        print(f"[dev] bootstrap failed: {exc}", flush=True)
        return None


def print_login(token: str, web: bool) -> None:
    try:
        code = post("/auth/browser-codes", {"ttlSeconds": 60}, token)["code"]
    except (urllib.error.URLError, KeyError, ValueError) as exc:
        print(f"[dev] could not create a login code: {exc}", flush=True)
        return
    where = "http://127.0.0.1:5173/login" if web else "the web UI /login page"
    print(
        f"\n[dev] One-time browser login code (60 s): {code}\n"
        f"[dev] Open {where} and paste it. Press Enter for a new code.\n",
        flush=True,
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawTextHelpFormatter
    )
    parser.add_argument("--web", action="store_true", help="also start Vite (pnpm, port 5173)")
    parser.add_argument("--no-worker", action="store_true", help="do not start the build worker")
    parser.add_argument("--no-login", action="store_true", help="skip bootstrap/login code")
    parser.add_argument(
        "--workspace",
        type=Path,
        default=DATA / "workspace",
        metavar="PATH",
        help="directory that holds the LaTeX projects (default: <repo>/.data/workspace)",
    )
    args = parser.parse_args(argv)
    workspace = args.workspace.expanduser().resolve()

    if shutil.which("uv") is None:
        print("uv is required (https://docs.astral.sh/uv/)", file=sys.stderr)
        return 2
    env = spool_env(workspace)
    workspace.mkdir(parents=True, exist_ok=True)
    git_root = enclosing_git_root(workspace)
    if git_root is not None:
        print(
            f"[dev] warning: workspace {workspace} is inside the Git repository {git_root}; "
            "`git init` is refused there by design (use --workspace PATH outside any repository)",
            flush=True,
        )
    children: list[Child] = [Child("api", ["uv", "run", "latexws-api", "serve"], env)]
    if not wait_healthy():
        print("[dev] the API did not become healthy; stopping", flush=True)
        children[0].signal(signal.SIGTERM)
        return 1
    if not args.no_worker:
        if not (shutil.which("latexmk") or env.get("LATEXWS_TEX_BIN_DIR")):
            print("[dev] warning: latexmk not found; builds will fail with TOOLCHAIN_MISSING")
        children.append(Child("worker", ["uv", "run", "latexws-worker", "run"], env))
    if args.web:
        if shutil.which("pnpm") is None:
            print("[dev] pnpm not found; skipping the web dev server", flush=True)
        else:
            children.append(Child("web", ["pnpm", "--filter", "@latexws/web", "dev"], env))

    print(
        f"\n[dev] API      http://127.0.0.1:8000/api/v1 (docs: /api/v1/docs)\n"
        f"[dev] data     {DATA}\n"
        f"[dev] projects put them under {workspace}\n"
        f"[dev] secret   {DATA / 'secrets' / 'bootstrap.secret'} "
        f'(POST /api/v1/auth/bootstrap {{"secret": ...}} -> admin CLI token)\n',
        flush=True,
    )
    token = None if args.no_login else bootstrap_token()
    if token:
        print_login(token, args.web)

    stop = threading.Event()

    def on_signal(_sig: int, _frame: object) -> None:
        stop.set()

    signal.signal(signal.SIGINT, on_signal)
    signal.signal(signal.SIGTERM, on_signal)

    if token and sys.stdin.isatty():

        def read_enter() -> None:
            for _line in sys.stdin:
                if stop.is_set():
                    return
                print_login(token, args.web)

        threading.Thread(target=read_enter, daemon=True).start()

    try:
        while not stop.is_set():
            for child in children:
                code = child.proc.poll()
                if code is not None:
                    print(f"[dev] {child.name} exited with {code}; stopping", flush=True)
                    stop.set()
                    break
            stop.wait(0.5)
    finally:
        for child in children:
            child.signal(signal.SIGTERM)
        deadline = time.monotonic() + 8
        for child in children:
            remaining = max(0.1, deadline - time.monotonic())
            try:
                child.proc.wait(remaining)
            except subprocess.TimeoutExpired:
                child.signal(signal.SIGKILL)
        print("[dev] stopped", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
