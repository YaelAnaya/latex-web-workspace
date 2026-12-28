"""The official metadata APIs of IEEE Xplore, Scopus and Springer Nature (ADR-0011).

Each provider turns a :class:`Query` into one request and the answer into :class:`Work` records.
Abstracts are never kept, whatever the API sends. Every field is optional: the published
documentation of these APIs is incomplete, so nothing is assumed to be present.
"""

from __future__ import annotations

import asyncio
import re
import time
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, ClassVar

import httpx

from .model import Work, normalize_doi, text, year_of

PAGE_MAX = 25  # the smallest page cap of the three (Scopus COMPLETE, Springer free plan)
TIMEOUT = 20.0
_SYNTAX = re.compile(r"[\"(){}\[\]*?:\\]")


@dataclass(frozen=True, slots=True)
class Query:
    text: str | None = None
    title: str | None = None
    author: str | None = None
    doi: str | None = None
    provider_id: str | None = None
    year_from: int | None = None
    year_to: int | None = None
    limit: int = 10


class ProviderError(Exception):
    def __init__(self, code: str, message: str, *, retryable: bool = False) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable


def plain(value: str) -> str:
    """User text without the characters any of the query languages gives a meaning."""
    return " ".join(_SYNTAX.sub(" ", value).split())


def _https(value: object) -> str | None:
    url = str(value or "").strip()
    if url.startswith("http://"):
        url = "https://" + url.removeprefix("http://")
    return url if url.startswith("https://") and not re.search(r"\s", url) else None


def _count(value: object) -> int | None:
    try:
        return int(str(value))
    except ValueError:
        return None


def _list(value: object) -> list[Any]:
    if isinstance(value, list):
        return value
    return [] if value is None else [value]


def _dicts(value: object) -> list[dict[str, Any]]:
    return [v for v in _list(value) if isinstance(v, dict)]


def _last_first(name: str | None) -> str | None:
    """Scopus writes ``He K.``; BibTeX would read that as the surname ``K.``."""
    found = re.fullmatch(r"([^,]+?)\s+((?:\w{1,2}\.[-\s]?)+)", name or "")
    return f"{found.group(1)}, {found.group(2).strip()}" if found else name


def _pages(first: object, last: object) -> str | None:
    a, b = text(first), text(last)
    return f"{a}-{b}" if a and b and a != b else a or b


class Provider:
    name: ClassVar[str]
    title: ClassVar[str]
    min_interval: ClassVar[float]  # seconds between requests

    def __init__(self, client: httpx.AsyncClient, key: str) -> None:
        self._http = client
        self._key = key
        self._lock = asyncio.Lock()
        self._last = 0.0

    async def search(self, query: Query) -> list[Work]:
        raise NotImplementedError

    async def _get(
        self, url: str, params: Mapping[str, Any], headers: Mapping[str, str] | None = None
    ) -> dict[str, Any]:
        """Errors never carry the URL: two of the APIs take the key as a query parameter."""
        async with self._lock:
            wait = self._last + self.min_interval - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)
            try:
                resp = await self._http.get(url, params=params, headers=headers, timeout=TIMEOUT)
            except httpx.TimeoutException:
                raise ProviderError(
                    "TIMEOUT", f"{self.title} did not answer in time", retryable=True
                ) from None
            except httpx.HTTPError as exc:
                raise ProviderError(
                    "UNREACHABLE",
                    f"Could not reach {self.title} ({type(exc).__name__})",
                    retryable=True,
                ) from None
            finally:
                self._last = time.monotonic()
        if resp.status_code in (401, 403):
            raise ProviderError("ACCESS_DENIED", self._denied())
        if resp.status_code == 429:
            raise ProviderError(
                "QUOTA_EXCEEDED", f"The {self.title} quota or rate limit was reached"
            )
        if resp.status_code != 200:
            raise ProviderError(
                "BAD_STATUS",
                f"{self.title} answered HTTP {resp.status_code}",
                retryable=resp.status_code >= 500,
            )
        try:
            body = resp.json()
        except ValueError:
            body = None
        if not isinstance(body, dict):
            raise ProviderError("BAD_ANSWER", f"{self.title} did not answer with a JSON object")
        return body

    def _denied(self) -> str:
        return f"{self.title} refused the API key"


