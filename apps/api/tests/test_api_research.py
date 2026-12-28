"""ADR-0011: provider keys are set in Settings and only the local research server reads them."""

from __future__ import annotations

import sqlite3
import stat

import pytest
from api_helpers import CLI, WEB, assert_problem, mcp

URL = "/api/v1/research"
KEY = "k3y-that-must-not-leak"
HUMAN = {**WEB, "Content-Type": "application/json"}
AGENT = {**mcp(), "Content-Type": "application/json"}


def _put(client, provider: str, body: dict, headers=HUMAN):
    return client.put(f"{URL}/providers/{provider}", json=body, headers=headers)


def _credentials(client) -> dict[str, dict]:
    r = client.get(f"{URL}/credentials", headers=AGENT)
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    return {i["provider"]: i for i in r.json()["items"]}


def test_the_key_is_write_only_for_the_web_and_readable_by_the_local_server(client) -> None:
    r = _put(client, "scopus", {"enabled": True, "apiKey": KEY, "institutionToken": KEY + "-t"})
    expected = {"provider": "scopus", "enabled": True, "hasKey": True, "hasInstitutionToken": True}
    assert r.status_code == 200 and r.json() == expected
    listed = client.get(f"{URL}/providers", headers=WEB)
    assert expected in listed.json()["items"] and KEY not in listed.text
    assert_problem(client.get(f"{URL}/credentials", headers=WEB), 403, "LOCAL_CLIENT_REQUIRED")
    assert _credentials(client)["scopus"]["apiKey"] == KEY


def test_omitted_keeps_null_removes_and_off_hides_the_key(client) -> None:
    _put(client, "ieee", {"enabled": True, "apiKey": KEY})
    assert _put(client, "ieee", {"enabled": False}).json()["hasKey"] is True
    assert _credentials(client)["ieee"] == {
        "provider": "ieee", "enabled": False, "hasKey": True, "apiKey": None,
        "institutionToken": None,
    }  # fmt: skip
    assert _put(client, "ieee", {"enabled": True}).json()["enabled"] is True
    r = _put(client, "ieee", {"enabled": True, "apiKey": None})
    assert_problem(r, 422, "RESEARCH_KEY_REQUIRED")
    assert _put(client, "ieee", {"enabled": False, "apiKey": None}).json()["hasKey"] is False


@pytest.mark.parametrize("bad", ["short", "with space inside", "línea-con-acento", "x" * 201])
def test_a_bad_key_is_refused_and_not_echoed(client, bad) -> None:
    r = _put(client, "springer", {"enabled": True, "apiKey": bad})
    assert r.status_code == 422 and bad not in r.text


def test_agents_cannot_configure_and_other_input_is_checked(client) -> None:
    assert_problem(_put(client, "ieee", {"enabled": False}, AGENT), 403, "HUMAN_REQUIRED")
    r = _put(client, "ieee", {"enabled": False, "institutionToken": KEY})
    assert_problem(r, 422, "RESEARCH_TOKEN_UNSUPPORTED")
    assert _put(client, "scholar", {"enabled": False}).status_code == 422


def test_the_key_lives_in_a_private_file_and_never_in_the_database(client, settings) -> None:
    _put(client, "ieee", {"enabled": True, "apiKey": KEY})
    path = settings.state_dir / "research.json"
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    with sqlite3.connect(settings.state_dir / "latexws.sqlite") as conn:
        assert KEY not in "\n".join(conn.iterdump())
    path.write_text(f'{{"ieee": "{KEY}"')
    broken = client.get(f"{URL}/providers", headers=CLI)
    assert_problem(broken, 503, "RESEARCH_CONFIG_UNREADABLE")
    assert KEY not in broken.text
