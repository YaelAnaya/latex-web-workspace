"""Strict unified-diff parser and exact applier for patch proposals (FR-18, CLI_MCP §3).

Pure: no I/O. Must not import FastAPI, Starlette, SQLAlchemy, HTTPX or subprocess.

Accepted input (one existing UTF-8 text file per proposal):

* Optional ``diff --git a/<path> b/<path>`` and ``index <hex>..<hex>[ <mode>]`` lines, then
  ``--- a/<path>`` / ``+++ b/<path>`` (the ``a/``/``b/`` prefixes are optional, a trailing
  ``\\t<timestamp>`` is ignored, git C-style quoted names are decoded). Both names must be the
  request's ``path`` exactly.
* One or more ``@@ -l[,n] +l[,n] @@`` hunks, in order and non-overlapping, whose line counts
  match their bodies exactly. Body lines start with ``' '``, ``'-'`` or ``'+'``; a
  ``\\ No newline at end of file`` marker refers to the previous line.

Rejected: ``/dev/null`` (create/delete), mode changes, renames/copies, binary patches, more than
one file, NUL bytes, lone ``\\r``, empty lines inside hunks (whitespace-stripped context), and
hunks whose header offsets are inconsistent. Hunks are applied at their stated position only:
no offset search, no fuzz; every context and removed line must match exactly.

**Line endings.** The diff is computed against the *LF-normalized* text of the file (the
``text`` returned by ``GET …/document``: BOM removed, ``\\r\\n`` → ``\\n``). ``\\r\\n`` in the
diff text itself is normalized to ``\\n``. The applier works on that LF text; the service then
re-encodes the result with the file's original EOL style and BOM.

**Canonical form** (:meth:`ParsedPatch.canonical`, stored and hashed): ``--- a/<path>\\n``,
``+++ b/<path>\\n``, then for each hunk ``@@ -<oldStart>,<oldCount> +<newStart>,<newCount> @@\\n``
(explicit counts, no section heading) followed by its body lines, each terminated by ``\\n``,
with ``\\ No newline at end of file\\n`` after a line that has no newline.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from .errors import InvalidInput, PayloadTooLarge

MAX_PATCH_BYTES = 64 * 1024
MAX_PATCH_LINES = 2000
NO_NEWLINE_MARKER = "\\ No newline at end of file"

_HUNK_RE = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$")
_INDEX_RE = re.compile(r"^index [0-9a-fA-F]+\.\.[0-9a-fA-F]+(?: [0-7]{6})?$")
_MODE_PREFIXES = ("old mode ", "new mode ")
_CREATE_DELETE_PREFIXES = ("new file mode ", "deleted file mode ")
_RENAME_PREFIXES = (
    "rename from ",
    "rename to ",
    "copy from ",
    "copy to ",
    "similarity index ",
    "dissimilarity index ",
)
_BINARY_PREFIXES = ("Binary files ", "GIT binary patch")
_C_ESCAPES = {"a": 7, "b": 8, "t": 9, "n": 10, "v": 11, "f": 12, "r": 13, '"': 34, "\\": 92}


class PatchRejected(InvalidInput):
    """422: the diff is malformed or outside the patch policy."""

    default_code = "PATCH_INVALID"


class PatchDoesNotApply(InvalidInput):
    """422: a hunk's context/removed lines do not match the base text exactly."""

    default_code = "PATCH_DOES_NOT_APPLY"


@dataclass(frozen=True, slots=True)
class HunkLine:
    op: str  # " " context, "-" removed, "+" added
    text: str  # without the trailing "\n"
    newline: bool = True  # False when followed by "\ No newline at end of file"


