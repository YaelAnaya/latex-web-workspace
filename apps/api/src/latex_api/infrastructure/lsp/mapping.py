"""Translate raw LSP results into the domain DTOs of ``latexws_contracts.lsp``.

Language-server output is treated as untrusted: every field is type-checked, strings are
sanitized and bounded, list sizes are capped and locations outside the project are dropped.
"""

from __future__ import annotations

import re
from typing import Any, Literal

from latexws_contracts.lsp import (
    MAX_POSITION,
    LspCompletionItem,
    LspCompletionResult,
    LspDiagnostic,
    LspDocumentSymbol,
    LspHover,
    LspLocation,
    LspPosition,
    LspRange,
    LspTextEdit,
)

from .sanitize import MAX_LABEL_CHARS, sanitize_markdown, sanitize_plain
from .uris import UriMapper

MAX_COMPLETION_ITEMS = 500
MAX_LOCATIONS = 1000
MAX_SYMBOLS = 5000
MAX_SYMBOL_DEPTH = 32
MAX_DIAGNOSTICS = 1000
MAX_INSERT_CHARS = 16 * 1024

_SEVERITY = {1: "error", 2: "warning", 3: "info", 4: "hint"}
_TAGS = {1: "unnecessary", 2: "deprecated"}
_SNIPPET_PLACEHOLDER = re.compile(r"\$\{\d+(?::([^}]*))?\}")
_SNIPPET_TABSTOP = re.compile(r"\$\d+")


# --- primitives -----------------------------------------------------------------------


