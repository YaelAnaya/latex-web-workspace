"""Request dependency helpers: container access and the per-request call context.

There is no authentication (ADR-0006). :class:`~.access.AccessGuardMiddleware` has already
enforced the local same-origin policy and resolved the self-declared client
(``X-Latexws-Client``/``-Label``/``-Id``, described in the OpenAPI description) into
``scope["state"]["client"]``.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Annotated

from fastapi import Depends, Request

from latex_api.application.context import CallContext
from latex_api.domain.clients import Client

from .problems import current_request_id

if TYPE_CHECKING:
    from latex_api.container import Container


def get_container(request: Request) -> Container:
    return request.app.state.container  # type: ignore[no-any-return]


def call_context(request: Request) -> CallContext:
    client = request.scope.get("state", {}).get("client")
    if not isinstance(client, Client):  # pragma: no cover - app mounted without its middleware
        raise RuntimeError("AccessGuardMiddleware did not resolve the client")
    return CallContext(client=client, request_id=current_request_id(request))


Ctx = Annotated[CallContext, Depends(call_context)]
