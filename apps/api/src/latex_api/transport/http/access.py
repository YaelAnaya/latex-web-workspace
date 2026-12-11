"""Local, same-origin access policy (ADR-0006) — the API's only access boundary.

There is no authentication. The app is reachable only on loopback (API on 127.0.0.1 in dev; in
Docker only the web proxy publishes 127.0.0.1:WEB_PORT). What this middleware adds defends the
local API against *web pages* the user visits (CSRF, cross-origin reads, DNS rebinding):

* ``Host`` must be in the exact allowlist (DNS rebinding) → 400 ``HOST_NOT_ALLOWED``.
* ``Origin``, when present, must be exactly one of the app's own origins → 403
  ``CROSS_ORIGIN_FORBIDDEN``. Browsers send it on every cross-origin fetch and on every
  non-GET request.
* ``Sec-Fetch-Site``, when present, must be ``same-origin`` or ``none`` → 403. This catches
  no-cors embeds (``<img>``, ``<script>``, ``<iframe>``) that carry no ``Origin``; ``same-site``
  is refused too because any other port on localhost is "same site".
* Mutations (POST/PUT/PATCH/DELETE) must be ``Content-Type: application/json`` → else 415
  ``UNSUPPORTED_MEDIA_TYPE``: a cross-site page cannot send JSON without a CORS preflight, which
  this API never answers. Only the multipart upload routes accept ``multipart/form-data``, and
  then only with an allowed ``Origin`` or with neither ``Origin`` nor ``Sec-Fetch-Site``.
* WebSockets require an allowed ``Origin`` (browsers always send it); rejected before accept.
* No CORS: no ``Access-Control-*`` header is ever sent, so cross-origin scripts cannot read
  responses.

Requests without ``Origin`` and ``Sec-Fetch-Site`` (the CLI, the MCP adapter, curl) are allowed:
any local process of the user can use the API, exactly as it can read the workspace files.

The middleware also resolves the self-declared :class:`~latex_api.domain.clients.Client`
(``X-Latexws-Client``/``-Label``/``-Id``) into ``scope["state"]["client"]``; it is used for
audit, event ``origin`` and best-effort guard rails, never for access decisions.
"""

from __future__ import annotations

import logging
import re
import uuid
from collections.abc import Sequence

from latex_api.domain.clients import Client, ClientKind

from .middleware import ASGIApp, Receive, Scope, Send, header, send_problem

log = logging.getLogger("latex_api.access")

CLIENT_HEADER = "X-Latexws-Client"
CLIENT_LABEL_HEADER = "X-Latexws-Client-Label"
CLIENT_ID_HEADER = "X-Latexws-Client-Id"
MUTATING_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
SAFE_FETCH_SITES = frozenset({"same-origin", "none"})
MAX_LABEL_CHARS = 100
_LABEL_RE = re.compile(r"^[\x20-\x7e]{1,100}$")


class ClientHeaderError(ValueError):
    pass


def normalize_origin(origin: str) -> str:
    return origin.strip().rstrip("/").lower()


def media_type(content_type: str | None) -> str | None:
    if content_type is None:
        return None
    return content_type.split(";", 1)[0].strip().lower() or None


def resolve_client(
    kind: str | None, label: str | None, client_id: str | None, *, has_origin: bool
) -> Client:
    """Self-declared identity; defaults to ``web`` with an (allowed) Origin, else ``cli``."""
    if kind is None:
        resolved = ClientKind.WEB if has_origin else ClientKind.CLI
    else:
        try:
            resolved = ClientKind(kind.strip().lower())
        except ValueError as exc:
            raise ClientHeaderError(f"{CLIENT_HEADER} must be web, cli or mcp") from exc
    clean_label: str | None = None
    if label is not None:
        clean_label = label.strip()
        if not _LABEL_RE.fullmatch(clean_label):
            raise ClientHeaderError(
                f"{CLIENT_LABEL_HEADER} must be 1-{MAX_LABEL_CHARS} printable ASCII characters"
            )
    clean_id: str | None = None
    if client_id is not None:
        try:
            clean_id = str(uuid.UUID(client_id.strip()))
        except ValueError as exc:
            raise ClientHeaderError(f"{CLIENT_ID_HEADER} must be a UUID") from exc
    return Client(kind=resolved, label=clean_label, id=clean_id)


class AccessGuardMiddleware:
    def __init__(
        self,
        app: ASGIApp,
        *,
        allowed_hosts: Sequence[str],
        allowed_origins: Sequence[str],
        multipart_routes: Sequence[tuple[str, str]] = (),
    ) -> None:
        self.app = app
        self.allowed_hosts = {h.strip().lower() for h in allowed_hosts}
        self.allowed_origins = {normalize_origin(o) for o in allowed_origins}
        self.multipart_routes = [(m.upper(), re.compile(p)) for m, p in multipart_routes]

    def origin_allowed(self, origin: str) -> bool:
        return normalize_origin(origin) in self.allowed_origins

    def _accepts_multipart(self, method: str, path: str) -> bool:
        return any(m == method and p.fullmatch(path) for m, p in self.multipart_routes)

    def check(self, scope: Scope) -> tuple[int, str, str] | None:
        """``(status, code, detail)`` of the first violated rule, or ``None``."""
        host = (header(scope, b"host") or "").strip().lower()
        if host not in self.allowed_hosts:
            return (400, "HOST_NOT_ALLOWED", "Host header is not allowed")
        origin = header(scope, b"origin")
        fetch_site = header(scope, b"sec-fetch-site")
        if origin is not None and not self.origin_allowed(origin):
            return (403, "CROSS_ORIGIN_FORBIDDEN", "Cross-origin requests are not allowed")
        if fetch_site is not None and fetch_site.strip().lower() not in SAFE_FETCH_SITES:
            return (403, "CROSS_ORIGIN_FORBIDDEN", "Cross-site requests are not allowed")
        if scope["type"] == "websocket":
            if origin is None:
                return (403, "CROSS_ORIGIN_FORBIDDEN", "WebSockets require an allowed Origin")
            return None
        method = scope.get("method", "").upper()
        if method not in MUTATING_METHODS:
            return None
        ctype = media_type(header(scope, b"content-type"))
        if ctype == "application/json":
            return None
        if ctype == "multipart/form-data" and self._accepts_multipart(method, scope["path"]):
            if origin is None and fetch_site is not None:
                return (403, "CROSS_ORIGIN_FORBIDDEN", "Uploads require an allowed Origin")
            return None
        return (
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Requests that change state must be sent as Content-Type: application/json",
        )

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        state = scope.setdefault("state", {})
        rid = state.get("request_id", "unknown")
        failure = self.check(scope)
        if failure is None:
            try:
                state["client"] = resolve_client(
                    header(scope, CLIENT_HEADER.lower().encode()),
                    header(scope, CLIENT_LABEL_HEADER.lower().encode()),
                    header(scope, CLIENT_ID_HEADER.lower().encode()),
                    has_origin=header(scope, b"origin") is not None,
                )
            except ClientHeaderError as exc:
                failure = (422, "CLIENT_INVALID", str(exc))
        if failure is None:
            await self.app(scope, receive, send)
            return
        log.warning("rejected request", extra={"reason": failure[1]})
        if scope["type"] == "websocket":
            # Close before accept: the server answers the handshake with HTTP 403.
            await send({"type": "websocket.close", "code": 1008, "reason": failure[1]})
            return
        await send_problem(
            send, status=failure[0], code=failure[1], detail=failure[2], request_id=rid
        )
