from __future__ import annotations

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from latexws_contracts import api as dto

from latex_api import __version__

from ..deps import Ctx, get_container
from ..problems import problem_responses

router = APIRouter(tags=["health"])


@router.get(
    "/health",
    operation_id="getHealth",
    response_model=dto.HealthResponse,
    responses={503: {"model": dto.HealthResponse, "description": "Not ready"}},
)
def get_health(request: Request) -> JSONResponse:
    """Minimal public liveness/readiness. Exposes only status and version."""
    ready = get_container(request).health.health()
    body = dto.HealthResponse(
        status="ok" if ready else "unavailable", version=__version__, ready=ready
    )
    return JSONResponse(body.model_dump(by_alias=True), status_code=200 if ready else 503)


@router.get(
    "/doctor",
    operation_id="getDoctor",
    response_model=dto.DoctorResponse,
    responses=problem_responses(401, 403),
)
def get_doctor(request: Request, ctx: Ctx) -> dto.DoctorResponse:
    """Admin diagnostics: database, directories, workspace mount, worker and toolchain."""
    report = get_container(request).health.doctor(ctx)
    return dto.DoctorResponse(
        status=report.status,  # type: ignore[arg-type]
        version=__version__,
        checks=[dto.DoctorCheck(name=n, status=s, detail=d) for n, s, d in report.checks],  # type: ignore[arg-type]
    )
