"""Health and doctor use cases."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from latex_api.domain.auth import Requirement

from .context import CallContext
from .guard import Guard

_RANK = {"ok": 0, "unknown": 0, "warn": 1, "error": 2}


@dataclass(frozen=True, slots=True)
class DoctorReport:
    status: str
    checks: list[tuple[str, str, str]]


class HealthService:
    def __init__(
        self,
        *,
        guard: Guard,
        ready_probe: Callable[[], bool],
        doctor_probe: Callable[[], list[tuple[str, str, str]]],
    ) -> None:
        self._guard = guard
        self._ready = ready_probe
        self._doctor = doctor_probe

    def health(self) -> bool:
        return self._ready()

    def doctor(self, ctx: CallContext) -> DoctorReport:
        self._guard.require(ctx, Requirement(admin=True, unbound=True), action="doctor")
        checks = self._doctor()
        worst = max((_RANK.get(status, 1) for _, status, _ in checks), default=0)
        status = {0: "ok", 1: "warn", 2: "error"}[worst]
        return DoctorReport(status, checks)