@dataclass(frozen=True, slots=True)
class Hunk:
    old_start: int
    old_count: int
    new_start: int
    new_count: int
    lines: tuple[HunkLine, ...]

    @property
    def old_index(self) -> int:
        """0-based index of the first old line (a zero-length range points *after* a line)."""
        return self.old_start - 1 if self.old_count else self.old_start

    @property
    def new_index(self) -> int:
        return self.new_start - 1 if self.new_count else self.new_start

    def old_lines(self) -> list[str]:
        return [_term(ln) for ln in self.lines if ln.op in " -"]

    def new_lines(self) -> list[str]:
        return [_term(ln) for ln in self.lines if ln.op in " +"]


@dataclass(frozen=True, slots=True)
class ParsedPatch:
    path: str
    hunks: tuple[Hunk, ...]

    @property
    def additions(self) -> int:
        return sum(1 for h in self.hunks for ln in h.lines if ln.op == "+")

    @property
    def deletions(self) -> int:
        return sum(1 for h in self.hunks for ln in h.lines if ln.op == "-")

    def canonical(self) -> str:
        out = [f"--- a/{self.path}\n", f"+++ b/{self.path}\n"]
        for h in self.hunks:
            out.append(f"@@ -{h.old_start},{h.old_count} +{h.new_start},{h.new_count} @@\n")
            for ln in h.lines:
                out.append(f"{ln.op}{ln.text}\n")
                if not ln.newline:
                    out.append(NO_NEWLINE_MARKER + "\n")
        return "".join(out)


def _term(line: HunkLine) -> str:
    return line.text + ("\n" if line.newline else "")


def _reject(detail: str, code: str = "PATCH_INVALID") -> PatchRejected:
    return PatchRejected(detail, code=code)


def _unquote_c(token: str) -> str:
    """Decode a git C-style quoted name (``"a/caf\\303\\251.tex"``)."""
    body = token[1:-1]
    out = bytearray()
    i = 0
    while i < len(body):
        ch = body[i]
        if ch != "\\":
            out += ch.encode("utf-8")
            i += 1
            continue
        if i + 1 >= len(body):
            raise _reject("Malformed quoted file name in the diff header")
        nxt = body[i + 1]
        if nxt in _C_ESCAPES:
            out.append(_C_ESCAPES[nxt])
            i += 2
        elif re.fullmatch(r"[0-3][0-7]{2}", body[i + 1 : i + 4]):
            out.append(int(body[i + 1 : i + 4], 8))
            i += 4
        else:
            raise _reject("Malformed quoted file name in the diff header")
    try:
        return out.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise _reject("Quoted file name is not valid UTF-8") from exc


def _header_name(rest: str) -> str:
    name = rest.split("\t", 1)[0]
    if len(name) >= 2 and name.startswith('"') and name.endswith('"'):
        name = _unquote_c(name)
    return name


def _matches(name: str, prefix: str, path: str) -> bool:
    return name == path or name == prefix + path


def _check_git_line(line: str, path: str) -> None:
    rest = line[len("diff --git ") :]
    candidates = {f"a/{path} b/{path}", f"{path} {path}"}
    quoted = _git_quote(f"a/{path}") + " " + _git_quote(f"b/{path}")
    candidates.add(quoted)
    if rest not in candidates:
        raise _reject(
            "The diff must change exactly the file named in 'path'", code="PATCH_PATH_MISMATCH"
        )


def _git_quote(name: str) -> str:
    raw = name.encode("utf-8")
    if not any(b < 0x20 or b >= 0x7F or b in (0x22, 0x5C) for b in raw):
        return name
    rev = {v: k for k, v in _C_ESCAPES.items()}
    parts = []
    for b in raw:
        if b in rev:
            parts.append("\\" + rev[b])
        elif b < 0x20 or b >= 0x7F:
            parts.append(f"\\{b:03o}")
        else:
            parts.append(chr(b))
    return '"' + "".join(parts) + '"'


def _check_policy_line(line: str) -> None:
    if line.startswith(_MODE_PREFIXES):
        raise _reject("Mode changes are not allowed", code="PATCH_MODE_CHANGE")
    if line.startswith(_CREATE_DELETE_PREFIXES):
        raise _reject("Creating or deleting files is not allowed", code="PATCH_CREATE_DELETE")
    if line.startswith(_RENAME_PREFIXES):
        raise _reject("Renames and copies are not allowed", code="PATCH_RENAME")
    if line.startswith(_BINARY_PREFIXES):
        raise _reject("Binary patches are not allowed", code="PATCH_BINARY")


