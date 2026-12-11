"""Turn a TeX / BibTeX / Biber / latexmk log into diagnostics.

Rules:

* A location is reported only when the log states it (``file:line:`` from
  ``-file-line-error``, or ``on input line N`` / ``lines A--B`` combined with the file the
  log says is currently open). Anything that cannot be mapped to a manifest file gets no
  path and no line. Nothing is guessed.
* Paths are mapped back to manifest-relative form; files outside the manifest (packages,
  classes, the output directory) never get a path.
* Lines are converted from the log's 1-based numbering to the contract's 0-based one.
"""

from __future__ import annotations

import posixpath
import re
from collections.abc import Collection
from pathlib import Path

from latexws_contracts.spool import Diagnostic

MAX_DIAGNOSTICS = 500
MAX_RAW = 1200
MAX_MESSAGE = 500

_FILE_LINE_ERROR = re.compile(
    r"^(?P<file>[^:\n]*?\.[A-Za-z0-9]{1,6}):(?P<line>\d+):\s*(?P<msg>\S.*)$"
)
_BANG = re.compile(r"^! (?P<msg>.+)$")
_TEX_WARNING = re.compile(
    r"^(?P<kind>LaTeX|Package [^\s:]+|Class [^\s:]+|LaTeX Font|Font|Module [^\s:]+) "
    r"Warning: (?P<msg>.*)$"
)
_TEX_INFO = re.compile(r"^(?:LaTeX|Package [^\s:]+|Class [^\s:]+) Info: (?P<msg>.*)$")
_CONTINUATION = re.compile(r"^\((?P<who>[^)\s]+)\)\s+(?P<msg>.*)$")
_INPUT_LINE = re.compile(r"on input line (?P<line>\d+)\.?")
_BOX = re.compile(
    r"^(?P<kind>Overfull|Underfull) \\(?P<box>[hv]box) \((?P<detail>[^)]*)\) "
    r"(?P<where>.*)$"
)
_BOX_LINES = re.compile(r"(?:in paragraph|in alignment|in vertical mode)? ?at lines? (?P<a>\d+)")
_BOX_DETECTED = re.compile(r"detected at line (?P<line>\d+)")
_BIBTEX_AT = re.compile(r"^(?P<msg>.*?)---line (?P<line>\d+) of file (?P<file>.+)$")
_BIBTEX_WARN = re.compile(r"^Warning--(?P<msg>.+)$")
_BIBTEX_CANT_OPEN = re.compile(r"^I couldn't open (?P<what>.+)$")
_BIBER = re.compile(r"^(?:\[\d+\]\s*)?(?:\S+\s+)?(?P<lvl>WARN|ERROR) - (?P<msg>.*)$")
_OPEN_FILE = re.compile(r"\((?P<name>[^\s()]+)")
_LATEXMK_ERR = re.compile(r"^Latexmk: (?P<msg>(?:Errors?|Failed|Could not|Cannot).*)$")

# Lines inside a typeset-box dump: their parentheses are document text, not file markers.
_BOX_DUMP = re.compile(r"^\s*(?:\[\]|\\[A-Za-z]+\d?/|\\(?:OT|T|U|OML|OMS|OMX|LY|TU)\d)")


def _clip(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1] + "…"


class PathMapper:
    """Map log file names to manifest-relative paths."""

    def __init__(self, src_root: Path, manifest_paths: Collection[str]) -> None:
        self.manifest = set(manifest_paths)
        roots = {str(src_root), str(src_root.resolve())}
        self.roots = tuple(sorted((r.rstrip("/") for r in roots), key=len, reverse=True))

    def map(self, name: str | None) -> str | None:
        if not name:
            return None
        name = name.strip()
        if name.startswith("/"):
            for root in self.roots:
                if name == root or name.startswith(root + "/"):
                    name = name[len(root) + 1 :]
                    break
            else:
                return None
        normalized = posixpath.normpath(name)
        if normalized.startswith("../") or normalized in ("..", "."):
            return None
        return normalized if normalized in self.manifest else None


class _FileStack:
    """Heuristic open-file stack built from ``(file`` / ``)`` markers in the TeX output."""

    def __init__(self, mapper: PathMapper) -> None:
        self.mapper = mapper
        self.stack: list[str | None] = []

    def feed(self, line: str) -> None:
        if _BOX_DUMP.match(line):
            return
        i = 0
        while i < len(line):
            ch = line[i]
            if ch == "(":
                match = _OPEN_FILE.match(line, i)
                name = match.group("name") if match else None
                # A real file marker looks like a path; anything else is prose and is
                # tracked only so its closing ')' does not pop a real file.
                looks_like_file = name is not None and (
                    "/" in name or re.search(r"\.[A-Za-z0-9]{1,5}$", name) is not None
                )
                self.stack.append(self.mapper.map(name) if looks_like_file else None)
                i += match.end() - i if match and looks_like_file else 1
                continue
            if ch == ")" and self.stack:
                self.stack.pop()
            i += 1

    @property
    def current(self) -> str | None:
        return self.stack[-1] if self.stack else None


def _excerpt(lines: list[str], start: int, *, extra: int = 4) -> str:
    """The message line plus its following context, up to a blank line."""
    out = [lines[start]]
    for follow in lines[start + 1 : start + 1 + extra]:
        if not follow.strip():
            break
        out.append(follow)
    return _clip("\n".join(out), MAX_RAW)


_RUN_MARKER = re.compile(r"^Run number \d+ of rule '(?P<rule>.*)'$")


