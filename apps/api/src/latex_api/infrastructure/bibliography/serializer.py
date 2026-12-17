"""BibTeX writer, the inverse of :mod:`.parser` for parsed entries (ADR-0007 §3).

Each entry is written as ``@type{key,\\n  name = value,\\n}`` with the **raw** value exactly as
parsed (delimiters, ``#`` concatenations, macros and nested braces kept), so
``parse_bibtex(serialize_entries(x))`` yields the same types, keys and ``(name, value)`` pairs.
Entries always use braces as the outer delimiter (keys and bare values never contain ``{``, ``}``
or ``,``) and raw values are self-delimiting, so no escaping is needed.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence


def serialize_entry(entry_type: str, key: str, fields: Sequence[tuple[str, str]]) -> str:
    lines = [f"@{entry_type}{{{key},"]
    lines.extend(f"  {name} = {value}," for name, value in fields)
    lines.append("}")
    return "\n".join(lines) + "\n"


def serialize_entries(entries: Iterable[tuple[str, str, Sequence[tuple[str, str]]]]) -> str:
    """Entries separated by one blank line, in the given order."""
    return "\n".join(serialize_entry(t, k, f) for t, k, f in entries)
