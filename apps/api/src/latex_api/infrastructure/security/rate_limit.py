"""Global cap on concurrent WebSocket connections (events and LSP, counted separately).

There are no principals any more (ADR-0006), so the caps are global per socket kind: they bound
resource use by the local browser tabs, not by an identity.
"""

from __future__ import annotations

import threading


class ConnectionLimiter:
    """Caps concurrent connections per key (``"events"``, ``"lsp"``)."""

    def __init__(self, limits: dict[str, int]) -> None:
        self._limits = dict(limits)
        self._counts: dict[str, int] = {}
        self._lock = threading.Lock()

    def acquire(self, key: str) -> bool:
        with self._lock:
            current = self._counts.get(key, 0)
            if current >= self._limits[key]:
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
