"""Typed errors raised by the client.

Every failure surfaces as :class:`ApiError`. Server problems (``application/problem+json``)
keep their stable ``code``; transport failures use the client-side codes ``CONNECTION_FAILED``
and ``REQUEST_TIMEOUT`` with ``status == 0``.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

_STANDARD_MEMBERS = frozenset(
    {"type", "title", "status", "detail", "code", "requestId", "retryable", "instance"}
)


class ClientError(Exception):
    """Base class of every error raised by this package."""


class ApiError(ClientError):
    """An error answered by the API, or a transport failure on the way to it."""

    def __init__(
        self,
        code: str,
        status: int,
        detail: str,
        *,
        request_id: str | None = None,
        retryable: bool = False,
        title: str | None = None,
        extensions: Mapping[str, Any] | None = None,
    ) -> None:
        super().__init__(f"{code} ({status}): {detail}" if status else f"{code}: {detail}")
        self.code = code
        self.status = status
        self.detail = detail
        self.request_id = request_id
        self.retryable = retryable
        self.title = title
        self.extensions: dict[str, Any] = dict(extensions or {})

    @classmethod
    def from_problem(
        cls, status: int, body: Mapping[str, Any], *, header_request_id: str | None = None
    ) -> ApiError:
        extensions = {k: v for k, v in body.items() if k not in _STANDARD_MEMBERS}
        return cls(
            str(body.get("code") or f"HTTP_{status}"),
            status,
            str(body.get("detail") or body.get("title") or f"HTTP {status}"),
            request_id=body.get("requestId") or header_request_id,
            retryable=bool(body.get("retryable", False)),
            title=body.get("title"),
            extensions=extensions,
        )

    # -- classification helpers (used by the CLI to pick exit codes) -----------------

    @property
    def is_forbidden(self) -> bool:
        """403: cross-origin refusal or a best-effort client guard rail (HUMAN_REQUIRED ...)."""
        return self.status == 403

    @property
    def is_not_found(self) -> bool:
        return self.status == 404

    @property
    def is_conflict(self) -> bool:
        return self.status in (409, 412, 428)

    @property
    def is_unavailable(self) -> bool:
        return self.status in (429, 502, 503, 504) or self.code == "CONNECTION_FAILED"

    @property
    def is_timeout(self) -> bool:
        return self.code == "REQUEST_TIMEOUT"

    @property
    def current_hash(self) -> str | None:
        """On 412: the current ``diskHash`` (or manifest hash) of the target, when it exists."""
        value = self.extensions.get("currentHash")
        return value if isinstance(value, str) else None


class ConnectionFailed(ApiError):
    """The API could not be reached (refused, DNS, TLS, connect timeout)."""

    def __init__(self, detail: str, *, request_id: str | None = None) -> None:
        super().__init__("CONNECTION_FAILED", 0, detail, request_id=request_id, retryable=True)


class RequestTimeout(ApiError):
    """The API accepted the connection but did not answer in time."""

    def __init__(self, detail: str, *, request_id: str | None = None) -> None:
        super().__init__("REQUEST_TIMEOUT", 0, detail, request_id=request_id, retryable=True)


class ApiVersionMismatch(ApiError):
    """The server speaks an API version this client does not support (checked on ``/health``)."""

    def __init__(self, server_version: str, supported: str) -> None:
        super().__init__(
            "API_VERSION_MISMATCH",
            0,
            f"server API version {server_version} is not compatible with this client "
            f"(supported: {supported}); upgrade or downgrade latexws",
            extensions={"serverVersion": server_version, "supported": supported},
        )


class ProjectNotFound(ApiError):
    """A project reference (UUID, name or alias) matched nothing."""

    def __init__(self, ref: str) -> None:
        super().__init__("PROJECT_NOT_FOUND", 404, f"no project matches {ref!r}")


class ProjectAmbiguous(ApiError):
    """A project name or alias matched several projects; use the UUID."""

    def __init__(self, ref: str, matches: list[tuple[str, str]]) -> None:
        listing = ", ".join(f"{pid} ({path})" for pid, path in matches)
        super().__init__(
            "PROJECT_AMBIGUOUS",
            0,
            f"{ref!r} matches several projects: {listing}; pass the project UUID",
            extensions={"matches": [{"id": pid, "path": path} for pid, path in matches]},
        )
