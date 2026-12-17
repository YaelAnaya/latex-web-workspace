"""BibTeX ⇄ library references, shared by the library and the generated-file use cases.

The tolerant parser and the serializer are injected (infrastructure); this module only maps
parsed entries to :class:`~latex_api.domain.library.ReferenceData` and renders ``pliego.bib``.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING

from latex_api.domain.library import (
    LIBRARY_FILE_HEADER,
    ReferenceData,
    fold,
    limit_problem,
    normalize_doi,
)

from .bibliography_service import PARSE_MESSAGES

if TYPE_CHECKING:
    from latex_api.infrastructure.bibliography.parser import BibEntry, ParseResult

Parse = Callable[[str], "ParseResult"]
Serialize = Callable[[Iterable[tuple[str, str, Sequence[tuple[str, str]]]]], str]


@dataclass(frozen=True, slots=True)
class BibtexWarning:
    kind: str  # malformed | invalid | duplicate-key
    message: str
    line: int | None = None
    key: str | None = None
    reason: str | None = None


@dataclass(frozen=True, slots=True)
class ParsedBibtex:
    references: list[ReferenceData]  # valid entries, in source order
    warnings: list[BibtexWarning]
    entry_count: int  # every parsed entry, including the invalid ones


def clean_text(text: str) -> str:
    """BOM stripped, line endings normalised to ``\\n`` (as the editor sees ``.bib`` files)."""
    if text.startswith("﻿"):
        text = text[1:]
    return text.replace("\r\n", "\n").replace("\r", "\n")


def _plain(entry: BibEntry, name: str) -> str | None:
    field = entry.field(name)
    return field.plain if field is not None and field.plain else None


def to_reference_data(entry: BibEntry) -> ReferenceData:
    return ReferenceData(
        citekey=entry.key,
        entry_type=entry.type,
        fields=tuple((f.name, f.value) for f in entry.fields),
        doi=normalize_doi(_plain(entry, "doi")),
        author=_plain(entry, "author"),
        title=_plain(entry, "title"),
        year=_plain(entry, "year") or _plain(entry, "date"),
    )


def parse_references(text: str, parse: Parse) -> ParsedBibtex:
    result = parse(clean_text(text))
    warnings = [
        BibtexWarning(
            "malformed",
            PARSE_MESSAGES.get(w.code, "Malformed BibTeX"),
            line=w.line,
            reason=w.code,
        )
        for w in result.warnings
    ]
    references: list[ReferenceData] = []
    for entry in result.entries:
        data = to_reference_data(entry)
        problem = limit_problem(data)
        if problem is not None:
            warnings.append(BibtexWarning("invalid", problem, key=entry.key))
            continue
        references.append(data)
    return ParsedBibtex(references, warnings, len(result.entries))


def sort_key(data: ReferenceData) -> tuple[str, str]:
    return (fold(data.citekey), data.citekey)


def serialize(references: Iterable[ReferenceData], write: Serialize) -> str:
    ordered = sorted(references, key=sort_key)
    return write((r.entry_type, r.citekey, r.fields) for r in ordered)


def render_library_file(references: Iterable[ReferenceData], write: Serialize) -> bytes:
    """The generated file: header, blank line, then the references sorted by citekey."""
    body = serialize(references, write)
    text = LIBRARY_FILE_HEADER + ("\n" + body if body else "")
    return text.encode("utf-8")
