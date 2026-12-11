"""Project activity feed: audit metadata for humans (``GET …/activity``, M10-03).

Audit rows never contain secrets or document content (ADR-0001 §3), so they are returned as
stored. Newest first, opaque cursor over the monotonically increasing audit id.
"""

from __future__ import annotations

import base64
from collections.abc import Sequence

from latex_api.domain.auth import Requirement, Scope
from latex_api.domain.errors import InvalidInput
from latex_api.domain.ports import UnitOfWorkFactory
from latex_api.domain.proposals import ActivityRecord

from .context import CallContext
from .guard import Guard
from .pending_edits import load_project


def _encode_cursor(audit_id: int) -> str:
    return base64.urlsafe_b64encode(f"a:{audit_id}".encode("ascii")).rstrip(b"=").decode("ascii")


def _decode_cursor(cursor: str) -> int:
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)).decode("ascii")
        prefix, _, value = raw.partition(":")
        if prefix != "a":
            raise ValueError(raw)
        audit_id = int(value)
        if audit_id < 1:
            raise ValueError(raw)
        return audit_id
    except (ValueError, UnicodeDecodeError) as exc:
        raise InvalidInput("Invalid cursor", code="CURSOR_INVALID") from exc


class ActivityService:
    def __init__(self, *, uow_factory: UnitOfWorkFactory, guard: Guard) -> None:
        self._uow = uow_factory
        self._guard = guard

    def list_activity(
        self, ctx: CallContext, project_id: str, *, cursor: str | None, limit: int
    ) -> tuple[Sequence[ActivityRecord], str | None]:
        self._guard.require(
            ctx,
            Requirement(scopes=(Scope.PROJECT_READ,), human=True, project_id=project_id),
            action="activity.read",
        )
        before = _decode_cursor(cursor) if cursor else None
        with self._uow() as uow:
            load_project(uow, project_id)
            rows = list(uow.activity.list(project_id, limit=limit + 1, before_id=before))
        page = rows[:limit]
        next_cursor = _encode_cursor(page[-1].id) if len(rows) > limit and page else None
        return page, next_cursor
