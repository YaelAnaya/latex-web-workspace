"""One function per MCP capability: ``(client, project_id, ...) -> Envelope``.

Synchronous and side-effect free apart from the single (or few) API calls they make; shared
by tools and resources so both expose the same data. What a process may do is decided by the
capability flags (which tools exist, see :mod:`latex_mcp.tools`) and by the API (trust, dirty
buffers, proposal ownership, human-only operations): nothing here checks or bypasses it. These
functions deliberately offer no write, exec, fetch, commit, trust or approval operation.
"""

from __future__ import annotations

import json
from typing import Any

from latexws_client import LatexwsClient
from latexws_contracts import reading as reading_dto
from latexws_contracts import reference_proposals as refprop_dto
from latexws_contracts import research_sessions as sessions_dto
from pydantic import BaseModel

from .envelope import Envelope, fail, ok

DEFAULT_TEXT_LIMIT = 24_000
DEFAULT_LOG_LIMIT = 24_000
INLINE_DIFF_LIMIT = 16 * 1024
RAW_LIMIT = 500


def dump(model: BaseModel) -> dict[str, Any]:
    return model.model_dump(mode="json", by_alias=True)


def get_project(client: LatexwsClient, pid: str) -> Envelope:
    project = dump(client.get_project(pid))
    return ok(project, untrusted=["displayName", "rootRelativePath"])


def list_files(
    client: LatexwsClient, pid: str, parent: str = "", cursor: str | None = None, limit: int = 200
) -> Envelope:
    page = client.list_files(pid, parent, cursor=cursor, limit=limit)
    data = dump(page)
    return ok(data, untrusted=["items[].name", "items[].path"])


def read_file(
    client: LatexwsClient,
    pid: str,
    path: str,
    offset: int = 0,
    limit: int = DEFAULT_TEXT_LIMIT,
) -> Envelope:
    doc = client.get_document(pid, path)
    text = doc.text
    chunk = text[offset : offset + limit]
    end = offset + len(chunk)
    data: dict[str, Any] = {
        "path": doc.path,
        "baseHash": doc.disk_hash,  # use as base_hash in propose_patch (of the WHOLE file)
        "diskHash": doc.disk_hash,
        "eol": doc.eol,
        "bom": doc.bom,
        "text": chunk,
        "offsetUnit": "chars",
        "offset": offset,
        "nextOffset": end,
        "totalChars": len(text),
        "eof": end >= len(text),
        "note": (
            "text uses LF line endings; propose_patch diffs are computed against this "
            "LF-normalized text. baseHash identifies the whole saved file, not this slice."
        ),
    }
    return ok(data, untrusted=["text"], truncated=not data["eof"])


def get_diagnostics(
    client: LatexwsClient,
    pid: str,
    build_id: str | None = None,
    path: str | None = None,
    offset: int = 0,
    limit: int = 100,
) -> Envelope:
    result = client.list_diagnostics(pid, source="build", build_id=build_id, path=path)
    items = [dump(d) for d in result.items]
    for item in items:
        raw = item.get("raw")
        if isinstance(raw, str) and len(raw) > RAW_LIMIT:
            item["raw"] = raw[:RAW_LIMIT] + "...[cut]"
    page = items[offset : offset + limit]
    end = offset + len(page)
    data: dict[str, Any] = {
        "buildId": result.build_id,
        "stale": result.stale,
        "total": len(items),
        "offset": offset,
        "items": page,
        "nextOffset": end if end < len(items) else None,
    }
    return ok(data, untrusted=["items[].message", "items[].raw", "items[].path"])


def get_bibliography(
    client: LatexwsClient,
    pid: str,
    query: str | None = None,
    cursor: str | None = None,
    limit: int = 50,
) -> Envelope:
    index = client.get_bibliography(pid, query=query, cursor=cursor, limit=limit)
    entries = [
        {
            k: v
            for k, v in dump(e).items()
            if k in ("key", "type", "author", "title", "year", "path")
        }
        for e in index.entries
    ]
    data = {
        "total": index.total,
        "entries": entries,
        "files": [{"path": f.path, "entryCount": f.entry_count} for f in index.files],
        "warnings": [dump(w) for w in index.warnings[:10]],
        "warningsTotal": len(index.warnings),
        "nextCursor": index.next_cursor,
    }
    return ok(data, untrusted=["entries[]", "warnings[].message", "files[].path"])


