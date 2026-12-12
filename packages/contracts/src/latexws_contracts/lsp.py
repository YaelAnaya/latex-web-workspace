"""Domain RPC over ``WS /api/v1/projects/{projectId}/lsp`` (browser session + trusted project).

This is **not** a JSON-RPC tunnel: the client sends a small allowlisted set of operations and
the API translates them to LSP internally (TexLab). WebSocket messages are not part of the
OpenAPI document, so :func:`lsp_json_schema` exports an explicit JSON Schema
(``packages/api-client/lsp.schema.json``)::

    uv run python -m latexws_contracts.lsp > packages/api-client/lsp.schema.json

Conventions:

* Positions are **UTF-16 code units, zero-based** (``line``, ``character``), ranges are
  end-exclusive — the same as LSP with ``positionEncoding: utf-16``. Line breaks are
  ``\\n``, ``\\r\\n`` or ``\\r``.
* ``path`` is project-relative, ``/``-separated (validated like every other API path).
* Every document-scoped message carries ``version = {generation, version}``. ``open``
  replaces the document state; ``change`` must use the open generation and a higher
  ``version``. Request results computed for an older version are returned with
  ``stale: true`` and no ``result``.
* Every client message gets exactly one :class:`LspResponse` with the same ``requestId``
  (including ``open``/``change``/``close``/``save``/``cancel``, whose result is ``null`` or
  ``{cancelled}``).
* ``resolve`` completes a ``complete`` item (``documentation``/``detail``): the client echoes
  the item's opaque ``data``; the result is a :class:`LspCompletionItem`. Unknown or expired
  ``data`` gives ``error.code == "RESOLVE_UNAVAILABLE"``. ``resolve`` is listed in
  :class:`LspStatusMessage` ``methods`` only when the language server supports it.
* Server pushes: :class:`LspDiagnosticsMessage` and :class:`LspStatusMessage`.
"""

from __future__ import annotations

import json
import sys
from typing import Annotated, Any, Literal

from pydantic import Field, TypeAdapter

from ._base import CamelModel, CamelRequest

LSP_PROTOCOL_VERSION: Literal[1] = 1
MAX_DOCUMENT_BYTES = 5 * 1024 * 1024
MAX_CLIENT_MESSAGE_BYTES = 6 * 1024 * 1024
MAX_POSITION = 10_000_000

LspMethod = Literal[
    "open",
    "change",
    "close",
    "save",
    "complete",
    "resolve",
    "hover",
    "definition",
    "references",
    "symbols",
    "cancel",
]
LSP_METHODS: tuple[str, ...] = LspMethod.__args__  # type: ignore[attr-defined]

LspRequestId = Annotated[str, Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9._:-]+$")]
LspPath = Annotated[str, Field(min_length=1, max_length=1024)]
LspState = Literal["starting", "ready", "restarting", "stopped", "disabled"]
LspSeverity = Literal["error", "warning", "info", "hint"]


# --- shared value objects ----------------------------------------------------------


class LspPosition(CamelModel):
    line: int = Field(ge=0, le=MAX_POSITION, description="Zero-based line")
    character: int = Field(ge=0, le=MAX_POSITION, description="Zero-based UTF-16 code unit")


class LspRange(CamelModel):
    start: LspPosition
    end: LspPosition


class LspDocumentVersion(CamelModel):
    generation: str = Field(
        min_length=1,
        max_length=64,
        pattern=r"^[A-Za-z0-9._:-]+$",
        description="Editor generation of the buffer (opaque; changes on reload/reopen)",
    )
    version: int = Field(ge=0, le=2**53 - 1, description="Monotonic within a generation")


# --- client → server ---------------------------------------------------------------


class LspOpenParams(CamelRequest):
    text: str = Field(description=f"Full buffer text (≤ {MAX_DOCUMENT_BYTES} UTF-8 bytes)")


class LspChangeParams(CamelRequest):
    text: str = Field(description="Full buffer text after the change (full sync)")


class LspEmptyParams(CamelRequest):
    pass


class LspPositionParams(CamelRequest):
    position: LspPosition


class LspCompleteParams(LspPositionParams):
    trigger_character: str | None = Field(default=None, min_length=1, max_length=1)


class LspResolveItem(CamelRequest):
    label: str = Field(max_length=1024, description="Label of the completion item (informational)")
    data: str = Field(
        min_length=1,
        max_length=128,
        description="Opaque ``data`` of an item previously returned by ``complete``",
    )


