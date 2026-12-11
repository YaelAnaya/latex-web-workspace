"""Local Git domain (FR-14, TRD §7): status model, porcelain v2 parser, stage token and the
repository-configuration policy. Pure logic: no subprocess, no filesystem.
"""

from __future__ import annotations

import hashlib
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import datetime

# --- status model -----------------------------------------------------------------

_KIND_BY_CODE = {
    "A": "added",
    "M": "modified",
    "D": "deleted",
    "R": "renamed",
    "C": "copied",
    "T": "typeChanged",
}
_CONFLICT_BY_XY = {
    "UU": "bothModified",
    "AA": "bothAdded",
    "DD": "bothDeleted",
    "AU": "addedByUs",
    "UA": "addedByThem",
    "DU": "deletedByUs",
    "UD": "deletedByThem",
}


@dataclass(frozen=True, slots=True)
class FileChange:
    path: str
    kind: str  # added | modified | deleted | renamed | copied | typeChanged | untracked
    orig_path: str | None = None
    submodule: bool = False


@dataclass(frozen=True, slots=True)
class ConflictEntry:
    path: str
    kind: str


@dataclass(frozen=True, slots=True)
class _IndexEntry:
    """What identifies a staged entry for the status token."""

    kind: str
    path: str
    orig_path: str
    mode: str
    oid: str


@dataclass
class ParsedStatus:
    head: str | None = None  # None before the first commit
    branch: str | None = None  # None when detached
    detached: bool = False
    staged: list[FileChange] = field(default_factory=list)
    unstaged: list[FileChange] = field(default_factory=list)
    untracked: list[FileChange] = field(default_factory=list)
    conflicted: list[ConflictEntry] = field(default_factory=list)
    truncated: bool = False
    _index: list[_IndexEntry] = field(default_factory=list)

    @property
    def initial(self) -> bool:
        return self.head is None

    def token(self) -> str:
        """sha256 of HEAD + the staged set (+ unmerged paths). Changes whenever what a
        commit would record changes; unstaged/untracked edits do not affect it."""
        h = hashlib.sha256(b"latexws-git-status-v1\0")
        h.update((self.head or "(initial)").encode() + b"\0")
        for e in sorted(self._index, key=lambda e: (e.path, e.orig_path, e.kind)):
            for part in (e.kind, e.path, e.orig_path, e.mode, e.oid):
                h.update(part.encode("utf-8", "surrogateescape") + b"\0")
        for c in sorted(self.conflicted, key=lambda c: c.path):
            h.update(b"U\0" + c.path.encode("utf-8", "surrogateescape") + b"\0")
        return h.hexdigest()


class StatusParseError(ValueError):
    pass


def _decode(raw: bytes) -> str:
    return raw.decode("utf-8", "replace")


def parse_porcelain_v2(data: bytes, *, max_entries: int = 5000) -> ParsedStatus:
    """Parse ``git status --porcelain=v2 -z --branch --untracked-files=all``."""
    out = ParsedStatus()
    records = data.split(b"\0")
    if records and records[-1] == b"":
        records.pop()
    count = 0
    i = 0
    while i < len(records):
        rec = records[i]
        i += 1
        if not rec:
            continue
        tag = rec[:2]
        if rec.startswith(b"# "):
            _parse_header(out, _decode(rec[2:]))
            continue
        if count >= max_entries:
            out.truncated = True
            if tag == b"2 ":
                i += 1  # skip the origPath record
            continue
        count += 1
        if tag == b"1 ":
            parts = rec.split(b" ", 8)
            if len(parts) != 9:
                raise StatusParseError("malformed ordinary entry")
            _, xy, sub, _m_head, m_index, _m_wt, _h_head, h_index, path = parts
            _add_entry(out, _decode(xy), _decode(sub), _decode(path), None, m_index, h_index)
        elif tag == b"2 ":
            parts = rec.split(b" ", 9)
            if len(parts) != 10 or i >= len(records):
                raise StatusParseError("malformed rename entry")
            _, xy, sub, _m_head, m_index, _m_wt, _h_head, h_index, _score, path = parts
            orig = records[i]
            i += 1
            _add_entry(
                out, _decode(xy), _decode(sub), _decode(path), _decode(orig), m_index, h_index
            )
        elif tag == b"u ":
            parts = rec.split(b" ", 10)
            if len(parts) != 11:
                raise StatusParseError("malformed unmerged entry")
            code = _decode(parts[1])
            out.conflicted.append(
                ConflictEntry(_decode(parts[10]), _CONFLICT_BY_XY.get(code, "bothModified"))
            )
        elif tag == b"? ":
            out.untracked.append(FileChange(_decode(rec[2:]), "untracked"))
        elif tag == b"! ":
            continue  # ignored files are not requested
        else:
            raise StatusParseError("unknown status record")
    return out


def _parse_header(out: ParsedStatus, header: str) -> None:
    key, _, value = header.partition(" ")
    if key == "branch.oid":
        out.head = None if value == "(initial)" else value
    elif key == "branch.head":
        if value == "(detached)":
            out.detached = True
            out.branch = None
        else:
            out.branch = value