LIBRARY_USAGE_PAGES = 25  # 25 x 200 references: usage lookup bound for one search


def search_library(
    client: LatexwsClient,
    pid: str,
    query: str | None = None,
    used_only: bool = False,
    limit: int = 20,
) -> Envelope:
    """Search the global reference library (read-only). ``usedInProject`` tells whether the
    bound project uses each reference; ``used_only`` keeps only those."""
    page = client.list_references(query=query, project_id=pid if used_only else None, limit=limit)
    used: set[str] = {r.id for r in page.items} if used_only else set()
    cursor: str | None = None
    for _ in range(0 if used_only else LIBRARY_USAGE_PAGES):
        usage = client.list_references(query=query, project_id=pid, cursor=cursor, limit=200)
        used.update(r.id for r in usage.items)
        cursor = usage.next_cursor
        if not cursor:
            break
    items = [
        {
            "citekey": r.citekey,
            "type": r.entry_type,
            "author": r.author,
            "title": r.title,
            "year": r.year,
            "doi": r.doi,
            "usedInProject": r.id in used,
        }
        for r in page.items
    ]
    data = {"total": page.total, "items": items}
    return ok(data, untrusted=["items[]"], truncated=page.total > len(items))


def get_reference(client: LatexwsClient, pid: str, citekey: str) -> Envelope:
    """One library reference with its BibTeX fields, by citation key."""
    page = client.list_references(query=citekey, limit=200)
    wanted = citekey.casefold()
    found = next((r for r in page.items if r.citekey.casefold() == wanted), None)
    if found is None:
        return fail("REFERENCE_NOT_FOUND", "no library reference has that citation key", status=404)
    detail = client.get_reference(found.id)
    data = dump(detail)
    # Other projects of the user are none of this process's business.
    projects = data.pop("projects", [])
    data["usedInProject"] = any(p.get("id") == pid for p in projects)
    return ok(data, untrusted=["*"])


def list_collections(client: LatexwsClient, pid: str) -> Envelope:
    """Flat and with the path of each one: an agent only needs to recognise and name them."""
    found = {c.id: c for c in client.list_collections().items}

    def path(collection_id: str) -> str:
        names: list[str] = []
        at: str | None = collection_id
        while at is not None and at in found and len(names) <= len(found):
            names.append(found[at].name)
            at = found[at].parent_id
        return " / ".join(reversed(names))

    items = [
        {"collectionId": c.id, "path": path(c.id), "referenceCount": c.reference_count}
        for c in found.values()
    ]
    items.sort(key=lambda i: str(i["path"]).casefold())
    return ok({"total": len(items), "items": items}, untrusted=["items[].path"])


# -- research (ADR-0013) ---------------------------------------------------------------------

_SESSION_TEXT = ["name", "objective", "inclusionCriteria", "exclusionCriteria", "notes"]


def list_research_sessions(client: LatexwsClient, pid: str) -> Envelope:
    data = dump(client.list_research_sessions(pid))
    data["total"] = len(data["items"])
    return ok(data, untrusted=[f"items[].{f}" for f in _SESSION_TEXT])


def get_research_session(client: LatexwsClient, pid: str, session_id: str) -> Envelope:
    data = dump(client.get_research_session(pid, session_id))
    data["items"] = data.pop("queries")  # ``items`` is what an oversized result is cut on
    return ok(data, untrusted=[*_SESSION_TEXT, "items[]"])


