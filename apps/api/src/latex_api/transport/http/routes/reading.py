"""Annotations of PDFs (ADR-0017) and research findings (ADR-0018)."""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Path, Request, Response, status
from latexws_contracts import reading as dto

from latex_api.application.annotation_service import NewAnnotation
from latex_api.application.finding_service import NewFinding
from latex_api.domain.annotations import Annotation
from latex_api.domain.findings import Finding, FindingKind, FindingStatus

from ..deps import Ctx, get_container
from ..problems import problem_responses

router = APIRouter()

ReferenceId = Annotated[uuid.UUID, Path(alias="referenceId")]
AnnotationId = Annotated[uuid.UUID, Path(alias="annotationId")]
ProjectId = Annotated[uuid.UUID, Path(alias="projectId")]
FindingId = Annotated[uuid.UUID, Path(alias="findingId")]

_FINDINGS = "/projects/{projectId}/research/findings"


def _annotation(a: Annotation) -> dto.Annotation:
    return dto.Annotation(**{f: getattr(a, f) for f in a.__slots__})


def _finding(f: Finding) -> dto.ResearchFinding:
    return dto.ResearchFinding(
        id=f.id,
        project_id=f.project_id,
        kind=f.kind.value,
        status=f.status.value,
        reference_id=f.reference_id,
        citekey=f.citekey,
        statement=f.statement,
        dimension=f.dimension,
        quote=f.quote,
        locator=f.locator,
        coverage=f.coverage,  # type: ignore[arg-type]  # CHECK in the table
        sections=dict(f.sections),
        counter_search=f.counter_search,
        evidence_ids=list(f.evidence_ids),
        client_label=f.client_label,
        created_at=f.created_at,
        decided_at=f.decided_at,
    )


@router.get(
    "/library/references/{referenceId}/annotations",
    tags=["library"],
    operation_id="listAnnotations",
    response_model=dto.AnnotationList,
    responses=problem_responses(404),
)
def list_annotations(reference_id: ReferenceId, request: Request, ctx: Ctx) -> dto.AnnotationList:
    items = get_container(request).annotations.list(ctx, str(reference_id))
    return dto.AnnotationList(items=[_annotation(a) for a in items])


@router.post(
    "/library/references/{referenceId}/annotations",
    tags=["library"],
    operation_id="createAnnotation",
    status_code=status.HTTP_201_CREATED,
    response_model=dto.Annotation,
    responses=problem_responses(403, 404, 409, 422),
)
def create_annotation(
    reference_id: ReferenceId, body: dto.AnnotationCreate, request: Request, ctx: Ctx
) -> dto.Annotation:
    """Kept with the reference: the temporary PDF can expire or change."""
    return _annotation(
        get_container(request).annotations.create(
            ctx, str(reference_id), NewAnnotation(**body.model_dump())
        )
    )


@router.patch(
    "/library/annotations/{annotationId}",
    tags=["library"],
    operation_id="updateAnnotation",
    response_model=dto.Annotation,
    responses=problem_responses(403, 404, 422),
)
def update_annotation(
    annotation_id: AnnotationId, body: dto.AnnotationUpdate, request: Request, ctx: Ctx
) -> dto.Annotation:
    return _annotation(
        get_container(request).annotations.update(
            ctx, str(annotation_id), body.model_dump(exclude_none=True)
        )
    )


