"""Repeating a call with the same key returns what the first one did (ADR-0013)."""

from __future__ import annotations

import hashlib
import json
from typing import Any

from latex_api.domain.errors import Conflict


def request_hash(payload: Any) -> str:
    text = json.dumps(payload, sort_keys=True, ensure_ascii=False, default=str)
    return hashlib.sha256(text.encode("utf-8", errors="surrogatepass")).hexdigest()


def check_replay(stored_hash: str, new_hash: str) -> None:
    if stored_hash != new_hash:
        raise Conflict(
            "This idempotency key was already used with other content",
            code="IDEMPOTENCY_KEY_REUSED",
        )
