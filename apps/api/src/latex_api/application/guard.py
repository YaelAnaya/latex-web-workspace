"""Authorization + audit helper shared by use cases."""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any

from latex_api.domain.auth import Principal, Requirement, check
from latex_api.domain.errors import Forbidden, Unauthenticated
from latex_api.domain.ports import Clock, UnitOfWork, UnitOfWorkFactory

from .context import CallContext

log = logging.getLogger(__name__)


class Guard:
    def __init__(self, uow_factory: UnitOfWorkFactory, clock: Clock) -> None:
        self._uow = uow_factory
        self._clock = clock

    def require(self, ctx: CallContext, req: Requirement, *, action: str) -> Principal:
        """Return the authenticated principal or raise (auditing denials)."""
        if ctx.principal is None:
            raise Unauthenticated("Authentication required")
        try:
            check(ctx.principal, req)
        except Forbidden as exc:
            self.record_separately(
                ctx,
                action=action,
                outcome="denied",
                project_id=req.project_id,
                metadata={"code": exc.code},
            )
            raise
        return ctx.principal

    def record(
        self,
        uow: UnitOfWork,
        ctx: CallContext,
        *,
        action: str,
        outcome: str = "success",
        project_id: str | None = None,
        principal_id: str | None = None,
        metadata: Mapping[str, Any] | None = None,
    ) -> None:
        """Write an audit row inside the caller's transaction. Never pass secrets."""
        uow.audit.add(
            principal_id=principal_id or (ctx.principal.id if ctx.principal else None),
            project_id=project_id,
            action=action,
            outcome=outcome,
            request_id=ctx.request_id,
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
                principal_id = None
                if ctx.principal is not None and uow.principals.get(ctx.principal.id):
                    principal_id = ctx.principal.id
                self.record(
                    uow,
                    ctx,
                    action=action,
                    outcome=outcome,
                    project_id=project_id if exists else None,
                    principal_id=principal_id,
                    metadata=metadata,
                )
                uow.commit()
        except Exception:  # auditing must never mask the original outcome
            log.exception("failed to write audit event", extra={"action": action})
