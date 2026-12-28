"""Asks the active providers, merges their answers and checks citations against them.

Results live in this process only, for an hour: the providers' terms limit what may be stored.
"""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, replace
from typing import Any

import httpx

from .config import PROVIDERS, Credential, Credentials
from .model import (
    SAME_TITLE,
    Work,
    deduplicate,
    fold,
    interleave,
    normalize_doi,
    surname,
    title_similarity,
)
from .providers import Ieee, Provider, ProviderError, Query, Scopus, Springer

CACHE_SECONDS = 3600
CACHE_MAX = 500
TITLES = {p.name: p.title for p in (Ieee, Scopus, Springer)}


@dataclass(frozen=True, slots=True)
class Found:
    works: list[Work]
    consulted: list[str]
    failures: list[dict[str, Any]]


class ResearchError(Exception):
    def __init__(self, code: str, message: str, failures: list[dict[str, Any]] | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.failures = failures or []


class Research:
    def __init__(self, client: httpx.AsyncClient | None = None) -> None:
        self._http = client or httpx.AsyncClient(headers={"User-Agent": "pliego-research/0.2"})
        self._credentials: dict[str, Credential] = {}
        self.providers: dict[str, Provider] = {}
        self._cache: dict[str, tuple[float, Work]] = {}
        self._complete: set[str] = set()  # DOIs every active provider was already asked about

    def configure(self, credentials: Credentials) -> None:
        """Follow the user's settings. Any change drops what was remembered: a provider that was
        switched off must not keep answering from memory."""
        if dict(credentials) == self._credentials:
            return
        self._credentials = dict(credentials)
        self._cache.clear()
        self._complete.clear()
        self.providers = {}
        for name in PROVIDERS:
            credential = self._credentials.get(name, Credential())
            if credential.why_inactive or credential.api_key is None:
                continue
            if name == "ieee":
                self.providers[name] = Ieee(self._http, credential.api_key)
            elif name == "scopus":
                self.providers[name] = Scopus(
                    self._http, credential.api_key, credential.institution_token
                )
            else:
                self.providers[name] = Springer(self._http, credential.api_key)

    async def aclose(self) -> None:
        await self._http.aclose()

    def status(self) -> list[dict[str, Any]]:
        return [
            {
                "provider": name,
                "title": TITLES[name],
                "active": name in self.providers,
                "reason": self._credentials.get(name, Credential()).why_inactive,
            }
            for name in PROVIDERS
        ]

    # -- queries -------------------------------------------------------------------------------

    async def search(self, query: Query, only: list[str] | None = None) -> Found:
        found = await self._ask(query, only)
        return replace(found, works=found.works[: query.limit])

    async def get(self, work_id: str) -> Work:
        """``doi:10.…`` (or a bare DOI), ``ieee:<article number>`` or ``scopus:<eid>``."""
        doi = normalize_doi(work_id)
        prefix, _, rest = work_id.partition(":")
        if doi:
            key, query, only = f"doi:{doi}", Query(doi=doi, limit=5), None
        elif prefix in ("ieee", "scopus") and rest.replace("-", "").replace(".", "").isalnum():
            key, query, only = work_id, Query(provider_id=rest, limit=5), [prefix]
        else:
            raise ResearchError("INVALID_ID", "Use a DOI or an id returned by search_works")
        cached = self._cache.get(key)
        # A search may have asked only some providers; a DOI is completed with the rest.
        if cached and cached[0] > time.monotonic():
            missing = [p for p in self.providers if p not in cached[1].provider_ids]
            if not doi or not missing or key in self._complete:
                return cached[1]
        found = await self._ask(query, only)
        works = [w for w in found.works if w.id == key or key.partition(":")[2] in
                 w.provider_ids.values()]  # fmt: skip
        if not works:
            if cached and cached[0] > time.monotonic():
                return cached[1]
            if len(found.failures) == len(found.consulted):
                raise ResearchError(
                    "PROVIDERS_FAILED", "No provider could be asked", found.failures
                )
            raise ResearchError(
                "WORK_NOT_FOUND",
                "None of the providers that answered has this work",
                found.failures,
            )
        if not found.failures:
            self._complete.add(key)
        return works[0]

    async def verify(
        self, *, title: str | None, doi: str | None, authors: list[str], year: int | None
    ) -> dict[str, Any]:
        """Does the cited article exist, and does the citation describe it correctly?"""
        wanted_doi = normalize_doi(doi)
        failures: list[dict[str, Any]] = []
        candidates: list[Work] = []
        consulted: list[str] = []
        if doi and not wanted_doi and not title:
            raise ResearchError("INVALID_DOI", "That is not a DOI; give the title as well")
        if wanted_doi:
            found = await self._ask(Query(doi=wanted_doi, limit=5), None)
            candidates = [w for w in found.works if w.doi == wanted_doi]
            failures, consulted = found.failures, found.consulted
        by_doi = bool(candidates)
        if not candidates and title:
            found = await self._ask(Query(title=title, limit=5), None)
            failures, consulted = found.failures, found.consulted
            candidates = [w for w in found.works if title_similarity(w.title, title) >= SAME_TITLE]
        base = {"consulted": consulted, "failures": failures}
        if not candidates:
            # A provider that failed might have had it: silence is not evidence.
            verdict = "unverifiable" if failures else "not_found"
            return {"verdict": verdict, "problems": [], **base}
        work = max(candidates, key=lambda w: (title_similarity(w.title, title), w.year == year))
        problems = self._problems(work, title, doi, authors, year, by_doi=by_doi)
        verdict = "mismatch" if problems else "confirmed"
        return {"verdict": verdict, "problems": problems, "work": work.to_dict(), **base}

    @staticmethod
    def _problems(
        work: Work,
        title: str | None,
        doi: str | None,
        authors: list[str],
        year: int | None,
        *,
        by_doi: bool,
    ) -> list[dict[str, Any]]:
        problems: list[dict[str, Any]] = []

        def add(name: str, cited: Any, registered: Any) -> None:
            problems.append({"field": name, "cited": cited, "registered": registered})

        if doi and not by_doi:
            add("doi", doi, work.doi)
        if title and title_similarity(work.title, title) < SAME_TITLE:
            add("title", title, work.title)
        if year and work.year and year != work.year:
            add("year", year, work.year)
        if authors and work.authors:
            known = {fold(surname(a)) for a in work.authors}
            if fold(surname(authors[0])) != fold(surname(work.authors[0])):
                add("firstAuthor", authors[0], work.authors[0])
            strangers = [a for a in authors[1:] if fold(surname(a)) not in known]
            if work.authors_complete and strangers:
                add("authors", strangers, list(work.authors))
        if work.retracted:
            add("retracted", None, True)
        return problems

    # -- providers -----------------------------------------------------------------------------

    async def _ask(self, query: Query, only: list[str] | None) -> Found:
        names = [n for n in self.providers if only is None or n in only]
        if not names:
            raise ResearchError(
                "NO_ACTIVE_PROVIDER",
                "No requested provider is active; set them up in Pliego: Settings > Research",
            )
        answers = await asyncio.gather(
            *(self.providers[n].search(query) for n in names), return_exceptions=True
        )
        lists: list[list[Work]] = []
        failures: list[dict[str, Any]] = []
        for name, answer in zip(names, answers, strict=True):
            if isinstance(answer, ProviderError):
                failures.append(
                    {
                        "provider": name,
                        "code": answer.code,
                        "message": answer.message,
                        "retryable": answer.retryable,
                    }
                )
            elif isinstance(answer, BaseException):
                raise answer
            else:
                lists.append(answer)
        works = deduplicate(interleave(lists))
        self._remember(works)
        return Found(works, names, failures)

    def _remember(self, works: list[Work]) -> None:
        now = time.monotonic()
        for work in works:
            known = self._cache.pop(work.id, None)
            if known and known[0] > now and set(known[1].provider_ids) > set(work.provider_ids):
                work = known[1]
            self._cache[work.id] = (now + CACHE_SECONDS, work)
        for key in list(self._cache):
            if len(self._cache) > CACHE_MAX or self._cache[key][0] <= now:
                del self._cache[key]
                self._complete.discard(key)
