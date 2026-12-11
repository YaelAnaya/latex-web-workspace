"""Unit tests: porcelain v2 parser, stage token, repository-config policy, argv/env policy."""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from latex_api.domain.git import blocked_reason, parse_porcelain_v2, unsafe_config_keys
from latex_api.infrastructure.git.runner import (
    GitArgvRejected,
    RuntimeDirs,
    build_env,
    check_argv,
    config_overrides,
)

H0 = "0" * 40
HA = "a" * 40
HB = "b" * 40


def _rec(*parts: str) -> bytes:
    return b"\0".join(p.encode() for p in parts) + b"\0"


# --- porcelain v2 -------------------------------------------------------------------


def test_parse_branch_staged_unstaged_untracked_rename() -> None:
    data = _rec(
        f"# branch.oid {HA}",
        "# branch.head main",
        f"1 M. N... 100644 100644 100644 {HA} {HB} main.tex",
        f"1 .M N... 100644 100644 100644 {HA} {HA} chap/intro with space.tex",
        f"1 MM N... 100644 100644 100644 {HA} {HB} both.tex",
        f"2 R. N... 100644 100644 100644 {HA} {HA} R100 new name.tex",
        "old name.tex",
        f"1 A. N... 000000 100644 100644 {H0} {HB} añadido ü.tex",
        f"1 D. N... 100644 000000 000000 {HA} {H0} gone.tex",
        "? untracked file.tex",
    )
    st = parse_porcelain_v2(data)
    assert st.head == HA and st.branch == "main" and not st.detached and not st.initial
    staged = {c.path: c for c in st.staged}
    assert staged["main.tex"].kind == "modified"
    assert staged["both.tex"].kind == "modified"
    assert staged["new name.tex"].kind == "renamed"
    assert staged["new name.tex"].orig_path == "old name.tex"
    assert staged["añadido ü.tex"].kind == "added"
    assert staged["gone.tex"].kind == "deleted"
    assert [c.path for c in st.unstaged] == ["chap/intro with space.tex", "both.tex"]
    assert [c.path for c in st.untracked] == ["untracked file.tex"]
    assert st.conflicted == []


def test_parse_initial_detached_and_conflicts() -> None:
    initial = parse_porcelain_v2(_rec("# branch.oid (initial)", "# branch.head main"))
    assert initial.initial and initial.head is None and initial.branch == "main"
    detached = parse_porcelain_v2(
        _rec(
            f"# branch.oid {HA}",
            "# branch.head (detached)",
            f"u UU N... 100644 100644 100644 100644 {HA} {HB} {HA} conflict file.tex",
            f"u AA N... 000000 100644 100644 100644 {H0} {HB} {HA} added.tex",
            f"u DU N... 100644 000000 100644 100644 {HA} {H0} {HA} deleted.tex",
        )
    )
    assert detached.detached and detached.branch is None
    assert [(c.path, c.kind) for c in detached.conflicted] == [
        ("conflict file.tex", "bothModified"),
        ("added.tex", "bothAdded"),
        ("deleted.tex", "deletedByUs"),
    ]
    assert blocked_reason(detached, None) == "conflicts"
    assert blocked_reason(parse_porcelain_v2(_rec("# branch.head (detached)")), None) == (
        "detachedHead"
    )
    assert blocked_reason(initial, "merge") == "operationInProgress"
    assert blocked_reason(initial, None) is None


def test_parse_truncates_and_rejects_garbage() -> None:
    entries = [f"? f{i}.tex" for i in range(10)]
    st = parse_porcelain_v2(_rec(*entries), max_entries=3)
    assert st.truncated and len(st.untracked) == 3
    with pytest.raises(ValueError):
        parse_porcelain_v2(b"1 M. broken\0")
    with pytest.raises(ValueError):
        parse_porcelain_v2(b"X what\0")


def test_status_token_tracks_only_head_and_stage() -> None:
    base = [f"# branch.oid {HA}", "# branch.head main"]
    staged = f"1 M. N... 100644 100644 100644 {HA} {HB} main.tex"
    t1 = parse_porcelain_v2(_rec(*base, staged)).token()
    # Unstaged and untracked changes do not affect the token.
    t2 = parse_porcelain_v2(
        _rec(*base, f"1 MM N... 100644 100644 100644 {HA} {HB} main.tex", "? new.tex")
    ).token()
    assert t1 == t2
    # A different staged blob, an extra staged path or another HEAD do.
    other_blob = f"1 M. N... 100644 100644 100644 {HA} {'c' * 40} main.tex"
    assert parse_porcelain_v2(_rec(*base, other_blob)).token() != t1
    extra = f"1 A. N... 000000 100644 100644 {H0} {HB} b.tex"
    assert parse_porcelain_v2(_rec(*base, staged, extra)).token() != t1
    moved = [f"# branch.oid {HB}", "# branch.head main"]
    assert parse_porcelain_v2(_rec(*moved, staged)).token() != t1
    assert len(t1) == 64