def _last_runs(lines: list[str]) -> list[list[str]]:
    """Split a latexmk log into per-run segments and keep only the final run of each rule.

    latexmk runs ``pdflatex`` several times; warnings of early passes ("Reference undefined")
    are normally resolved by the last one and would only be noise.
    """
    segments: list[tuple[str | None, list[str]]] = [(None, [])]
    for line in lines:
        marker = _RUN_MARKER.match(line)
        if marker:
            segments.append((marker.group("rule"), []))
        segments[-1][1].append(line)
    last_index: dict[str | None, int] = {}
    for index, (rule, _) in enumerate(segments):
        last_index[rule] = index
    return [seg for index, (rule, seg) in enumerate(segments) if last_index[rule] == index]


def parse_log(
    text: str,
    *,
    src_root: Path,
    manifest_paths: Collection[str],
) -> list[Diagnostic]:
    """Diagnostics of the final run of every latexmk rule found in ``text``."""
    mapper = PathMapper(src_root, manifest_paths)
    found: list[Diagnostic] = []
    seen: set[tuple[str, str, str | None, int | None]] = set()
    for segment in _last_runs(text.splitlines()):
        _parse_segment(segment, mapper, found, seen)
    return found


def _parse_segment(
    lines: list[str],
    mapper: PathMapper,
    found: list[Diagnostic],
    seen: set[tuple[str, str, str | None, int | None]],
) -> None:
    stack = _FileStack(mapper)

    def add(
        severity: str,
        message: str,
        *,
        source: str = "tex",
        path: str | None = None,
        line: int | None = None,
        raw: str = "",
    ) -> None:
        message = _clip(" ".join(message.split()), MAX_MESSAGE)
        zero_based = max(line - 1, 0) if (line is not None and path is not None) else None
        key = (severity, message, path, zero_based)
        if key in seen or len(found) >= MAX_DIAGNOSTICS:
            return
        seen.add(key)
        found.append(
            Diagnostic(
                severity=severity,  # type: ignore[arg-type]
                message=message,
                source=source,  # type: ignore[arg-type]
                path=path,
                line=zero_based,
                raw=raw,
            )
        )

    n = len(lines)
    i = 0
    while i < n:
        line = lines[i]

        # --- file-line-error: ./main.tex:4: Undefined control sequence.
        m = _FILE_LINE_ERROR.match(line)
        if m and not line.startswith(("Latexmk:", "Rule ")):
            message = m.group("msg")
            if not message.startswith("==> Fatal error occurred"):
                path = mapper.map(m.group("file"))
                add(
                    "error",
                    message,
                    path=path,
                    line=int(m.group("line")) if path else None,
                    raw=_excerpt(lines, i),
                )
            i += 1
            continue

        # --- "! ..." errors without a file prefix: no reliable location.
        m = _BANG.match(line)
        if m:
            message = m.group("msg").strip()
            if not message.lstrip().startswith("==> Fatal error occurred"):
                add("error", message, raw=_excerpt(lines, i))
            i += 1
            continue

        # --- (La)TeX warnings, possibly continued on "(pkg) ..." lines.
        m = _TEX_WARNING.match(line)
        if m:
            parts = [m.group("msg").strip()]
            j = i + 1
            while j < n and (cont := _CONTINUATION.match(lines[j])):
                parts.append(cont.group("msg").strip())
                j += 1
            message = " ".join(p for p in parts if p)
            loc = _INPUT_LINE.search(message)
            path = stack.current if loc else None
            add(
                "warning",
                message,
                path=path,
                line=int(loc.group("line")) if loc and path else None,
                raw=_excerpt(lines, i, extra=max(j - i, 1)),
            )
            i = j
            continue

        # --- Overfull/Underfull boxes.
        m = _BOX.match(line)
        if m:
            where = m.group("where")
            start: int | None = None
            if lm := _BOX_LINES.search(where):
                start = int(lm.group("a"))
            elif lm := _BOX_DETECTED.search(where):
                start = int(lm.group("line"))
            path = stack.current if start is not None else None
            add(
                "warning",
                line.strip(),
                path=path,
                line=start if path else None,
                raw=_excerpt(lines, i, extra=3),
            )
            i += 1
            continue

        # --- BibTeX
        m = _BIBTEX_AT.match(line)
        if m and "file" in line:
            file_part = m.group("file").strip()
            path = mapper.map(file_part)
            message = m.group("msg").strip() or (lines[i - 1].strip() if i else "BibTeX error")
            add(
                "error",
                message,
                source="bibtex",
                path=path,
                line=int(m.group("line")) if path else None,
                raw=_excerpt(lines, i, extra=3),
            )
            i += 1
            continue
        m = _BIBTEX_WARN.match(line)
        if m:
            add("warning", m.group("msg"), source="bibtex", raw=line)
            i += 1
            continue
        m = _BIBTEX_CANT_OPEN.match(line)
        if m:
            add("error", line.strip(), source="bibtex", raw=line)
            i += 1
            continue

        # --- Biber
        m = _BIBER.match(line)
        if m:
            sev = "error" if m.group("lvl") == "ERROR" else "warning"
            add(sev, m.group("msg"), source="biber", raw=line)
            i += 1
            continue

        # --- latexmk's own failure summaries
        m = _LATEXMK_ERR.match(line)
        if m:
            add("error", line.strip(), source="latexmk", raw=line)
            i += 1
            continue

        stack.feed(line)
        i += 1
