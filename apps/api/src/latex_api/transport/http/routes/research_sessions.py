"""Research of a project (ADR-0013): ``/projects/{projectId}/research``."""

from __future__ import annotations

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Path, Query, Request, status
from latexws_contracts import reference_proposals as proposals_dto
from latexws_contracts import research_sessions as dto

from latex_api.application.reference_proposals_service import ImportState, ProposalInput
from latex_api.application.research_session_service import NewQuery, NewSession
from latex_api.domain.reference_proposals import Candidate, ReferenceProposalStatus
from latex_api.domain.research_sessions import ResearchQuery, ResearchSession, SessionStatus

from ..deps import Ctx, get_container
from ..problems import problem_responses
from .reference_proposals import reviewed_dto

router = APIRouter(prefix="/projects/{projectId}/research", tags=["research"])

ProjectId = Annotated[uuid.UUID, Path(alias="projectId")]
SessionId = Annotated[uuid.UUID, Path(alias="sessionId")]
ImportId = Annotated[uuid.UUID, Path(alias="importId")]


def _fields(s: ResearchSession) -> dict[str, Any]:
    c = s.counts
    return {
        "id": s.id,
        "project_id": s.project_id,
        "name": s.name,
        "objective": s.objective,
        "status": s.status.value,
        "databases": list(s.databases),
        "year_from": s.year_from,
        "year_to": s.year_to,
        "inclusion_criteria": s.inclusion_criteria,
        "exclusion_criteria": s.exclusion_criteria,
        "notes": s.notes,
        "client_label": s.client_label,
        "revision": s.revision,
        "created_at": s.created_at,
        "updated_at": s.updated_at,
        "finished_at": s.finished_at,
        "counts": dto.ResearchCounts(
            queries=c.queries,
            examined=c.examined,
            candidates=c.candidates,
            duplicates=c.duplicates,
            pending=c.pending,
            accepted=c.accepted,
            rejected=c.rejected,
        ),
    }


def _query(q: ResearchQuery) -> dto.ResearchQuery:
    return dto.ResearchQuery(
        id=q.id,
        session_id=q.session_id,
        database=q.database,
        query=q.query,
        filters=q.filters,
        platform_total=q.platform_total,
        examined=q.examined,
        note=q.note,
        executed_at=q.executed_at,
    )


def _import(state: ImportState) -> proposals_dto.ReferenceImport:
    batch, statuses = state.batch, state.statuses
    items = []
    for result in batch.results:
        item = proposals_dto.ReferenceImportItem.model_validate(result)
        decided = statuses.get(item.proposal_id or "")
        items.append(item.model_copy(update={"status": decided.value if decided else None}))
    pending = ReferenceProposalStatus.PENDING in statuses.values()
    return proposals_dto.ReferenceImport(
        id=batch.id,
        project_id=batch.project_id,
        session_id=batch.session_id,
        query_id=batch.query_id,
        created_at=batch.created_at,
        status="pending" if pending else "resolved",
        candidates=sum(i.outcome == "proposed" for i in items),
        known=batch.duplicates,
        conflicts=sum(i.similar_to is not None for i in items),
        invalid=sum(i.outcome == "invalid" for i in items),
        items=items,
    )


@router.get(
    "/sessions",
    operation_id="listResearchSessions",
    response_model=dto.ResearchSessionList,
    responses=problem_responses(404),
)
def list_research_sessions(
    project_id: ProjectId, request: Request, ctx: Ctx
) -> dto.ResearchSessionList:
    items = get_container(request).research_sessions.list(ctx, str(project_id))
    return dto.ResearchSessionList(items=[dto.ResearchSession(**_fields(s)) for s in items])


@router.post(
    "/sessions",
    operation_id="createResearchSession",
    status_code=status.HTTP_201_CREATED,
    response_model=dto.ResearchSession,
    responses=problem_responses(404, 409, 422),
)
def create_research_session(
    project_id: ProjectId, body: dto.ResearchSessionCreate, request: Request, ctx: Ctx
) -> dto.ResearchSession:
    """The same `idempotencyKey` and content return the same session."""
    new = NewSession(
        name=body.name,
        objective=body.objective,
        databases=tuple(body.databases),
        year_from=body.year_from,
        year_to=body.year_to,
        inclusion_criteria=body.inclusion_criteria,
        exclusion_criteria=body.exclusion_criteria,
        status=SessionStatus(body.status),
    )
    service = get_container(request).research_sessions
    session = service.create(ctx, str(project_id), body.idempotency_key, new)
    return dto.ResearchSession(**_fields(session))


