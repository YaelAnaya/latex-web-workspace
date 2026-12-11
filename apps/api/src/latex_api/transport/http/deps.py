"""Request authentication and dependency helpers."""

from __future__ import annotations

from typing import TYPE_CHECKING, Annotated

from fastapi import Depends, Request, Security
from fastapi.security import APIKeyCookie, HTTPAuthorizationCredentials, HTTPBearer

from latex_api.application.context import CallContext
from latex_api.domain.auth import Principal, PrincipalKind
from latex_api.domain.errors import Forbidden, Unauthenticated
from latex_api.infrastructure.security.rate_limit import client_key

from .middleware import normalize_origin
from .problems import current_request_id

if TYPE_CHECKING:
    from latex_api.container import Container

SESSION_COOKIE = "latexws_session"
CSRF_HEADER = "X-CSRF-Token"
SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})

bearer_scheme = HTTPBearer(
    auto_error=False,
    scheme_name="bearerAuth",
    description="Opaque CLI/MCP token (`Authorization: Bearer lws_…`).",
)
cookie_scheme = APIKeyCookie(
    name=SESSION_COOKIE,
    auto_error=False,
    scheme_name="sessionCookie",
    description=(
        "Browser session cookie (HttpOnly, SameSite=Strict). Mutations also require "
        f"`{CSRF_HEADER}` and an allowed `Origin`."
    ),
)


def get_container(request: Request) -> Container:
    return request.app.state.container  # type: ignore[no-any-return]


def require_allowed_origin(request: Request, container: Container) -> None:
    origin = request.headers.get("origin")
    if origin is None:
        raise Forbidden("Origin header required", code="ORIGIN_REQUIRED")
    if normalize_origin(origin) not in container.settings.allowed_origins:
        raise Forbidden("Origin is not allowed", code="ORIGIN_NOT_ALLOWED")


def authenticate_request(request: Request, container: Container) -> Principal:
    auth = request.headers.get("authorization")
    if auth is not None:
        scheme, _, token = auth.partition(" ")
        if scheme.lower() != "bearer" or not token.strip():
            raise Unauthenticated("Malformed Authorization header", code="TOKEN_INVALID")
        return container.auth.authenticate(
            token.strip(), kinds=(PrincipalKind.CLI, PrincipalKind.MCP)
        )
    session = request.cookies.get(SESSION_COOKIE)
    if session:
        principal = container.auth.authenticate(session, kinds=(PrincipalKind.BROWSER,))
        if request.method.upper() not in SAFE_METHODS:
            require_allowed_origin(request, container)
            if not container.auth.verify_csrf(session, request.headers.get(CSRF_HEADER)):
                raise Forbidden("Missing or invalid CSRF token", code="CSRF_INVALID")
        return principal
    raise Unauthenticated("Authentication required", code="AUTH_REQUIRED")


def call_context(
    request: Request,
    _bearer: Annotated[HTTPAuthorizationCredentials | None, Security(bearer_scheme)],
    _cookie: Annotated[str | None, Security(cookie_scheme)],
) -> CallContext:
    container = get_container(request)
    principal = authenticate_request(request, container)
    return CallContext(principal=principal, request_id=current_request_id(request))


def anonymous_context(request: Request) -> CallContext:
    peer = request.client.host if request.client else None
    return CallContext(
        principal=None,
        request_id=current_request_id(request),
        client_key=client_key(peer, request.headers.get("user-agent")),
    )


Ctx = Annotated[CallContext, Depends(call_context)]
AnonCtx = Annotated[CallContext, Depends(anonymous_context)]
