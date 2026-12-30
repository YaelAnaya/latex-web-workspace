"""BibTeX of a :class:`Work`, with the library's conventions (ADR-0009 §3): key
``he2016deep``, lowercase fields, ``--`` in page ranges, LaTeX-safe text."""

from __future__ import annotations

import re

from .model import Work, ascii_fold, fold, surname

_STOP = frozenset(
    "a an the on of in for and to with from by at is are el la los las un una de del en y".split()
)
_ESCAPES = {
    "&": r"\&", "%": r"\%", "#": r"\#", "_": r"\_", "$": r"\$",
    "~": r"\textasciitilde{}", "^": r"\textasciicircum{}",
}  # fmt: skip
_VENUE_FIELD = {"article": "journal", "inproceedings": "booktitle", "incollection": "booktitle"}


def escape(value: str) -> str:
    """Braces and backslashes are dropped, so a value can never close its own field."""
    return "".join(_ESCAPES.get(c, c) for c in re.sub(r"[{}\\]", "", value))


def suggest_key(work: Work) -> str:
    author = fold(surname(work.authors[0])) if work.authors else ""
    words = (re.sub(r"[^a-z0-9]", "", ascii_fold(w)) for w in (work.title or "").split())
    word = next((w for w in words if len(w) > 1 and w not in _STOP), "")
    key = f"{author}{work.year or ''}{word}"
    return re.sub(r"[^a-z0-9]", "", key)[:100] or "reference"


def to_bibtex(work: Work) -> str:
    authors = [escape(a) for a in work.authors]
    if authors and not work.authors_complete:
        authors.append("others")
    pages = re.sub(r"\s*[-‐-―]+\s*", "--", work.pages) if work.pages else None
    fields: list[tuple[str, str | None]] = [
        ("author", " and ".join(authors) or None),
        ("title", escape(work.title) if work.title else None),
        (_VENUE_FIELD.get(work.entry_type, "howpublished"), escape(work.venue or "") or None),
        ("year", str(work.year) if work.year else None),
        ("volume", escape(work.volume or "") or None),
        ("number", escape(work.number or "") or None),
        ("pages", escape(pages) if pages else None),
        ("publisher", escape(work.publisher or "") or None),
        ("issn", escape(work.issn or "") or None),
        ("isbn", escape(work.isbn or "") or None),
        ("doi", work.doi),
    ]
    if work.entry_type == "book":
        fields = [(n, v) for n, v in fields if n != "howpublished"]
    lines = [f"  {name} = {{{value}}}," for name, value in fields if value]
    return "\n".join([f"@{work.entry_type}{{{suggest_key(work)},", *lines, "}"]) + "\n"
