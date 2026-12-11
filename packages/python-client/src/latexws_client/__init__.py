"""Shared synchronous HTTP client for the LaTeX Web Workspace API (used by CLI and MCP)."""

from .client import (
    API_PREFIX,
    DEFAULT_BASE_URL,
    SUPPORTED_API_VERSION,
    DestinationExists,
    Download,
    IntegrityError,
    LatexwsClient,
    WaitTimeout,
    normalize_base_url,
    versions_compatible,
)
from .errors import (
    ApiError,
    ApiVersionMismatch,
    ClientError,
    ConnectionFailed,
    ProjectAmbiguous,
    ProjectNotFound,
    RequestTimeout,
)

__all__ = [
    "API_PREFIX",
    "DEFAULT_BASE_URL",
    "SUPPORTED_API_VERSION",
    "ApiError",
    "ApiVersionMismatch",
    "ClientError",
    "ConnectionFailed",
    "DestinationExists",
    "Download",
    "IntegrityError",
    "LatexwsClient",
    "ProjectAmbiguous",
    "ProjectNotFound",
    "RequestTimeout",
    "WaitTimeout",
    "normalize_base_url",
    "versions_compatible",
]
