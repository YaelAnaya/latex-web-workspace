"""Patch proposals: propose → human approval → apply by the proposer (FR-18, M10-02).

See :mod:`latex_api.domain.proposals` for the state machine and digest, and
:mod:`latex_api.domain.proposals_diff` for the diff rules.

Authorization:

* propose: ``patches:propose`` (+ project binding). ``Idempotency-Key`` required: the same key
  with the same digest returns the existing proposal, a different digest is ``409``.
* read/list: humans with ``project:read`` see every proposal; anyone else only their own.
* approve/reject: human (browser or CLI; MCP gets ``403 HUMAN_REQUIRED`` whatever its scopes)
  with ``files:write``; the proposer can never approve its own proposal.
* apply: ``patches:apply``, the *same principal* that proposed, status ``approved``, the
  approved digest.

Apply algorithm (under the per-project lock): re-read the principal (revoked/expired → 401,
scope or binding lost → 403), check TTL, status and digest (and that the stored text still
hashes to the digest), refuse while the editor has the path dirty or drafted
(``409 DIRTY_DOCUMENT``), compare the disk hash with ``baseHash`` (else → ``conflict``),
compute the result, persist ``applying`` + the expected ``resultHash`` *before* the atomic
rename, rename (the file module re-checks the hash right before it), then mark ``applied``.
On startup :meth:`ProposalService.reconcile_on_startup` resolves rows left in ``applying``:
disk hash == ``resultHash`` → ``applied``; anything else → ``interrupted``. Nothing re-runs.

Expiry is lazy: overdue ``pending``/``approved`` rows become ``expired`` (content purged)
whenever the project's proposals are touched, and at startup. Approval starts a fresh TTL
window for the apply step.

Every transition publishes ``proposal.changed {id, status, path}`` and writes an audit row;
neither ever carries diff content.
"""

from __future__ import annotations

import base64
import json
import logging
import re
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from latex_api.domain.auth import Principal, Requirement, Scope
from latex_api.domain.errors import (
    Conflict,
    DomainError,
    Forbidden,
    InvalidInput,
    NotFound,
    PayloadTooLarge,
    PreconditionFailed,
    Unauthenticated,
)
from latex_api.domain.files import (
    MAX_SOURCE_BYTES,
    ChangeTracker,
    Eol,
    ProjectFilesystem,
    decode_text,
    encode_text,
    origin_for,
    sha256_hex,
)
from latex_api.domain.ports import Clock, EventPublisher, UnitOfWork, UnitOfWorkFactory
from latex_api.domain.proposals import (
    PROPOSAL_TTL,
    PatchProposal,
    ProposalStatus,
    proposal_digest,
)
from latex_api.domain.proposals_diff import (
    ParsedPatch,
    PatchRejected,
    apply_patch,
    parse_unified_diff,
)

from .context import CallContext
from .guard import Guard
from .pending_edits import find_pending_edit, load_project
from .project_locks import ProjectLocks

log = logging.getLogger(__name__)
S = ProposalStatus
_IDEMPOTENCY_RE = re.compile(r"^[\x21-\x7e]{1,128}$")
SYSTEM_REQUEST_ID = "system"


@dataclass(frozen=True, slots=True)
class ProposalView:
    proposal: PatchProposal
    proposer_kind: str | None
    proposer_label: str | None
    additions: int | None
    deletions: int | None


def _encode_cursor(created_at: datetime, proposal_id: str) -> str:
    raw = json.dumps([created_at.isoformat(), proposal_id], separators=(",", ":"))
    return base64.urlsafe_b64encode(raw.encode("utf-8")).rstrip(b"=").decode("ascii")


def _decode_cursor(cursor: str) -> tuple[datetime, str]:
    try:
        pad = "=" * (-len(cursor) % 4)
        data = json.loads(base64.urlsafe_b64decode(cursor + pad).decode("utf-8"))
        return datetime.fromisoformat(data[0]), str(data[1])
    except (ValueError, UnicodeDecodeError, TypeError, IndexError, KeyError) as exc:
        raise InvalidInput("Invalid cursor", code="CURSOR_INVALID") from exc


def _stats(patch_text: str) -> tuple[int | None, int | None]:
    if not patch_text:
        return None, None
    adds = dels = 0
    for line in patch_text.split("\n")[2:]:  # skip the canonical ---/+++ header
        if line.startswith("+"):
            adds += 1
        elif line.startswith("-"):
            dels += 1
    return adds, dels


