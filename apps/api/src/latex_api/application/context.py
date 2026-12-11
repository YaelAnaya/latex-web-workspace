from __future__ import annotations

from dataclasses import dataclass

from latex_api.domain.auth import Principal


@dataclass(frozen=True, slots=True)
class CallContext:
    """Who is calling and the request correlation id (for audit).

    ``client_key`` is an opaque per-client identity (peer address + User-Agent digest) used only
    to scope rate limiting of unauthenticated attempts; it is never persisted or shown.
    """

    principal: Principal | None
    request_id: str
    client_key: str | None = None
