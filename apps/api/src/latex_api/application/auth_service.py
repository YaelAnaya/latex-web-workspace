"""Authentication use cases: bootstrap, browser login codes, sessions, tokens."""

from __future__ import annotations

import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta

from latex_api.domain.auth import (
    ALL_SCOPES,
    Principal,
    PrincipalKind,
    Requirement,
    Scope,
)
from latex_api.domain.errors import (
    InvalidInput,
    NotFound,
    RateLimited,
    ServiceUnavailable,
    Unauthenticated,
)
from latex_api.domain.ports import (
    BootstrapSecretSource,
    Clock,
    FailureLimiter,
    UnitOfWorkFactory,
)
from latex_api.domain.security import (
    SESSION_PREFIX,
    TOKEN_PREFIX,
    constant_time_equals,
    derive_csrf_token,
    generate_login_code,
    generate_token,
    hash_secret,
)

from .context import CallContext
from .guard import Guard

ADMIN_HUMAN = Requirement(admin=True)


@dataclass(frozen=True, slots=True)
class AuthPolicy:
    bootstrap_token_ttl: timedelta = timedelta(days=90)
    session_ttl: timedelta = timedelta(days=7)
    login_code_max_ttl: timedelta = timedelta(seconds=60)


@dataclass(frozen=True, slots=True)
class IssuedToken:
    token: str
    principal: Principal


@dataclass(frozen=True, slots=True)
class IssuedSession:
    session_token: str
    csrf_token: str
    principal: Principal