def check_size(diff: str) -> None:
    """Enforce the 64 KiB / 2000 line limits (413 ``PATCH_TOO_LARGE``)."""
    try:
        size = len(diff.encode("utf-8"))
    except UnicodeEncodeError as exc:
        raise _reject("The diff is not valid Unicode") from exc
    if size > MAX_PATCH_BYTES:
        raise PayloadTooLarge(f"The diff exceeds {MAX_PATCH_BYTES} bytes", code="PATCH_TOO_LARGE")
    line_count = diff.count("\n") + (0 if diff.endswith("\n") else 1)
    if line_count > MAX_PATCH_LINES:
        raise PayloadTooLarge(f"The diff exceeds {MAX_PATCH_LINES} lines", code="PATCH_TOO_LARGE")


def parse_unified_diff(diff: str, path: str) -> ParsedPatch:
    """Parse ``diff`` for the single file ``path`` (already a validated relative path)."""
    check_size(diff)
    if "\x00" in diff:
        raise _reject("Binary content is not allowed", code="PATCH_BINARY")
    text = diff.replace("\r\n", "\n")
    if "\r" in text:
        raise _reject("The diff contains a bare carriage return; diff the LF-normalized text")
    lines = text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    if not lines:
        raise _reject("The diff is empty", code="PATCH_EMPTY")

    i = 0
    seen_git = False
    # -- file header ----------------------------------------------------------------
    while i < len(lines) and not lines[i].startswith("--- "):
        line = lines[i]
        _check_policy_line(line)
        if line.startswith("diff --git "):
            if seen_git:
                raise _reject("Only one file per proposal", code="PATCH_MULTI_FILE")
            _check_git_line(line, path)
            seen_git = True
        elif _INDEX_RE.match(line) and seen_git:
            pass
        else:
            raise _reject("Unexpected line before the '---' file header")
        i += 1
    if i + 1 >= len(lines) or not lines[i + 1].startswith("+++ "):
        raise _reject("Missing '--- a/<path>' / '+++ b/<path>' file header")
    old_name = _header_name(lines[i][4:])
    new_name = _header_name(lines[i + 1][4:])
    if old_name == "/dev/null" or new_name == "/dev/null":
        raise _reject("Creating or deleting files is not allowed", code="PATCH_CREATE_DELETE")
    old_ok, new_ok = _matches(old_name, "a/", path), _matches(new_name, "b/", path)
    if old_ok != new_ok:
        raise _reject("Renames are not allowed", code="PATCH_RENAME")
    if not old_ok:
        raise _reject(
            "The diff must change exactly the file named in 'path'", code="PATCH_PATH_MISMATCH"
        )
    i += 2

    # -- hunks ------------------------------------------------------------------------
    hunks: list[Hunk] = []
    while i < len(lines):
        line = lines[i]
        if line.startswith(("--- ", "diff --git ", "+++ ")):
            raise _reject("Only one file per proposal", code="PATCH_MULTI_FILE")
        _check_policy_line(line)
        m = _HUNK_RE.match(line)
        if m is None:
            raise _reject("Expected a '@@ -l,n +l,n @@' hunk header", code="PATCH_HUNK_INVALID")
        old_start, new_start = int(m.group(1)), int(m.group(3))
        old_count = int(m.group(2)) if m.group(2) is not None else 1
        new_count = int(m.group(4)) if m.group(4) is not None else 1
        i += 1
        body, i = _read_hunk_body(lines, i, old_count, new_count)
        hunk = Hunk(old_start, old_count, new_start, new_count, tuple(body))
        _check_hunk_position(hunk, hunks)
        hunks.append(hunk)
    if not hunks:
        raise _reject("The diff has no hunks", code="PATCH_EMPTY")
    if not any(ln.op != " " for h in hunks for ln in h.lines):
        raise _reject("The diff changes nothing", code="PATCH_EMPTY")
    return ParsedPatch(path, tuple(hunks))


