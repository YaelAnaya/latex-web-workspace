# ADR-0015 · Research automation in local files

**Status:** accepted, point 1 changed by [ADR-0018](ADR-0018-research-findings.md) · **Date:** 2026-12-28 · **Scope:** `integrations/claude-code`, docs

Extends [ADR-0012](ADR-0012-global-research-skills.md). [ADR-0013](ADR-0013-research-inbox.md) is
unchanged: sessions, queries and reference proposals also live in Pliego.

## Context

The owner has seven days for a master's protocol. The skills could search and propose references, but
reviews, evidence, gaps and the point where work stopped were loose Markdown: not checked, not
searchable, and dependent on the conversation. This Mac has no `poppler`, so nothing read PDFs by page.

## Decision

1. **No new MCP tool, endpoint or migration.** What was missing belongs to the research, which must
   work with Pliego closed. It is one JSON file per record in `<research>/state/`, replaced in one
   step. Publications stay in the CSV and BibTeX; nothing repeats them.
2. **The scripts refuse what the skills must not do**: a reference that is not recorded, a page the
   document does not have, `full-text` without every page, a repeated query, session data or proxy
   addresses, a gap called `substantiated` without a search that tried to refute it.
3. **The agent locates; the person verifies.** `evidence confirm` needs a terminal, which the agent's
   commands do not have. Like ADR-0006, a guard rail and not a security boundary.
4. **Only the same record is a duplicate.** A preprint, a correction or an extended version is linked.
5. **PDFs with `pypdfium2`**, pinned and run by `uv` in its own environment. It extracts, locates and
   renders, and its build runs no JavaScript.
6. **The preflight talks to the registered MCP server** over stdio with read-only calls, so it tests
   what Claude Code will use. A tool counts only if it runs.
7. **New LaTeX files are drafts.** `propose_patch` changes existing files; the person creates the new
   chapter and the agent then proposes its `\input`.

## Consequences

- Reviews and evidence are not visible in Pliego's interface.
- Matching a claim with its evidence compares words. It proposes candidates and judges nothing.
- `pdf.py` needs `uv` and, the first time, a connection.
- Two sessions of Claude Code on the same record: the last one to write wins.

## Alternatives considered

- **Tables and tools in Pliego (M5).** Migrations, contracts, client and permissions for data that only
  the agent uses, and nothing would work with Pliego closed.
- **`poppler`.** A system package the user would have to install.
