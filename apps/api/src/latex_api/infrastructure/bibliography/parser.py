"""Tolerant BibTeX parser with input ranges (M6-01, FR-11).

The TypeScript twin lives in ``apps/web/src/features/bibliography/lib/parser.ts``. Both are
verified against the same fixtures in ``tests/fixtures/bibtex/*.json``: change one, change the
other. Behaviour in short (BibTeX semantics, no backslash escaping):

* Text outside entries is a comment; an entry starts at any ``@``. Entry types and field names
  are lowercased, whitespace is ASCII ``" \\t\\n\\r\\f\\v"`` only.
* ``@comment{…}`` is skipped as a balanced group, ``@string`` is parsed like a field list and
  ``@preamble`` like one value; neither produces an entry.
* A value is one or more parts joined by ``#``: ``{…}`` (nested braces), ``"…"`` (braces nest,
  the quote closes at depth 0) or a bare token (number or macro name). The value is kept raw.
* A malformed entry adds a warning and is dropped; scanning resumes right after its opening
  delimiter (so later entries survive an unterminated one).
* Ranges are half-open ``[start, end)`` offsets in **UTF-16 code units** (CodeMirror/JS
  offsets), so they can be used directly on an editor buffer.
"""

from __future__ import annotations

import re
from bisect import bisect_left
from dataclasses import dataclass

WS = " \t\n\r\f\v"
_TYPE_EXTRA = "_-:"
_WS_RUN = re.compile(r"[ \t\n\r\f\v]+")
_ASTRAL = re.compile("[\U00010000-\U0010ffff]")


@dataclass(frozen=True, slots=True)
class Span:
    start: int
    end: int


@dataclass(frozen=True, slots=True)
class BibField:
    name: str
    range: Span  # name start .. value end
    name_range: Span
    value_range: Span
    value: str  # raw source of the value (delimiters and ``#`` kept)
    plain: str  # delimiters stripped, braces removed, whitespace collapsed


@dataclass(frozen=True, slots=True)
class BibEntry:
    type: str
    key: str
    range: Span  # ``@`` .. closing delimiter (inclusive)
    key_range: Span
    fields: tuple[BibField, ...]

    def field(self, name: str) -> BibField | None:
        for f in self.fields:
            if f.name == name:
                return f
        return None


@dataclass(frozen=True, slots=True)
class ParseWarning:
    code: str
    range: Span
    line: int  # 1-based


@dataclass(frozen=True, slots=True)
class ParseResult:
    entries: tuple[BibEntry, ...]
    warnings: tuple[ParseWarning, ...]


class _Malformed(Exception):
    def __init__(self, code: str, pos: int, resume: int) -> None:
        super().__init__(code)
        self.code = code
        self.pos = pos
        self.resume = resume


def _plain(parts: list[str]) -> str:
    joined = "".join(parts)
    out: list[str] = []
    prev = ""
    for ch in joined:
        if (ch == "{" or ch == "}") and prev != "\\":
            prev = ch
            continue
        out.append(ch)
        prev = ch
    return _WS_RUN.sub(" ", "".join(out)).strip(WS)