class AuthService:
    def __init__(
        self,
        *,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        guard: Guard,
        bootstrap_secret: BootstrapSecretSource,
        limiter: FailureLimiter,
        policy: AuthPolicy | None = None,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._guard = guard
        self._secret = bootstrap_secret
        self._limiter = limiter
        self._policy = policy or AuthPolicy()

    # -- authentication ----------------------------------------------------------

    def authenticate(self, token: str, *, kinds: Iterable[PrincipalKind]) -> Principal:
        if not token or len(token) > 512:
            raise Unauthenticated("Invalid credentials", code="TOKEN_INVALID")
        with self._uow() as uow:
            principal = uow.principals.get_by_token_hash(hash_secret(token))
        if principal is None or principal.kind not in set(kinds) or principal.revoked_at:
            raise Unauthenticated("Invalid credentials", code="TOKEN_INVALID")
        if not principal.is_active(self._clock.now()):
            raise Unauthenticated("Credentials expired", code="TOKEN_EXPIRED")
        return principal

    @staticmethod
    def csrf_for(session_token: str) -> str:
        return derive_csrf_token(session_token)

    @staticmethod
    def verify_csrf(session_token: str, presented: str | None) -> bool:
        return bool(presented) and constant_time_equals(
            derive_csrf_token(session_token), presented or ""
        )

    # -- bootstrap ---------------------------------------------------------------

    def bootstrap(self, ctx: CallContext, *, secret: str, label: str) -> IssuedToken:
        if self._limiter.blocked("bootstrap"):
            raise RateLimited("Too many failed bootstrap attempts; retry later")
        expected = self._secret.read()
        if expected is None:
            self._guard.record_separately(ctx, action="auth.bootstrap", outcome="unavailable")
            raise ServiceUnavailable(
                "Bootstrap secret is not configured", code="BOOTSTRAP_UNAVAILABLE"
            )
        if not constant_time_equals(secret, expected):
            self._limiter.record_failure("bootstrap")
            self._guard.record_separately(ctx, action="auth.bootstrap", outcome="failure")
            raise Unauthenticated("Invalid installation secret", code="BOOTSTRAP_SECRET_INVALID")
        now = self._clock.now()
        principal = Principal(
            id=str(uuid.uuid4()),
            kind=PrincipalKind.CLI,
            label=label,
            project_id=None,
            scopes=ALL_SCOPES,
            created_at=now,
            expires_at=now + self._policy.bootstrap_token_ttl,
        )
        token = generate_token(TOKEN_PREFIX)
        with self._uow(write=True) as uow:
            uow.principals.add(principal, hash_secret(token))
            self._guard.record(
                uow,
                ctx,
                action="auth.bootstrap",
                principal_id=principal.id,
                metadata={"kind": "cli", "label": label},
            )
            uow.commit()
        return IssuedToken(token, principal)

    # -- browser login -------------------------------------------------------------

    def create_browser_code(self, ctx: CallContext, *, ttl_seconds: int) -> tuple[str, datetime]:
        self._guard.require(ctx, ADMIN_HUMAN, action="auth.browser_code.create")
        ttl = min(timedelta(seconds=ttl_seconds), self._policy.login_code_max_ttl)
        if ttl.total_seconds() <= 0:
            raise InvalidInput("ttlSeconds must be positive")
        now = self._clock.now()
        code = generate_login_code()
        expires = now + ttl
        with self._uow(write=True) as uow:
            uow.login_codes.purge_expired(now)
            uow.login_codes.add(hash_secret(code), expires)
            self._guard.record(
                uow,
                ctx,
                action="auth.browser_code.create",
                metadata={"ttlSeconds": int(ttl.total_seconds())},
            )
            uow.commit()
        return code, expires

    def create_session(self, ctx: CallContext, *, code: str) -> IssuedSession:
        if self._limiter.blocked("login_code"):
            raise RateLimited("Too many failed login attempts; retry later")
        now = self._clock.now()
        principal = Principal(
            id=str(uuid.uuid4()),
            kind=PrincipalKind.BROWSER,
            label="Browser session",
            project_id=None,
            scopes=ALL_SCOPES,
            created_at=now,
            expires_at=now + self._policy.session_ttl,
        )
        session_token = generate_token(SESSION_PREFIX)
        with self._uow(write=True) as uow:
            if not uow.login_codes.consume(hash_secret(code), now):
                consumed = False
            else:
                consumed = True
                uow.principals.add(principal, hash_secret(session_token))
                self._guard.record(
                    uow, ctx, action="auth.session.create", principal_id=principal.id
                )
                uow.commit()
        if not consumed:
            self._limiter.record_failure("login_code")
            self._guard.record_separately(ctx, action="auth.session.create", outcome="failure")
            raise Unauthenticated(
                "Login code is invalid, expired or already used", code="LOGIN_CODE_INVALID"
            )
        return IssuedSession(session_token, derive_csrf_token(session_token), principal)

    def end_session(self, ctx: CallContext) -> None:
        principal = self._guard.require(ctx, Requirement(human=True), action="auth.session.end")
        with self._uow(write=True) as uow:
            self._guard.record(
                uow, ctx, action="auth.session.end", metadata={"kind": principal.kind.value}
            )
            uow.principals.revoke(principal.id, self._clock.now())
            uow.commit()

    def whoami(self, ctx: CallContext) -> Principal:
        if ctx.principal is None:
            raise Unauthenticated("Authentication required")
        return ctx.principal

    # -- tokens --------------------------------------------------------------------

    def create_token(
        self,
        ctx: CallContext,
        *,
        kind: str,
        label: str,
        scopes: Sequence[str],
        project_id: str | None,
        ttl_seconds: int,
    ) -> IssuedToken:
        self._guard.require(ctx, ADMIN_HUMAN, action="token.create")
        try:
            principal_kind = PrincipalKind(kind)
            scope_set = frozenset(Scope(s) for s in scopes)
        except ValueError as exc:
            raise InvalidInput("Unknown token kind or scope", code="INVALID_SCOPE") from exc
        if principal_kind is PrincipalKind.BROWSER:
            raise InvalidInput("Browser sessions are created via login codes")
        if principal_kind is PrincipalKind.MCP:
            if project_id is None:
                raise InvalidInput("MCP tokens must be bound to a project", code="PROJECT_REQUIRED")
            if Scope.ADMIN in scope_set:
                raise InvalidInput("MCP tokens cannot have the admin scope", code="INVALID_SCOPE")
        now = self._clock.now()
        principal = Principal(
            id=str(uuid.uuid4()),
            kind=principal_kind,
            label=label,
            project_id=project_id,
            scopes=scope_set,
            created_at=now,
            expires_at=now + timedelta(seconds=ttl_seconds),
        )
        token = generate_token(TOKEN_PREFIX)
        with self._uow(write=True) as uow:
            if project_id is not None and uow.projects.get(project_id) is None:
                raise NotFound("Project not found", code="PROJECT_NOT_FOUND")
            uow.principals.add(principal, hash_secret(token))
            self._guard.record(
                uow,
                ctx,
                action="token.create",
                project_id=project_id,
                metadata={
                    "tokenId": principal.id,
                    "kind": principal_kind.value,
                    "scopes": sorted(s.value for s in scope_set),
                    "ttlSeconds": ttl_seconds,
                },
            )
            uow.commit()
        return IssuedToken(token, principal)

    def list_tokens(self, ctx: CallContext, *, include_revoked: bool) -> Sequence[Principal]:
        self._guard.require(ctx, ADMIN_HUMAN, action="token.list")
        with self._uow() as uow:
            return uow.principals.list(include_revoked=include_revoked, limit=200)

    def revoke_token(self, ctx: CallContext, token_id: str) -> None:
        self._guard.require(ctx, ADMIN_HUMAN, action="token.revoke")
        with self._uow(write=True) as uow:
            target = uow.principals.get(token_id)
            if target is None:
                raise NotFound("Token not found", code="TOKEN_NOT_FOUND")
            uow.principals.revoke(token_id, self._clock.now())
            self._guard.record(
                uow,
                ctx,
                action="token.revoke",
                project_id=target.project_id,
                metadata={"tokenId": token_id, "kind": target.kind.value},
            )
            uow.commit()