class Ieee(Provider):
    name = "ieee"
    title = "IEEE Xplore"
    min_interval = 0.25
    URL = "https://ieeexploreapi.ieee.org/api/v1/search/articles"

    async def search(self, query: Query) -> list[Work]:
        params: dict[str, Any] = {"apikey": self._key, "max_records": query.limit}
        if query.doi:
            params["doi"] = query.doi
        elif query.provider_id:
            params["article_number"] = query.provider_id
        else:
            for name, value in (
                ("querytext", query.text),
                ("article_title", query.title),
                ("author", query.author),
            ):
                if value and plain(value):
                    params[name] = plain(value)
            if query.year_from:
                params["start_year"] = query.year_from
            if query.year_to:
                params["end_year"] = query.year_to
        body = await self._get(self.URL, params)
        return [w for a in _dicts(body.get("articles")) if (w := self._work(a))]

    @staticmethod
    def _type(content_type: str) -> str:
        kind = content_type.lower()
        if "conference" in kind:
            return "inproceedings"
        if any(k in kind for k in ("journal", "magazine", "early access")):
            return "article"
        return "book" if "book" in kind else "misc"

    def _work(self, a: dict[str, Any]) -> Work | None:
        number, title = text(a.get("article_number")), text(a.get("title"))
        if not number or not title:
            return None
        people = a.get("authors")
        if isinstance(people, dict):
            people = people.get("authors")
        ordered = sorted(_dicts(people), key=lambda p: _count(p.get("author_order")) or 0)
        cited = _count(a.get("citing_paper_count"))
        return Work(
            provider_ids={self.name: number},
            title=title,
            authors=tuple(n for p in ordered if (n := text(p.get("full_name")))),
            year=year_of(a.get("publication_year")) or year_of(a.get("publication_date")),
            entry_type=self._type(str(a.get("content_type") or "")),
            venue=text(a.get("publication_title")),
            volume=text(a.get("volume")),
            number=text(a.get("issue")),
            pages=_pages(a.get("start_page"), a.get("end_page")),
            publisher=text(a.get("publisher")),
            issn=text(a.get("issn")),
            isbn=text(a.get("isbn")),
            doi=normalize_doi(a.get("doi")),
            open_access=(
                str(access).lower().replace("_", " ") == "open access"
                if (access := a.get("accessType") or a.get("access_type"))
                else None
            ),
            retracted=title.lower().startswith(("retracted", "notice of retraction")),
            cited_by={self.name: cited} if cited is not None else {},
            urls={self.name: u} if (u := _https(a.get("html_url"))) else {},
        )


class Scopus(Provider):
    name = "scopus"
    title = "Scopus"
    min_interval = 0.15  # documented: 9 requests per second
    URL = "https://api.elsevier.com/content/search/scopus"
    _TYPES: ClassVar[dict[str, str]] = {
        "cp": "inproceedings", "ch": "incollection", "bk": "book",
        **dict.fromkeys(("ar", "re", "le", "no", "ed", "sh", "dp", "er", "tb"), "article"),
    }  # fmt: skip

    def __init__(self, client: httpx.AsyncClient, key: str, insttoken: str | None = None) -> None:
        super().__init__(client, key)
        self._headers = {"X-ELS-APIKey": key, "Accept": "application/json"}
        if insttoken:
            self._headers["X-ELS-Insttoken"] = insttoken
        self._view = "COMPLETE"

    def _denied(self) -> str:
        return (
            "Scopus refused the request. The API key only works from your institution's network "
            "(or with an institutional token); signing in to scopus.com in a browser does not count"
        )

    @staticmethod
    def expression(query: Query) -> str:
        if query.doi:
            return f'DOI("{query.doi}")'
        if query.provider_id:
            return f"EID({plain(query.provider_id)})"
        parts = [
            f"{code}({plain(value)})"
            for code, value in (
                ("TITLE-ABS-KEY", query.text),
                ("TITLE", query.title),
                ("AUTH", query.author),
            )
            if value and plain(value)
        ]
        if query.year_from:
            parts.append(f"PUBYEAR > {query.year_from - 1}")
        if query.year_to:
            parts.append(f"PUBYEAR < {query.year_to + 1}")
        return " AND ".join(parts)

    async def search(self, query: Query) -> list[Work]:
        params = {"query": self.expression(query), "count": query.limit, "sort": "relevancy"}
        try:
            body = await self._get(self.URL, {**params, "view": self._view}, self._headers)
        except ProviderError as exc:
            # COMPLETE (every author) needs a subscription; STANDARD names only the first one.
            if exc.code != "ACCESS_DENIED" or self._view == "STANDARD":
                raise
            body = await self._get(self.URL, {**params, "view": "STANDARD"}, self._headers)
            self._view = "STANDARD"
        results = body.get("search-results")
        entries = _dicts(results.get("entry")) if isinstance(results, dict) else []
        # An empty result set is one entry that only holds an "error".
        return [w for e in entries if "error" not in e and (w := self._work(e))]

    def _work(self, e: dict[str, Any]) -> Work | None:
        title = text(e.get("dc:title"))
        eid = text(e.get("eid"))
        if not eid and (number := text(e.get("dc:identifier"))):
            eid = "2-s2.0-" + number.removeprefix("SCOPUS_ID:")
        if not title or not eid:
            return None
        authors: list[str] = []
        for person in _dicts(e.get("author")):
            last, given = text(person.get("surname")), text(person.get("given-name"))
            name = (
                f"{last}, {given}"
                if last and given
                else _last_first(text(person.get("authname"))) or last
            )
            if name and name not in authors:
                authors.append(name)
        first = _last_first(text(e.get("dc:creator")))
        cited = _count(e.get("citedby-count"))
        subtype = str(e.get("subtype") or "").lower()
        kind = self._TYPES.get(subtype, "misc")
        if kind == "misc" and str(e.get("prism:aggregationType") or "").lower() == "journal":
            kind = "article"
        isbn = next(iter(_list(e.get("prism:isbn"))), None)
        links = {str(x.get("@ref")): x.get("@href") for x in _dicts(e.get("link"))}
        url = _https(links.get("scopus"))
        return Work(
            provider_ids={self.name: eid},
            title=title,
            authors=tuple(authors) or ((first,) if first else ()),
            authors_complete=bool(authors),
            year=year_of(e.get("prism:coverDate")),
            entry_type=kind,
            venue=text(e.get("prism:publicationName")),
            volume=text(e.get("prism:volume")),
            number=text(e.get("prism:issueIdentifier")),
            pages=text(e.get("prism:pageRange")),
            issn=text(e.get("prism:issn")) or text(e.get("prism:eIssn")),
            isbn=text(isbn.get("$") if isinstance(isbn, dict) else isbn),
            doi=normalize_doi(e.get("prism:doi")),
            open_access=str(oa).lower() in ("1", "true")
            if (oa := e.get("openaccess")) is not None
            else None,
            retracted=subtype == "tb" or title.lower().startswith("retracted"),
            cited_by={self.name: cited} if cited is not None else {},
            urls={self.name: url} if url else {},
        )


