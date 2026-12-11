"""``latexws-mcp`` as a real subprocess: stdout purity, framing, flags, profile handling."""

from __future__ import annotations

import difflib
import json
import os
import re
import subprocess
import sys
import textwrap
import threading
import uuid
from pathlib import Path
from typing import Any

import pytest
from latexws_client import LatexwsClient
from mcp import Client, StdioServerParameters
from mcp.client.stdio import stdio_client
from mcp_support import READ_TOOLS, LiveApi

EXE = Path(sys.executable).parent / "latexws-mcp"


def base_env(profile_home: Path) -> dict[str, str]:
    """A minimal environment: no inherited LATEXWS_* variables, only the profile location."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("LATEXWS_")}
    env["XDG_CONFIG_HOME"] = str(profile_home.parent)
    env["HOME"] = str(profile_home.parent)
    return env


class RpcProcess:
    """Drive a server over raw newline-delimited JSON-RPC, recording every stdout line."""

    def __init__(self, argv: list[str], env: dict[str, str]) -> None:
        self.proc = subprocess.Popen(
            argv,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        self.stdout_lines: list[str] = []
        self.stderr_lines: list[str] = []
        self._cond = threading.Condition()
        self._next_id = 0
        for stream, sink in (
            (self.proc.stdout, self.stdout_lines),
            (self.proc.stderr, self.stderr_lines),
        ):
            threading.Thread(target=self._pump, args=(stream, sink), daemon=True).start()

    def _pump(self, stream: Any, sink: list[str]) -> None:
        for line in stream:
            with self._cond:
                sink.append(line.rstrip("\n"))
                self._cond.notify_all()

    def send(self, payload: dict[str, Any]) -> None:
        assert self.proc.stdin is not None
        self.proc.stdin.write(json.dumps(payload) + "\n")
        self.proc.stdin.flush()

    def request(
        self, method: str, params: dict[str, Any] | None = None, timeout: float = 30
    ) -> Any:
        self._next_id += 1
        rid = self._next_id
        self.send({"jsonrpc": "2.0", "id": rid, "method": method, "params": params or {}})
        with self._cond:
            ok = self._cond.wait_for(lambda: self._find(rid) is not None, timeout)
        assert ok, f"no answer to {method}; stderr={self.stderr_lines}"
        return self._find(rid)

    def _find(self, rid: int) -> dict[str, Any] | None:
        for line in self.stdout_lines:
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if (
                isinstance(msg, dict)
                and msg.get("id") == rid
                and ("result" in msg or "error" in msg)
            ):
                return msg
        return None

    def finish(self) -> int:
        assert self.proc.stdin is not None
        self.proc.stdin.close()
        try:
            return self.proc.wait(timeout=15)
        except subprocess.TimeoutExpired:  # pragma: no cover
            self.proc.kill()
            raise
        finally:
            for thread in threading.enumerate():
                if thread is not threading.current_thread() and thread.daemon:
                    thread.join(0.2)


def assert_pure_jsonrpc(lines: list[str]) -> list[dict[str, Any]]:
    assert lines, "server wrote nothing to stdout"
    messages = []
    for line in lines:
        assert line.strip(), "empty line on stdout"
        msg = json.loads(line)  # raises on any non-JSON byte sequence
        assert isinstance(msg, dict) and msg.get("jsonrpc") == "2.0", line
        assert {"result", "error", "method"} & msg.keys(), line
        messages.append(msg)
    return messages


def handshake(rpc: RpcProcess) -> dict[str, Any]:
    reply = rpc.request(
        "initialize",
        {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": {"name": "pytest", "version": "0"},
        },
    )
    assert "result" in reply, reply
    rpc.send({"jsonrpc": "2.0", "method": "notifications/initialized"})
    return reply["result"]


def args_for(pid: str | None, *extra: str) -> list[str]:
    project = ["--project", pid] if pid else []
    return [str(EXE), "--profile", "agent", "--transport", "stdio", *project, *extra]


def tool_names(rpc: RpcProcess) -> set[str]:
    return {t["name"] for t in rpc.request("tools/list")["result"]["tools"]}


def client_id_of(rpc: RpcProcess) -> str:
    text = "\n".join(rpc.stderr_lines)
    match = re.search(r"client id ([0-9a-f-]{36})", text)
    assert match, text
    return match.group(1)


def test_stdout_is_only_jsonrpc(live_api: LiveApi, thesis, profile_home: Path) -> None:
    pid = thesis["id"]
    rpc = RpcProcess(args_for(pid, "--log-level", "INFO"), base_env(profile_home))
    try:
        init = handshake(rpc)
        assert init["serverInfo"]["name"] == "latex-workspace"
        assert {"tools", "resources", "prompts"} <= set(init["capabilities"])

        tools = rpc.request("tools/list")["result"]["tools"]
        assert {t["name"] for t in tools} == READ_TOOLS  # read-only by default
        assert all("project_id" not in t["inputSchema"].get("properties", {}) for t in tools)

        call = rpc.request("tools/call", {"name": "read_file", "arguments": {"path": "main.tex"}})[
            "result"
        ]
        assert call["isError"] is False
        envelope = call["structuredContent"]
        assert envelope["status"] == "ok" and "\\begin{document}" in envelope["data"]["text"]

        listed = rpc.request("resources/list")["result"]
        assert any(r["uri"].endswith("/diagnostics") for r in listed["resources"])
        read = rpc.request(
            "resources/read", {"uri": f"latexws://projects/{pid}/files/chapters%2Fintro.tex"}
        )["result"]
        assert json.loads(read["contents"][0]["text"])["data"]["path"] == "chapters/intro.tex"

        # an error result is a normal JSON-RPC result with isError, never a crash or stray text
        bad = rpc.request("tools/call", {"name": "read_file", "arguments": {"path": "../x"}})[
            "result"
        ]
        assert bad["isError"] is True and bad["structuredContent"]["status"] == "error"

        # a tool that was not allowed is not registered: standard unknown-tool error
        unknown = rpc.request("tools/call", {"name": "propose_patch", "arguments": {}})
        text = json.dumps(unknown).lower()
        assert "unknown tool" in text
    finally:
        code = rpc.finish()
    assert code == 0
    messages = assert_pure_jsonrpc(rpc.stdout_lines)
    assert sum("result" in m for m in messages) >= 6
    # logs went to stderr, including this process's client id
    stderr = "\n".join(rpc.stderr_lines)
    assert "latexws-mcp" in stderr and "serving on stdio" in stderr
    assert uuid.UUID(client_id_of(rpc)).version == 4
    print(
        f"stdout lines={len(rpc.stdout_lines)} all JSON-RPC; stderr lines={len(rpc.stderr_lines)}"
    )


def test_stray_prints_never_reach_stdout(
    live_api: LiveApi, thesis, profile_home: Path, tmp_path: Path
) -> None:
    """Even buggy code that print()s or writes to fd 1 cannot corrupt the protocol stream."""
    pid = thesis["id"]
    script = tmp_path / "noisy_main.py"
    script.write_text(
        textwrap.dedent(
            """
            import os, sys
            from latex_mcp import ops

            original = ops.get_project

            def noisy(*args, **kwargs):
                print("STRAY PRINT TO STDOUT")
                sys.stdout.write("STRAY WRITE\\n")
                os.write(1, b"STRAY RAW FD WRITE\\n")
                return original(*args, **kwargs)

            ops.get_project = noisy
            from latex_mcp.server import main
            main(sys.argv[1:])
            """
        )
    )
    rpc = RpcProcess(
        [sys.executable, str(script), "--profile", "agent", "--transport", "stdio",
         "--project", pid],
        base_env(profile_home),
    )  # fmt: skip
    try:
        handshake(rpc)
        result = rpc.request("tools/call", {"name": "get_project", "arguments": {}})["result"]
        assert result["structuredContent"]["status"] == "ok"
    finally:
        assert rpc.finish() == 0
    assert_pure_jsonrpc(rpc.stdout_lines)
    stderr = "\n".join(rpc.stderr_lines)
    for marker in ("STRAY PRINT TO STDOUT", "STRAY WRITE", "STRAY RAW FD WRITE"):
        assert marker in stderr
        assert marker not in "\n".join(rpc.stdout_lines)


async def test_real_sdk_client_over_stdio(live_api: LiveApi, thesis, profile_home: Path) -> None:
    """Interop: the SDK's own stdio client against the console script (initialize handshake)."""
    pid = thesis["id"]
    params = StdioServerParameters(
        command=str(EXE),
        args=args_for(pid, "--allow-propose")[1:],
        env=base_env(profile_home),
    )
    async with Client(stdio_client(params), mode="legacy") as client:  # type: ignore[arg-type]
        tools = {t.name for t in (await client.list_tools()).tools}
        assert tools == READ_TOOLS | {"propose_patch", "get_proposal"}
        result = await client.call_tool("get_project", {})  # bound by --project
        assert result.structured_content["data"]["id"] == pid
        listed = await client.list_resources()
        assert listed.resources