@router.delete(
    "/library/annotations/{annotationId}",
    tags=["library"],
    operation_id="deleteAnnotation",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=problem_responses(403, 404),
)
def delete_annotation(annotation_id: AnnotationId, request: Request, ctx: Ctx) -> Response:
    get_container(request).annotations.delete(ctx, str(annotation_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/research/summary",
    tags=["research"],
    operation_id="getResearchSummary",
    response_model=dto.ResearchSummary,
)
def get_research_summary(request: Request, ctx: Ctx) -> dto.ResearchSummary:
    """The projects that have research, with how much waits for a person."""
    items = get_container(request).findings.totals(ctx)
    return dto.ResearchSummary(
        items=[
            dto.ProjectResearchTotals(
                project_id=x.project_id,
                findings=x.findings,
                pending=x.pending,
                sessions=x.sessions,
            )
            for x in items
        ]
    )


@router.get(
    _FINDINGS,
    tags=["research"],
    operation_id="listResearchFindings",
    response_model=dto.ResearchFindingList,
    responses=problem_responses(404),
)
def list_research_findings(
    project_id: ProjectId, request: Request, ctx: Ctx
) -> dto.ResearchFindingList:
    """Every review, evidence and gap of the project, oldest first."""
    items = get_container(request).findings.list(ctx, str(project_id))
    return dto.ResearchFindingList(items=[_finding(f) for f in items])


def _propose(
    request: Request, ctx: Ctx, project_id: uuid.UUID, new: NewFinding
) -> dto.ResearchFinding:
    return _finding(get_container(request).findings.propose(ctx, str(project_id), new))


@router.post(
    _FINDINGS + "/reviews",
    tags=["research"],
    operation_id="proposePaperReview",
    response_model=dto.ResearchFinding,
    responses=problem_responses(404, 409, 422),
)
def propose_paper_review(
    project_id: ProjectId, body: dto.PaperReviewProposal, request: Request, ctx: Ctx
) -> dto.ResearchFinding:
    """The same content again returns the same finding, with its decision."""
    return _propose(
        request,
        ctx,
        project_id,
        NewFinding(
            kind=FindingKind.REVIEW,
            citekey=body.citekey,
            statement=body.summary.strip(),
            coverage=body.coverage,
            sections={k: v.strip() for k, v in body.sections.model_dump().items() if v.strip()},
        ),
    )


@router.post(
    _FINDINGS + "/evidence",
    tags=["research"],
    operation_id="proposeEvidence",
    response_model=dto.ResearchFinding,
    responses=problem_responses(404, 409, 422),
)
def propose_evidence(
    project_id: ProjectId, body: dto.EvidenceProposal, request: Request, ctx: Ctx
) -> dto.ResearchFinding:
    """`422 EVIDENCE_WITHOUT_SOURCE`: what the paper says needs its words and their place."""
    return _propose(
        request,
        ctx,
        project_id,
        NewFinding(
            kind=FindingKind(body.kind),
            citekey=body.citekey,
            dimension=" ".join(body.dimension.split()),
            statement=body.statement.strip(),
            quote=body.quote.strip(),
            locator=body.locator.strip(),
        ),
    )


@router.post(
    _FINDINGS + "/gaps",
    tags=["research"],
    operation_id="proposeResearchGap",
    response_model=dto.ResearchFinding,
    responses=problem_responses(404, 409, 422),
)
def propose_research_gap(
    project_id: ProjectId, body: dto.ResearchGapProposal, request: Request, ctx: Ctx
) -> dto.ResearchFinding:
    return _propose(
        request,
        ctx,
        project_id,
        NewFinding(
            kind=FindingKind.GAP,
            statement=body.statement.strip(),
            evidence_ids=tuple(body.evidence_ids),
            counter_search=body.counter_search.strip(),
        ),
    )


@router.put(
    _FINDINGS + "/{findingId}/decision",
    tags=["research"],
    operation_id="decideResearchFinding",
    response_model=dto.ResearchFinding,
    responses=problem_responses(403, 404, 409, 422),
)
def decide_research_finding(
    project_id: ProjectId,
    finding_id: FindingId,
    body: dto.FindingDecision,
    request: Request,
    ctx: Ctx,
) -> dto.ResearchFinding:
    """Human-only. `409 GAP_UNTESTED` when no search tried to refute the gap."""
    return _finding(
        get_container(request).findings.decide(
            ctx, str(project_id), str(finding_id), FindingStatus(body.status)
        )
    )
