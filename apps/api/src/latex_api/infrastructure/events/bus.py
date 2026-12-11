"""In-process event bus: per-project sequence, boot epoch, bounded replay ring.

Thread-safe: ``publish`` may be called from worker threads (sync endpoints) or the event
loop. Delivery to WebSocket subscribers happens on each subscriber's event loop via
``call_soon_threadsafe``.

Ordering guarantee: subscription registration and replay computation happen under the same
lock as sequence assignment, so a subscriber sees every event with ``seq > floor`` exactly once
(replayed or live), with no gaps. Events with ``seq <= floor`` are dropped on delivery.
"""

from __future__ import annotations

import asyncio
import logging
import threading
import uuid
from collections import deque
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from latexws_contracts.events import EVENT_SCHEMA_VERSION

DEFAULT_RING_SIZE = 1000
DEFAULT_QUEUE_SIZE = 1000


@dataclass(frozen=True, slots=True)
class Event:
    epoch: str
    seq: int
    project_id: str
    type: str
    data: Mapping[str, Any]

    def to_wire(self) -> dict[str, Any]:
        return {
            "schemaVersion": EVENT_SCHEMA_VERSION,
            "epoch": self.epoch,
            "seq": self.seq,
            "projectId": self.project_id,
            "type": self.type,
            "data": dict(self.data),
        }


@dataclass(eq=False)
class Subscription:
    project_id: str
    loop: asyncio.AbstractEventLoop
    queue: asyncio.Queue[Event] = field(default_factory=lambda: asyncio.Queue(DEFAULT_QUEUE_SIZE))
    floor: int = 0
    overflowed: bool = False
    wake: asyncio.Event = field(default_factory=asyncio.Event)

    def _deliver(self, event: Event) -> None:  # runs on self.loop
        if event.seq <= self.floor or self.overflowed:
            return
        try:
            self.queue.put_nowait(event)
        except asyncio.QueueFull:
            self.overflowed = True
            self.wake.set()


@dataclass(frozen=True, slots=True)
class SubscribeResult:
    subscription: Subscription
    replay: list[Event]
    resync_required: bool
    seq: int


class EventBus:
    def __init__(self, *, ring_size: int = DEFAULT_RING_SIZE, epoch: str | None = None) -> None:
        self.epoch = epoch or str(uuid.uuid4())
        self._ring_size = ring_size
        self._lock = threading.Lock()
        self._seq: dict[str, int] = {}
        self._rings: dict[str, deque[Event]] = {}
        self._subs: dict[str, set[Subscription]] = {}
        self._listeners: list[Callable[[Event], None]] = []

    def add_listener(self, listener: Callable[[Event], None]) -> None:
        """In-process observer called (on the publishing thread) after every publish."""
        with self._lock:
            self._listeners.append(listener)

    def current_seq(self, project_id: str) -> int:
        with self._lock:
            return self._seq.get(project_id, 0)

    def publish(self, project_id: str, event_type: str, data: Mapping[str, Any]) -> Event:
        with self._lock:
            seq = self._seq.get(project_id, 0) + 1
            self._seq[project_id] = seq
            event = Event(self.epoch, seq, project_id, event_type, dict(data))
            ring = self._rings.get(project_id)
            if ring is None:
                ring = self._rings[project_id] = deque(maxlen=self._ring_size)
            ring.append(event)
            subs = list(self._subs.get(project_id, ()))
            listeners = list(self._listeners)
        for sub in subs:
            try:
                sub.loop.call_soon_threadsafe(sub._deliver, event)
            except RuntimeError:  # loop closed; subscriber is gone
                self.unsubscribe(sub)
        for listener in listeners:
            try:
                listener(event)
            except Exception:  # an observer must never break publishing
                logging.getLogger(__name__).exception("event listener failed")
        return event

    def subscribe(
        self, project_id: str, *, resume: tuple[str, int] | None = None
    ) -> SubscribeResult:
        """Register a subscriber on the running loop.

        ``resume=(epoch, last_seq)`` replays missed events when possible; otherwise
        ``resync_required`` is set and the client must refetch state over REST.
        """
        loop = asyncio.get_running_loop()
        with self._lock:
            current = self._seq.get(project_id, 0)
            replay: list[Event] = []
            resync = False
            if resume is not None:
                epoch, last_seq = resume
                ring = self._rings.get(project_id, deque())
                oldest = ring[0].seq if ring else current + 1
                if epoch != self.epoch or last_seq > current or last_seq + 1 < oldest:
                    resync = True
                else:
                    replay = [e for e in ring if e.seq > last_seq]
            sub = Subscription(project_id=project_id, loop=loop, floor=current)
            self._subs.setdefault(project_id, set()).add(sub)
        return SubscribeResult(sub, replay, resync, current)

    def reset_after_overflow(self, sub: Subscription) -> int:
        """Drop queued events of a lagging subscriber; returns the new floor (current seq)."""
        with self._lock:
            current = self._seq.get(sub.project_id, 0)
            sub.floor = current
        while not sub.queue.empty():
            sub.queue.get_nowait()
        sub.overflowed = False
        sub.wake.clear()
        return current

    def unsubscribe(self, sub: Subscription) -> None:
        with self._lock:
            subs = self._subs.get(sub.project_id)
            if subs is not None:
                subs.discard(sub)
                if not subs:
                    del self._subs[sub.project_id]

    def subscriber_count(self, project_id: str) -> int:
        with self._lock:
            return len(self._subs.get(project_id, ()))