# --- repository config policy -------------------------------------------------------


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("core.fsmonitor", "touch /tmp/x"),
        ("core.fsmonitor", "true"),
        ("core.hooksPath", "/tmp/hooks"),
        ("core.sshCommand", "evil"),
        ("core.gitProxy", "evil"),
        ("core.askPass", "evil"),
        ("core.editor", "vim"),
        ("core.pager", "less"),
        ("core.worktree", "/"),
        ("core.bare", "true"),
        ("include.path", "other.cfg"),
        ("includeIf.gitdir:/x/.path", "other.cfg"),
        ("filter.lfs.clean", "git-lfs clean -- %f"),
        ("filter.evil.process", "evil"),
        ("filter.evil.required", "true"),
        ("diff.external", "evil"),
        ("diff.tex.command", "evil"),
        ("diff.tex.textconv", "evil"),
        ("merge.ours.driver", "evil"),
        ("credential.helper", "store"),
        ("credential.https://x.example.helper", "store"),
        ("gpg.program", "evil"),
        ("gpg.ssh.program", "evil"),
        ("hook.lint.command", "evil"),
        ("hook.lint.event", "pre-commit"),
        ("uploadpack.packObjectsHook", "evil"),
        ("receivepack.denyCurrentBranch", "ignore"),
        ("remote.origin.uploadpack", "evil"),
        ("remote.origin.receivepack", "evil"),
        ("sequence.editor", "evil"),
        ("pager.log", "evil"),
        ("difftool.x.cmd", "evil"),
        ("submodule.lib.update", "!evil"),
        ("extensions.worktreeConfig", "true"),
        ("trailer.sign.command", "evil"),
    ],
)
def test_unsafe_keys_are_reported(key: str, value: str) -> None:
    assert unsafe_config_keys([(key, value)]) == [key]


def test_ordinary_config_is_accepted() -> None:
    entries = [
        ("core.repositoryformatversion", "0"),
        ("core.filemode", "true"),
        ("core.bare", "false"),
        ("core.logallrefupdates", "true"),
        ("core.ignorecase", "true"),
        ("core.precomposeunicode", "true"),
        ("core.fsmonitor", "false"),
        ("core.autocrlf", "input"),
        ("remote.origin.url", "https://example.invalid/repo.git"),
        ("remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"),
        ("branch.main.remote", "origin"),
        ("branch.main.merge", "refs/heads/main"),
        ("user.name", "Someone"),
        ("alias.st", "!echo never-run"),  # aliases are never invoked
        ("submodule.lib.url", "../lib"),
        ("submodule.lib.update", "rebase"),
        ("diff.tex.xfuncname", "^\\\\section"),
    ]
    assert unsafe_config_keys(entries) == []


# --- argv / env policy ----------------------------------------------------------------


def test_argv_allowlist() -> None:
    check_argv(["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all"])
    check_argv(["add", "--", "--exec=evil", ":(glob)*"])  # after -- everything is a path
    check_argv(["log", "--max-count=5", "--format=%H"])
    for argv in (
        ["push"],
        ["fetch"],
        ["reset", "--hard"],
        ["checkout", "x"],
        ["-c", "core.pager=evil", "status"],
        ["status", "--porcelain=v2", "-c"],
        ["diff", "--ext-diff"],
        ["diff", "--textconv"],
        ["commit", "--amend"],
        ["commit", "-a"],
        ["add", "--chmod=+x"],
        ["log", "--show-signature"],
        ["config", "--global", "--list"],
        ["init", "--separate-git-dir=/tmp/x"],
        ["add", "path-before-dashdash"],
    ):
        with pytest.raises(GitArgvRejected):
            check_argv(argv)


def test_environment_is_built_from_scratch(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("LATEXWS_SECRET_PROBE", "leak")
    monkeypatch.setenv("GIT_CONFIG_PARAMETERS", "'core.fsmonitor=evil'")
    monkeypatch.setenv("SSH_AUTH_SOCK", "/tmp/agent")
    dirs = RuntimeDirs(tmp_path / "rt")
    root = tmp_path / "proj"
    env = build_env(dirs, root)
    for leaked in ("LATEXWS_SECRET_PROBE", "GIT_CONFIG_PARAMETERS", "SSH_AUTH_SOCK"):
        assert leaked not in env
    assert env["GIT_CONFIG_NOSYSTEM"] == "1"
    assert env["GIT_CONFIG_GLOBAL"] == os.devnull
    assert env["HOME"] == str(dirs.home)
    assert env["PATH"] == str(dirs.empty_bin)
    assert env["GIT_TERMINAL_PROMPT"] == "0"
    assert env["GIT_OPTIONAL_LOCKS"] == "0"
    assert env["GIT_LITERAL_PATHSPECS"] == "1"
    assert env["LC_ALL"] == "C"
    assert env["GIT_DIR"] == str(root / ".git") and env["GIT_WORK_TREE"] == str(root)
    assert not any("ASKPASS" in k or "CREDENTIAL" in k for k in env)

    overrides = config_overrides(dirs, root)
    pairs = dict(o.split("=", 1) for o in overrides[1::2])
    assert overrides[0::2] == ["-c"] * len(pairs)
    assert pairs["core.hooksPath"] == str(dirs.hooks)
    for key, value in {
        "core.fsmonitor": "false",
        "core.untrackedCache": "false",
        "diff.external": "",
        "core.pager": "cat",
        "core.editor": "false",
        "credential.helper": "",
        "protocol.allow": "never",
        "submodule.recurse": "false",
        "core.sshCommand": "false",
        "gpg.program": "false",
        "commit.gpgSign": "false",
        "hook.pre-commit.enabled": "false",
        "hook.post-commit.enabled": "false",
        "gc.auto": "0",
    }.items():
        assert pairs[key] == value, key


def test_runtime_dirs_must_stay_empty(tmp_path: Path) -> None:
    dirs = RuntimeDirs(tmp_path / "rt")
    dirs.prepare()
    assert not any(dirs.hooks.iterdir())
    os.chmod(dirs.hooks, 0o700)
    (dirs.hooks / "pre-commit").write_text("#!/bin/sh\n")
    from latex_api.infrastructure.git.runner import GitUnavailable

    with pytest.raises(GitUnavailable):
        dirs.prepare()
