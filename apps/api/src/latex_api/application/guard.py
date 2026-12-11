"""Best-effort guard rails + audit helper shared by use cases.

There is no authentication or authorization (ADR-0006): the access boundary is loopback +
same-origin, enforced by the transport. What remains here keeps *honest* clients on their
intended path and is documented as not being a security boundary, because client identity is
self-declared:

* :meth:`Guard.require_human` refuses callers that declare themselves an agent (``mcp``) for
  operations reserved to people (writes, approval, trust, Git mutations). The MCP adapter never
  exposes such tools; this catches adapter bugs and misconfigured agents.
* :meth:`Guard.require_web` keeps editor-only endpoints (lease, drafts, session) for the web UI.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any

from latex_api.domain.clients import Client, ClientKind
from latex_api.domain.errors import Forbidden
from latex_api.domain.ports import Clock, UnitOfWork, UnitOfWorkFactory

from .context import CallContext

log = logging.getLogger(__name__)


class Guard:
    def __init__(self, uow_factory: UnitOfWorkFactory, clock: Clock) -> None:
        self._uow = uow_factory
        self._clock = clock

    @staticmethod
    def client(ctx: CallContext) -> Client:
        """The calling client; request contexts always carry one."""
        if ctx.client is None:  # pragma: no cover - only system contexts lack a client
            raise RuntimeError("system context used for a client operation")
        return ctx.client

    def require_human(
        self, ctx: CallContext, *, action: str, project_id: str | None = None
    ) -> Client:
        """Refuse self-declared agents (``mcp``) for human-only operations (audited)."""
        client = self.client(ctx)
        if client.is_agent:
            self._deny(ctx, action, project_id, "HUMAN_REQUIRED")
            raise Forbidden(
                "This operation is reserved to the web UI or the CLI", code="HUMAN_REQUIRED"
            )
        return client

    def require_web(
        self, ctx: CallContext, *, action: str, project_id: str | None = None
    ) -> Client:
        """Editor lease/drafts/session belong to the web UI (``X-Latexws-Client: web``)."""
        client = self.client(ctx)
        if client.kind is not ClientKind.WEB:
            self._deny(ctx, action, project_id, "BROWSER_REQUIRED")
            raise Forbidden("This endpoint is used by the web editor only", code="BROWSER_REQUIRED")
        return client

    def _deny(self, ctx: CallContext, action: str, project_id: str | None, code: str) -> None:
        self.record_separately(
            ctx, action=action, outcome="denied", project_id=project_id, metadata={"code": code}
        )

    def record(
        self,
        uow: UnitOfWork,
        ctx: CallContext | None,
        *,
        action: str,
        outcome: str = "success",
        project_id: str | None = None,
        metadata: Mapping[str, Any] | None = None,
    ) -> None:
        """Write an audit row inside the caller's transaction. Never pass document content."""
        client = ctx.client if ctx is not None else None
        uow.audit.add(
            client_kind=client.kind.value if client else None,
            client_label=client.label if client else None,
            project_id=project_id,
            action=action,
            outcome=outcome,
            request_id=ctx.request_id if ctx is not None else "system",
            metadata=metadata or {},
            at=self._clock.now(),
        )

    def record_separately(
        self,
        ctx: CallContext,
        *,
        action: str,
        outcome: str,
        project_id: str | None = None,
        metadata: Mapping[str, Any] | None = None,
    ) -> None:
        """Audit in its own transaction (used for failures, where the main one rolls back)."""
        try:
            with self._uow(write=True) as uow:
                exists = project_id is not None and uow.projects.get(project_id) is not None
                self.record(
                    uow,
                    ctx,
                    action=action,
                    outcome=outcome,
                    project_id=project_id if exists else None,
                    metadata=metadata,
                )
                uow.commit()
        except Exception:  # auditing must never mask the original outcome
            log.exception("failed to write audit event", extra={"action": action})