class LspResolveParams(CamelRequest):
    item: LspResolveItem


class LspReferencesParams(LspPositionParams):
    include_declaration: bool = True


class LspCancelParams(CamelRequest):
    request_id: LspRequestId = Field(description="requestId of the request to cancel")


class _LspDocumentRequest(CamelRequest):
    request_id: LspRequestId
    path: LspPath
    version: LspDocumentVersion


class LspOpenRequest(_LspDocumentRequest):
    method: Literal["open"]
    params: LspOpenParams


class LspChangeRequest(_LspDocumentRequest):
    method: Literal["change"]
    params: LspChangeParams


class LspCloseRequest(CamelRequest):
    request_id: LspRequestId
    method: Literal["close"]
    path: LspPath
    version: LspDocumentVersion | None = None
    params: LspEmptyParams = Field(default_factory=LspEmptyParams)


class LspSaveRequest(_LspDocumentRequest):
    method: Literal["save"]
    params: LspEmptyParams = Field(default_factory=LspEmptyParams)


class LspCompleteRequest(_LspDocumentRequest):
    method: Literal["complete"]
    params: LspCompleteParams


class LspResolveRequest(_LspDocumentRequest):
    method: Literal["resolve"]
    params: LspResolveParams


class LspHoverRequest(_LspDocumentRequest):
    method: Literal["hover"]
    params: LspPositionParams


class LspDefinitionRequest(_LspDocumentRequest):
    method: Literal["definition"]
    params: LspPositionParams


class LspReferencesRequest(_LspDocumentRequest):
    method: Literal["references"]
    params: LspReferencesParams


class LspSymbolsRequest(_LspDocumentRequest):
    method: Literal["symbols"]
    params: LspEmptyParams = Field(default_factory=LspEmptyParams)


class LspCancelRequest(CamelRequest):
    request_id: LspRequestId
    method: Literal["cancel"]
    params: LspCancelParams


LspClientMessage = Annotated[
    LspOpenRequest
    | LspChangeRequest
    | LspCloseRequest
    | LspSaveRequest
    | LspCompleteRequest
    | LspResolveRequest
    | LspHoverRequest
    | LspDefinitionRequest
    | LspReferencesRequest
    | LspSymbolsRequest
    | LspCancelRequest,
    Field(discriminator="method"),
]


# --- results -----------------------------------------------------------------------


class LspTextEdit(CamelModel):
    range: LspRange
    new_text: str


class LspCompletionItem(CamelModel):
    label: str
    kind: int | None = Field(default=None, description="LSP CompletionItemKind")
    detail: str | None = None
    documentation: str | None = Field(
        default=None, description="Sanitized markdown/plain text; render as text"
    )
    text_edit: LspTextEdit | None = None
    insert_text: str | None = None
    sort_text: str | None = None
    filter_text: str | None = None
    data: str | None = Field(
        default=None,
        description=(
            "Opaque handle for ``resolve`` (server-side cache key, never TexLab's own data); "
            "valid for this WebSocket session only and may expire"
        ),
    )


class LspCompletionResult(CamelModel):
    is_incomplete: bool
    items: list[LspCompletionItem]


class LspHover(CamelModel):
    contents: str = Field(description="Sanitized markdown (no HTML, links/images flattened)")
    kind: Literal["markdown", "plaintext"]
    range: LspRange | None = None


class LspLocation(CamelModel):
    path: str = Field(description="Project-relative path; external locations are dropped")
    range: LspRange


class LspDocumentSymbol(CamelModel):
    name: str
    detail: str | None = None
    kind: int = Field(description="LSP SymbolKind")
    range: LspRange
    selection_range: LspRange
    children: list[LspDocumentSymbol] = Field(default_factory=list)


class LspCancelResult(CamelModel):
    cancelled: bool


LspResult = (
    LspCompletionResult
    | LspCompletionItem
    | LspHover
    | list[LspLocation]
    | list[LspDocumentSymbol]
    | LspCancelResult
    | None
)


# --- server → client ---------------------------------------------------------------


class LspError(CamelModel):
    code: str
    message: str
    retryable: bool = False


