from __future__ import annotations

from dataclasses import dataclass

from latex_api.domain.auth import Principal


@dataclass(frozen=True, slots=True)
class CallContext:
    """Who is calling and the request correlation id (for audit)."""

    principal: Principal | None
    request_id: str
