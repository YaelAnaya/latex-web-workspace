from __future__ import annotations

import asyncio
import json

import pytest
from api_helpers import ORIGIN, bearer
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from latex_api.infrastructure.events.bus import EventBus

# --- bus unit tests ------------------------------------------------------------


async def test_bus_sequence_and_replay() -> None:
    bus = EventBus(ring_size=5)
    for i in range(3):
        bus.publish("p1", "project.changed", {"i": i})
    bus.publish("p2", "project.changed", {})
    assert bus.current_seq("p1") == 3 and bus.current_seq("p2") == 1

    res = bus.subscribe("p1", resume=(bus.epoch, 1))
    assert not res.resync_required and [e.seq for e in res.replay] == [2, 3]
    bus.publish("p1", "project.changed", {"i": 3})
    event = await asyncio.wait_for(res.subscription.queue.get(), 1)
    assert event.seq == 4 and event.to_wire()["schemaVersion"] == 1
    assert event.to_wire()["projectId"] == "p1"
    bus.unsubscribe(res.subscription)
    assert bus.subscriber_count("p1") == 0


@pytest.mark.parametrize(
    ("resume", "resync"),
    [
        (("other-epoch", 0), True),  # restarted API
        ((None, 99), True),  # client ahead of server
        ((None, 1), True),  # gap: ring evicted seq 2..5
        ((None, 5), False),  # oldest retained is 6 → replay from there
        ((None, 8), False),  # up to date
    ],
)
async def test_bus_resync_rules(resume, resync) -> None:
    bus = EventBus(ring_size=3)
    for _ in range(8):
        bus.publish("p", "project.changed", {})
    epoch = resume[0] or bus.epoch
    res = bus.subscribe("p", resume=(epoch, resume[1]))
    assert res.resync_required is resync
    if not resync:
        assert [e.seq for e in res.replay] == list(range(resume[1] + 1, 9))


async def test_bus_threaded_publish_and_overflow() -> None:
    bus = EventBus()
    res = bus.subscribe("p")
    sub = res.subscription
    sub.queue = asyncio.Queue(2)
    await asyncio.to_thread(lambda: [bus.publish("p", "project.changed", {}) for _ in range(5)])
    await asyncio.sleep(0.05)
    assert sub.overflowed and sub.wake.is_set()
    assert bus.reset_after_overflow(sub) == 5
    assert sub.queue.empty() and not sub.overflowed


async def test_bus_no_gap_between_replay_and_live() -> None:
    bus = EventBus()
    bus.publish("p", "x", {})
    res = bus.subscribe("p", resume=(bus.epoch, 0))
    bus.publish("p", "x", {})
    live = await asyncio.wait_for(res.subscription.queue.get(), 1)
    assert [e.seq for e in res.replay] + [live.seq] == [1, 2]


# --- websocket ------------------------------------------------------------------


def _recv(ws) -> dict:
    return json.loads(ws.receive_text())


def _recv_until(ws, kind: str, limit: int = 20) -> dict:
    for _ in range(limit):
        msg = _recv(ws)
        if msg["type"] == kind:
            return msg
    raise AssertionError(f"no {kind}")


def test_ws_bearer_subscribe_live_and_heartbeat(client: TestClient, admin_token, project) -> None:
    pid = project["id"]
    url = f"/api/v1/projects/{pid}/events"
    with client.websocket_connect(url, headers=bearer(admin_token)) as ws:
        ws.send_text(json.dumps({"type": "subscribe"}))
        hello = _recv(ws)
        assert hello["type"] == "subscribed" and hello["seq"] == 1  # 'created' event
        epoch = hello["epoch"]
        r = client.patch(
            f"/api/v1/projects/{pid}/settings", json={"autoSave": True}, headers=bearer(admin_token)
        )
        assert r.status_code == 200
        event = _recv(ws)
        assert event == {
            "schemaVersion": 1,
            "epoch": epoch,
            "seq": 2,
            "projectId": pid,
            "type": "project.changed",
            "data": {"change": "settings"},
        }
        hb = _recv_until(ws, "heartbeat")
        assert hb["seq"] == 2 and hb["epoch"] == epoch
        ws.send_text(json.dumps({"type": "ping"}))
        assert _recv_until(ws, "pong")["type"] == "pong"


def test_ws_resume_replays_missed_events(client: TestClient, admin_token, project) -> None:
    pid = project["id"]
    url = f"/api/v1/projects/{pid}/events"
    with client.websocket_connect(url, headers=bearer(admin_token)) as ws:
        ws.send_text(json.dumps({"type": "subscribe"}))
        epoch = _recv(ws)["epoch"]
    for trusted in (True, False):
        client.put(
            f"/api/v1/projects/{pid}/trust", json={"trusted": trusted}, headers=bearer(admin_token)
        )
    with client.websocket_connect(url, headers=bearer(admin_token)) as ws:
        ws.send_text(json.dumps({"type": "resume", "epoch": epoch, "lastSeq": 1}))
        assert _recv(ws) == {"type": "subscribed", "epoch": epoch, "seq": 3}
        assert [_recv(ws)["seq"] for _ in range(2)] == [2, 3]


def test_ws_resume_wrong_epoch_requires_resync(client, admin_token, project) -> None:
    with client.websocket_connect(
        f"/api/v1/projects/{project['id']}/events", headers=bearer(admin_token)
    ) as ws:
        ws.send_text(json.dumps({"type": "resume", "epoch": "old-boot", "lastSeq": 7}))
        msg = _recv(ws)
        assert msg["type"] == "resync_required" and msg["seq"] == 1