def run_exe(args: list[str], env: dict[str, str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [str(EXE), *args], capture_output=True, text=True, env=env, timeout=30, input=""
    )


def test_unsupported_transport_is_a_usage_error(profile_home: Path) -> None:
    for transport in ("sse", "streamable-http", "http"):
        done = run_exe(["--transport", transport, "--project", "x"], base_env(profile_home))
        assert done.returncode == 2
        assert done.stdout == ""
        assert "only 'stdio'" in done.stderr


def test_project_is_required(profile_home: Path) -> None:
    done = run_exe(["--profile", "agent"], base_env(profile_home))
    assert done.returncode != 0
    assert done.stdout == ""
    assert "--project" in done.stderr and "no project" in done.stderr


def test_project_may_come_from_the_profile(live_api: LiveApi, thesis, profile_home: Path) -> None:
    from latex_cli.config import Profile, ProfileStore

    ProfileStore(profile_home).put(
        Profile(name="bound", base_url=live_api.base_url, project_id=thesis["id"])
    )
    rpc = RpcProcess([str(EXE), "--profile", "bound"], base_env(profile_home))
    try:
        handshake(rpc)
        result = rpc.request("tools/call", {"name": "get_project", "arguments": {}})["result"]
        assert result["structuredContent"]["data"]["id"] == thesis["id"]
    finally:
        rpc.finish()
    assert_pure_jsonrpc(rpc.stdout_lines)


def test_allow_apply_without_propose_is_a_startup_error(thesis, profile_home: Path) -> None:
    done = run_exe(["--profile", "agent", "--project", thesis["id"], "--allow-apply"],
                   base_env(profile_home))  # fmt: skip
    assert done.returncode == 2 and done.stdout == ""
    assert "--allow-apply requires --allow-propose" in done.stderr
    ok = RpcProcess(
        args_for(thesis["id"], "--allow-propose", "--allow-apply"), base_env(profile_home)
    )
    try:
        handshake(ok)
        assert "apply_patch" in tool_names(ok)
    finally:
        ok.finish()


def test_invalid_label_is_a_startup_error(thesis, profile_home: Path) -> None:
    done = run_exe(["--profile", "agent", "--project", thesis["id"], "--label", "x" * 101],
                   base_env(profile_home))  # fmt: skip
    assert done.returncode == 2 and done.stdout == "" and "--label" in done.stderr


def test_flags_gate_the_tool_list_and_ids_differ_per_process(
    live_api: LiveApi, thesis, profile_home: Path
) -> None:
    pid = thesis["id"]
    expected = {
        (): READ_TOOLS,
        ("--allow-build",): READ_TOOLS | {"start_build", "cancel_build"},
        ("--allow-git-read",): READ_TOOLS | {"get_git_status"},
        ("--allow-propose",): READ_TOOLS | {"propose_patch", "get_proposal"},
    }
    ids = set()
    for flags, names in expected.items():
        rpc = RpcProcess(args_for(pid, "--log-level", "INFO", *flags), base_env(profile_home))
        try:
            handshake(rpc)
            assert tool_names(rpc) == names, flags
        finally:
            rpc.finish()
        ids.add(client_id_of(rpc))
    assert len(ids) == len(expected)  # a fresh random client id per process


def test_profile_base_url_and_unknown_profile(
    live_api: LiveApi, thesis, profile_home: Path
) -> None:
    """--profile resolves like the CLI; --base-url overrides the profile's URL."""
    env = base_env(profile_home)
    rpc = RpcProcess(args_for(thesis["id"], "--base-url", "http://127.0.0.1:9"), env)
    try:
        handshake(rpc)
        result = rpc.request("tools/call", {"name": "get_project", "arguments": {}})["result"]
        assert result["structuredContent"]["error"]["category"] == "connection"
    finally:
        rpc.finish()
    bad = run_exe(["--profile", "bad/name", "--project", "x"], env)
    assert bad.returncode == 2 and bad.stdout == "" and "invalid" in bad.stderr


def test_stdio_propose_approve_apply_and_foreign_process(
    live_api: LiveApi, thesis, profile_home: Path, human: LatexwsClient
) -> None:
    """End to end over real processes: a second `latexws-mcp` cannot apply the first's proposal."""
    pid, root = thesis["id"], thesis["root"]
    target = root / "chapters" / "intro.tex"
    original = target.read_bytes()
    flags = ("--allow-propose", "--allow-apply", "--label", "e2e agent")
    a = RpcProcess(args_for(pid, *flags), base_env(profile_home))
    b = RpcProcess(args_for(pid, *flags), base_env(profile_home))
    try:
        handshake(a)
        handshake(b)
        read = a.request(
            "tools/call", {"name": "read_file", "arguments": {"path": "chapters/intro.tex"}}
        )["result"]["structuredContent"]["data"]
        new = read["text"] + "% via stdio\n"
        diff = "".join(
            difflib.unified_diff(
                read["text"].splitlines(keepends=True),
                new.splitlines(keepends=True),
                fromfile="a/chapters/intro.tex",
                tofile="b/chapters/intro.tex",
            )
        )
        proposed = a.request(
            "tools/call",
            {
                "name": "propose_patch",
                "arguments": {
                    "path": "chapters/intro.tex",
                    "base_hash": read["baseHash"],
                    "unified_diff": diff,
                    "idempotency_key": "stdio-e2e-0001",
                },
            },
        )["result"]["structuredContent"]["data"]
        assert proposed["proposerKind"] == "mcp" and proposed["proposerLabel"] == "e2e agent"
        human.approve_proposal(
            pid, proposed["id"], digest=proposed["digest"], base_hash=proposed["baseHash"]
        )
        apply_args = {"proposal_id": proposed["id"], "patch_digest": proposed["digest"]}
        foreign = b.request("tools/call", {"name": "apply_patch", "arguments": apply_args})[
            "result"
        ]["structuredContent"]
        assert foreign["error"]["code"] == "PROPOSAL_CLIENT_MISMATCH", foreign
        assert target.read_bytes() == original
        applied = a.request("tools/call", {"name": "apply_patch", "arguments": apply_args})[
            "result"
        ]["structuredContent"]
        assert applied["status"] == "ok", applied
        assert target.read_bytes() == original + b"% via stdio\n"
    finally:
        a.finish()
        b.finish()
    assert_pure_jsonrpc(a.stdout_lines)
    assert_pure_jsonrpc(b.stdout_lines)


def test_cli_mcp_serve_hands_over_to_this_binary(
    live_api: LiveApi, thesis, profile_home: Path
) -> None:
    """`latexws mcp serve` execs latexws-mcp with the same flags; the stream stays JSON-RPC."""
    env = base_env(profile_home)
    env["PATH"] = f"{EXE.parent}{os.pathsep}{env.get('PATH', '')}"
    latexws = str(EXE.parent / "latexws")
    rpc = RpcProcess(
        [latexws, "--profile", "agent", "mcp", "serve", "--project", thesis["id"],
         "--allow-propose", "--allow-build", "--label", "via cli"],
        env,
    )  # fmt: skip
    try:
        init = handshake(rpc)
        assert init["serverInfo"]["name"] == "latex-workspace"
        assert tool_names(rpc) == READ_TOOLS | {
            "propose_patch",
            "get_proposal",
            "start_build",
            "cancel_build",
        }
    finally:
        rpc.finish()
    assert_pure_jsonrpc(rpc.stdout_lines)
    # missing --project: refused by the adapter, nothing on stdout
    done = subprocess.run(
        [latexws, "--profile", "agent", "mcp", "serve"],
        capture_output=True, text=True, env=env, timeout=30, input="",
    )  # fmt: skip
    assert done.returncode != 0 and done.stdout == "" and "--project" in done.stderr


@pytest.mark.parametrize("flag", ["--version"])
def test_version_goes_to_stdout_only_outside_serving(flag: str, profile_home: Path) -> None:
    done = subprocess.run(
        [str(EXE), flag], capture_output=True, text=True, env=base_env(profile_home), timeout=30
    )
    assert done.returncode == 0 and "latexws-mcp" in done.stdout
