# ADR-0012 · Research skills for Claude Code, installed globally

**Status:** accepted · **Date:** 2026-12-27 · **Scope:** `integrations/claude-code` (new), docs

**Amended by:** [ADR-0013](ADR-0013-research-inbox.md), which adds the MCP tools for sessions and for
proposing BibTeX.

Complements [ADR-0011](ADR-0011-academic-research-mcp.md), which is unchanged: Pliego and its MCP
servers still read no publisher page, reuse no browser session and hold no institutional
credential.

## Context

The owner wants to research any topic from any directory, with or without Pliego running, through
the databases of their university (UABC by default). The provider APIs of ADR-0011 need keys that an
institutional login does not give. The first skills lived inside one research project.

## Decision

1. **The skills are instructions for Claude Code, outside Pliego.** They drive Claude in Chrome in
   the user's own browser. The user signs in; no credential, cookie or token is read or stored.
2. **The source is `integrations/claude-code/skills/`; managed copies go to `~/.claude/skills/`.**
   Claude Code also follows symbolic links, but a link breaks when this repository is moved or
   absent. A manifest of hashes detects divergence, and personal changes are never overwritten
   silently.
3. **Shared rules live once**, in `academic-research/references/`, and are read when needed.
4. **Settings in `~/.config/pliego-research/config.yaml`**: institution, defaults, research
   folders. Never secrets.
5. **Files first.** Each research is a folder with a CSV, a BibTeX file, a log and its progress. A
   small standard-library script keeps the first two coherent and without duplicates.
6. **Pliego when present.** Its tools are detected at run time. References are proposed through
   `propose_references` or imported by the user from `import.bib`; the skills never write to the
   database or `pliego.bib`, nor call the HTTP API to get around the MCP.

## Consequences

- A personal skill wins over a project skill of the same name. The global ones therefore read the
  project's own skill and `CLAUDE.md`, and follow their paths and templates.
- `propose_references` takes ids that an active provider can resolve. Without keys, what is found
  in the browser reaches Pliego through the import dialog.
- `latexws-mcp` stays bound to one project: another project needs another registration.
- The publishers' terms still apply in the browser. IEEE's bar using content as a source for an AI
  system without prior written consent (ADR-0011). The skills say so and accept exports made by
  hand (`browser.manual_export`); the user decides.
- The sign-in, the catalogue and the searches can only be checked by hand.

## Alternatives considered

- **Symbolic links:** no copies to update, but the skills would depend on the repository.
- **A Claude Code plugin:** its commands would be namespaced (`/pliego:academic-search`).
- **New MCP tools for sessions, reviews and gaps:** not needed yet. The skills use them if they
  appear.