class ProposalService:
    def __init__(
        self,
        *,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        guard: Guard,
        fs: ProjectFilesystem,
        events: EventPublisher,
        locks: ProjectLocks,
        tracker: ChangeTracker,
        max_source_bytes: int = MAX_SOURCE_BYTES,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._guard = guard
        self._fs = fs
        self._events = events
        self._locks = locks
        self._tracker = tracker
        self._max = max_source_bytes
        self._ttl = PROPOSAL_TTL

    # -- views ------------------------------------------------------------------------

    def _view(
        self, uow: UnitOfWork, p: PatchProposal, cache: dict[str, Principal | None]
    ) -> ProposalView:
        if p.proposer_id not in cache:
            cache[p.proposer_id] = uow.principals.get(p.proposer_id)
        proposer = cache[p.proposer_id]
        adds, dels = _stats(p.patch_text)
        return ProposalView(
            p,
            proposer.kind.value if proposer else None,
            proposer.label if proposer else None,
            adds,
            dels,
        )

    def _load_view(self, project_id: str, proposal_id: str) -> ProposalView:
        with self._uow() as uow:
            p = uow.proposals.get(project_id, proposal_id)
            if p is None:
                raise NotFound("Proposal not found", code="PROPOSAL_NOT_FOUND")
            return self._view(uow, p, {})

    @staticmethod
    def _can_view_all(principal: Principal) -> bool:
        return principal.is_human and Scope.PROJECT_READ in principal.scopes

    # -- events / audit -----------------------------------------------------------------

    def _publish(self, p: PatchProposal, status: ProposalStatus) -> None:
        self._events.publish(
            p.project_id, "proposal.changed", {"id": p.id, "status": status.value, "path": p.path}
        )

    def _audit(
        self,
        uow: UnitOfWork,
        ctx: CallContext | None,
        action: str,
        p: PatchProposal,
        *,
        outcome: str = "success",
        extra: Mapping[str, Any] | None = None,
    ) -> None:
        metadata = {"proposalId": p.id, "path": p.path, **(extra or {})}
        if ctx is not None:
            self._guard.record(
                uow, ctx, action=action, outcome=outcome, project_id=p.project_id,
                metadata=metadata,
            )  # fmt: skip
        else:
            uow.audit.add(
                principal_id=None,
                project_id=p.project_id,
                action=action,
                outcome=outcome,
                request_id=SYSTEM_REQUEST_ID,
                metadata=metadata,
                at=self._clock.now(),
            )

    def _deny(
        self,
        ctx: CallContext,
        action: str,
        project_id: str,
        exc: DomainError,
        proposal_id: str | None = None,
    ) -> DomainError:
        metadata: dict[str, Any] = {"code": exc.code}
        if proposal_id is not None:
            metadata["proposalId"] = proposal_id
        self._guard.record_separately(
            ctx, action=action, outcome="denied", project_id=project_id, metadata=metadata
        )
        return exc

    # -- expiry -------------------------------------------------------------------------

    def expire_overdue(self, project_id: str | None, ctx: CallContext | None = None) -> int:
        """Move overdue pending/approved proposals to ``expired`` (purging their text)."""
        now = self._clock.now()
        with self._uow() as uow:
            if not uow.proposals.overdue(project_id, now):
                return 0
        expired: list[PatchProposal] = []
        # Expiry is a system transition: never attribute it to the caller that noticed it.
        system = CallContext(principal=None, request_id=ctx.request_id) if ctx else None
        with self._uow(write=True) as uow:
            for p in uow.proposals.overdue(project_id, now):
                if uow.proposals.transition(p.id, source=p.status, target=S.EXPIRED):
                    extra = {"from": p.status.value, "to": S.EXPIRED.value}
                    self._audit(uow, system, "proposal.expire", p, extra=extra)
                    expired.append(p)
            uow.commit()
        for p in expired:
            self._publish(p, S.EXPIRED)
        return len(expired)

    # -- queries ------------------------------------------------------------------------

    def list_proposals(
        self,
        ctx: CallContext,
        project_id: str,
        *,
        statuses: Sequence[str] | None,
        cursor: str | None,
        limit: int,
    ) -> tuple[list[ProposalView], str | None]:
        principal = self._guard.require(
            ctx, Requirement(project_id=project_id), action="proposal.list"
        )
        only_own: str | None = None
        if not self._can_view_all(principal):
            if not ({Scope.PATCHES_PROPOSE, Scope.PATCHES_APPLY} & principal.scopes):
                raise self._deny(
                    ctx,
                    "proposal.list",
                    project_id,
                    Forbidden("Missing scope: project:read", code="SCOPE_MISSING"),
                )
            only_own = principal.id
        try:
            wanted = [ProposalStatus(s) for s in statuses] if statuses else None
        except ValueError as exc:
            raise InvalidInput("Unknown proposal status", code="STATUS_INVALID") from exc
        after = _decode_cursor(cursor) if cursor else None
        with self._uow() as uow:
            load_project(uow, project_id)
        self.expire_overdue(project_id, ctx)
        with self._uow() as uow:
            rows = list(
                uow.proposals.list(
                    project_id, proposer_id=only_own, statuses=wanted, limit=limit + 1, after=after
                )
            )
            page = rows[:limit]
            cache: dict[str, Principal | None] = {}
            views = [self._view(uow, p, cache) for p in page]
        next_cursor = (
            _encode_cursor(page[-1].created_at, page[-1].id) if len(rows) > limit else None
        )
        return views, next_cursor

    def get_proposal(self, ctx: CallContext, project_id: str, proposal_id: str) -> ProposalView:
        principal = self._guard.require(
            ctx, Requirement(project_id=project_id), action="proposal.read"
        )
        with self._uow() as uow:
            load_project(uow, project_id)
        self.expire_overdue(project_id, ctx)
        view = self._load_view(project_id, proposal_id)
        if not self._can_view_all(principal) and view.proposal.proposer_id != principal.id:
            raise NotFound("Proposal not found", code="PROPOSAL_NOT_FOUND")
        return view

    # -- propose --------------------------------------------------------------------------

    def propose(
        self,
        ctx: CallContext,
        project_id: str,
        *,
        path: str,
        base_hash: str,
        unified_diff: str,
        idempotency_key: str | None,
    ) -> tuple[ProposalView, bool]:
        """Validate and store a proposal (no file mutation). Returns ``(view, created)``."""
        principal = self._guard.require(
            ctx,
            Requirement(scopes=(Scope.PATCHES_PROPOSE,), project_id=project_id),
            action="proposal.propose",
        )
        if idempotency_key is None:
            raise InvalidInput(
                "The Idempotency-Key header is required", code="IDEMPOTENCY_KEY_REQUIRED"
            )
        if not _IDEMPOTENCY_RE.match(idempotency_key):
            raise InvalidInput(
                "Idempotency-Key must be 1-128 visible ASCII characters",
                code="IDEMPOTENCY_KEY_INVALID",
            )
        rel = self._fs.normalize(path)
        parsed = parse_unified_diff(unified_diff, rel)
        canonical = parsed.canonical()
        digest = proposal_digest(project_id, rel, base_hash, canonical)

        with self._uow() as uow:
            project = load_project(uow, project_id)
            existing = uow.proposals.find_idempotent(project_id, principal.id, idempotency_key)
            if existing is not None:
                return self._replay(uow, existing, digest), False
        self.expire_overdue(project_id, ctx)

        self._check_applies(project.root_relative_path, rel, base_hash, parsed)

        now = self._clock.now()
        proposal = PatchProposal(
            id=str(uuid.uuid4()),
            project_id=project_id,
            proposer_id=principal.id,
            path=rel,
            base_hash=base_hash,
            patch_text=canonical,
            patch_digest=digest,
            idempotency_key=idempotency_key,
            status=S.PENDING,
            created_at=now,
            expires_at=now + self._ttl,
        )
        with self._uow(write=True) as uow:
            again = uow.proposals.find_idempotent(project_id, principal.id, idempotency_key)
            if again is not None:  # a concurrent retry won the race
                return self._replay(uow, again, digest), False
            uow.proposals.add(proposal)
            self._audit(
                uow,
                ctx,
                "proposal.propose",
                proposal,
                extra={
                    "baseHash": base_hash,
                    "digest": digest,
                    "additions": parsed.additions,
                    "deletions": parsed.deletions,
                    "to": S.PENDING.value,
                },
            )
            uow.commit()
            view = self._view(uow, proposal, {principal.id: principal})
        self._publish(proposal, S.PENDING)
        return view, True

    def _replay(self, uow: UnitOfWork, existing: PatchProposal, digest: str) -> ProposalView:
        if existing.patch_digest != digest:
            raise Conflict(
                "Idempotency-Key was already used with a different proposal",
                code="IDEMPOTENCY_KEY_REUSED",
            )
        return self._view(uow, existing, {})

    def _check_applies(self, root: str, rel: str, base_hash: str, parsed: ParsedPatch) -> None:
        """The file exists at ``baseHash``, is plain UTF-8 text and the hunks apply exactly."""
        data = self._fs.read_file(root, rel, max_bytes=self._max)
        if data is None:
            raise NotFound("Document not found", code="DOCUMENT_NOT_FOUND")
        current = sha256_hex(data)
        if current != base_hash:
            raise PreconditionFailed(
                "The document changed since baseHash was read",
                code="BASE_HASH_STALE",
                extensions={"currentHash": current},
            )
        self._render(data, parsed)

    def _render(self, data: bytes, parsed: ParsedPatch) -> bytes:
        decoded = decode_text(data)  # UnsupportedEncoding for binary / non-UTF-8
        if decoded.eol is Eol.MIXED:
            raise PatchRejected(
                "Files with mixed line endings cannot be patched; normalize them first",
                code="PATCH_EOL_MIXED",
            )
        new_text = apply_patch(decoded.text, parsed)
        if new_text == decoded.text:
            raise PatchRejected("The diff changes nothing", code="PATCH_EMPTY")
        out = encode_text(new_text, decoded.eol, decoded.bom)
        if len(out) > self._max:
            raise PayloadTooLarge("The result exceeds the size limit", code="FILE_TOO_LARGE")
        return out

    # -- human review ---------------------------------------------------------------------

    def approve(
        self, ctx: CallContext, project_id: str, proposal_id: str, *, digest: str, base_hash: str
    ) -> ProposalView:
        principal = self._guard.require(
            ctx,
            Requirement(scopes=(Scope.FILES_WRITE,), human=True, project_id=project_id),
            action="proposal.approve",
        )
        with self._uow() as uow:
            load_project(uow, project_id)
        self.expire_overdue(project_id, ctx)
        p = self._load_view(project_id, proposal_id).proposal
        if p.proposer_id == principal.id:
            raise self._deny(
                ctx,
                "proposal.approve",
                project_id,
                Forbidden(
                    "A proposal cannot be approved by the principal that proposed it",
                    code="SELF_APPROVAL_FORBIDDEN",
                ),
                proposal_id,
            )
        now = self._clock.now()
        if p.is_overdue(now):
            self.expire_overdue(project_id, ctx)
            raise Conflict("The proposal expired", code="PROPOSAL_EXPIRED")
        self._require_status(p, S.PENDING)
        if digest != p.patch_digest or base_hash != p.base_hash:
            raise self._deny(
                ctx,
                "proposal.approve",
                project_id,
                Conflict(
                    "The digest or baseHash does not match the proposal under review",
                    code="PROPOSAL_DIGEST_MISMATCH",
                ),
                proposal_id,
            )
        fields = {"approved_by": principal.id, "approved_at": now, "expires_at": now + self._ttl}
        return self._transition(ctx, p, S.PENDING, S.APPROVED, "proposal.approve", fields)

    def reject(self, ctx: CallContext, project_id: str, proposal_id: str) -> ProposalView:
        self._guard.require(
            ctx,
            Requirement(scopes=(Scope.FILES_WRITE,), human=True, project_id=project_id),
            action="proposal.reject",
        )
        with self._uow() as uow:
            load_project(uow, project_id)
        self.expire_overdue(project_id, ctx)
        p = self._load_view(project_id, proposal_id).proposal
        self._require_status(p, S.PENDING)
        return self._transition(ctx, p, S.PENDING, S.REJECTED, "proposal.reject", {})

    @staticmethod
    def _require_status(p: PatchProposal, wanted: ProposalStatus) -> None:
        if p.status is wanted:
            return
        if p.status is S.EXPIRED:
            raise Conflict("The proposal expired", code="PROPOSAL_EXPIRED")
        code = "PROPOSAL_NOT_PENDING" if wanted is S.PENDING else "PROPOSAL_NOT_APPROVED"
        raise Conflict(
            f"The proposal is {p.status.value}, not {wanted.value}",
            code=code,
            extensions={"status": p.status.value},
        )

    def _transition(
        self,
        ctx: CallContext | None,
        p: PatchProposal,
        source: ProposalStatus,
        target: ProposalStatus,
        action: str,
        fields: Mapping[str, Any],
        *,
        outcome: str = "success",
        extra: Mapping[str, Any] | None = None,
    ) -> ProposalView:
        with self._uow(write=True) as uow:
            if not uow.proposals.transition(p.id, source=source, target=target, fields=fields):
                current = uow.proposals.get(p.project_id, p.id)
                status = current.status if current else source
                raise Conflict(
                    f"The proposal is {status.value}, not {source.value}",
                    code="PROPOSAL_STATE_CHANGED",
                    extensions={"status": status.value},
                )
            self._audit(
                uow,
                ctx,
                action,
                p,
                outcome=outcome,
                extra={"from": source.value, "to": target.value, **(extra or {})},
            )
            uow.commit()
            updated = uow.proposals.get(p.project_id, p.id)
            assert updated is not None
            view = self._view(uow, updated, {})
        self._publish(p, target)
        return view

    # -- apply ----------------------------------------------------------------------------

    def apply(
        self, ctx: CallContext, project_id: str, proposal_id: str, *, digest: str
    ) -> ProposalView:
        principal = self._guard.require(
            ctx,
            Requirement(scopes=(Scope.PATCHES_APPLY,), project_id=project_id),
            action="proposal.apply",
        )
        with self._uow() as uow:
            root = load_project(uow, project_id).root_relative_path
        self.expire_overdue(project_id, ctx)
        p = self._load_view(project_id, proposal_id).proposal
        if p.proposer_id != principal.id:
            raise self._deny(
                ctx,
                "proposal.apply",
                project_id,
                Forbidden(
                    "Only the principal that proposed this patch can apply it",
                    code="PROPOSAL_PRINCIPAL_MISMATCH",
                ),
                proposal_id,
            )
        if digest != p.patch_digest:
            raise self._deny(
                ctx,
                "proposal.apply",
                project_id,
                Conflict(
                    "The digest does not match the approved proposal",
                    code="PROPOSAL_DIGEST_MISMATCH",
                ),
                proposal_id,
            )
        if p.status is S.APPLIED:  # idempotent retry of a successful apply
            return self._load_view(project_id, proposal_id)

        with self._locks.hold(project_id):
            p, new_bytes = self._prepare_apply(ctx, principal, project_id, proposal_id, root)
            result_hash = sha256_hex(new_bytes)
            # Persist the expected result BEFORE the rename (restart reconciliation).
            self._transition(
                ctx, p, S.APPROVED, S.APPLYING, "proposal.apply.start",
                {"result_hash": result_hash}, extra={"resultHash": result_hash},
            )  # fmt: skip
            try:
                self._fs.replace_file(root, p.path, new_bytes, expected_hash=p.base_hash)
            except PreconditionFailed as exc:
                self._transition(
                    ctx, p, S.APPLYING, S.CONFLICT, "proposal.apply", {},
                    outcome="failure", extra={"code": "PROPOSAL_CONFLICT"},
                )  # fmt: skip
                raise Conflict(
                    "The document changed on disk; propose again against the current version",
                    code="PROPOSAL_CONFLICT",
                    extensions=exc.extensions,
                ) from exc
            except BaseException:
                self._settle_failed_write(ctx, p, root, result_hash)
                raise
            self._tracker.note_written(project_id, p.path, result_hash)
            view = self._transition(
                ctx, p, S.APPLYING, S.APPLIED, "proposal.apply",
                {"applied_at": self._clock.now()}, extra={"resultHash": result_hash},
            )  # fmt: skip
        self._events.publish(
            project_id,
            "document.changed",
            {"path": p.path, "diskHash": result_hash, "origin": origin_for(principal).value},
        )
        return view

    def _prepare_apply(
        self,
        ctx: CallContext,
        principal: Principal,
        project_id: str,
        proposal_id: str,
        root: str,
    ) -> tuple[PatchProposal, bytes]:
        """Under the project lock: every check that must hold at the moment of writing."""
        now = self._clock.now()
        with self._uow() as uow:
            current = uow.principals.get(principal.id)
            p = uow.proposals.get(project_id, proposal_id)
            dirty = (
                p is not None
                and find_pending_edit(uow, project_id, [p.path], now, recursive=False) is not None
            )
        if current is None or not current.is_active(now):
            raise Unauthenticated("The token was revoked or expired", code="TOKEN_REVOKED")
        if Scope.PATCHES_APPLY not in current.scopes or not current.can_access_project(project_id):
            raise Forbidden("The token can no longer apply patches here", code="SCOPE_MISSING")
        if p is None:
            raise NotFound("Proposal not found", code="PROPOSAL_NOT_FOUND")
        if p.is_overdue(now):
            self.expire_overdue(project_id, ctx)
            raise Conflict("The proposal expired", code="PROPOSAL_EXPIRED")
        self._require_status(p, S.APPROVED)
        if p.purged or proposal_digest(project_id, p.path, p.base_hash, p.patch_text) != (
            p.patch_digest
        ):
            raise Conflict(
                "The stored proposal no longer matches its digest", code="PROPOSAL_MODIFIED"
            )
        if dirty:
            raise self._deny(
                ctx,
                "proposal.apply",
                project_id,
                Conflict(
                    "The document has unsaved changes or a recovery draft in the editor",
                    code="DIRTY_DOCUMENT",
                    retryable=True,
                ),
                proposal_id,
            )
        data = self._fs.read_file(root, p.path, max_bytes=self._max)
        current_hash = sha256_hex(data) if data is not None else None
        if data is None or current_hash != p.base_hash:
            self._transition(
                ctx, p, S.APPROVED, S.CONFLICT, "proposal.apply", {},
                outcome="failure", extra={"code": "PROPOSAL_CONFLICT"},
            )  # fmt: skip
            raise Conflict(
                "The document changed on disk; propose again against the current version",
                code="PROPOSAL_CONFLICT",
                extensions={"currentHash": current_hash} if current_hash else None,
            )
        parsed = parse_unified_diff(p.patch_text, p.path)
        return p, self._render(data, parsed)

    def _settle_failed_write(
        self, ctx: CallContext, p: PatchProposal, root: str, result_hash: str
    ) -> None:
        """An unexpected error during the write: decide from the disk, never retry."""
        try:
            on_disk = self._fs.hash_file(root, p.path)
        except Exception:  # classification only
            on_disk = None
        target = S.APPLIED if on_disk == result_hash else S.INTERRUPTED
        fields = {"applied_at": self._clock.now()} if target is S.APPLIED else {}
        try:
            self._transition(
                ctx, p, S.APPLYING, target, "proposal.apply", fields,
                outcome="success" if target is S.APPLIED else "failure",
            )  # fmt: skip
        except Exception:
            log.exception("failed to settle proposal after a write error", extra={"id": p.id})

    # -- startup --------------------------------------------------------------------------

    def reconcile_on_startup(self) -> int:
        """Resolve ``applying`` rows left by a crash against the disk. Never re-runs a patch."""
        with self._uow() as uow:
            stuck = list(uow.proposals.with_status(S.APPLYING))
        settled = 0
        for p in stuck:
            on_disk: str | None = None
            origin: str | None = None
            with self._uow() as uow:
                project = uow.projects.get(p.project_id)
                proposer = uow.principals.get(p.proposer_id)
            if proposer is not None:
                origin = origin_for(proposer).value
            if project is not None:
                try:
                    on_disk = self._fs.hash_file(project.root_relative_path, p.path)
                except DomainError:
                    on_disk = None
            applied = p.result_hash is not None and on_disk == p.result_hash
            target = S.APPLIED if applied else S.INTERRUPTED
            fields = {"applied_at": self._clock.now()} if applied else {}
            try:
                self._transition(
                    None, p, S.APPLYING, target, "proposal.reconcile", fields,
                    outcome="success" if applied else "failure",
                )  # fmt: skip
            except Conflict:
                continue
            settled += 1
            if applied:
                self._events.publish(
                    p.project_id,
                    "document.changed",
                    {"path": p.path, "diskHash": on_disk, "origin": origin or "external"},
                )
        self.expire_overdue(None)
        return settled
