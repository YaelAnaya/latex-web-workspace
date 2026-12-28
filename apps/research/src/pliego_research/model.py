"""One article as every provider's answer is normalised to, and how answers are merged."""

from __future__ import annotations

import html
import re
import unicodedata
from collections.abc import Iterable
from dataclasses import dataclass, field, replace
from difflib import SequenceMatcher
from typing import Any

_DOI_PREFIX = re.compile(r"^(?:https?://(?:dx\.)?doi\.org/|doi:)\s*", re.IGNORECASE)
_DOI = re.compile(r"^10\.\d{4,9}/[^\s\"{}<>\\]+$")
_TAG = re.compile(r"</?[a-zA-Z][^<>]*>")
_NOT_WORD = re.compile(r"[\W_]+")
_YEAR = re.compile(r"\b(1[5-9]\d{2}|20\d{2})\b")

#: Publishers describe their own articles better than an index does.
PRIORITY = ("ieee", "springer", "scopus")
SAME_TITLE = 0.92


def normalize_doi(value: object) -> str | None:
    """Lowercase, without resolver prefix; ``None`` unless it is shaped like a DOI."""
    if not isinstance(value, str):
        return None
    doi = _DOI_PREFIX.sub("", value.strip()).strip().lower()
    return doi if _DOI.match(doi) else None


def text(value: object) -> str | None:
    """Plain text of a metadata value: entities decoded, tags dropped, whitespace collapsed."""
    if value is None or isinstance(value, dict | list | bool):
        return None
    clean = " ".join(_TAG.sub("", html.unescape(str(value))).split())
    return clean or None


def year_of(value: object) -> int | None:
    found = _YEAR.search(str(value or ""))
    return int(found.group(1)) if found else None


def ascii_fold(value: str | None) -> str:
    decomposed = unicodedata.normalize("NFKD", value or "")
    return "".join(c for c in decomposed if not unicodedata.combining(c)).casefold()


def fold(value: str | None) -> str:
    """Letters and digits only, without case or accents."""
    return _NOT_WORD.sub("", ascii_fold(value))


def surname(author: str) -> str:
    """``He, Kaiming`` and ``Kaiming He`` both give ``He``."""
    if "," in author:
        return author.split(",", 1)[0].strip()
    parts = author.split()
    return parts[-1] if parts else ""


def title_similarity(a: str | None, b: str | None) -> float:
    left, right = fold(a), fold(b)
    return SequenceMatcher(None, left, right).ratio() if left and right else 0.0


@dataclass(frozen=True, slots=True)
class Work:
    provider_ids: dict[str, str]
    title: str | None = None
    authors: tuple[str, ...] = ()
    #: False when the provider only gave the first author.
    authors_complete: bool = True
    year: int | None = None
    entry_type: str = "misc"
    venue: str | None = None
    volume: str | None = None
    number: str | None = None
    pages: str | None = None
    publisher: str | None = None
    issn: str | None = None
    isbn: str | None = None
    doi: str | None = None
    open_access: bool | None = None
    retracted: bool = False
    cited_by: dict[str, int] = field(default_factory=dict)
    urls: dict[str, str] = field(default_factory=dict)
    #: Fields on which the merged sources disagree: ``{field: {source: value}}``.
    discrepancies: dict[str, dict[str, Any]] = field(default_factory=dict)

    @property
    def sources(self) -> list[str]:
        return [p for p in PRIORITY if p in self.provider_ids]

    @property
    def id(self) -> str:
        if self.doi:
            return f"doi:{self.doi}"
        source = self.sources[0]
        return f"{source}:{self.provider_ids[source]}"

    @property
    def url(self) -> str | None:
        return next((self.urls[s] for s in PRIORITY if s in self.urls), None)

    def to_dict(self) -> dict[str, Any]:
        data: dict[str, Any] = {
            "id": self.id,
            "title": self.title,
            "authors": list(self.authors),
            "authorsComplete": self.authors_complete,
            "year": self.year,
            "type": self.entry_type,
            "venue": self.venue,
            "volume": self.volume,
            "number": self.number,
            "pages": self.pages,
            "publisher": self.publisher,
            "doi": self.doi,
            "openAccess": self.open_access,
            "retracted": self.retracted,
            "citedBy": self.cited_by or None,
            "sources": self.sources,
            "urls": self.urls or None,
            "discrepancies": self.discrepancies or None,
        }
        return {k: v for k, v in data.items() if v is not None}


def _same_work(a: Work, b: Work) -> bool:
    if a.doi and b.doi:
        return a.doi == b.doi
    if not fold(a.title) or fold(a.title) != fold(b.title):
        return False
    if a.year and b.year and a.year != b.year:
        return False
    if a.authors and b.authors:
        return fold(surname(a.authors[0])) == fold(surname(b.authors[0]))
    return True


_FILL = (
    "title", "year", "venue", "volume", "number", "pages", "publisher", "issn", "isbn", "doi",
    "open_access",
)  # fmt: skip


def merge(a: Work, b: Work) -> Work:
    """The same article from two sources: the better source wins, the other fills the gaps."""
    if PRIORITY.index(b.sources[0]) < PRIORITY.index(a.sources[0]):
        a, b = b, a
    changes: dict[str, Any] = {name: getattr(b, name) for name in _FILL if getattr(a, name) is None}
    if (b.authors_complete and not a.authors_complete) or not a.authors:
        changes["authors"], changes["authors_complete"] = b.authors, b.authors_complete
    if a.entry_type == "misc":
        changes["entry_type"] = b.entry_type
    found = {k: dict(v) for k, v in (b.discrepancies | a.discrepancies).items()}

    def differ(name: str, left: Any, right: Any) -> None:
        found.setdefault(name, {}).update({a.sources[0]: left, b.sources[0]: right})

    if a.title and b.title and title_similarity(a.title, b.title) < SAME_TITLE:
        differ("title", a.title, b.title)
    if a.year and b.year and a.year != b.year:
        differ("year", a.year, b.year)
    return replace(
        a,
        **changes,
        provider_ids=b.provider_ids | a.provider_ids,
        retracted=a.retracted or b.retracted,
        cited_by=b.cited_by | a.cited_by,
        urls=b.urls | a.urls,
        discrepancies=found,
    )


def deduplicate(works: Iterable[Work]) -> list[Work]:
    """One record per article, in order of first appearance."""
    out: list[Work] = []
    for work in works:
        for i, known in enumerate(out):
            if _same_work(known, work):
                out[i] = merge(known, work)
                break
        else:
            out.append(work)
    return out


def interleave(lists: Iterable[list[Work]]) -> list[Work]:
    """Best result of each provider first, then the second of each…"""
    pending = [list(items) for items in lists]
    out: list[Work] = []
    for rank in range(max((len(items) for items in pending), default=0)):
        out.extend(items[rank] for items in pending if rank < len(items))
    return out