class LspResponse(CamelModel):
    type: Literal["response"] = "response"
    request_id: str
    method: LspMethod | None = Field(
        default=None, description="Echo of the request method (null if it was not allowed)"
    )
    version: LspDocumentVersion | None = None
    stale: bool = Field(
        default=False, description="Computed for an older document version; result omitted"
    )
    result: LspResult = None
    error: LspError | None = None


class LspDiagnostic(CamelModel):
    """Same shape as the REST ``Diagnostic`` DTO (BACKEND_SCHEMA §3), ``source='lsp'``."""

    source: Literal["lsp"] = "lsp"
    message: str
    severity: LspSeverity
    path: str
    range: LspRange
    version: LspDocumentVersion | None = None
    stale: bool = False
    code: str | None = None
    tags: list[Literal["unnecessary", "deprecated"]] = Field(default_factory=list)


class LspDiagnosticsMessage(CamelModel):
    type: Literal["diagnostics"] = "diagnostics"
    path: str
    version: LspDocumentVersion | None = Field(
        default=None,
        description=(
            "Latest version sent to the language server when the diagnostics arrived (TexLab "
            "does not report versions); null for documents not open in an editor"
        ),
    )
    diagnostics: list[LspDiagnostic]


class LspStatusMessage(CamelModel):
    type: Literal["status"] = "status"
    state: LspState
    detail: str | None = None
    server_version: str | None = None
    methods: list[LspMethod] = Field(
        default_factory=list, description="Methods available in the current state"
    )


class LspProtocolErrorMessage(CamelModel):
    """Sent right before the server closes the socket (4400/4401/4403/4404)."""

    type: Literal["error"] = "error"
    code: str
    detail: str


LspServerMessage = Annotated[
    LspResponse | LspDiagnosticsMessage | LspStatusMessage | LspProtocolErrorMessage,
    Field(discriminator="type"),
]


# --- event-bus payloads (``WS /events``) ---------------------------------------------


class LspStatusEventData(CamelModel):
    """``data`` of the ``lsp.status`` event."""

    state: LspState
    detail: str | None = None


class LspDiagnosticsCounts(CamelModel):
    error: int = 0
    warning: int = 0
    info: int = 0
    hint: int = 0


class LspDiagnosticsUpdatedData(CamelModel):
    """``data`` of ``diagnostics.updated`` when ``source == 'lsp'`` (fetch details via WS)."""

    source: Literal["lsp"] = "lsp"
    path: str
    version: LspDocumentVersion | None = None
    counts: LspDiagnosticsCounts


# --- JSON Schema export ---------------------------------------------------------------


def lsp_json_schema() -> dict[str, Any]:
    """JSON Schema (2020-12) with ``LspClientMessage`` and ``LspServerMessage`` roots."""
    ref = "#/$defs/{model}"
    defs: dict[str, Any] = {}
    roots: dict[str, Any] = {}
    extra_models: list[tuple[str, Any]] = [
        ("LspStatusEventData", LspStatusEventData),
        ("LspDiagnosticsUpdatedData", LspDiagnosticsUpdatedData),
    ]
    for name, tp in (
        ("LspClientMessage", LspClientMessage),
        ("LspServerMessage", LspServerMessage),
        *extra_models,
    ):
        schema = TypeAdapter(tp).json_schema(by_alias=True, ref_template=ref)
        defs.update(schema.pop("$defs", {}))
        roots[name] = schema
    defs.update(roots)
    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": "urn:latexws:lsp-ws:v1",
        "title": "LaTeX Web Workspace LSP WebSocket protocol",
        "description": (
            "WS /api/v1/projects/{projectId}/lsp. Client sends LspClientMessage; server sends "
            "LspServerMessage. Positions are UTF-16, zero-based, end-exclusive."
        ),
        "x-protocol-version": LSP_PROTOCOL_VERSION,
        "x-limits": {
            "maxClientMessageBytes": MAX_CLIENT_MESSAGE_BYTES,
            "maxDocumentBytes": MAX_DOCUMENT_BYTES,
        },
        "$defs": dict(sorted(defs.items())),
        "oneOf": [
            {"$ref": "#/$defs/LspClientMessage"},
            {"$ref": "#/$defs/LspServerMessage"},
        ],
    }


def dump_lsp_json_schema() -> str:
    return json.dumps(lsp_json_schema(), indent=2, ensure_ascii=False, sort_keys=False) + "\n"


if __name__ == "__main__":  # pragma: no cover
    sys.stdout.write(dump_lsp_json_schema())
