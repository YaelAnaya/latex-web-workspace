"""Opaque token primitives (stdlib only)."""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets

TOKEN_PREFIX = "lws_"  # noqa: S105 - public prefix, not a secret
SESSION_PREFIX = "lwss_"
TOKEN_BYTES = 32


def generate_token(prefix: str = TOKEN_PREFIX) -> str:
    """256-bit random opaque token. The prefix helps secret scanners."""
    return prefix + secrets.token_urlsafe(TOKEN_BYTES)


def generate_login_code() -> str:
    """Single-use browser login code (160 bits, URL-safe)."""
    return secrets.token_urlsafe(20)


def hash_secret(value: str) -> str:
    """SHA-256 hex digest. Tokens are high-entropy, so an unsalted fast hash is adequate."""
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def constant_time_equals(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))


def derive_csrf_token(session_token: str) -> str:
    """CSRF token bound to the session token (HMAC keyed by the session secret).

    Not stored: it is recomputed from the HttpOnly cookie on each request. A cross-site
    attacker cannot compute it without reading the cookie.
    """
    mac = hmac.new(session_token.encode("utf-8"), b"latexws-csrf-v1", hashlib.sha256).digest()
    return base64.urlsafe_b64encode(mac).rstrip(b"=").decode("ascii")
