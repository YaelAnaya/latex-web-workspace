"""Self-declared client identity (ADR-0006).

There is no authentication: the API is reachable only on loopback and same-origin (see
``transport/http/access.py``). Callers *describe* themselves with ``X-Latexws-Client``
(``web``/``cli``/``mcp``), an optional label and an optional per-process id. This identity feeds
audit rows, event ``origin`` and a few best-effort guard rails (an honest MCP adapter cannot
approve its own proposals); it is **never** a security control, because any local process can
claim any identity.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum


class ClientKind(StrEnum):
    WEB = "web"
    CLI = "cli"
    MCP = "mcp"


@dataclass(frozen=True, slots=True)
class Client:
    kind: ClientKind
    label: str | None = None
    id: str | None = None  # per-process UUID (``X-Latexws-Client-Id``), lowercase

    @property
    def key(self) -> str:
        """Scope for idempotency keys and proposal ownership: the client id, else the kind."""
        return self.id or self.kind.value

    @property
    def is_agent(self) -> bool:
        return self.kind is ClientKind.MCP
