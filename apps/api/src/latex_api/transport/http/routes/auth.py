from __future__ import annotations

from fastapi import APIRouter, Request, Response, status
from latexws_contracts import api as dto

from ..deps import SESSION_COOKIE, AnonCtx, Ctx, get_container, require_allowed_origin
from ..mappers import principal_info
from ..problems import problem_responses

router = APIRouter(prefix="/auth", tags=["auth"])
COOKIE_PATH = "/api"


@router.post(
    "/bootstrap",
    operation_id="bootstrapAdminToken",
    status_code=status.HTTP_201_CREATED,
    response_model=dto.TokenCreated,
    responses=problem_responses(401, 422, 429, 503),
)
def bootstrap(body: dto.BootstrapRequest, request: Request, ctx: AnonCtx) -> dto.TokenCreated:
    """Exchange the installation secret (host file) for an admin CLI token, shown once."""
    issued = get_container(request).auth.bootstrap(ctx, secret=body.secret, label=body.label)
    return dto.TokenCreated(token=issued.token, principal=principal_info(issued.principal))


@router.post(
    "/browser-codes",
    operation_id="createBrowserCode",
    status_code=status.HTTP_201_CREATED,
    response_model=dto.BrowserCodeResponse,
    responses=problem_responses(401, 403, 422),
)
def create_browser_code(
    body: dto.BrowserCodeRequest, request: Request, ctx: Ctx
) -> dto.BrowserCodeResponse:
    """Admin human only: single-use browser login code (TTL ≤ 60 s)."""
    code, expires = get_container(request).auth.create_browser_code(
        ctx, ttl_seconds=body.ttl_seconds
    )
    return dto.BrowserCodeResponse(code=code, expires_at=expires)


@router.post(
    "/session",
    operation_id="createSession",
    status_code=status.HTTP_201_CREATED,
    response_model=dto.SessionResponse,
    responses=problem_responses(401, 403, 422, 429),
)
def create_session(
    body: dto.SessionCreateRequest, request: Request, response: Response, ctx: AnonCtx
) -> dto.SessionResponse:
    """Consume a login code; sets the HttpOnly session cookie and returns the CSRF token."""
    container = get_container(request)
    require_allowed_origin(request, container)
    issued = container.auth.create_session(ctx, code=body.code)
    response.set_cookie(
        SESSION_COOKIE,
        issued.session_token,
        max_age=container.settings.session_ttl_seconds,
        path=COOKIE_PATH,
        httponly=True,
        samesite="strict",
        secure=request.url.scheme == "https",
    )
    return dto.SessionResponse(
        principal=principal_info(issued.principal), csrf_token=issued.csrf_token
    )


@router.get(
    "/session",
    operation_id="getSession",
    response_model=dto.SessionResponse,
    responses=problem_responses(401),
)
def get_session(request: Request, ctx: Ctx) -> dto.SessionResponse:
    """Current principal. For cookie sessions also returns the CSRF token (after reloads)."""
    container = get_container(request)
    principal = container.auth.whoami(ctx)
    csrf = None
    cookie = request.cookies.get(SESSION_COOKIE)
    if cookie and "authorization" not in request.headers:
        csrf = container.auth.csrf_for(cookie)
    return dto.SessionResponse(principal=principal_info(principal), csrf_token=csrf)


@router.delete(
    "/session",
    operation_id="deleteSession",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=problem_responses(401, 403),
)
def delete_session(request: Request, ctx: Ctx) -> Response:
    """Log out: revokes the calling session (or CLI token) and clears the cookie."""
    get_container(request).auth.end_session(ctx)
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    response.delete_cookie(SESSION_COOKIE, path=COOKIE_PATH, httponly=True, samesite="strict")
    return response