def test_ws_cookie_auth_requires_origin(client: TestClient, browser, project) -> None:
    url = f"/api/v1/projects/{project['id']}/events"
    with client.websocket_connect(url, headers={"Origin": ORIGIN}) as ws:
        ws.send_text(json.dumps({"type": "subscribe"}))
        assert _recv(ws)["type"] == "subscribed"
    with client.websocket_connect(url) as ws:  # cookie but no Origin
        assert _recv(ws)["code"] == "ORIGIN_REQUIRED"
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_text()
        assert exc.value.code == 4403


def test_ws_bad_origin_rejected_before_accept(client: TestClient, browser, project) -> None:
    with (
        pytest.raises(WebSocketDisconnect) as exc,
        client.websocket_connect(
            f"/api/v1/projects/{project['id']}/events", headers={"Origin": "http://evil.example"}
        ),
    ):
        pass
    assert exc.value.code == 1008


def test_ws_bad_host_rejected(client: TestClient, admin_token, project) -> None:
    with (
        pytest.raises(WebSocketDisconnect) as exc,
        client.websocket_connect(
            f"/api/v1/projects/{project['id']}/events",
            headers={**bearer(admin_token), "Host": "evil.example"},
        ),
    ):
        pass
    assert exc.value.code == 1008


@pytest.mark.parametrize(
    ("headers", "close_code", "error"),
    [
        ({}, 4401, "AUTH_REQUIRED"),
        ({"Authorization": "Bearer lws_nope"}, 4401, "TOKEN_INVALID"),
    ],
)
def test_ws_unauthenticated(client, project, headers, close_code, error) -> None:
    with client.websocket_connect(
        f"/api/v1/projects/{project['id']}/events", headers=headers
    ) as ws:
        assert _recv(ws)["code"] == error
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_text()
        assert exc.value.code == close_code


def test_ws_token_in_query_is_ignored(client, admin_token, project) -> None:
    with client.websocket_connect(
        f"/api/v1/projects/{project['id']}/events?token={admin_token}"
    ) as ws:
        assert _recv(ws)["code"] == "AUTH_REQUIRED"


def test_ws_scope_and_project_binding(client, admin_token, make_token, project) -> None:
    other = client.post(
        "/api/v1/projects",
        json={"rootRelativePath": "o", "template": "minimal"},
        headers=bearer(admin_token),
    ).json()
    no_read = make_token(scopes=["builds:read"])
    bound = make_token(kind="mcp", project_id=project["id"], scopes=["project:read"])
    for token, pid, code in [
        (no_read, project["id"], "SCOPE_MISSING"),
        (bound, other["id"], "PROJECT_OUT_OF_SCOPE"),
    ]:
        with client.websocket_connect(
            f"/api/v1/projects/{pid}/events", headers=bearer(token)
        ) as ws:
            assert _recv(ws)["code"] == code
    with client.websocket_connect(
        f"/api/v1/projects/{project['id']}/events", headers=bearer(bound)
    ) as ws:
        ws.send_text(json.dumps({"type": "subscribe"}))
        assert _recv(ws)["type"] == "subscribed"


def test_ws_unknown_project(client, admin_token) -> None:
    url = "/api/v1/projects/00000000-0000-4000-8000-000000000000/events"
    with client.websocket_connect(url, headers=bearer(admin_token)) as ws:
        msg = _recv(ws)
        assert msg["code"] == "PROJECT_NOT_FOUND"


def test_ws_protocol_errors(client, admin_token, project) -> None:
    url = f"/api/v1/projects/{project['id']}/events"
    with client.websocket_connect(url, headers=bearer(admin_token)) as ws:
        ws.send_text("x" * 5000)
        assert _recv(ws)["code"] == "PROTOCOL_ERROR"
    with client.websocket_connect(url, headers=bearer(admin_token)) as ws:
        ws.send_text(json.dumps({"type": "resume", "epoch": "e"}))  # missing lastSeq
        assert _recv(ws)["code"] == "PROTOCOL_ERROR"


def test_ws_revoked_token_closed_on_heartbeat(client, admin_token, make_token, project) -> None:
    token = make_token(scopes=["project:read"])
    tid = next(
        t["id"]
        for t in client.get("/api/v1/tokens", headers=bearer(admin_token)).json()["items"]
        if t["label"] == "cli test"
    )
    with client.websocket_connect(
        f"/api/v1/projects/{project['id']}/events", headers=bearer(token)
    ) as ws:
        ws.send_text(json.dumps({"type": "subscribe"}))
        _recv(ws)
        client.delete(f"/api/v1/tokens/{tid}", headers=bearer(admin_token))
        assert _recv_until(ws, "error")["code"] == "TOKEN_INVALID"


def test_ws_closed_after_unregister(client, admin_token, project) -> None:
    pid = project["id"]
    with client.websocket_connect(
        f"/api/v1/projects/{pid}/events", headers=bearer(admin_token)
    ) as ws:
        ws.send_text(json.dumps({"type": "subscribe"}))
        _recv(ws)
        client.delete(f"/api/v1/projects/{pid}", headers=bearer(admin_token))
        assert _recv(ws)["data"] == {"change": "unregistered"}
        with pytest.raises(WebSocketDisconnect):
            ws.receive_text()