def list_research_candidates(
    client: LatexwsClient,
    pid: str,
    session_id: str | None,
    status: refprop_dto.ReferenceProposalStatus | None,
    offset: int,
    limit: int,
) -> Envelope:
    """Compact on purpose: a search is resumed from it, so it has to list many."""
    found = client.list_research_candidates(pid, session_id=session_id, status=status).items
    page = found[offset : offset + limit]
    end = offset + len(page)
    items = [
        {
            "proposalId": p.id,
            "citekey": p.citekey,
            "title": p.title,
            "year": p.year,
            "doi": p.doi,
            "status": p.status,
            "decisionReason": p.decision_reason,
            "sources": p.sources,
            "sessionId": p.session_id,
            "importId": p.import_id,
        }
        for p in page
    ]
    data = {
        "total": len(found),
        "items": items,
        "nextOffset": end if end < len(found) else None,
    }
    return ok(data, untrusted=["items[]"])


def get_import_proposal(client: LatexwsClient, pid: str, import_id: str) -> Envelope:
    return ok(dump(client.get_reference_import(pid, import_id)), untrusted=["items[]"])


def create_research_session(
    client: LatexwsClient, pid: str, session: sessions_dto.ResearchSessionCreate
) -> Envelope:
    return ok(dump(client.create_research_session(pid, session)))


def update_research_session(
    client: LatexwsClient, pid: str, session_id: str, changes: sessions_dto.ResearchSessionUpdate
) -> Envelope:
    return ok(dump(client.update_research_session(pid, session_id, changes)))


def record_search_query(
    client: LatexwsClient, pid: str, session_id: str, query: sessions_dto.ResearchQueryCreate
) -> Envelope:
    return ok(dump(client.record_research_query(pid, session_id, query)))


def propose_reference_import(
    client: LatexwsClient, pid: str, batch: refprop_dto.ReferenceImportRequest
) -> Envelope:
    data = dump(client.propose_reference_import(pid, batch))
    data["next"] = (
        "The library was NOT modified. The user decides in Pliego: Library > Proposals. "
        "Check get_import_proposal for the decisions; you cannot accept or reject."
    )
    return ok(data, untrusted=["items[]"])


# -- findings (ADR-0018) ---------------------------------------------------------------------

_FINDING_NEXT = (
    "It waits for the user, who checks it against the source in Pliego (project > Research). "
    "You cannot decide on it."
)


def list_research_findings(
    client: LatexwsClient,
    pid: str,
    kind: reading_dto.FindingKind | None,
    status: reading_dto.FindingStatus | None,
    citekey: str | None,
    query: str | None,
    offset: int,
    limit: int,
) -> Envelope:
    terms = (query or "").casefold().split()

    def wanted(f: reading_dto.ResearchFinding) -> bool:
        text = " ".join((f.statement, f.dimension, f.quote, *f.sections.values())).casefold()
        return (
            (kind is None or f.kind == kind)
            and (status is None or f.status == status)
            and (citekey is None or (f.citekey or "").casefold() == citekey.casefold())
            and all(term in text for term in terms)
        )

    every = client.list_research_findings(pid).items
    found = [f for f in every if wanted(f)]
    page = found[offset : offset + limit]
    end = offset + len(page)
    data = {
        "total": len(found),
        "dimensions": sorted({f.dimension for f in every if f.dimension}),
        "items": [dump(f) for f in page],
        "nextOffset": end if end < len(found) else None,
    }
    return ok(data, untrusted=["items[]", "dimensions[]"])


def _proposed(finding: reading_dto.ResearchFinding) -> Envelope:
    return ok({**dump(finding), "next": _FINDING_NEXT}, untrusted=["statement", "quote"])


def propose_paper_review(
    client: LatexwsClient, pid: str, review: reading_dto.PaperReviewProposal
) -> Envelope:
    return _proposed(client.propose_paper_review(pid, review))


def propose_evidence(
    client: LatexwsClient, pid: str, evidence: reading_dto.EvidenceProposal
) -> Envelope:
    return _proposed(client.propose_evidence(pid, evidence))


