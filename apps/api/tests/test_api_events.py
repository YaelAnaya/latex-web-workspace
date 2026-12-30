from __future__ import annotations

import asyncio
import json

import pytest
from api_helpers import CLI, FOREIGN_ORIGIN, WEB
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


def test_ws_subscribe_live_and_heartbeat(client: TestClient, project) -> None:
    pid = project["id"]
    url = f"/api/v1/projects/{pid}/events"
    with client.websocket_connect(url, headers=dict(WEB)) as ws:
        ws.send_text(json.dumps({"type": "subscribe"}))
        hello = _recv(ws)
        assert hello["type"] == "subscribed" and hello["seq"] == 1  # 'created' event
        epoch = hello["epoch"]
        r = client.patch(f"/api/v1/projects/{pid}/settings", json={"autoSave": True}, headers=CLI)
        assert r.status_code == 200
        # Heartbeats (every 0.2s here) may interleave before the event on a slow runner.
        event = _recv_until(ws, "project.changed")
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


def test_ws_resume_replays_missed_events(client: TestClient, project) -> None:
    pid = project["id"]
    url = f"/api/v1/projects/{pid}/events"
    with client.websocket_connect(url, headers=dict(WEB)) as ws:
        ws.send_text(json.dumps({"type": "subscribe"}))
        epoch = _recv(ws)["epoch"]
    for trusted in (True, False):
        client.put(f"/api/v1/projects/{pid}/trust", json={"trusted": trusted}, headers=CLI)
    with client.websocket_connect(url, headers=dict(WEB)) as ws:
        ws.send_text(json.dumps({"type": "resume", "epoch": epoch, "lastSeq": 1}))
        assert _recv(ws) == {"type": "subscribed", "epoch": epoch, "seq": 3}
        assert [_recv(ws)["seq"] for _ in range(2)] == [2, 3]


def test_ws_resume_wrong_epoch_requires_resync(client, project) -> None:
    with client.websocket_connect(
        f"/api/v1/projects/{project['id']}/events", headers=dict(WEB)
    ) as ws:
        ws.send_text(json.dumps({"type": "resume", "epoch": "old-boot", "lastSeq": 7}))
        msg = _recv(ws)
        assert msg["type"] == "resync_required" and msg["seq"] == 1


def test_ws_requires_allowed_origin(client: TestClient, project) -> None:
    url = f"/api/v1/projects/{project['id']}/events"
    with client.websocket_connect(url, headers=dict(WEB)) as ws:
        ws.send_text(json.dumps({"type": "subscribe"}))
        assert _recv(ws)["type"] == "subscribed"
    # no Origin (CLI, curl, a non-browser process): rejected before accept
    with (
        pytest.raises(WebSocketDisconnect) as exc,
        client.websocket_connect(url, headers=dict(CLI)),
    ):
        pass
    assert exc.value.code == 1008
    with pytest.raises(WebSocketDisconnect) as exc, client.websocket_connect(url):
        pass
    assert exc.value.code == 1008


def test_ws_foreign_origin_rejected_before_accept(client: TestClient, project) -> None:
    with (
        pytest.raises(WebSocketDisconnect) as exc,
        client.websocket_connect(
            f"/api/v1/projects/{project['id']}/events", headers={"Origin": FOREIGN_ORIGIN}
        ),
    ):
        pass
    assert exc.value.code == 1008


def test_ws_bad_host_rejected(client: TestClient, project) -> None:
    with (
        pytest.raises(WebSocketDisconnect) as exc,
        client.websocket_connect(
            f"/api/v1/projects/{project['id']}/events",
            headers={**WEB, "Host": "evil.example"},
        ),
    ):
        pass
    assert exc.value.code == 1008


def test_ws_needs_no_credentials(client: TestClient, project) -> None:
    """The Origin is the only requirement: no token, cookie or query parameter."""
    url = f"/api/v1/projects/{project['id']}/events"
    with client.websocket_connect(url, headers=dict(WEB)) as ws:
        ws.send_text(json.dumps({"type": "subscribe"}))
        assert _recv(ws)["type"] == "subscribed"


def test_ws_unknown_project(client) -> None:
    url = "/api/v1/projects/00000000-0000-4000-8000-000000000000/events"
    with client.websocket_connect(url, headers=dict(WEB)) as ws:
        msg = _recv(ws)
        assert msg["code"] == "PROJECT_NOT_FOUND"


def test_ws_protocol_errors(client, project) -> None:
    url = f"/api/v1/projects/{project['id']}/events"
    with client.websocket_connect(url, headers=dict(WEB)) as ws:
        ws.send_text("x" * 5000)
        assert _recv(ws)["code"] == "PROTOCOL_ERROR"
    with client.websocket_connect(url, headers=dict(WEB)) as ws:
        ws.send_text(json.dumps({"type": "resume", "epoch": "e"}))  # missing lastSeq
        assert _recv(ws)["code"] == "PROTOCOL_ERROR"


def test_ws_closed_after_unregister(client, project) -> None:
    pid = project["id"]
    with client.websocket_connect(f"/api/v1/projects/{pid}/events", headers=dict(WEB)) as ws:
        ws.send_text(json.dumps({"type": "subscribe"}))
        _recv(ws)
        client.delete(
            f"/api/v1/projects/{pid}", headers={**CLI, "Content-Type": "application/json"}
        )
        assert _recv(ws)["data"] == {"change": "unregistered"}
        with pytest.raises(WebSocketDisconnect):
            ws.receive_text()