def _read_hunk_body(
    lines: list[str], i: int, old_count: int, new_count: int
) -> tuple[list[HunkLine], int]:
    if old_count == 0 and new_count == 0:
        raise _reject("Empty hunk", code="PATCH_HUNK_INVALID")
    old_left, new_left = old_count, new_count
    body: list[HunkLine] = []
    old_closed = new_closed = False  # a side ended without newline: nothing may follow on it
    while old_left or new_left:
        if i >= len(lines):
            raise _reject("Hunk is shorter than its header says", code="PATCH_HUNK_INVALID")
        line = lines[i]
        op, content = line[:1], line[1:]
        if op == "\\":
            raise _reject("Misplaced 'No newline' marker", code="PATCH_HUNK_INVALID")
        if op not in (" ", "-", "+"):
            raise _reject(
                "Hunk lines must start with ' ', '-' or '+' (exact context, no fuzz)",
                code="PATCH_HUNK_INVALID",
            )
        uses_old, uses_new = op in " -", op in " +"
        if (uses_old and (old_left == 0 or old_closed)) or (
            uses_new and (new_left == 0 or new_closed)
        ):
            raise _reject("Hunk line counts do not match its header", code="PATCH_HUNK_INVALID")
        old_left -= uses_old
        new_left -= uses_new
        i += 1
        newline = True
        if i < len(lines) and lines[i].startswith("\\ "):
            newline = False
            old_closed |= uses_old
            new_closed |= uses_new
            i += 1
        body.append(HunkLine(op, content, newline))
    if i < len(lines) and lines[i].startswith("\\"):
        raise _reject("Misplaced 'No newline' marker", code="PATCH_HUNK_INVALID")
    return body, i


def _check_hunk_position(hunk: Hunk, previous: list[Hunk]) -> None:
    delta = sum(h.new_count - h.old_count for h in previous)
    if previous:
        last = previous[-1]
        if hunk.old_index < last.old_index + last.old_count:
            raise _reject("Hunks must be ordered and must not overlap", code="PATCH_HUNK_INVALID")
    if (hunk.old_count and hunk.old_start < 1) or hunk.new_index != hunk.old_index + delta:
        raise _reject("Hunk header offsets are inconsistent", code="PATCH_HUNK_INVALID")


def split_lines(text: str) -> list[str]:
    """Split LF text into lines that keep their ``\\n`` (the last one may lack it)."""
    parts = text.split("\n")
    lines = [p + "\n" for p in parts[:-1]]
    if parts[-1]:
        lines.append(parts[-1])
    return lines


def apply_patch(text: str, patch: ParsedPatch) -> str:
    """Apply ``patch`` to LF-normalized ``text`` exactly, or raise :class:`PatchDoesNotApply`."""
    lines = split_lines(text)
    out: list[str] = []
    cursor = 0
    for hunk in patch.hunks:
        start = hunk.old_index
        old = hunk.old_lines()
        if start < cursor or lines[start : start + len(old)] != old:
            raise PatchDoesNotApply(
                f"Hunk at line {hunk.old_start} does not match the base text exactly"
            )
        new = hunk.new_lines()
        end = start + len(old)
        if new and not new[-1].endswith("\n") and end != len(lines):
            raise _reject(
                "'No newline at end of file' is only valid at the end of the file",
                code="PATCH_HUNK_INVALID",
            )
        out.extend(lines[cursor:start])
        out.extend(new)
        cursor = end
    out.extend(lines[cursor:])
    for line in out[:-1]:  # only the last line may lack its newline
        if not line.endswith("\n"):
            raise PatchDoesNotApply("The patch would join lines; check 'No newline' markers")
    return "".join(out)
