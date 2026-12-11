"""RFC 9457 problem details shared by the API and its clients."""

from __future__ import annotations

from pydantic import Field

from ._base import CamelModel

PROBLEM_CONTENT_TYPE = "application/problem+json"


class FieldError(CamelModel):
    """One input validation failure. Never echoes the submitted value."""

    loc: list[str | int]
    msg: str
    type: str


class ProblemDetails(CamelModel):
    """``application/problem+json`` body. ``code`` is the stable machine-readable key."""

    type: str = Field(description="URI reference identifying the problem type")
    title: str
    status: int
    detail: str
    code: str = Field(description="Stable SCREAMING_SNAKE_CASE error code")
    request_id: str
    retryable: bool = False
    errors: list[FieldError] | None = Field(
        default=None, description="Present only for VALIDATION_FAILED"
    )
    current_hash: str | None = Field(
        default=None,
        description=(
            "Present on 412 PRECONDITION_FAILED for files/documents: the current diskHash "
            "(or directory manifest hash). Absent when the target does not exist."
        ),
    )