@router.get(
    "/sessions/{sessionId}",
    operation_id="getResearchSession",
    response_model=dto.ResearchSessionDetail,
    responses=problem_responses(404),
)
def get_research_session(
    project_id: ProjectId, session_id: SessionId, request: Request, ctx: Ctx
) -> dto.ResearchSessionDetail:
    """The session with its queries as they were run."""
    service = get_container(request).research_sessions
    session, queries = service.get(ctx, str(project_id), str(session_id))
    return dto.ResearchSessionDetail(**_fields(session), queries=[_query(q) for q in queries])


@router.patch(
    "/sessions/{sessionId}",
    operation_id="updateResearchSession",
    response_model=dto.ResearchSession,
    responses=problem_responses(404, 409, 422),
)
def update_research_session(
    project_id: ProjectId,
    session_id: SessionId,
    body: dto.ResearchSessionUpdate,
    request: Request,
    ctx: Ctx,
) -> dto.ResearchSession:
    """`completed` and `cancelled` close the session to new queries and imports; `running` reopens
    it."""
    changes = body.model_dump(by_alias=False, exclude_none=True, exclude={"expected_revision"})
    if "status" in changes:
        changes["status"] = SessionStatus(changes["status"])
    if "databases" in changes:
        changes["databases"] = tuple(changes["databases"])
    session = get_container(request).research_sessions.update(
        ctx, str(project_id), str(session_id), changes, body.expected_revision
    )
    return dto.ResearchSession(**_fields(session))


@router.post(
    "/sessions/{sessionId}/queries",
    operation_id="recordResearchQuery",
    status_code=status.HTTP_201_CREATED,
    response_model=dto.ResearchQuery,
    responses=problem_responses(404, 409, 422),
)
def record_research_query(
    project_id: ProjectId,
    session_id: SessionId,
    body: dto.ResearchQueryCreate,
    request: Request,
    ctx: Ctx,
) -> dto.ResearchQuery:
    """The same `idempotencyKey` and content return the same query."""
    new = NewQuery(**body.model_dump(by_alias=False, exclude={"idempotency_key"}))
    return _query(
        get_container(request).research_sessions.record_query(
            ctx, str(project_id), str(session_id), body.idempotency_key, new
        )
    )


@router.get(
    "/candidates",
    operation_id="listResearchCandidates",
    response_model=proposals_dto.ReferenceProposalList,
    responses=problem_responses(404, 422),
)
def list_research_candidates(
    project_id: ProjectId,
    request: Request,
    ctx: Ctx,
    session_id: Annotated[uuid.UUID | None, Query(alias="sessionId")] = None,
    candidate_status: Annotated[
        proposals_dto.ReferenceProposalStatus | None,
        Query(alias="status", description="All when omitted"),
    ] = None,
) -> proposals_dto.ReferenceProposalList:
    """What was proposed for this project, by any agent, and what was decided."""
    items = get_container(request).reference_proposals.candidates(
        ctx,
        str(project_id),
        session_id=str(session_id) if session_id else None,
        status=ReferenceProposalStatus(candidate_status) if candidate_status else None,
    )
    return proposals_dto.ReferenceProposalList(items=[reviewed_dto(p) for p in items])


@router.post(
    "/imports",
    operation_id="proposeReferenceImport",
    status_code=status.HTTP_201_CREATED,
    response_model=proposals_dto.ReferenceImport,
    responses=problem_responses(404, 409, 413, 422, 429),
)
def propose_reference_import(
    project_id: ProjectId, body: proposals_dto.ReferenceImportRequest, request: Request, ctx: Ctx
) -> proposals_dto.ReferenceImport:
    """Propose references found for this project. The library does not change until a person
    accepts them; the same `idempotencyKey` and content return the first result."""
    items = [
        ProposalInput(
            bibtex=i.bibtex,
            sources=(i.source.database,),
            source_url=i.source.url,
            note=i.relevance_reason,
            candidate=Candidate(
                classification=i.classification,
                analysis_level=i.analysis_level,
                summary=i.summary,
                keywords=tuple(i.keywords),
                full_text=i.full_text,
                verification=i.verification_status,
                retrieved_at=i.source.retrieved_at,
                collection_id=i.collection_id,
            ),
        )
        for i in body.items
    ]
    return _import(
        get_container(request).reference_proposals.propose_import(
            ctx,
            str(project_id),
            body.idempotency_key,
            items,
            session_id=body.session_id,
            query_id=body.query_id,
        )
    )


@router.get(
    "/imports/{importId}",
    operation_id="getReferenceImport",
    response_model=proposals_dto.ReferenceImport,
    responses=problem_responses(404),
)
def get_reference_import(
    project_id: ProjectId, import_id: ImportId, request: Request, ctx: Ctx
) -> proposals_dto.ReferenceImport:
    """The result of an import with what a person has decided so far."""
    service = get_container(request).reference_proposals
    return _import(service.get_import(ctx, str(project_id), str(import_id)))