def propose_research_gap(
    client: LatexwsClient, pid: str, gap: reading_dto.ResearchGapProposal
) -> Envelope:
    return _proposed(client.propose_research_gap(pid, gap))


def get_build(client: LatexwsClient, pid: str, build_id: str) -> Envelope:
    return ok(dump(client.get_build(pid, build_id)), untrusted=["errorMessage"])


def get_build_logs(
    client: LatexwsClient, pid: str, build_id: str, offset: int = 0, limit: int = DEFAULT_LOG_LIMIT
) -> Envelope:
    chunk = client.get_build_logs(pid, build_id, offset=offset, limit=limit)
    data = {
        "buildId": chunk.build_id,
        "offsetUnit": "bytes",
        "offset": chunk.offset,
        "nextOffset": chunk.next_offset,
        "text": chunk.text,
        "size": chunk.size,
        "eof": chunk.eof,
        "logTruncated": chunk.truncated,
    }
    return ok(data, untrusted=["text"])


def get_pdf_metadata(client: LatexwsClient, pid: str, artifact_id: str | None = None) -> Envelope:
    latest = client.get_latest_artifact(pid)
    if artifact_id is not None and artifact_id != latest.artifact.id:
        return fail(
            "ARTIFACT_NOT_FOUND",
            "only the metadata of the latest artifact is available; omit artifact_id",
            status=404,
        )
    data = dump(latest)
    data["note"] = "Metadata only: the PDF bytes are never returned over MCP."
    return ok(data)


def propose_patch(
    client: LatexwsClient,
    pid: str,
    path: str,
    base_hash: str,
    unified_diff: str,
    idempotency_key: str,
) -> Envelope:
    proposal = client.create_proposal(
        pid,
        path=path,
        base_hash=base_hash,
        unified_diff=unified_diff,
        idempotency_key=idempotency_key,
    )
    data = _proposal(proposal, include_diff=False)
    data["next"] = (
        "The file was NOT modified. A human must review and approve digest "
        f"{proposal.digest} (in the web UI or `latexws proposal approve`). Poll get_proposal; "
        "once status is 'approved' call apply_patch with patch_digest set to this digest. "
        "Proposals expire after 15 minutes."
    )
    return ok(data)


def get_proposal(client: LatexwsClient, pid: str, proposal_id: str) -> Envelope:
    proposal = client.get_proposal(pid, proposal_id)
    return ok(_proposal(proposal, include_diff=True))


def apply_patch(client: LatexwsClient, pid: str, proposal_id: str, patch_digest: str) -> Envelope:
    proposal = client.apply_proposal(pid, proposal_id, digest=patch_digest)
    return ok(_proposal(proposal, include_diff=False))


def _proposal(proposal: Any, *, include_diff: bool) -> dict[str, Any]:
    data = dump(proposal)
    diff = data.pop("unifiedDiff", None)
    if include_diff and isinstance(diff, str):
        if len(diff.encode("utf-8")) <= INLINE_DIFF_LIMIT:
            data["unifiedDiff"] = diff
        else:
            data["diffOmitted"] = True
    return data


def start_build(client: LatexwsClient, pid: str, idempotency_key: str) -> Envelope:
    return ok(dump(client.start_build(pid, idempotency_key=idempotency_key)))


def cancel_build(client: LatexwsClient, pid: str, build_id: str) -> Envelope:
    return ok(dump(client.cancel_build(pid, build_id)))


def get_git_status(client: LatexwsClient, pid: str) -> Envelope:
    status = dump(client.git_status(pid))
    status.pop("statusToken", None)  # capability for staging/committing: never handed to agents
    status.pop("identity", None)
    return ok(
        status,
        untrusted=[
            "staged[].path",
            "unstaged[].path",
            "untracked[].path",
            "conflicted[].path",
            "dirtyPaths[]",
            "branch",
        ],
    )


# -- resource helpers --------------------------------------------------------------------


def as_json(envelope: Envelope) -> str:
    return json.dumps(
        envelope.model_dump(mode="json", by_alias=True, exclude_none=True), ensure_ascii=False
    )
