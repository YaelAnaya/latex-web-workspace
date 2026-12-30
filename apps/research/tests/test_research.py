"""Providers answer through a fake transport; the tray test uses a real API over HTTP."""

from __future__ import annotations

import socket
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
import uvicorn
from latex_api.config import Settings as ApiSettings
from latex_api.main import create_app
from latex_mcp.logs import configure_logging
from latexws_client import LatexwsClient
from mcp import Client

from pliego_research.bibtex import to_bibtex
from pliego_research.config import Credential, Settings
from pliego_research.model import Work, deduplicate, normalize_doi
from pliego_research.providers import Query
from pliego_research.server import build_server
from pliego_research.service import Research, ResearchError

DOI = "10.1109/cvpr.2016.90"
TITLE = "Deep Residual Learning for Image Recognition"
SECRET = "k3y-that-must-not-leak"
ON = Credential(enabled=True, has_key=True, api_key=SECRET)

IEEE = {
    "total_records": 1,
    "articles": [
        {
            "article_number": "7780459",
            "title": TITLE,
            "abstract": "SECRET ABSTRACT",
            "authors": {
                "authors": [
                    {"full_name": "Xiangyu Zhang", "author_order": 2},
                    {"full_name": "Kaiming He", "author_order": 1},
                ]
            },
            "content_type": "Conferences",
            "publication_title": "2016 IEEE Conference on Computer Vision & Pattern Recognition",
            "publication_year": 2016,
            "start_page": "770",
            "end_page": "778",
            "doi": "10.1109/CVPR.2016.90",
            "citing_paper_count": 100,
            "html_url": "http://ieeexplore.ieee.org/document/7780459/",
        }
    ],
}
SCOPUS_ENTRY = {
    "eid": "2-s2.0-84986274465",
    "dc:title": TITLE,
    "dc:creator": "He K.",
    "prism:coverDate": "2016-12-09",
    "prism:doi": "10.1109/CVPR.2016.90",
    "subtype": "cp",
    "citedby-count": "150",
    "dc:description": "SECRET ABSTRACT",
}
SCOPUS = {"search-results": {"entry": [SCOPUS_ENTRY]}}
SCOPUS_EMPTY = {"search-results": {"entry": [{"@_fa": "true", "error": "Result set was empty"}]}}
SPRINGER = {
    "records": [
        {
            "identifier": "doi:10.1007/s11263-015-0816-y",
            "title": "ImageNet <i>Large Scale</i> Visual Recognition Challenge",
            "creators": [{"creator": "Russakovsky, Olga"}, {"creator": "Deng, Jia"}],
            "contentType": "Article",
            "publicationName": "International Journal of Computer Vision",
            "publicationDate": "2015-12-01",
            "openaccess": "false",
        }
    ]
}

Handler = Callable[[httpx.Request], httpx.Response]


def reply(body: Any, status: int = 200) -> Handler:
    return lambda _request: httpx.Response(status, json=body)


def research(**handlers: Handler) -> tuple[Research, list[httpx.Request]]:
    seen: list[httpx.Request] = []
    hosts = {
        "ieeexploreapi.ieee.org": "ieee",
        "api.elsevier.com": "scopus",
        "api.springernature.com": "springer",
    }

    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return handlers[hosts[request.url.host]](request)

    client = httpx.AsyncClient(transport=httpx.MockTransport(handle))
    service = Research(client)
    service.configure({name: ON for name in handlers})
    for provider in service.providers.values():
        provider.min_interval = 0  # type: ignore[misc]
    return service, seen


# --- normalisation ---------------------------------------------------------------------------


async def test_the_same_article_from_two_providers_is_one_record() -> None:
    service, _ = research(ieee=reply(IEEE), scopus=reply(SCOPUS))
    [work] = (await service.search(Query(text="residual"))).works
    assert work.id == f"doi:{DOI}" and work.sources == ["ieee", "scopus"]
    assert work.authors == ("Kaiming He", "Xiangyu Zhang") and work.authors_complete
    assert work.cited_by == {"ieee": 100, "scopus": 150}
    assert work.pages == "770-778" and work.discrepancies == {}
    assert work.url == "https://ieeexplore.ieee.org/document/7780459/"
    assert "ABSTRACT" not in str(work.to_dict())


def test_records_without_doi_merge_by_title_and_disagreements_are_kept() -> None:
    a = Work({"ieee": "1"}, title="Some Title", authors=("Jane Doe",), year=2020, doi="10.1000/a")
    b = Work({"scopus": "x"}, title="Some title.", authors=("Doe, J.",), year=2020)
    assert [w.sources for w in deduplicate([b, a])] == [["ieee", "scopus"]]
    c = Work({"scopus": "x"}, title="Some Title", year=2021, doi="10.1000/a")
    assert deduplicate([a, c])[0].discrepancies == {"year": {"ieee": 2020, "scopus": 2021}}
    other = Work({"scopus": "y"}, title="Some Title", authors=("Roe, R.",), year=2020)
    assert len(deduplicate([a, other])) == 2


