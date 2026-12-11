"""``latexws-mcp`` as a real subprocess: stdout purity, framing, args, profile handling."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import textwrap
import threading
from pathlib import Path
from typing import Any

import pytest
from latex_cli.config import ProfileStore
from mcp import Client, StdioServerParameters
from mcp.client.stdio import stdio_client
from mcp_support import READ_SCOPES, LiveApi

EXE = Path(sys.executable).parent / "latexws-mcp"


def base_env(profile_home: Path) -> dict[str, str]:
    """A minimal environment: no inherited LATEXWS_* variables, only the profile location."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("LATEXWS_")}
    env["XDG_CONFIG_HOME"] = str(profile_home.parent)
    env["HOME"] = str(profile_home.parent)
    env["LATEXWS_NO_KEYRING"] = "1"
    return env


def store_token(profile_home: Path, token: str) -> None:
    ProfileStore(profile_home).set_token("agent", token)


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


def test_stdout_is_only_jsonrpc(live_api: LiveApi, thesis, make_token, profile_home: Path) -> None:
    pid = thesis["id"]
    token = make_token(READ_SCOPES, pid)
    store_token(profile_home, token)
    rpc = RpcProcess(
        [str(EXE), "--profile", "agent", "--transport", "stdio", "--log-level", "INFO"],
        base_env(profile_home),
    )
    try:
        init = handshake(rpc)
        assert init["serverInfo"]["name"] == "latex-workspace"
        assert {"tools", "resources", "prompts"} <= set(init["capabilities"])

        tools = rpc.request("tools/list")["result"]["tools"]
        assert len(tools) == 14

        call = rpc.request(
            "tools/call",
            {"name": "read_file", "arguments": {"project_id": pid, "path": "main.tex"}},
        )["result"]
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
        bad = rpc.request(
            "tools/call", {"name": "read_file", "arguments": {"project_id": pid, "path": "../x"}}
        )["result"]
        assert bad["isError"] is True and bad["structuredContent"]["status"] == "error"
    finally:
        code = rpc.finish()
    assert code == 0
    messages = assert_pure_jsonrpc(rpc.stdout_lines)
    # responses to our 7 requests, nothing else but protocol messages
    assert sum("result" in m for m in messages) >= 6
    # logs went to stderr, redacted
    stderr = "\n".join(rpc.stderr_lines)
    assert "latexws-mcp" in stderr and "serving on stdio" in stderr
    assert token not in stderr and token not in "\n".join(rpc.stdout_lines[:0])
    print(
        f"stdout lines={len(rpc.stdout_lines)} all JSON-RPC; stderr lines={len(rpc.stderr_lines)}"
    )


def test_stray_prints_never_reach_stdout(
    live_api: LiveApi, thesis, make_token, profile_home: Path, tmp_path: Path
) -> None:
    """Even buggy code that print()s or writes to fd 1 cannot corrupt the protocol stream."""
    pid = thesis["id"]
    store_token(profile_home, make_token(READ_SCOPES, pid))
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
        [sys.executable, str(script), "--profile", "agent", "--transport", "stdio"],
        base_env(profile_home),
    )
    try:
        handshake(rpc)
        result = rpc.request(
            "tools/call", {"name": "get_project", "arguments": {"project_id": pid}}
        )["result"]
        assert result["structuredContent"]["status"] == "ok"
    finally:
        assert rpc.finish() == 0
    assert_pure_jsonrpc(rpc.stdout_lines)
    stderr = "\n".join(rpc.stderr_lines)
    for marker in ("STRAY PRINT TO STDOUT", "STRAY WRITE", "STRAY RAW FD WRITE"):
        assert marker in stderr
        assert marker not in "\n".join(rpc.stdout_lines)


async def test_real_sdk_client_over_stdio(
    live_api: LiveApi, thesis, make_token, profile_home: Path
) -> None:
    """Interop: the SDK's own stdio client against the console script (initialize handshake)."""
    pid = thesis["id"]
    store_token(profile_home, make_token(READ_SCOPES, pid))
    params = StdioServerParameters(
        command=str(EXE),
        args=["--profile", "agent", "--transport", "stdio", "--project", pid],
        env=base_env(profile_home),
    )
    async with Client(stdio_client(params), mode="legacy") as client:  # type: ignore[arg-type]
        tools = {t.name for t in (await client.list_tools()).tools}
        assert "read_file" in tools and "propose_patch" in tools
        result = await client.call_tool("get_project", {})  # default project from --project
        assert result.structured_content["data"]["id"] == pid
        listed = await client.list_resources()
        assert listed.resources


