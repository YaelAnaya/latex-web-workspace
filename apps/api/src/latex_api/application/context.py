from __future__ import annotations

from dataclasses import dataclass

from latex_api.domain.clients import Client


@dataclass(frozen=True, slots=True)
class CallContext:
    """Who says they are calling (self-declared, see ADR-0006) and the request id (for audit).

    ``client`` is ``None`` for system transitions (expiry, startup reconciliation).
    """

    client: Client | None
    request_id: str