def _int(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value if 0 <= value <= MAX_POSITION else None


def parse_position(raw: Any) -> LspPosition | None:
    if not isinstance(raw, dict):
        return None
    line, character = _int(raw.get("line")), _int(raw.get("character"))
    if line is None or character is None:
        return None
    return LspPosition(line=line, character=character)


def parse_range(raw: Any) -> LspRange | None:
    if not isinstance(raw, dict):
        return None
    start, end = parse_position(raw.get("start")), parse_position(raw.get("end"))
    if start is None or end is None:
        return None
    if (end.line, end.character) < (start.line, start.character):
        return None
    return LspRange(start=start, end=end)


def _opt_str(value: Any, limit: int = MAX_LABEL_CHARS) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = sanitize_plain(value, limit=limit)
    return cleaned or None


def _documentation(raw: Any) -> str | None:
    if isinstance(raw, str):
        return sanitize_plain(raw, limit=8192) or None
    if isinstance(raw, dict) and isinstance(raw.get("value"), str):
        if raw.get("kind") == "markdown":
            return sanitize_markdown(raw["value"]) or None
        return sanitize_plain(raw["value"], limit=8192) or None
    return None


def _strip_snippet(text: str) -> str:
    text = _SNIPPET_PLACEHOLDER.sub(lambda m: m.group(1) or "", text)
    return _SNIPPET_TABSTOP.sub("", text)


# --- completion -------------------------------------------------------------------------


def _refs_outside_project(value: Any, uris: UriMapper, *, depth: int = 0) -> bool:
    """True if ``value`` (a completion item's ``data``/``detail``) names a ``file:`` URI that is
    not a valid location inside the project. Bounded walk; non-URI strings are ignored."""
    if depth > 6:
        return False
    if isinstance(value, str):
        return value[:5].lower() == "file:" and uris.to_relative(value) is None
    if isinstance(value, dict):
        return any(
            _refs_outside_project(v, uris, depth=depth + 1) for v in list(value.values())[:64]
        )
    if isinstance(value, list):
        return any(_refs_outside_project(v, uris, depth=depth + 1) for v in value[:64])
    return False


def map_completion_batch(
    raw: Any, uris: UriMapper | None = None
) -> tuple[LspCompletionResult, list[Any]]:
    """Completion items plus the raw TexLab entries they were mapped from (same order and
    length as ``result.items``; used by the session's ``resolve`` cache, never sent to clients).

    With ``uris``, items whose ``data``/``detail`` point at a file outside the project are
    dropped (TexLab follows ``\\input{../x}``; we never surface those files).

    Best effort: TexLab's own item data does not normally carry locations, so items sourced
    from files outside the project can still appear with only their label. We never return the
    location or contents of such files (see README "Known limitations")."""
    if isinstance(raw, list):
        items_raw, incomplete = raw, False
    elif isinstance(raw, dict) and isinstance(raw.get("items"), list):
        items_raw, incomplete = raw["items"], bool(raw.get("isIncomplete", False))
    else:
        return LspCompletionResult(is_incomplete=False, items=[]), []
    items: list[LspCompletionItem] = []
    raws: list[Any] = []
    for entry in items_raw:
        if len(items) >= MAX_COMPLETION_ITEMS:
            incomplete = True
            break
        item = map_completion_item(entry, uris)
        if item is not None:
            items.append(item)
            raws.append(entry)
    return LspCompletionResult(is_incomplete=incomplete, items=items), raws


def map_completion(raw: Any, uris: UriMapper | None = None) -> LspCompletionResult:
    return map_completion_batch(raw, uris)[0]


def map_completion_item(entry: Any, uris: UriMapper | None = None) -> LspCompletionItem | None:
    """One completion item (also the ``completionItem/resolve`` result), sanitized like hover.
    ``data`` is never copied: the DTO's ``data`` is a server-side handle set by the session."""
    if uris is not None and isinstance(entry, dict):
        if _refs_outside_project(entry.get("data"), uris) or _refs_outside_project(
            entry.get("detail"), uris
        ):
            return None
    return _completion_item(entry)


def _completion_item(raw: Any) -> LspCompletionItem | None:
    if not isinstance(raw, dict):
        return None
    label = _opt_str(raw.get("label"))
    if label is None:
        return None
    snippet = raw.get("insertTextFormat") == 2
    text_edit = None
    edit = raw.get("textEdit")
    if isinstance(edit, dict) and isinstance(edit.get("newText"), str):
        # TextEdit, or InsertReplaceEdit (use the replace range).
        rng = parse_range(edit.get("range") or edit.get("replace"))
        new_text = edit["newText"][:MAX_INSERT_CHARS]
        if rng is not None:
            text_edit = LspTextEdit(
                range=rng, new_text=_strip_snippet(new_text) if snippet else new_text
            )
    insert_text = raw.get("insertText")
    if isinstance(insert_text, str):
        insert_text = insert_text[:MAX_INSERT_CHARS]
        insert_text = _strip_snippet(insert_text) if snippet else insert_text
    else:
        insert_text = None
    kind = raw.get("kind")
    return LspCompletionItem(
        label=label,
        kind=kind
        if isinstance(kind, int) and not isinstance(kind, bool) and 0 < kind < 64
        else None,
        detail=_opt_str(raw.get("detail")),
        documentation=_documentation(raw.get("documentation")),
        text_edit=text_edit,
        insert_text=insert_text,
        sort_text=_opt_str(raw.get("sortText")),
        filter_text=_opt_str(raw.get("filterText"), limit=2048),
    )


# --- hover ------------------------------------------------------------------------------


def map_hover(raw: Any) -> LspHover | None:
    if not isinstance(raw, dict):
        return None
    contents = raw.get("contents")
    kind: Literal["markdown", "plaintext"] = "markdown"
    if isinstance(contents, dict) and "kind" in contents:  # MarkupContent
        value = contents.get("value")
        if contents.get("kind") == "plaintext":
            kind, text = "plaintext", sanitize_plain(value, limit=8192)
        else:
            text = sanitize_markdown(value)
    else:  # MarkedString | MarkedString[] (deprecated forms)
        parts = contents if isinstance(contents, list) else [contents]
        chunks = []
        for part in parts[:20]:
            if isinstance(part, str):
                chunks.append(sanitize_markdown(part))
            elif isinstance(part, dict) and isinstance(part.get("value"), str):
                chunks.append(sanitize_plain(part["value"], limit=8192))
        text = "\n\n".join(c for c in chunks if c)
    if not text:
        return None
    return LspHover(contents=text, kind=kind, range=parse_range(raw.get("range")))


# --- locations --------------------------------------------------------------------------


def map_locations(raw: Any, uris: UriMapper) -> list[LspLocation]:
    """``Location | Location[] | LocationLink[]`` → project-relative locations (deduplicated)."""
    entries = raw if isinstance(raw, list) else [raw] if isinstance(raw, dict) else []
    out: list[LspLocation] = []
    seen: set[tuple[str, int, int, int, int]] = set()
    for entry in entries:
        if len(out) >= MAX_LOCATIONS:
            break
        if not isinstance(entry, dict):
            continue
        if "targetUri" in entry:  # LocationLink: precise target is the selection range
            uri = entry.get("targetUri")
            rng = parse_range(entry.get("targetSelectionRange")) or parse_range(
                entry.get("targetRange")
            )
        else:
            uri = entry.get("uri")
            rng = parse_range(entry.get("range"))
        path = uris.to_relative(uri)
        if path is None or rng is None:
            continue
        key = (path, rng.start.line, rng.start.character, rng.end.line, rng.end.character)
        if key in seen:
            continue
        seen.add(key)
        out.append(LspLocation(path=path, range=rng))
    return out


# --- symbols ----------------------------------------------------------------------------


def map_symbols(raw: Any, uris: UriMapper, path: str) -> list[LspDocumentSymbol]:
    if not isinstance(raw, list) or not raw:
        return []
    budget = [MAX_SYMBOLS]
    if all(isinstance(e, dict) and "location" in e for e in raw):
        return _flat_to_tree(raw, uris, path, budget)
    return [s for e in raw if (s := _document_symbol(e, 0, budget)) is not None]


def _document_symbol(raw: Any, depth: int, budget: list[int]) -> LspDocumentSymbol | None:
    if not isinstance(raw, dict) or budget[0] <= 0 or depth > MAX_SYMBOL_DEPTH:
        return None
    name = _opt_str(raw.get("name"))
    rng = parse_range(raw.get("range"))
    if name is None or rng is None:
        return None
    sel = parse_range(raw.get("selectionRange")) or rng
    kind = raw.get("kind")
    budget[0] -= 1
    children_raw = raw.get("children")
    children = []
    if isinstance(children_raw, list):
        children = [
            c for e in children_raw if (c := _document_symbol(e, depth + 1, budget)) is not None
        ]
    return LspDocumentSymbol(
        name=name,
        detail=_opt_str(raw.get("detail")),
        kind=kind if isinstance(kind, int) and not isinstance(kind, bool) else 0,
        range=rng,
        selection_range=sel,
        children=children,
    )


def _key(pos: LspPosition) -> tuple[int, int]:
    return (pos.line, pos.character)


def _contains(outer: LspRange, inner: LspRange) -> bool:
    return _key(outer.start) <= _key(inner.start) and _key(inner.end) <= _key(outer.end)


def _flat_to_tree(
    raw: list[Any], uris: UriMapper, path: str, budget: list[int]
) -> list[LspDocumentSymbol]:
    """``SymbolInformation[]`` → hierarchy by range containment.

    Section-like symbols span until the next heading of the same or higher level, so a
    subsection's range lies inside its section's range: containment reproduces the
    chapter/section/subsection levels without parsing the source.
    """
    flat: list[LspDocumentSymbol] = []
    for entry in raw:
        if budget[0] <= 0:
            break
        location = entry.get("location")
        if not isinstance(location, dict) or uris.to_relative(location.get("uri")) != path:
            continue
        name, rng = _opt_str(entry.get("name")), parse_range(location.get("range"))
        if name is None or rng is None:
            continue
        kind = entry.get("kind")
        budget[0] -= 1
        flat.append(
            LspDocumentSymbol(
                name=name,
                detail=_opt_str(entry.get("containerName")),
                kind=kind if isinstance(kind, int) and not isinstance(kind, bool) else 0,
                range=rng,
                selection_range=rng,
            )
        )
    # Outer symbols first: by start ascending, then by end descending.
    flat.sort(key=lambda s: (_key(s.range.start), tuple(-x for x in _key(s.range.end))))
    roots: list[LspDocumentSymbol] = []
    stack: list[LspDocumentSymbol] = []
    for sym in flat:
        while stack and not _contains(stack[-1].range, sym.range):
            stack.pop()
        if stack and len(stack) <= MAX_SYMBOL_DEPTH:
            stack[-1].children.append(sym)
        else:
            roots.append(sym)
        stack.append(sym)
    return roots


# --- diagnostics ------------------------------------------------------------------------


def map_diagnostics(raw: Any, path: str) -> list[LspDiagnostic]:
    if not isinstance(raw, list):
        return []
    out: list[LspDiagnostic] = []
    for entry in raw[:MAX_DIAGNOSTICS]:
        if not isinstance(entry, dict):
            continue
        rng = parse_range(entry.get("range"))
        message = sanitize_plain(entry.get("message"))
        if rng is None or not message:
            continue
        code = entry.get("code")
        raw_tags = entry.get("tags")
        tags: list[Any] = raw_tags if isinstance(raw_tags, list) else []
        out.append(
            LspDiagnostic(
                message=message,
                severity=_SEVERITY.get(entry.get("severity"), "error"),  # type: ignore[arg-type]
                path=path,
                range=rng,
                code=sanitize_plain(str(code), limit=64)
                if isinstance(code, int | str) and not isinstance(code, bool)
                else None,
                tags=[_TAGS[t] for t in tags if t in _TAGS],  # type: ignore[misc]
            )
        )
    return out