def test_unsupported_transport_is_a_usage_error(profile_home: Path) -> None:
    for transport in ("sse", "streamable-http", "http"):
        done = subprocess.run(
            [str(EXE), "--transport", transport],
            capture_output=True,
            text=True,
            env=base_env(profile_home),
            timeout=30,
            input="",
        )
        assert done.returncode == 2
        assert done.stdout == ""
        assert "only 'stdio'" in done.stderr


def test_no_token_starts_and_reports_clearly(live_api: LiveApi, thesis, profile_home: Path) -> None:
    rpc = RpcProcess(
        [str(EXE), "--profile", "agent", "--transport", "stdio"], base_env(profile_home)
    )
    try:
        handshake(rpc)
        result = rpc.request(
            "tools/call", {"name": "get_project", "arguments": {"project_id": thesis["id"]}}
        )["result"]
        assert result["isError"] is True
        assert result["structuredContent"]["error"]["code"] == "NOT_CONFIGURED"
    finally:
        rpc.finish()
    assert_pure_jsonrpc(rpc.stdout_lines)
    assert any("no token for profile" in line for line in rpc.stderr_lines)


def test_ambient_admin_token_is_not_inherited(
    live_api: LiveApi, thesis, admin, profile_home: Path
) -> None:
    """LATEXWS_TOKEN (the CLI's override) must NOT turn the MCP server into an admin client."""
    env = base_env(profile_home)
    env["LATEXWS_TOKEN"] = admin.token
    rpc = RpcProcess([str(EXE), "--profile", "agent", "--transport", "stdio"], env)
    try:
        handshake(rpc)
        result = rpc.request(
            "tools/call", {"name": "get_project", "arguments": {"project_id": thesis["id"]}}
        )["result"]
        assert result["structuredContent"]["error"]["code"] == "NOT_CONFIGURED"
    finally:
        rpc.finish()
    assert admin.token not in "\n".join(rpc.stderr_lines + rpc.stdout_lines)


def test_admin_token_in_profile_is_refused(
    live_api: LiveApi, thesis, admin, profile_home: Path
) -> None:
    store_token(profile_home, admin.token)
    rpc = RpcProcess(
        [str(EXE), "--profile", "agent", "--transport", "stdio"], base_env(profile_home)
    )
    try:
        handshake(rpc)
        result = rpc.request(
            "tools/call", {"name": "list_files", "arguments": {"project_id": thesis["id"]}}
        )["result"]
        assert result["structuredContent"]["error"]["code"] == "TOKEN_NOT_MCP"
    finally:
        rpc.finish()
    assert admin.token not in "\n".join(rpc.stderr_lines + rpc.stdout_lines)


def test_profile_base_url_and_unknown_profile(
    live_api: LiveApi, thesis, make_token, profile_home: Path
) -> None:
    """--profile resolves like the CLI; --base-url overrides the profile's URL."""
    store_token(profile_home, make_token(READ_SCOPES, thesis["id"]))
    env = base_env(profile_home)
    rpc = RpcProcess(
        [
            str(EXE),
            "--profile",
            "agent",
            "--transport",
            "stdio",
            "--base-url",
            "http://127.0.0.1:9",
        ],
        env,
    )
    try:
        handshake(rpc)
        result = rpc.request(
            "tools/call", {"name": "get_project", "arguments": {"project_id": thesis["id"]}}
        )["result"]
        assert result["structuredContent"]["error"]["category"] == "connection"
    finally:
        rpc.finish()
    bad = subprocess.run(
        [str(EXE), "--profile", "bad/name"],
        capture_output=True,
        text=True,
        env=env,
        timeout=30,
        input="",
    )
    assert bad.returncode == 2 and bad.stdout == "" and "invalid" in bad.stderr


def test_cli_mcp_serve_hands_over_to_this_binary(
    live_api: LiveApi, thesis, make_token, profile_home: Path
) -> None:
    """`latexws mcp serve` execs latexws-mcp; the stream stays pure JSON-RPC."""
    store_token(profile_home, make_token(READ_SCOPES, thesis["id"]))
    env = base_env(profile_home)
    env["PATH"] = f"{EXE.parent}{os.pathsep}{env.get('PATH', '')}"
    rpc = RpcProcess([str(EXE.parent / "latexws"), "--profile", "agent", "mcp", "serve"], env)
    try:
        init = handshake(rpc)
        assert init["serverInfo"]["name"] == "latex-workspace"
        tools = rpc.request("tools/list")["result"]["tools"]
        assert len(tools) == 14
    finally:
        rpc.finish()
    assert_pure_jsonrpc(rpc.stdout_lines)


@pytest.mark.parametrize("flag", ["--version"])
def test_version_goes_to_stdout_only_outside_serving(flag: str, profile_home: Path) -> None:
    done = subprocess.run(
        [str(EXE), flag], capture_output=True, text=True, env=base_env(profile_home), timeout=30
    )
    assert done.returncode == 0 and "latexws-mcp" in done.stdout
