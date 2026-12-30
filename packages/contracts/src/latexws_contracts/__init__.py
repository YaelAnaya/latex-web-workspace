"""Shared contracts for LaTeX Web Workspace.

- ``latexws_contracts.api``: REST request/response DTOs.
- ``latexws_contracts.events``: event envelope and WebSocket messages.
- ``latexws_contracts.errors``: RFC 9457 problem details.
- ``latexws_contracts.bibliography``: bibliography index (``GET …/bibliography``).
- ``latexws_contracts.builds``: builds, logs, diagnostics, artifacts and SyncTeX DTOs.
- ``latexws_contracts.files``: files, documents, editor lease, drafts, session + file events.
- ``latexws_contracts.git``: local Git status/diff/log/init/stage/unstage/commit.
- ``latexws_contracts.library``: reference library, import/export, usage and ``pliego.bib``.
- ``latexws_contracts.lsp``: ``WS …/lsp`` domain RPC + JSON Schema export (``lsp_json_schema``).
- ``latexws_contracts.proposals``: patch proposals (propose/approve/apply), activity feed.
- ``latexws_contracts.reference_proposals``: references an agent suggests and their review.
- ``latexws_contracts.reading``: annotations of PDFs and research findings.
- ``latexws_contracts.research_sessions``: research sessions and their queries.
"""

from . import bibliography as bibliography
from . import builds as builds
from . import files as files
from . import git as git
from . import library as library
from . import proposals as proposals
