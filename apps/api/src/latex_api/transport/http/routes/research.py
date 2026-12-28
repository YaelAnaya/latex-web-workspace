"""Scholarly provider settings (ADR-0011): ``/research``."""

from __future__ import annotations

from fastapi import APIRouter, Request, Response
from latexws_contracts import research as dto

from latex_api.application.research_service import KEEP
from latex_api.domain.research import ProviderConfig

from ..deps import Ctx, get_container
from ..problems import problem_responses

router = APIRouter(tags=["research"])


def _dto(provider: str, c: ProviderConfig) -> dto.ResearchProvider:
    return dto.ResearchProvider(
        provider=provider,  # type: ignore[arg-type]
        enabled=c.enabled,
        has_key=c.api_key is not None,
        has_institution_token=c.institution_token is not None,
    )


@router.get(
    "/research/providers",
    operation_id="listResearchProviders",
    response_model=dto.ResearchProviderList,
    responses=problem_responses(503),
)
def list_research_providers(request: Request, ctx: Ctx) -> dto.ResearchProviderList:
    """Which providers are enabled and have a key. Never the keys."""
    configs = get_container(request).research.providers()
    return dto.ResearchProviderList(items=[_dto(p, c) for p, c in configs.items()])


@router.put(
    "/research/providers/{provider}",
    operation_id="updateResearchProvider",
    response_model=dto.ResearchProvider,
    responses=problem_responses(403, 422, 503),
)
def update_research_provider(
    provider: dto.ResearchProviderName,
    body: dto.ResearchProviderUpdate,
    request: Request,
    ctx: Ctx,
) -> dto.ResearchProvider:
    """Human only. Enabling needs a key (422 ``RESEARCH_KEY_REQUIRED``)."""
    sent = body.model_fields_set
    config = get_container(request).research.update(
        ctx,
        provider,
        enabled=body.enabled,
        api_key=body.api_key if "api_key" in sent else KEEP,
        institution_token=body.institution_token if "institution_token" in sent else KEEP,
    )
    return _dto(provider, config)


@router.get(
    "/research/credentials",
    operation_id="getResearchCredentials",
    response_model=dto.ResearchCredentials,
    responses=problem_responses(403, 503),
)
def get_research_credentials(
    request: Request, response: Response, ctx: Ctx
) -> dto.ResearchCredentials:
    """For ``pliego-research-mcp`` on this machine; refused to the web UI. The keys of a provider
    that is off are not included."""
    response.headers["Cache-Control"] = "no-store"
    configs = get_container(request).research.credentials(ctx)
    return dto.ResearchCredentials(
        items=[
            dto.ResearchCredential(
                provider=p,  # type: ignore[arg-type]
                enabled=c.enabled,
                has_key=c.api_key is not None,
                api_key=c.api_key if c.enabled else None,
                institution_token=c.institution_token if c.enabled else None,
            )
            for p, c in configs.items()
        ]
    )
