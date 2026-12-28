"""Provider settings (ADR-0011): a person writes them, the research server on this machine reads
the keys. The web UI can never read a key back."""

from __future__ import annotations

import threading
from collections.abc import Mapping
from dataclasses import replace

from latex_api.domain.clients import ClientKind
from latex_api.domain.errors import Forbidden, InvalidInput
from latex_api.domain.ports import UnitOfWorkFactory
from latex_api.domain.research import PROVIDERS, SECRET_RE, ProviderConfig, ResearchConfigStore

from .context import CallContext
from .guard import Guard


class Keep:
    """Leave a stored secret as it is (``None`` removes it)."""


KEEP = Keep()


class ResearchService:
    def __init__(
        self, *, uow_factory: UnitOfWorkFactory, guard: Guard, store: ResearchConfigStore
    ) -> None:
        self._uow = uow_factory
        self._guard = guard
        self._store = store
        self._lock = threading.Lock()

    def providers(self) -> dict[str, ProviderConfig]:
        stored = self._store.load()
        return {p: stored.get(p, ProviderConfig()) for p in PROVIDERS}

    def credentials(self, ctx: CallContext) -> Mapping[str, ProviderConfig]:
        """Keys included. Not for the browser: a page has no use for them."""
        if self._guard.client(ctx).kind is ClientKind.WEB:
            raise Forbidden(
                "Provider keys are only read by the research server", code="LOCAL_CLIENT_REQUIRED"
            )
        return self.providers()

    def update(
        self,
        ctx: CallContext,
        provider: str,
        *,
        enabled: bool,
        api_key: str | None | Keep = KEEP,
        institution_token: str | None | Keep = KEEP,
    ) -> ProviderConfig:
        self._guard.require_human(ctx, action="research.provider.update")
        for secret in (api_key, institution_token):
            if isinstance(secret, str) and not SECRET_RE.match(secret):
                raise InvalidInput(
                    "A key has 8 to 200 characters and no spaces", code="RESEARCH_KEY_INVALID"
                )
        if provider != "scopus" and isinstance(institution_token, str):
            raise InvalidInput(
                "Only Scopus uses an institutional token", code="RESEARCH_TOKEN_UNSUPPORTED"
            )
        with self._lock:
            configs = self.providers()
            config = replace(configs[provider], enabled=enabled)
            if not isinstance(api_key, Keep):
                config = replace(config, api_key=api_key)
            if not isinstance(institution_token, Keep):
                config = replace(config, institution_token=institution_token)
            if config.enabled and config.api_key is None:
                raise InvalidInput(
                    "A provider needs its API key to be enabled", code="RESEARCH_KEY_REQUIRED"
                )
            self._store.save({**configs, provider: config})
        with self._uow(write=True) as uow:
            self._guard.record(
                uow,
                ctx,
                action="research.provider.update",
                metadata={
                    "provider": provider,
                    "enabled": config.enabled,
                    "hasKey": config.api_key is not None,
                },
            )
            uow.commit()
        return config
