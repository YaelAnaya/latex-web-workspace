"""Tiny in-process limiters: authentication failures and concurrent WebSocket connections.

Client identity for failure limiting is ``peer address + hash(User-Agent)`` (see
:func:`client_key`). It is a *convenience* boundary, not a security one: a local process can
change its User-Agent, and on loopback (or behind the reverse proxy, which is the only peer the
API sees) every client shares the peer address. That is why the auth service also keeps a
higher *global* ceiling, which still protects the secret from unbounded guessing.
"""

from __future__ import annotations

import hashlib
import threading
import time
from collections import deque
from collections.abc import Callable


def client_key(peer_host: str | None, user_agent: str | None) -> str:
    """Stable, non-reversible per-client key: peer address plus a short User-Agent digest."""
    ua = hashlib.sha256((user_agent or "").encode("utf-8", "replace")).hexdigest()[:16]
    return f"{peer_host or 'unknown'}|{ua}"


class FailureLimiter:
    def __init__(
        self,
        max_failures: int,
        window_seconds: float,
        clock: Callable[[], float] = time.monotonic,
        max_keys: int = 4096,
    ) -> None:
        self._max = max_failures
        self._window = window_seconds
        self._clock = clock
        self._max_keys = max_keys
        self._events: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def _prune(self, key: str, now: float) -> deque[float]:
        q = self._events.setdefault(key, deque())
        while q and now - q[0] > self._window:
            q.popleft()
        return q

    def _gc(self, now: float) -> None:
        """Bound memory: drop expired keys, then the oldest ones, once over ``max_keys``."""
        if len(self._events) <= self._max_keys:
            return
        for key in list(self._events):
            if not self._prune(key, now):
                del self._events[key]
        while len(self._events) > self._max_keys:
            del self._events[next(iter(self._events))]

    def blocked(self, key: str) -> bool:
        with self._lock:
            now = self._clock()
            q = self._prune(key, now)
            if not q:
                self._events.pop(key, None)
                return False
            return len(q) >= self._max

    def record_failure(self, key: str) -> None:
        with self._lock:
            now = self._clock()
            self._prune(key, now).append(now)
            self._gc(now)


class ConnectionLimiter:
    """Caps concurrent connections per key (e.g. WebSockets per principal)."""

    def __init__(self, max_connections: int) -> None:
        self._max = max_connections
        self._counts: dict[str, int] = {}
        self._lock = threading.Lock()

    def acquire(self, key: str) -> bool:
        with self._lock:
            current = self._counts.get(key, 0)
            if current >= self._max:
                return False
            self._counts[key] = current + 1
            return True

    def release(self, key: str) -> None:
        with self._lock:
            current = self._counts.get(key, 0)
            if current <= 1:
                self._counts.pop(key, None)
            else:
                self._counts[key] = current - 1

    def active(self, key: str) -> int:
        with self._lock:
            return self._counts.get(key, 0)
