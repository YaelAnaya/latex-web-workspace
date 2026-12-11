"""Domain errors. Transport maps each category to an HTTP status."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any


class DomainError(Exception):
    """Base error carrying a stable machine-readable ``code`` and a safe ``detail``.

    ``detail`` is shown to clients: never put secrets, stack traces or host paths in it.
    """

    default_code = "ERROR"

    def __init__(
        self,
        detail: str,
        *,
        code: str | None = None,
        retryable: bool = False,
        extensions: Mapping[str, Any] | None = None,
    ) -> None:
        super().__init__(detail)
        self.detail = detail
        self.code = code or self.default_code
        self.retryable = retryable
        # Extra problem+json members (camelCase keys), e.g. ``currentHash`` on 412.
        self.extensions: dict[str, Any] = dict(extensions or {})


class InvalidInput(DomainError):
    default_code = "INVALID_INPUT"


class Unauthenticated(DomainError):
    default_code = "AUTH_REQUIRED"


class Forbidden(DomainError):
    default_code = "FORBIDDEN"


class NotFound(DomainError):
    default_code = "NOT_FOUND"


class Conflict(DomainError):
    default_code = "CONFLICT"


class PreconditionFailed(DomainError):
    """412: the resource changed (``If-Match``/hash mismatch, or exists for create-only)."""

    default_code = "PRECONDITION_FAILED"


class PreconditionRequired(DomainError):
    """428: a conditional request (``If-Match``/``If-None-Match``/base hash) is mandatory."""

    default_code = "PRECONDITION_REQUIRED"


class PayloadTooLarge(DomainError):
    default_code = "PAYLOAD_TOO_LARGE"


class RateLimited(DomainError):
    default_code = "RATE_LIMITED"

    def __init__(self, detail: str, *, code: str | None = None) -> None:
        super().__init__(detail, code=code, retryable=True)


class ServiceUnavailable(DomainError):
    default_code = "SERVICE_UNAVAILABLE"

    def __init__(self, detail: str, *, code: str | None = None) -> None:
        super().__init__(detail, code=code, retryable=True)
