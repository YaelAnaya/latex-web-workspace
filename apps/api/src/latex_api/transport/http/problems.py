"""RFC 9457 problem+json responses and exception handlers (no stack traces)."""

from __future__ import annotations

import logging
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from latexws_contracts.errors import PROBLEM_CONTENT_TYPE, FieldError, ProblemDetails
from starlette.exceptions import HTTPException as StarletteHTTPException

from latex_api.domain.errors import (
    Conflict,
    DomainError,
    Forbidden,
    InvalidInput,
    NotFound,
    PayloadTooLarge,
    PreconditionFailed,
    PreconditionRequired,
    RateLimited,
    ServiceUnavailable,
    Unauthenticated,
)
from latex_api.infrastructure.logging import request_id_var

log = logging.getLogger(__name__)

_STATUS: list[tuple[type[DomainError], int, str]] = [
    (InvalidInput, 422, "Invalid input"),
    (Unauthenticated, 401, "Authentication required"),
    (Forbidden, 403, "Forbidden"),
    (NotFound, 404, "Not found"),
    (Conflict, 409, "Conflict"),
    (PreconditionFailed, 412, "Precondition failed"),
    (PreconditionRequired, 428, "Precondition required"),
    (PayloadTooLarge, 413, "Payload too large"),
    (RateLimited, 429, "Too many requests"),
    (ServiceUnavailable, 503, "Service unavailable"),
]
_HTTP_CODES = {
    400: ("BAD_REQUEST", "Bad request"),
    401: ("AUTH_REQUIRED", "Authentication required"),
    403: ("FORBIDDEN", "Forbidden"),
    404: ("NOT_FOUND", "Not found"),
    405: ("METHOD_NOT_ALLOWED", "Method not allowed"),
    406: ("NOT_ACCEPTABLE", "Not acceptable"),
    409: ("CONFLICT", "Conflict"),
    412: ("PRECONDITION_FAILED", "Precondition failed"),
    413: ("PAYLOAD_TOO_LARGE", "Payload too large"),
    415: ("UNSUPPORTED_MEDIA_TYPE", "Unsupported media type"),
    422: ("VALIDATION_FAILED", "Invalid input"),
    428: ("PRECONDITION_REQUIRED", "Precondition required"),
    429: ("RATE_LIMITED", "Too many requests"),
    500: ("INTERNAL_ERROR", "Internal server error"),
    503: ("SERVICE_UNAVAILABLE", "Service unavailable"),
}


def problem_type(code: str) -> str:
    return "urn:latexws:problem:" + code.lower().replace("_", "-")


def current_request_id(request: Request | None = None) -> str:
    if request is not None:
        rid = request.scope.get("state", {}).get("request_id")
        if rid:
            return str(rid)
    return request_id_var.get() or "unknown"


def problem_body(
    *,
    status: int,
    code: str,
    detail: str,
    title: str | None = None,
    retryable: bool = False,
    request_id: str,
    errors: list[FieldError] | None = None,
    extensions: dict[str, Any] | None = None,
) -> dict[str, Any]:
    title = title or _HTTP_CODES.get(status, ("ERROR", "Error"))[1]
    model = ProblemDetails(
        type=problem_type(code),
        title=title,
        status=status,
        detail=detail,
        code=code,
        request_id=request_id,
        retryable=retryable,
        errors=errors,
    )
    body = model.model_dump(by_alias=True, exclude_none=True)
    for key, value in (extensions or {}).items():
        body.setdefault(key, value)  # never override the standard members
    return body


def problem_response(
    *,
    status: int,
    code: str,
    detail: str,
    request_id: str,
    title: str | None = None,
    retryable: bool = False,
    errors: list[FieldError] | None = None,
    headers: dict[str, str] | None = None,
    extensions: dict[str, Any] | None = None,
) -> JSONResponse:
    body = problem_body(
        status=status,
        code=code,
        detail=detail,
        title=title,
        retryable=retryable,
        request_id=request_id,
        errors=errors,
        extensions=extensions,
    )
    return JSONResponse(body, status_code=status, media_type=PROBLEM_CONTENT_TYPE, headers=headers)


def status_for(exc: DomainError) -> tuple[int, str]:
    for cls, status, title in _STATUS:
        if isinstance(exc, cls):
            return status, title
    return 400, "Bad request"


async def _domain_error(request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, DomainError)
    status, title = status_for(exc)
    headers = {"WWW-Authenticate": "Bearer"} if status == 401 else None
    if isinstance(exc, RateLimited):
        headers = {"Retry-After": "60"}
    return problem_response(
        status=status,
        code=exc.code,
        detail=exc.detail,
        title=title,
        retryable=exc.retryable,
        request_id=current_request_id(request),
        headers=headers,
        extensions=exc.extensions or None,
    )


async def _validation_error(request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, RequestValidationError)
    # Never echo submitted values: they can contain secrets (bootstrap secret, login code).
    errors = [
        FieldError(
            loc=[p for p in err.get("loc", ()) if isinstance(p, str | int)],
            msg=str(err.get("msg", "invalid")),
            type=str(err.get("type", "value_error")),
        )
        for err in exc.errors()
    ]
    return problem_response(
        status=422,
        code="VALIDATION_FAILED",
        detail="Request validation failed",
        request_id=current_request_id(request),
        errors=errors,
    )


async def _http_error(request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, StarletteHTTPException)
    code, title = _HTTP_CODES.get(exc.status_code, ("HTTP_ERROR", "Error"))
    detail = exc.detail if isinstance(exc.detail, str) and exc.status_code < 500 else title
    return problem_response(
        status=exc.status_code,
        code=code,
        detail=str(detail),
        title=title,
        request_id=current_request_id(request),
        headers=dict(exc.headers) if exc.headers else None,
    )


def install_exception_handlers(app: FastAPI) -> None:
    app.add_exception_handler(DomainError, _domain_error)
    app.add_exception_handler(RequestValidationError, _validation_error)
    app.add_exception_handler(StarletteHTTPException, _http_error)


_PROBLEM_REF = {"$ref": "#/components/schemas/ProblemDetails"}


def problem_responses(*statuses: int) -> dict[int | str, dict[str, Any]]:
    """OpenAPI ``responses=`` entries documenting problem+json errors."""
    out: dict[int | str, dict[str, Any]] = {}
    for status in statuses:
        out[status] = {
            "description": _HTTP_CODES.get(status, ("", "Error"))[1],
            "content": {PROBLEM_CONTENT_TYPE: {"schema": _PROBLEM_REF}},
        }
    return out