class _Parser:
    def __init__(self, text: str) -> None:
        self.text = text
        self.n = len(text)
        self.entries: list[BibEntry] = []
        self.warnings: list[tuple[str, int]] = []

    def ws(self, i: int) -> int:
        text, n = self.text, self.n
        while i < n and text[i] in WS:
            i += 1
        return i

    def run(self) -> None:
        i = 0
        while True:
            at = self.text.find("@", i)
            if at < 0:
                return
            try:
                i = self.block(at)
            except _Malformed as exc:
                self.warnings.append((exc.code, exc.pos))
                i = exc.resume

    def block(self, at: int) -> int:
        text, n = self.text, self.n
        j = self.ws(at + 1)
        type_start = j
        while j < n and (text[j].isascii() and (text[j].isalnum() or text[j] in _TYPE_EXTRA)):
            j += 1
        if j == type_start:
            raise _Malformed("missing-type", j, at + 1)
        kind = text[type_start:j].lower()
        j = self.ws(j)
        has_open = j < n and text[j] in "{("
        if kind == "comment":
            return self.skip_group(j) if has_open else j
        if not has_open:
            raise _Malformed("missing-open", j, at + 1)
        close = "}" if text[j] == "{" else ")"
        body = j + 1
        if kind == "string":
            return self.fields(body, close, body, None)
        if kind == "preamble":
            i = self.ws(body)
            if i < n and text[i] == close:
                return i + 1
            _, end, _ = self.value(i, close, body)
            i = self.ws(end)
            if i >= n:
                raise _Malformed("unexpected-eof", n, body)
            if text[i] != close:
                raise _Malformed("expected-comma", i, body)
            return i + 1
        return self.entry(at, kind, close, body)

    def skip_group(self, j: int) -> int:
        text, n = self.text, self.n
        opener = text[j]
        closer = "}" if opener == "{" else ")"
        depth = 0
        i = j
        while i < n:
            ch = text[i]
            if ch == opener:
                depth += 1
            elif ch == closer:
                depth -= 1
                if depth == 0:
                    return i + 1
            i += 1
        return j + 1  # unbalanced: ignore silently, resume after the opener

    def entry(self, at: int, kind: str, close: str, body: int) -> int:
        text, n = self.text, self.n
        i = self.ws(body)
        key_start = i
        stop = ',{}="' + (")" if close == ")" else "")
        while i < n and text[i] not in WS and text[i] not in stop:
            i += 1
        if i == key_start:
            raise _Malformed("unexpected-eof" if i >= n else "missing-key", i, body)
        key = text[key_start:i]
        key_range = Span(key_start, i)
        i = self.ws(i)
        if i >= n:
            raise _Malformed("unexpected-eof", n, body)
        if text[i] == ",":
            i += 1
        elif text[i] != close:
            raise _Malformed("expected-comma", i, body)
        fields: list[BibField] = []
        end = self.fields(i, close, body, fields)
        self.entries.append(BibEntry(kind, key, Span(at, end), key_range, tuple(fields)))
        return end

    def fields(self, i: int, close: str, body: int, out: list[BibField] | None) -> int:
        text, n = self.text, self.n
        name_stop = '=,{}"#' + (")" if close == ")" else "")
        while True:
            i = self.ws(i)
            if i >= n:
                raise _Malformed("unexpected-eof", n, body)
            ch = text[i]
            if ch == close:
                return i + 1
            if ch == ",":
                i += 1
                continue
            name_start = i
            while i < n and text[i] not in WS and text[i] not in name_stop:
                i += 1
            if i == name_start:
                raise _Malformed("expected-field-name", i, body)
            name_end = i
            i = self.ws(i)
            if i >= n:
                raise _Malformed("unexpected-eof", n, body)
            if text[i] != "=":
                raise _Malformed("expected-equals", i, body)
            i = self.ws(i + 1)
            value_start, value_end, plain = self.value(i, close, body)
            if out is not None:
                out.append(
                    BibField(
                        name=text[name_start:name_end].lower(),
                        range=Span(name_start, value_end),
                        name_range=Span(name_start, name_end),
                        value_range=Span(value_start, value_end),
                        value=text[value_start:value_end],
                        plain=plain,
                    )
                )
            i = self.ws(value_end)
            if i >= n:
                raise _Malformed("unexpected-eof", n, body)
            if text[i] == ",":
                i += 1
            elif text[i] != close:
                raise _Malformed("expected-comma", i, body)

    def value(self, i: int, close: str, body: int) -> tuple[int, int, str]:
        text, n = self.text, self.n
        bare_stop = ',#{}"' + (")" if close == ")" else "")
        start = i
        parts: list[str] = []
        while True:
            if i >= n:
                raise _Malformed("unexpected-eof", n, body)
            ch = text[i]
            if ch == "{":
                depth = 0
                j = i
                while j < n:
                    if text[j] == "{":
                        depth += 1
                    elif text[j] == "}":
                        depth -= 1
                        if depth == 0:
                            break
                    j += 1
                if j >= n:
                    raise _Malformed("unexpected-eof", n, body)
                parts.append(text[i + 1 : j])
                end = j + 1
            elif ch == '"':
                depth = 0
                j = i + 1
                while j < n:
                    c = text[j]
                    if c == "{":
                        depth += 1
                    elif c == "}" and depth > 0:
                        depth -= 1
                    elif c == '"' and depth == 0:
                        break
                    j += 1
                if j >= n:
                    raise _Malformed("unexpected-eof", n, body)
                parts.append(text[i + 1 : j])
                end = j + 1
            else:
                j = i
                while j < n and text[j] not in WS and text[j] not in bare_stop:
                    j += 1
                if j == i:
                    raise _Malformed("expected-value", i, body)
                parts.append(text[i:j])
                end = j
            i = self.ws(end)
            if i < n and text[i] == "#":
                i = self.ws(i + 1)
                continue
            return start, end, _plain(parts)


def _utf16_mapper(text: str):
    """Code-point offset -> UTF-16 code-unit offset (identity unless astral characters)."""
    astral = [m.start() for m in _ASTRAL.finditer(text)]
    if not astral:
        return lambda offset: offset
    return lambda offset: offset + bisect_left(astral, offset)


def parse_bibtex(text: str) -> ParseResult:
    parser = _Parser(text)
    parser.run()
    u = _utf16_mapper(text)

    def span(s: Span) -> Span:
        return Span(u(s.start), u(s.end))

    entries = tuple(
        BibEntry(
            type=e.type,
            key=e.key,
            range=span(e.range),
            key_range=span(e.key_range),
            fields=tuple(
                BibField(
                    name=f.name,
                    range=span(f.range),
                    name_range=span(f.name_range),
                    value_range=span(f.value_range),
                    value=f.value,
                    plain=f.plain,
                )
                for f in e.fields
            ),
        )
        for e in parser.entries
    )
    warnings = tuple(
        ParseWarning(
            code=code,
            range=Span(u(pos), u(min(pos + 1, len(text)))),
            line=text.count("\n", 0, pos) + 1,
        )
        for code, pos in parser.warnings
    )
    return ParseResult(entries, warnings)