def test_bibtex_follows_the_library_conventions_and_cannot_be_broken_out_of() -> None:
    work = Work(
        {"ieee": "1"},
        title="The 50% R&D} , note = {x \\input{evil}",
        authors=("José Núñez",),
        authors_complete=False,
        year=2020,
        entry_type="article",
        venue="J",
        pages="1–9",
        doi="10.1000/a_b",
    )
    text = to_bibtex(work)
    assert text.startswith("@article{nunez202050,\n")
    assert "author = {José Núñez and others}," in text and "pages = {1--9}," in text
    assert "title = {The 50\\% R\\&D , note = x inputevil}," in text
    assert "doi = {10.1000/a_b}," in text


@pytest.mark.parametrize("bad", ["", "10.1/x", 'x" OR ALL(a)', '10.1000/a")OR(', None, 5])
def test_only_dois_pass_as_dois(bad: object) -> None:
    assert normalize_doi(bad) is None


# --- providers -------------------------------------------------------------------------------


async def test_scopus_falls_back_to_standard_view_and_reads_an_empty_result() -> None:
    def handle(request: httpx.Request) -> httpx.Response:
        assert request.headers["X-ELS-APIKey"] == SECRET and SECRET not in str(request.url)
        if request.url.params["view"] == "COMPLETE":
            return httpx.Response(401, json={})
        return httpx.Response(200, json=SCOPUS)

    service, seen = research(scopus=handle)
    [work] = (await service.search(Query(text='a" OR (b)', year_from=2015, year_to=2016))).works
    assert work.authors == ("He, K.",) and not work.authors_complete
    assert "@inproceedings{he2016deep," in to_bibtex(work)
    expected = "TITLE-ABS-KEY(a OR b) AND PUBYEAR > 2014 AND PUBYEAR < 2017"
    assert seen[0].url.params["query"] == expected
    await service.search(Query(text="again"))
    assert len(seen) == 3  # the refused view is not tried again

    service, _ = research(scopus=reply(SCOPUS_EMPTY))
    assert (await service.search(Query(text="nothing"))).works == []


async def test_springer_filters_years_itself() -> None:
    service, seen = research(springer=reply(SPRINGER))
    found = await service.search(Query(text="imagenet", year_from=2016))
    assert found.works == [] and "year" not in seen[0].url.params["q"]
    [work] = (await service.search(Query(text="imagenet", year_to=2015))).works
    assert work.title == "ImageNet Large Scale Visual Recognition Challenge"
    assert (work.entry_type, work.year, work.open_access) == ("article", 2015, False)


async def test_one_failing_provider_does_not_hide_the_others() -> None:
    service, _ = research(ieee=reply(IEEE), scopus=reply({}, 403), springer=reply({}, 429))
    found = await service.search(Query(text="residual"))
    assert len(found.works) == 1
    assert {f["provider"]: f["code"] for f in found.failures} == {
        "scopus": "ACCESS_DENIED",
        "springer": "QUOTA_EXCEEDED",
    }


async def test_get_is_answered_from_memory_once_complete() -> None:
    service, seen = research(ieee=reply(IEEE), scopus=reply(SCOPUS_EMPTY))
    await service.get(DOI)
    await service.get(f"https://doi.org/{DOI}")
    assert len(seen) == 2  # one per provider


# --- citations -------------------------------------------------------------------------------


async def test_verify_citation() -> None:
    service, _ = research(ieee=reply(IEEE))
    check = service.verify
    good = await check(title=TITLE, doi=DOI, authors=["He, Kaiming", "X. Zhang"], year=2016)
    assert (good["verdict"], good["problems"]) == ("confirmed", [])
    bad = await check(title=TITLE, doi=None, authors=["Jane Doe"], year=2017)
    assert bad["verdict"] == "mismatch"
    assert [p["field"] for p in bad["problems"]] == ["year", "firstAuthor"]
    wrong = await check(title=TITLE, doi="10.9999/invented", authors=[], year=None)
    assert [p["field"] for p in wrong["problems"]] == ["doi"]
    missing = await check(title="An Article Nobody Wrote", doi=None, authors=[], year=None)
    assert missing["verdict"] == "not_found"

    service, _ = research(ieee=reply({"articles": []}), scopus=reply({}, 500))
    silent = await service.verify(title=TITLE, doi=None, authors=[], year=None)
    assert silent["verdict"] == "unverifiable"


# --- activation and secrets ------------------------------------------------------------------