def _add_entry(
    out: ParsedStatus,
    xy: str,
    sub: str,
    path: str,
    orig: str | None,
    m_index: bytes,
    h_index: bytes,
) -> None:
    if len(xy) != 2:
        raise StatusParseError("malformed XY")
    x, y = xy[0], xy[1]
    submodule = sub.startswith("S")
    if x != ".":
        kind = _KIND_BY_CODE.get(x, "modified")
        out.staged.append(FileChange(path, kind, orig, submodule))
        out._index.append(_IndexEntry(x, path, orig or "", _decode(m_index), _decode(h_index)))
    if y != ".":
        kind = _KIND_BY_CODE.get(y, "modified")
        # A worktree-side rename only exists for intent-to-add entries; keep the origin.
        out.unstaged.append(FileChange(path, kind, orig if y in "RC" else None, submodule))


# --- repository state -------------------------------------------------------------

# Marker files/directories inside ``.git`` -> operation in progress.
OPERATION_MARKERS: Sequence[tuple[str, str]] = (
    ("rebase-merge", "rebase"),
    ("rebase-apply", "rebase"),
    ("MERGE_HEAD", "merge"),
    ("CHERRY_PICK_HEAD", "cherryPick"),
    ("REVERT_HEAD", "revert"),
    ("BISECT_LOG", "bisect"),
)


def blocked_reason(status: ParsedStatus, operation: str | None) -> str | None:
    """Writes are refused while Git is in a state the app does not support (FR-14:
    conflicts/detached HEAD are shown with restrictions)."""
    if operation is not None:
        return "operationInProgress"
    if status.conflicted:
        return "conflicts"
    if status.detached:
        return "detachedHead"
    return None


@dataclass(frozen=True, slots=True)
class GitIdentityValue:
    name: str
    email: str


@dataclass(frozen=True, slots=True)
class CommitInfo:
    hash: str
    short_hash: str
    author_name: str
    author_email: str
    authored_at: datetime
    subject: str
    parents: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class DiffResult:
    text: str
    binary: bool
    truncated: bool


# --- repository configuration policy ----------------------------------------------

# Sections whose every key configures (or may configure) a program Git would execute.
UNSAFE_SECTIONS = frozenset(
    {
        "include",
        "includeif",
        "filter",
        "credential",
        "gpg",
        "hook",
        "uploadpack",
        "receivepack",
        "pager",
        "difftool",
        "mergetool",
        "sendemail",
        "instaweb",
        "browser",
        "man",
        "web",
    }
)
# Exact keys (lowercased "section.variable", no subsection).
UNSAFE_KEYS = frozenset(
    {
        "core.hookspath",
        "core.sshcommand",
        "core.gitproxy",
        "core.askpass",
        "core.editor",
        "core.pager",
        "core.worktree",
        "core.alternaterefscommand",
        "core.virtualfilesystem",
        "sequence.editor",
        "diff.external",
        "interactive.difffilter",
        "extensions.partialclone",
        "extensions.worktreeconfig",
    }
)
# Last component of any key that names a command, program, driver or helper.
UNSAFE_VARIABLES = frozenset(
    {
        "cmd",
        "command",
        "program",
        "driver",
        "helper",
        "textconv",
        "process",
        "clean",
        "smudge",
        "uploadpack",
        "receivepack",
        "sshcommand",
        "askpass",
        "hookspath",
        "fsmonitor",
        "editor",
        "pager",
    }
)
_FALSE_VALUES = frozenset({"", "false", "no", "off", "0"})


def _split_key(key: str) -> tuple[str, str | None, str]:
    """``section[.subsection].variable`` (subsection may contain dots)."""
    first, _, rest = key.partition(".")
    if "." in rest:
        subsection, _, variable = rest.rpartition(".")
        return first.lower(), subsection, variable.lower()
    return first.lower(), None, rest.lower()


def unsafe_config_keys(entries: Iterable[tuple[str, str]]) -> list[str]:
    """Keys of a repository configuration that could make Git execute something.

    The repository's own configuration is attacker-controlled data (a cloned project): if
    it defines a hook path, fsmonitor, filter/diff/merge drivers, credential/ssh/proxy
    programs, includes or config-based hooks, every Git operation is refused instead of
    trying to out-guess Git's precedence rules. Command-line overrides still neutralize the
    well-known keys as defense in depth (see ``infrastructure.git.runner``).
    """
    bad: list[str] = []
    for key, value in entries:
        section, subsection, variable = _split_key(key)
        plain = f"{section}.{variable}"
        unsafe = False
        if section in UNSAFE_SECTIONS:
            unsafe = True
        elif subsection is None and plain in UNSAFE_KEYS:
            unsafe = True
        elif plain == "core.fsmonitor":
            unsafe = value.strip().lower() not in _FALSE_VALUES
        elif subsection is None and plain == "core.bare":
            unsafe = value.strip().lower() not in _FALSE_VALUES
        elif section == "submodule" and variable == "update":
            unsafe = value.lstrip().startswith("!")
        elif section == "alias":
            unsafe = False  # never invoked: the runner only calls built-in commands
        elif section == "remote":
            # Remotes are never contacted; only program-valued keys matter.
            unsafe = variable in UNSAFE_VARIABLES
        elif variable in UNSAFE_VARIABLES:
            unsafe = True
        if unsafe and key not in bad:
            bad.append(key)
    return bad