class Springer(Provider):
    name = "springer"
    title = "Springer Nature"
    min_interval = 0.7
    URL = "https://api.springernature.com/meta/v2/json"

    async def search(self, query: Query) -> list[Work]:
        doi = query.doi or normalize_doi(query.provider_id)
        if doi:
            q = f"doi:{doi}"
        else:
            parts = [plain(query.text or "")]
            parts += [
                f'{name}:"{plain(value)}"'
                for name, value in (("title", query.title), ("name", query.author))
                if value and plain(value)
            ]
            q = " ".join(p for p in parts if p)
        # The year filters of the API need the paid plan: a full page is filtered here instead.
        years = bool(query.year_from or query.year_to)
        size = PAGE_MAX if years else query.limit
        body = await self._get(self.URL, {"api_key": self._key, "q": q, "s": 1, "p": size})
        works = [w for r in _dicts(body.get("records")) if (w := self._work(r))]
        if years:
            low, high = query.year_from or 0, query.year_to or 9999
            works = [w for w in works if w.year and low <= w.year <= high]
        return works[: query.limit]

    def _work(self, r: dict[str, Any]) -> Work | None:
        doi = normalize_doi(r.get("doi")) or normalize_doi(r.get("identifier"))
        title = text(r.get("title"))
        if not doi or not title:
            return None
        kind = " ".join(
            str(v) for k in ("contentType", "publicationType", "genre") for v in _list(r.get(k))
        ).lower()
        if "conferencepaper" in kind or "conference paper" in kind:
            entry_type = "inproceedings"
        elif "chapter" in kind:
            entry_type = "incollection"
        elif "article" in kind or "journal" in kind:
            entry_type = "article"
        else:
            entry_type = "book" if "book" in kind else "misc"
        oa = r.get("openaccess")
        return Work(
            provider_ids={self.name: doi},
            title=title,
            authors=tuple(n for c in _dicts(r.get("creators")) if (n := text(c.get("creator")))),
            year=year_of(r.get("publicationDate")) or year_of(r.get("onlineDate")),
            entry_type=entry_type,
            venue=text(r.get("publicationName")),
            volume=text(r.get("volume")),
            number=text(r.get("number")),
            pages=_pages(r.get("startingPage"), r.get("endingPage")),
            publisher=text(r.get("publisher")),
            issn=text(r.get("issn")) or text(r.get("eIssn")),
            isbn=text(r.get("isbn")),
            doi=doi,
            open_access=str(oa).lower() == "true" if oa is not None else None,
            retracted=title.lower().startswith(("retracted", "retraction note")),
            urls={self.name: f"https://doi.org/{doi}"},
        )