async def test_a_provider_needs_permission_and_a_key_and_can_be_switched_off() -> None:
    service, seen = research(ieee=reply(IEEE))
    await service.get(DOI)
    off = Credential(enabled=False, has_key=True)
    service.configure({"ieee": off})
    reasons = {p["provider"]: p["reason"] for p in service.status()}
    assert reasons == {"ieee": "not_enabled", "scopus": "missing_key", "springer": "missing_key"}
    with pytest.raises(ResearchError, match="Settings > Research"):
        await service.get(DOI)  # not answered from memory either
    assert len(seen) == 1 and SECRET not in repr(ON)


async def _call(client: Client, name: str, **arguments: Any) -> dict[str, Any]:
    result = await client.call_tool(name, arguments)
    assert result.structured_content is not None
    return result.structured_content


# --- the tray, end to end --------------------------------------------------------------------


@pytest.fixture
def api_url(tmp_path: Path) -> Iterator[str]:
    (tmp_path / "projects").mkdir()
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    url = f"http://127.0.0.1:{sock.getsockname()[1]}"
    settings = ApiSettings(
        projects_root=tmp_path / "projects",
        state_dir=tmp_path / "state",
        artifacts_dir=tmp_path / "artifacts",
        requests_dir=tmp_path / "requests",
        results_dir=tmp_path / "results",
        allowed_hosts=[url.removeprefix("http://")],
        allowed_origins=[url],
        watcher_enabled=False,
    )
    server = uvicorn.Server(
        uvicorn.Config(create_app(settings), log_config=None, access_log=False, lifespan="on")
    )
    thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
    thread.start()
    deadline = time.monotonic() + 30
    while not server.started:
        assert thread.is_alive() and time.monotonic() < deadline
        time.sleep(0.02)
    yield url
    server.should_exit = True
    thread.join(15)
    sock.close()


def _set_up(api_url: str, provider: str, **body: Any) -> None:
    """What Settings > Research does."""
    r = httpx.put(
        f"{api_url}/api/v1/research/providers/{provider}",
        json=body,
        headers={"X-Latexws-Client": "web"},
        trust_env=False,
    )
    assert r.status_code == 200, r.text


async def test_settings_apply_without_restarting_and_never_show_the_key(
    api_url: str, capfd: pytest.CaptureFixture[str]
) -> None:
    def broken(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"cannot reach {request.url}")

    configure_logging("DEBUG")
    service, seen = research(ieee=broken)
    async with Client(build_server(Settings(base_url=api_url), service)) as client:
        names = {t.name for t in (await client.list_tools()).tools}
        assert "propose_references" not in names and "search_works" in names
        off = await _call(client, "search_works", query="residual")
        assert off["error"]["code"] == "NO_ACTIVE_PROVIDER" and seen == []

        _set_up(api_url, "ieee", enabled=True, apiKey=SECRET)
        status = await _call(client, "list_providers")
        assert [p["active"] for p in status["data"]["items"]] == [True, False, False]
        failed = await _call(client, "search_works", query="residual")
        assert failed["error"]["code"] == "PROVIDERS_FAILED" and failed["error"]["retryable"]
        assert seen[0].url.params["apikey"] == SECRET
    assert SECRET not in str(status) + str(failed) + "".join(capfd.readouterr())


async def test_without_pliego_nothing_is_asked() -> None:
    service, seen = research(ieee=reply(IEEE))
    settings = Settings(base_url="http://127.0.0.1:1")
    async with Client(build_server(settings, service)) as client:
        result = await _call(client, "search_works", query="residual")
    assert result["error"]["code"] == "CONNECTION_FAILED" and seen == []


async def test_a_proposal_waits_for_a_person(api_url: str) -> None:
    service, _ = research(ieee=reply(IEEE))
    _set_up(api_url, "ieee", enabled=True, apiKey=SECRET)
    settings = Settings(allow_propose=True, base_url=api_url)
    human = LatexwsClient(api_url)
    async with Client(build_server(settings, service)) as client:
        result = await _call(client, "propose_references", ids=[DOI], note="baseline")
        [item] = result["data"]["items"]
        assert item["outcome"] == "proposed", result
        library = await _call(client, "check_library", dois=[DOI, "nope"])
        assert [i["status"] for i in library["data"]["items"]] == ["not_in_library", "invalid_doi"]
        assert human.list_references().total == 0

        [pending] = human.list_reference_proposals("pending").items
        assert (pending.sources, pending.note) == (["ieee"], "baseline")
        accept = f"{api_url}/api/v1/library/proposals/{pending.id}/accept"
        headers = {"X-Latexws-Client": "cli", "Content-Type": "application/json"}
        async with httpx.AsyncClient(trust_env=False) as http:
            assert (await http.post(accept, headers=headers)).status_code == 200

        library = await _call(client, "check_library", dois=[DOI])
        assert library["data"]["items"][0]["citekey"] == "he2016deep"
        [seen] = (await _call(client, "list_proposals"))["data"]["items"]
        assert seen["status"] == "accepted"
    human.close()
